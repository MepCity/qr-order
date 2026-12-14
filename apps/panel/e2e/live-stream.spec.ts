import { expect, seedRecord, test } from './fixtures';
import { createIsolatedPoint, panelApi } from './helpers';

// The live feed through the real lab stack: browser -> panel origin (lab edge -> Next route
// handler proxy) -> API -> PostgreSQL LISTEN/NOTIFY. Proves the stream is neither compressed nor
// buffered on the way: the first byte arrives at once, a guest order shows up within 2 s, and
// heartbeats arrive one by one at their interval. The lab runs the API with a 2 s heartbeat
// (QR_FEED_HEARTBEAT_MS, local mode only; production 20 s) and tells the tests so
// (QR_E2E_HEARTBEAT_MS), so the test measures several.
const HEARTBEAT_MS = Number(process.env.QR_E2E_HEARTBEAT_MS || 20_000);
// Scheduling slack on a busy test machine; a buffering hop would hold heartbeats far longer.
const HEARTBEAT_SLACK_MS = 1_500;

interface StreamState {
  status: number;
  headers: Record<string, string>;
  openedAt: number;
  firstByteAt: number | null;
  text: string;
  changedAt: number[];
  heartbeatAt: number[];
}

declare global {
  interface Window {
    __qrStream?: StreamState;
    __qrStreamStop?: () => void;
  }
}

test.describe('live operations stream via the panel origin', () => {
  test('first byte within 1 s, guest order event within 2 s, heartbeat, no compression', async ({
    browser,
    ownerPage,
  }, info) => {
    // Three heartbeats plus setup; generous for a 20 s heartbeat outside the lab, too.
    test.setTimeout(30_000 + 4 * HEARTBEAT_MS);
    // The page is on the panel origin, so the relative stream URL below goes through the edge
    // and the Next proxy, not to the API directly.
    const tag = `live-${info.project.name}-${Date.now().toString(36)}`;
    const pt = await createIsolatedPoint(ownerPage, tag);
    const panelOrigin = process.env.QR_PANEL_ORIGIN;
    if (panelOrigin) expect(new URL(ownerPage.url()).origin).toBe(new URL(panelOrigin).origin);
    const menuId = seedRecord().menus.luwi?.atasehir;
    expect(menuId).toBeTruthy();
    const bound = await panelApi(ownerPage, 'PUT', `/menu-bindings/point/${pt.pointId}`, {
      ifMatch: 0,
      body: { menuId },
    });
    expect(bound.status).toBe(200);

    // Open the stream in the signed-in panel page; its reader keeps running in the page.
    const opened = await ownerPage.evaluate(async (branchId) => {
      const controller = new AbortController();
      const state: StreamState = {
        status: 0,
        headers: {},
        openedAt: performance.now(),
        firstByteAt: null,
        text: '',
        changedAt: [],
        heartbeatAt: [],
      };
      window.__qrStream = state;
      window.__qrStreamStop = () => controller.abort();
      const res = await fetch(`/api/admin/branches/${branchId}/stream`, {
        headers: { accept: 'text/event-stream' },
        credentials: 'same-origin',
        signal: controller.signal,
      });
      state.status = res.status;
      res.headers.forEach((value, name) => {
        state.headers[name] = value;
      });
      const reader = res.body?.getReader();
      const decoder = new TextDecoder();
      void (async () => {
        try {
          for (;;) {
            const chunk = await reader?.read();
            if (!chunk || chunk.done) break;
            state.firstByteAt ??= performance.now();
            const text = decoder.decode(chunk.value, { stream: true });
            state.text += text;
            for (let i = text.split('event: changed').length - 1; i > 0; i--) {
              state.changedAt.push(performance.now());
            }
            for (let i = text.split(': heartbeat').length - 1; i > 0; i--) {
              state.heartbeatAt.push(performance.now());
            }
          }
        } catch {
          // Aborted at the end of the test.
        }
      })();
      return { status: state.status, headers: state.headers };
    }, pt.branchId);
    expect(opened.status).toBe(200);
    expect(opened.headers['content-type']).toBe('text/event-stream; charset=utf-8');
    expect(opened.headers['cache-control']).toBe('no-store, no-transform');
    // The browser asked for gzip/br; nothing on the way compressed (and so buffered) the stream.
    expect(opened.headers['content-encoding']).toBeUndefined();

    const read = () => ownerPage.evaluate(() => window.__qrStream!);
    await expect
      .poll(async () => (await read()).firstByteAt !== null, { timeout: 1000 })
      .toBe(true);
    const first = await read();
    expect(first.firstByteAt! - first.openedAt).toBeLessThan(1000);
    expect(first.text.startsWith(': connected\n\n')).toBe(true);

    // A guest orders at the new table through the storefront.
    const guestCtx = await browser.newContext();
    const guestPage = await guestCtx.newPage();
    await guestPage.goto(pt.guestUrl);
    await guestPage.getByTestId('quick-add-iced-latte').click();
    await guestPage.getByTestId('view-cart').click();
    await guestPage.getByTestId('payment-PAY_LATER').click();
    const before = (await read()).changedAt.length;
    const submitted = await ownerPage.evaluate(() => performance.now());
    await guestPage.getByTestId('submit-order').click();
    await expect(guestPage.getByTestId('receipt')).toBeVisible();
    await expect
      .poll(async () => (await read()).changedAt.length > before, { timeout: 2000 })
      .toBe(true);
    const after = await read();
    expect(after.changedAt[before]! - submitted).toBeLessThan(2000);
    await guestCtx.close();

    // Heartbeats keep the connection alive: they arrive separately, each about one interval after
    // the last (a buffering proxy would deliver them late and in bunches).
    const seen = (await read()).heartbeatAt.length;
    await expect
      .poll(async () => (await read()).heartbeatAt.length - seen, {
        timeout: 3 * HEARTBEAT_MS + 5_000,
        intervals: [100],
      })
      .toBeGreaterThanOrEqual(3);
    const beats = (await read()).heartbeatAt.slice(seen);
    for (let i = 1; i < 3; i++) {
      const gap = beats[i]! - beats[i - 1]!;
      expect(gap).toBeGreaterThan(HEARTBEAT_MS - HEARTBEAT_SLACK_MS);
      expect(gap).toBeLessThan(HEARTBEAT_MS + HEARTBEAT_SLACK_MS);
    }
    await ownerPage.evaluate(() => window.__qrStreamStop?.());
  });
});
