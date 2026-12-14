import { expect, seedRecord, test } from './fixtures';
import { createIsolatedPoint, panelApi } from './helpers';

// The live feed through the real lab stack: browser -> panel origin (Next route handler proxy)
// -> API -> PostgreSQL LISTEN/NOTIFY. Proves the stream is neither compressed nor buffered on
// the way: the first byte arrives at once, a guest order shows up within 2 s, heartbeats flow.

interface StreamState {
  status: number;
  headers: Record<string, string>;
  openedAt: number;
  firstByteAt: number | null;
  text: string;
  changedAt: number[];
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
    // The production heartbeat is every 20 s; the test waits for one.
    test.setTimeout(90_000);
    const tag = `live-${info.project.name}-${Date.now().toString(36)}`;
    const pt = await createIsolatedPoint(ownerPage, tag);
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

    // Heartbeats keep the connection alive (every 20 s).
    await expect
      .poll(async () => (await read()).text.includes(': heartbeat'), {
        timeout: 25_000,
        intervals: [500],
      })
      .toBe(true);
    await ownerPage.evaluate(() => window.__qrStreamStop?.());
  });
});
