import { createServer } from 'node:net';
import type { TenantDefinition } from '@qr/database';

export interface VenueOptions {
  readonly branchName?: string;
  readonly requireBuyer?: boolean;
  readonly points?: readonly {
    readonly alias: string;
    readonly methods: readonly ('PAY_LATER' | 'ONLINE')[];
  }[];
}

/**
 * The venue of the payments end-to-end tests: one branch (TRY, Europe/Istanbul), a latte (100 TL)
 * and a cake (150 TL), online payments from 10 TL, and one point per entry of `opts.points` (by
 * default a PAY_LATER and an ONLINE one).
 */
export function e2eVenue(opts: VenueOptions = {}): TenantDefinition {
  const pointDefs = opts.points ?? [
    { alias: 'paylater', methods: ['PAY_LATER'] },
    { alias: 'paynow', methods: ['ONLINE'] },
  ];
  return {
    name: 'E2E Cafe',
    capabilities: ['ONLINE', 'PAY_LATER'],
    settings: {
      payment: { methods: ['ONLINE', 'PAY_LATER'], online: true, minAmountMinor: 1000 },
      visit: { mode: 'AUTO', idleMinutes: 60 },
      ordering: { staffApproval: false },
    },
    products: [
      { id: 'latte', name: { tr: 'Latte' }, taxRateBp: 1000, station: 'BAR' },
      { id: 'cake', name: { tr: 'Kek' }, taxRateBp: 1000, station: 'KITCHEN' },
    ],
    menus: [
      {
        key: 'main',
        name: 'Ana',
        sections: [
          {
            id: 's',
            name: { tr: 'Menü' },
            items: [
              { productId: 'latte', priceMinor: 10000 },
              { productId: 'cake', priceMinor: 15000 },
            ],
          },
        ],
      },
    ],
    brands: [
      {
        name: 'E2E Brand',
        theme: 'default',
        branches: [
          {
            name: opts.branchName ?? 'Kadıköy',
            currency: 'TRY',
            timeZone: 'Europe/Istanbul',
            locales: ['tr'],
            defaultLocale: 'tr',
            menu: 'main',
            areas: pointDefs.map((p) => ({
              name: 'Area ' + p.alias,
              settings: { payment: { methods: [...p.methods], online: true } },
              points: [{ alias: p.alias, label: { tr: p.alias }, kind: 'TABLE' as const }],
            })),
          },
        ],
      },
    ],
  };
}

export async function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolvePort(port));
    });
  });
}

export async function waitHealth(url: string) {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('service did not start: ' + url);
}
