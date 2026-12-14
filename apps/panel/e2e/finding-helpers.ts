import { createHmac, randomBytes } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, webOrigin } from './fixtures';
import { panelApi } from './helpers';
import { simulatorEnv } from './pay-helpers';

/** A finding as GET /findings answers it (the fields these tests read). */
export interface Finding {
  readonly id: string;
  readonly kind: string;
  readonly branchId: string | null;
  readonly refundId: string | null;
  readonly refundState: string | null;
  readonly providerRef: string | null;
  readonly businessDay: string | null;
}

/** Waits until the payments service has written a finding `match` accepts, and returns it. */
export async function waitForFinding(
  page: Page,
  query: string,
  match: (f: Finding) => boolean,
): Promise<Finding> {
  let found: Finding | undefined;
  await expect
    .poll(
      async () => {
        const res = await panelApi<{ items: Finding[] }>(page, 'GET', `/findings?${query}`);
        expect(res.status).toBe(200);
        found = res.data.items.find(match);
        return found !== undefined;
      },
      { timeout: 60_000, intervals: [500, 1_000, 2_000] },
    )
    .toBe(true);
  if (!found) throw new Error('finding not written');
  return found;
}

function apiOrigin(): string {
  const origin = process.env.QR_E2E_API_ORIGIN;
  if (!origin) throw new Error('QR_E2E_API_ORIGIN is required (run via pnpm verify:e2e).');
  return origin;
}

/**
 * Opens a payment session at the simulator as the merchant itself would (its signed API), for an
 * order code we never issued, notifying `accountId`'s hook: a capture the provider will report
 * for no payment of ours. Returns the simulator's reference.
 */
export async function startForeignSession(
  merchant: { readonly merchantId: string; readonly secret: string },
  accountId: string,
): Promise<string> {
  const { origin } = simulatorEnv();
  const path = '/api/sessions';
  const body = JSON.stringify({
    orderCode: 'e2eforeign' + randomBytes(8).toString('hex'),
    amountMinor: 4200,
    currency: 'TRY',
    returnUrl: `${webOrigin()}/odeme/e2e`,
    notifyUrl: `${apiOrigin()}/v1/hooks/payments/${accountId}`,
    expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
  });
  const timestamp = String(Date.now());
  const signature = createHmac('sha256', merchant.secret)
    .update(['POST', path, timestamp, body].join('\n'))
    .digest('hex');
  const res = await fetch(origin + path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-sim-merchant': merchant.merchantId,
      'x-sim-timestamp': timestamp,
      'x-sim-signature': signature,
    },
    body,
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { reference: string }).reference;
}

/** The simulator captures the session (as if the guest paid on its page) and notifies. */
export async function captureAtSimulator(reference: string): Promise<void> {
  const { origin, controlToken } = simulatorEnv();
  const res = await fetch(`${origin}/control/sessions/${reference}/complete`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-sim-control': controlToken },
    body: JSON.stringify({ scenario: 'SUCCESS' }),
  });
  expect(res.status).toBe(200);
}
