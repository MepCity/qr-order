/**
 * Operations (stage E, docs/operasyon.md): the state machines of rounds, tickets, ticket items and
 * service calls, what a guest is shown, and the limits of the operations functions. The database
 * enforces the same tables (0009_operations.sql); schema tests compare the two for every pair.
 */
import { ROUND_STATES, type RoundState } from './payment.js';

/** Where a round may go from each state. Terminal states have no exit. */
export const ROUND_TRANSITIONS: Readonly<Record<RoundState, readonly RoundState[]>> = Object.freeze(
  {
    AWAITING_STAFF: ['ACCEPTED', 'REJECTED', 'WITHDRAWN'],
    AWAITING_ROOM_APPROVAL: ['ACCEPTED', 'REJECTED', 'WITHDRAWN'],
    AWAITING_PAYMENT: ['ACCEPTED', 'REJECTED', 'WITHDRAWN'],
    ACCEPTED: ['COMPLETED', 'CANCELLED'],
    COMPLETED: [],
    REJECTED: [],
    CANCELLED: [],
    WITHDRAWN: [],
  },
);

/** Rounds that wait for a decision (staff, room approval or payment). */
export const AWAITING_ROUND_STATES = Object.freeze([
  'AWAITING_PAYMENT',
  'AWAITING_ROOM_APPROVAL',
  'AWAITING_STAFF',
] as const satisfies readonly RoundState[]);

export const TICKET_STATES = Object.freeze([
  'NEW',
  'IN_PROGRESS',
  'READY',
  'SERVED',
  'CANCELLED',
] as const);
export type TicketState = (typeof TICKET_STATES)[number];

/** Forward one step at a time; back one step only from READY and IN_PROGRESS (a wrong tap). */
export const TICKET_TRANSITIONS: Readonly<Record<TicketState, readonly TicketState[]>> =
  Object.freeze({
    NEW: ['IN_PROGRESS', 'CANCELLED'],
    IN_PROGRESS: ['READY', 'NEW', 'CANCELLED'],
    READY: ['SERVED', 'IN_PROGRESS', 'CANCELLED'],
    SERVED: [],
    CANCELLED: [],
  });

/** Tickets a station still works on. */
export const LIVE_TICKET_STATES = Object.freeze([
  'NEW',
  'IN_PROGRESS',
  'READY',
] as const satisfies readonly TicketState[]);

export const TICKET_ITEM_STATUSES = Object.freeze(['ACTIVE', 'VOIDED'] as const);
export type TicketItemStatus = (typeof TICKET_ITEM_STATUSES)[number];

export const CALL_KINDS = Object.freeze(['WAITER', 'BILL'] as const);
export type CallKind = (typeof CALL_KINDS)[number];

export const CALL_STATES = Object.freeze(['OPEN', 'ACKNOWLEDGED', 'DONE', 'WITHDRAWN'] as const);
export type CallState = (typeof CALL_STATES)[number];

/** OPEN → DONE directly: staff may skip the acknowledgement, and a closing visit closes calls. */
export const CALL_TRANSITIONS: Readonly<Record<CallState, readonly CallState[]>> = Object.freeze({
  OPEN: ['ACKNOWLEDGED', 'DONE', 'WITHDRAWN'],
  ACKNOWLEDGED: ['DONE'],
  DONE: [],
  WITHDRAWN: [],
});

/**
 * How a manual "collected at the till" record says the round was paid: cash, the venue's own
 * card terminal, or anything else. Never an online capture; stage G records those under its own
 * source.
 */
export const SETTLEMENT_METHODS = Object.freeze(['CASH', 'CARD_TERMINAL', 'OTHER'] as const);
export type SettlementMethod = (typeof SETTLEMENT_METHODS)[number];

/**
 * Why a round waiting for payment was rejected by nobody (rounds.end_reason_code): its online
 * payment expired, failed or was given up (docs/tahsilat.md "Çakışmalar").
 */
export const ROUND_END_REASON_CODES = Object.freeze([
  'PAYMENT_TIMEOUT',
  'PAYMENT_FAILED',
  'PAYMENT_CANCELLED',
] as const);
export type RoundEndReasonCode = (typeof ROUND_END_REASON_CODES)[number];

/** What a row of the branch change feed is about. */
export const FEED_KINDS = Object.freeze([
  'ROUND',
  'TICKET',
  'CALL',
  'VISIT',
  'STATION',
  'STOCK',
  // An online payment or a refund changed state (stage G, 0011_payments.sql).
  'PAYMENT',
] as const);
export type FeedKind = (typeof FEED_KINDS)[number];

/** What a guest is shown for one of its rounds. */
export const GUEST_ROUND_STATUSES = Object.freeze([
  'PENDING',
  'RECEIVED',
  'PREPARING',
  'READY',
  'SERVED',
  'REJECTED',
  'CANCELLED',
  'WITHDRAWN',
] as const);
export type GuestRoundStatus = (typeof GUEST_ROUND_STATUSES)[number];

const PROGRESS: Readonly<Record<Exclude<TicketState, 'CANCELLED'>, GuestRoundStatus>> = {
  NEW: 'RECEIVED',
  IN_PROGRESS: 'PREPARING',
  READY: 'READY',
  SERVED: 'SERVED',
};
const PROGRESS_ORDER = ['NEW', 'IN_PROGRESS', 'READY', 'SERVED'] as const;

/**
 * The status a guest sees: PENDING while the round waits for a decision, its end when it was
 * rejected, cancelled or withdrawn, and otherwise the stage of its slowest ticket that was not
 * cancelled (a round is only as ready as its last plate). Mirrored by guest_round_status in
 * 0009_operations.sql.
 */
export function guestRoundStatus(
  roundState: RoundState,
  ticketStates: readonly TicketState[],
): GuestRoundStatus {
  switch (roundState) {
    case 'AWAITING_PAYMENT':
    case 'AWAITING_ROOM_APPROVAL':
    case 'AWAITING_STAFF':
      return 'PENDING';
    case 'REJECTED':
    case 'CANCELLED':
    case 'WITHDRAWN':
      return roundState;
    case 'ACCEPTED':
    case 'COMPLETED': {
      const slowest = PROGRESS_ORDER.find((state) => ticketStates.includes(state));
      if (slowest) return PROGRESS[slowest];
      return roundState === 'COMPLETED' ? 'SERVED' : 'RECEIVED';
    }
  }
}

/** Whether a round in `from` may move to `to`. */
export function canMoveRound(from: RoundState, to: RoundState): boolean {
  return ROUND_TRANSITIONS[from].includes(to);
}

/** Whether a ticket in `from` may move to `to`. */
export function canMoveTicket(from: TicketState, to: TicketState): boolean {
  return TICKET_TRANSITIONS[from].includes(to);
}

/** Whether a call in `from` may move to `to`. */
export function canMoveCall(from: CallState, to: CallState): boolean {
  return CALL_TRANSITIONS[from].includes(to);
}

export const OPERATION_LIMITS = Object.freeze({
  /** Reasons of rejections, cancellations, voids and unpaid closes (trimmed). */
  reasonMaxLength: 200,
  /** Outside references: room approvals, settlements. */
  referenceMaxLength: 64,
  /** Business days (round numbers) turn at this hour, branch local time. */
  businessDayStartHour: 5,
  /** How long the change feed is kept; an older position gets `reset`. */
  feedRetentionHours: 48,
  /** Feed rows per read, at most and by default. */
  feedPageMax: 500,
  feedPageDefault: 200,
  /** Live stations per branch. */
  maxStationsPerBranch: 20,
  /** Station names, in characters. */
  stationNameMaxLength: 60,
  /** Service calls one visit may create per window (service_calls_rate). */
  callsPerWindow: 10,
  callWindowMinutes: 10,
} as const);

export function isRoundState(value: unknown): value is RoundState {
  return typeof value === 'string' && (ROUND_STATES as readonly string[]).includes(value);
}

export function isCallKind(value: unknown): value is CallKind {
  return typeof value === 'string' && (CALL_KINDS as readonly string[]).includes(value);
}

export function isSettlementMethod(value: unknown): value is SettlementMethod {
  return typeof value === 'string' && (SETTLEMENT_METHODS as readonly string[]).includes(value);
}
