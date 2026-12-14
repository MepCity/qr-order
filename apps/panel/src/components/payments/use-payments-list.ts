'use client';

import { PAYMENT_LIMITS, type PaymentState } from '@qr/domain';
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest } from '../../lib/client';
import type { StreamChangedSignal } from '../../lib/live-stream';
import type { AdminPaymentDto, PaymentsPageDto } from '../../lib/payment-types';
import { RequestGate } from '../../lib/request-gate';
import { useLiveView } from '../../lib/use-live-view';

const PAGE = PAYMENT_LIMITS.pageSize.default;
const MAX_PAGE = PAYMENT_LIMITS.pageSize.max;

/** One read of the list: the first page's answer (its `seq`, days) and the rows loaded so far. */
export interface PaymentsSnapshot {
  readonly seq: number;
  readonly items: readonly AdminPaymentDto[];
  readonly nextCursor: string | null;
  readonly day: string | null;
  readonly currentBusinessDay: string;
}

interface Extra {
  readonly base: PaymentsSnapshot;
  readonly items: readonly AdminPaymentDto[];
  readonly nextCursor: string | null;
}

export function paymentsListPath(
  branchId: string,
  query: { day: string | null; state: PaymentState | ''; cursor?: string; limit: number },
): string {
  const qs = new URLSearchParams();
  if (query.day) qs.set('day', query.day);
  if (query.state) qs.set('state', query.state);
  if (query.cursor) qs.set('cursor', query.cursor);
  qs.set('limit', String(query.limit));
  return `/branches/${encodeURIComponent(branchId)}/payments?${qs.toString()}`;
}

/** Appends `more` to `rows`, skipping ids already shown (a row moves down as new ones arrive). */
export function appendRows(
  rows: readonly AdminPaymentDto[],
  more: readonly AdminPaymentDto[],
): AdminPaymentDto[] {
  const seen = new Set(rows.map((p) => p.id));
  return [...rows, ...more.filter((p) => !seen.has(p.id))];
}

/**
 * A branch's payments, kept live. The list and the feed position come from one answer (`seq`),
 * so no change between them is missed. A live change re-reads the list in place with as many
 * rows as are loaded, so "load more" pages are kept and the rows (and the scroll position) stay.
 * `day` null asks for the branch's current business day, which the answer names.
 */
export function usePaymentsList(
  branchId: string | null,
  enabled: boolean,
  day: string | null,
  state: PaymentState | '',
) {
  const loadedRef = useRef(0);
  const moreGateRef = useRef(new RequestGate());
  const moreRunRef = useRef(0);
  const [extra, setExtra] = useState<Extra | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<unknown>(undefined);

  const fetchView = useCallback(
    async (signal: AbortSignal): Promise<PaymentsSnapshot> => {
      if (!branchId) throw new Error('no branch');
      const want = Math.max(PAGE, loadedRef.current);
      const first = (
        await apiRequest<PaymentsPageDto>(
          paymentsListPath(branchId, { day, state, limit: Math.min(MAX_PAGE, want) }),
          { signal },
        )
      ).data;
      let items: AdminPaymentDto[] = [...first.items];
      let cursor = first.nextCursor;
      while (cursor && items.length < want) {
        const limit = Math.min(MAX_PAGE, want - items.length);
        const page = (
          await apiRequest<PaymentsPageDto>(
            paymentsListPath(branchId, { day, state, cursor, limit }),
            {
              signal,
            },
          )
        ).data;
        items = appendRows(items, page.items);
        cursor = page.nextCursor;
      }
      return {
        seq: first.seq,
        items,
        nextCursor: cursor,
        day: first.day,
        currentBusinessDay: first.currentBusinessDay,
      };
    },
    [branchId, day, state],
  );

  const shouldRefetch = useCallback(
    (sig: StreamChangedSignal) => sig.kind === null || sig.kind === 'PAYMENT',
    [],
  );
  const live = useLiveView(
    enabled ? branchId : null,
    `payments:${day ?? ''}:${state}`,
    fetchView,
    shouldRefetch,
  );
  const snapshot = live.data;

  // A new snapshot already holds every row loaded before it: a pending "load more" is stale.
  useEffect(() => {
    moreGateRef.current.reset();
    moreRunRef.current++;
    setLoadingMore(false);
    setMoreError(undefined);
  }, [snapshot]);

  const ownExtra = extra !== null && snapshot !== null && extra.base === snapshot ? extra : null;
  const items = snapshot
    ? ownExtra
      ? appendRows(snapshot.items, ownExtra.items)
      : snapshot.items
    : [];
  const nextCursor = ownExtra ? ownExtra.nextCursor : (snapshot?.nextCursor ?? null);
  loadedRef.current = items.length;

  const loadMore = async () => {
    if (!snapshot || !branchId || !nextCursor || loadingMore) return;
    const run = ++moreRunRef.current;
    const gate = moreGateRef.current;
    const ticket = gate.start();
    setLoadingMore(true);
    setMoreError(undefined);
    const base = snapshot;
    const before = ownExtra?.items ?? [];
    const res = await gate.run(ticket, (signal) =>
      apiRequest<PaymentsPageDto>(
        paymentsListPath(branchId, { day, state, cursor: nextCursor, limit: PAGE }),
        { signal },
      ),
    );
    // Cleared whatever the outcome, unless a newer request owns the flag.
    if (run === moreRunRef.current) setLoadingMore(false);
    if (res.status === 'ok') {
      setExtra({
        base,
        items: appendRows(before, res.value.data.items),
        nextCursor: res.value.data.nextCursor,
      });
    } else if (res.status === 'error') {
      setMoreError(res.error);
    }
  };

  return { live, snapshot, items, nextCursor, loadingMore, moreError, loadMore };
}
