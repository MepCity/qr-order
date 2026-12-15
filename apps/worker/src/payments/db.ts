/**
 * The payments service's calls (docs/tahsilat.md "G1 sözleşmesi"), each its own statement and so
 * its own READ COMMITTED transaction (autocommit): the functions enter a row's tenant for the rest
 * of the transaction, and a claim must commit before any provider is called.
 */

/** A pg Pool connected as qr_payments. */
export interface PaymentsQueryable {
  query<R extends object>(sql: string, values: unknown[]): Promise<{ rows: R[] }>;
}

interface AccountColumns {
  readonly tenant_id: string;
  readonly account_id: string;
  readonly provider: string;
  readonly account_mode: string;
  readonly credential: Buffer | null;
  readonly key_version: number | null;
  readonly credential_version: number | null;
}

/** The claim on a row: its token (every write names it) and the lease as granted (ms). */
interface ClaimColumns {
  readonly claim_token: string | null;
  readonly lease_ms: number | null;
}

export interface ClaimedPayment extends AccountColumns, ClaimColumns {
  readonly action: 'OPEN' | 'ASK' | 'EXPIRE' | 'CANCEL' | 'RECHECK' | 'BLOCKED';
  readonly payment_id: string | null;
  readonly request_key: string | null;
  readonly state: string | null;
  readonly attempts: number | null;
  readonly order_code: string | null;
  readonly return_code: string | null;
  readonly provider_ref: string | null;
  readonly amount_minor: string | null;
  readonly currency: string | null;
  readonly buyer_sealed: Buffer | null;
  readonly buyer_key_version: number | null;
  readonly expires_at: Date | null;
}

export interface ClaimedRefund extends AccountColumns, ClaimColumns {
  readonly action: 'SEND' | 'ASK' | 'BLOCKED';
  readonly sent_at: Date | null;
  readonly refund_id: string | null;
  readonly payment_id: string | null;
  readonly order_code: string | null;
  readonly payment_ref: string | null;
  readonly provider_ref: string | null;
  readonly amount_minor: string | null;
  readonly currency: string | null;
}

export interface ClaimedEvent extends AccountColumns, ClaimColumns {
  readonly action: 'CHECK' | 'BLOCKED';
  readonly event_id: string | null;
  readonly body_sealed: Buffer | null;
  readonly body_key_version: number | null;
}

export interface FoundPayment {
  readonly payment_id: string;
  readonly state: string;
  readonly order_code: string;
  readonly provider_ref: string | null;
  readonly expires_at: Date;
}

/** An account's next UTC day to reconcile (claim_reconciliation). */
export interface ClaimedReconciliation extends AccountColumns {
  readonly day: string;
  readonly claim_token: string;
  readonly lease_ms: number;
}

/** What a service write says when its claim is no longer the caller's (decision 61). */
export const STALE = 'STALE';

export type DeferKind = 'PAYMENT' | 'REFUND' | 'EVENT';

export interface WindowRow {
  readonly kind: 'PAYMENT' | 'REFUND';
  readonly id: string;
  readonly state: string;
  readonly amount_minor: string;
  readonly currency: string;
  readonly order_code: string;
  readonly provider_ref: string | null;
}

export type PaymentOutcome = 'CAPTURED' | 'FAILED' | 'EXPIRED' | 'CANCELLED';
export type RefundOutcome = 'SUCCEEDED' | 'FAILED' | 'UNKNOWN' | 'NOT_FOUND';

export interface Capture {
  readonly amountMinor: number;
  readonly currency: string;
  readonly at: Date | null;
}

export interface FindingInput {
  readonly accountId: string;
  readonly kind: string;
  readonly dedupe: string;
  readonly paymentId?: string | null;
  readonly refundId?: string | null;
  readonly reference?: string | null;
  readonly details?: Readonly<Record<string, string | number | null>>;
}

type Claim = string | null;

type Json = Record<string, unknown>;

export class PaymentsDb {
  constructor(private readonly db: PaymentsQueryable) {}

  private async one(sql: string, values: unknown[]): Promise<Json | null> {
    const { rows } = await this.db.query<{ r: Json | null }>(`SELECT ${sql} AS r`, values);
    return rows[0]?.r ?? null;
  }

  claimPayments(batch: number, lease: number) {
    return this.db
      .query<ClaimedPayment>('SELECT * FROM ledger.claim_payments($1, $2)', [batch, lease])
      .then((r) => r.rows);
  }

  claimRefunds(batch: number, lease: number) {
    return this.db
      .query<ClaimedRefund>('SELECT * FROM ledger.claim_refunds($1, $2)', [batch, lease])
      .then((r) => r.rows);
  }

  claimEvents(batch: number, lease: number) {
    return this.db
      .query<ClaimedEvent>('SELECT * FROM ledger.claim_events($1, $2)', [batch, lease])
      .then((r) => r.rows);
  }

  markSessionOpened(payment: string, reference: string, redirect: object, claim: Claim) {
    return this.one('ledger.mark_session_opened($1, $2, $3, $4)', [
      payment,
      reference,
      redirect,
      claim,
    ]);
  }

  /**
   * `claim`: the event's claim when `event` is given, else the payment's. `recheckMs`: the
   * adapter's sessionOutlivesMs; an unpaid end with a reference is then asked about again (0014).
   */
  recordOutcome(
    payment: string,
    outcome: PaymentOutcome,
    reference: string | null,
    capture: Capture | null,
    event: string | null,
    claim: Claim,
    recheckMs: number | null = null,
  ) {
    return this.one('ledger.record_outcome($1, $2, $3, $4, $5, $6, $7, $8, $9)', [
      payment,
      outcome,
      capture?.amountMinor ?? null,
      capture?.currency ?? null,
      reference,
      capture?.at ?? null,
      event,
      claim,
      recheckMs,
    ]);
  }

  /** What asking again about a RECHECK payment gave (ledger.end_recheck, 0014). */
  async endRecheck(payment: string, answer: 'SETTLED' | 'UNKNOWN', claim: Claim) {
    const { rows } = await this.db.query<{ r: string | null }>(
      'SELECT ledger.end_recheck($1, $2, $3) AS r',
      [payment, answer, claim],
    );
    return rows[0]?.r ?? null;
  }

  completeRefund(refund: string, outcome: RefundOutcome, reference: string | null, claim: Claim) {
    return this.one('ledger.complete_refund($1, $2, $3, $4)', [refund, outcome, reference, claim]);
  }

  /** A refund claimed for SEND that never left: back to REQUESTED, after a back-off. */
  async releaseRefund(refund: string, claim: Claim): Promise<string | null> {
    const { rows } = await this.db.query<{ r: string | null }>(
      'SELECT ledger.release_refund($1, $2) AS r',
      [refund, claim],
    );
    return rows[0]?.r ?? null;
  }

  /** An item the service could not finish: it waits a back-off; the claim ends. */
  async deferClaim(kind: DeferKind, item: string, claim: Claim): Promise<string | null> {
    const { rows } = await this.db.query<{ r: string | null }>(
      'SELECT ledger.defer_claim($1, $2, $3) AS r',
      [kind, item, claim],
    );
    return rows[0]?.r ?? null;
  }

  markEvent(
    event: string,
    outcome: 'PROCESSED' | 'INVALID',
    claim: Claim,
    fields: {
      invalidReason?: string;
      reference?: string | null;
      amountMinor?: number | null;
      currency?: string | null;
      status?: string | null;
      at?: Date | null;
    } = {},
  ) {
    return this.one('ledger.mark_event($1, $2, $3, $4, $5, $6, $7, $8, $9)', [
      event,
      outcome,
      fields.invalidReason ?? null,
      fields.reference ?? null,
      fields.amountMinor ?? null,
      fields.currency ?? null,
      fields.status ?? null,
      fields.at ?? null,
      claim,
    ]);
  }

  async findPayment(account: string, reference: string): Promise<FoundPayment | null> {
    const { rows } = await this.db.query<FoundPayment>(
      'SELECT payment_id, state, order_code, provider_ref, expires_at FROM ledger.find_payment($1, $2)',
      [account, reference],
    );
    return rows[0] ?? null;
  }

  expirePrepaidRounds(batch: number) {
    return this.db
      .query<{ round_id: string; tenant_id: string; result: string }>(
        'SELECT * FROM ledger.expire_prepaid_rounds($1)',
        [batch],
      )
      .then((r) => r.rows);
  }

  claimReconciliation(batch: number, lease: number) {
    return this.db
      .query<ClaimedReconciliation>(
        `SELECT account_id, tenant_id, provider, account_mode, credential, key_version,
           credential_version, day::text AS day, claim_token, lease_ms
         FROM ledger.claim_reconciliation($1, $2)`,
        [batch, lease],
      )
      .then((r) => r.rows);
  }

  async markReconciled(account: string, claim: string, day: string): Promise<string | null> {
    const { rows } = await this.db.query<{ r: string | null }>(
      'SELECT ledger.mark_reconciled($1, $2, $3) AS r',
      [account, claim, day],
    );
    return rows[0]?.r ?? null;
  }

  reconcileWindow(account: string, from: Date, to: Date) {
    return this.db
      .query<WindowRow>('SELECT * FROM ledger.reconcile_window($1, $2, $3)', [account, from, to])
      .then((r) => r.rows);
  }

  async recordFinding(f: FindingInput): Promise<boolean> {
    const { rows } = await this.db.query<{ r: boolean | null }>(
      'SELECT ledger.record_finding($1, $2, $3, $4, $5, $6, NULL, $7) AS r',
      [
        f.accountId,
        f.kind,
        f.dedupe.slice(0, 200),
        f.paymentId ?? null,
        f.refundId ?? null,
        f.reference ?? null,
        f.details ?? {},
      ],
    );
    return rows[0]?.r === true;
  }
}
