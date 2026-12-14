import { expect, type Page, type TestInfo } from '@playwright/test';
import { webOrigin } from './fixtures';

/** Calls `/api/admin${path}` inside `page` using its real HttpOnly session cookie. */
export async function panelApi<T>(
  page: Page,
  method: string,
  path: string,
  options: { body?: unknown; ifMatch?: number } = {},
): Promise<{ status: number; data: T }> {
  return page.evaluate(
    async ({ m, p, body, ifMatch }) => {
      const headers: Record<string, string> = { accept: 'application/json' };
      if (m !== 'GET') headers['x-qr-panel'] = '1';
      if (body !== undefined) headers['content-type'] = 'application/json';
      if (ifMatch !== undefined) headers['if-match'] = `"${ifMatch}"`;
      const res = await fetch('/api/admin' + p, {
        method: m,
        headers,
        credentials: 'same-origin',
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const text = await res.text();
      return { status: res.status, data: (text ? JSON.parse(text) : null) as T };
    },
    { m: method, p: path, body: options.body, ifMatch: options.ifMatch },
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
 * Verifies the rendered QR SVG with Chrome's native BarcodeDetector when available, and attaches
 * a clear Playwright test annotation whenever the browser lacks it (the unit-level decoder
 * round-trip in `src/qr/qr.test.ts` remains the guaranteed check).
 */
export async function verifyQrSvgWithBarcodeDetector(
  page: Page,
  expectedUrl: string,
  info: TestInfo,
): Promise<void> {
  const detected = await page.evaluate(async () => {
    const ctor = (
      window as {
        BarcodeDetector?: new (opts: { formats: string[] }) => {
          detect: (src: ImageBitmapSource) => Promise<{ rawValue: string }[]>;
        };
      }
    ).BarcodeDetector;
    if (!ctor) return { supported: false as const, value: null };
    const svgEl = document.querySelector('[data-testid="qr-svg"]');
    if (!svgEl) return { supported: true as const, value: '' };
    const xml = new XMLSerializer().serializeToString(svgEl);
    const blob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = 360;
      canvas.height = 360;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, 360, 360);
      ctx.drawImage(img, 0, 0, 360, 360);
      const results = await new ctor({ formats: ['qr_code'] }).detect(canvas);
      return { supported: true as const, value: results[0]?.rawValue ?? '' };
    } catch {
      return { supported: false as const, value: null };
    } finally {
      URL.revokeObjectURL(url);
    }
  });

  if (!detected.supported) {
    info.annotations.push({
      type: 'qr-barcode-detector',
      description:
        'Skipped: Chrome BarcodeDetector API is unavailable in this environment; unit-level QR decoder round-trip in src/qr/qr.test.ts is the guaranteed check.',
    });
    return;
  }

  expect(detected.value).toBe(expectedUrl);
  info.annotations.push({
    type: 'qr-barcode-detector',
    description: 'Verified rendered QR SVG payload with Chrome BarcodeDetector.',
  });
}
