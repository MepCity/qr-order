import { expect, type Page, type TestInfo } from '@playwright/test';
import { webOrigin } from './fixtures';

/** Calls `/api/admin${path}` inside `page` using its real HttpOnly session cookie. */
export async function panelApi<T>(
  page: Page,
  method: string,
  path: string,
  options: { body?: unknown; ifMatch?: number; idempotencyKey?: string } = {},
): Promise<{ status: number; data: T }> {
  return page.evaluate(
    async ({ m, p, body, ifMatch, key }) => {
      const headers: Record<string, string> = { accept: 'application/json' };
      if (m !== 'GET') headers['x-qr-panel'] = '1';
      if (body !== undefined) headers['content-type'] = 'application/json';
      if (ifMatch !== undefined) headers['if-match'] = `"${ifMatch}"`;
      if (key !== undefined) headers['idempotency-key'] = key;
      const res = await fetch('/api/admin' + p, {
        method: m,
        headers,
        credentials: 'same-origin',
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const text = await res.text();
      return { status: res.status, data: (text ? JSON.parse(text) : null) as T };
    },
    {
      m: method,
      p: path,
      body: options.body,
      ifMatch: options.ifMatch,
      key: options.idempotencyKey,
    },
  );
}

export interface IsolatedPoint {
  readonly brandId: string;
  readonly branchId: string;
  readonly areaId: string;
  readonly pointId: string;
  readonly qrToken: string;
  readonly guestUrl: string;
  readonly brandName: string;
  readonly branchName: string;
  readonly areaName: string;
  readonly pointLabel: string;
}

/** Creates an isolated brand -> branch -> area -> point -> QR link for a single test. */
export async function createIsolatedPoint(page: Page, tag: string): Promise<IsolatedPoint> {
  if (!page.url().startsWith('http')) await page.goto('/');
  const brandName = `E2E Brand ${tag}`;
  const branchName = `E2E Branch ${tag}`;
  const areaName = `E2E Area ${tag}`;
  const pointLabel = `E2E Masa ${tag}`;

  const brand = await panelApi<{ id: string }>(page, 'POST', '/brands', {
    body: { name: brandName, theme: 'default' },
  });
  expect(brand.status).toBe(201);

  const branch = await panelApi<{ id: string }>(page, 'POST', '/branches', {
    body: {
      brandId: brand.data.id,
      name: branchName,
      currency: 'TRY',
      timeZone: 'Europe/Istanbul',
      locales: ['tr', 'en'],
      defaultLocale: 'tr',
    },
  });
  expect(branch.status).toBe(201);

  const area = await panelApi<{ id: string }>(page, 'POST', '/areas', {
    body: { branchId: branch.data.id, name: areaName },
  });
  expect(area.status).toBe(201);

  const point = await panelApi<{ id: string }>(page, 'POST', '/points', {
    body: {
      branchId: branch.data.id,
      areaId: area.data.id,
      kind: 'TABLE',
      label: { tr: pointLabel, en: `E2E Table ${tag}` },
    },
  });
  expect(point.status).toBe(201);

  const qr = await panelApi<{ id: string; token: string }>(
    page,
    'POST',
    `/points/${point.data.id}/qr-links`,
  );
  expect(qr.status).toBe(201);

  return {
    brandId: brand.data.id,
    branchId: branch.data.id,
    areaId: area.data.id,
    pointId: point.data.id,
    qrToken: qr.data.token,
    guestUrl: `${webOrigin()}/q/${qr.data.token}`,
    brandName,
    branchName,
    areaName,
    pointLabel,
  };
}

/**
 * Reads the rendered QR SVG back with Chrome's native BarcodeDetector. The SVG is loaded through a
 * `data:` URL, which the panel CSP allows (`img-src 'self' data:`). The check is skipped (with an
 * annotation) only when the browser has no BarcodeDetector or it cannot read QR codes; any other
 * failure fails the test. The jsQR round trip in `src/qr/qr-jsqr.test.ts` is the unit-level check.
 */
export async function verifyQrSvgWithBarcodeDetector(
  page: Page,
  expectedUrl: string,
  info: TestInfo,
): Promise<void> {
  const detected = await page.evaluate(async () => {
    type Detector = { detect: (src: ImageBitmapSource) => Promise<{ rawValue: string }[]> };
    const ctor = (
      window as {
        BarcodeDetector?: {
          new (opts: { formats: string[] }): Detector;
          getSupportedFormats?: () => Promise<string[]>;
        };
      }
    ).BarcodeDetector;
    if (!ctor) return { supported: false as const, reason: 'BarcodeDetector is absent' };
    const formats = ctor.getSupportedFormats ? await ctor.getSupportedFormats() : [];
    if (!formats.includes('qr_code'))
      return { supported: false as const, reason: 'BarcodeDetector lacks qr_code' };
    const svgEl = document.querySelector('[data-testid="qr-svg"]');
    if (!svgEl) throw new Error('No rendered QR SVG on the page');
    const xml = new XMLSerializer().serializeToString(svgEl);
    const img = new Image();
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 360;
    canvas.height = 360;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('No 2D canvas context');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 360, 360);
    ctx.drawImage(img, 0, 0, 360, 360);
    const results = await new ctor({ formats: ['qr_code'] }).detect(canvas);
    return { supported: true as const, values: results.map((r) => r.rawValue) };
  });

  if (!detected.supported) {
    info.annotations.push({
      type: 'qr-barcode-detector',
      description: `Skipped: ${detected.reason} in this browser; src/qr/qr-jsqr.test.ts is the guaranteed check.`,
    });
    return;
  }

  expect(detected.values).toEqual([expectedUrl]);
  info.annotations.push({
    type: 'qr-barcode-detector',
    description: 'Verified: Chrome BarcodeDetector read the rendered QR SVG as the guest link.',
  });
}

/**
 * Folds text for a comparison that must not depend on how the guest menu prints capitals: a name is
 * upper-cased word by word with Turkish or English rules (dotted İ or plain I), so both `ı` and `i`
 * fold to `i` after Turkish lower-casing.
 */
export function foldCase(text: string): string {
  return text.toLocaleLowerCase('tr').replaceAll('ı', 'i');
}
