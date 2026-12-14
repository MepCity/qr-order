import { describe, expect, it } from 'vitest';
import {
  AWAITING_ROUND_STATES,
  CALL_STATES,
  CALL_TRANSITIONS,
  INITIAL_ROUND_STATES,
  LIVE_TICKET_STATES,
  PAYMENT_METHODS,
  ROUND_STATES,
  ROUND_TRANSITIONS,
  TICKET_STATES,
  TICKET_TRANSITIONS,
  canMoveCall,
  canMoveRound,
  canMoveTicket,
  guestRoundStatus,
  initialRoundState,
  isCallKind,
  isRoundState,
  isSettlementMethod,
  type TicketState,
} from '../src/index.js';

describe('round transitions', () => {
  it('cover every state, and only name known states', () => {
    expect(Object.keys(ROUND_TRANSITIONS).sort()).toEqual([...ROUND_STATES].sort());
    for (const targets of Object.values(ROUND_TRANSITIONS))
      for (const target of targets) expect(ROUND_STATES).toContain(target);
  });

  it('start every round in a waiting state that can be accepted, rejected or withdrawn', () => {
    expect([...INITIAL_ROUND_STATES].sort()).toEqual([...AWAITING_ROUND_STATES].sort());
    for (const method of PAYMENT_METHODS) {
      const state = initialRoundState(method);
      for (const to of ['ACCEPTED', 'REJECTED', 'WITHDRAWN'] as const)
        expect(canMoveRound(state, to)).toBe(true);
      expect(canMoveRound(state, 'COMPLETED')).toBe(false);
    }
  });

  it('end only through ACCEPTED, and never leave an end state', () => {
    expect(ROUND_TRANSITIONS.ACCEPTED).toEqual(['COMPLETED', 'CANCELLED']);
    for (const end of ['COMPLETED', 'REJECTED', 'CANCELLED', 'WITHDRAWN'] as const)
      expect(ROUND_TRANSITIONS[end]).toEqual([]);
    for (const from of ROUND_STATES) expect(canMoveRound(from, from)).toBe(false);
  });
});

describe('ticket transitions', () => {
  it('go forward one step, back one step only from READY and IN_PROGRESS', () => {
    expect(Object.keys(TICKET_TRANSITIONS).sort()).toEqual([...TICKET_STATES].sort());
    expect(canMoveTicket('NEW', 'IN_PROGRESS')).toBe(true);
    expect(canMoveTicket('IN_PROGRESS', 'READY')).toBe(true);
    expect(canMoveTicket('READY', 'SERVED')).toBe(true);
    expect(canMoveTicket('READY', 'IN_PROGRESS')).toBe(true);
    expect(canMoveTicket('IN_PROGRESS', 'NEW')).toBe(true);
    expect(canMoveTicket('SERVED', 'READY')).toBe(false);
    expect(canMoveTicket('NEW', 'READY')).toBe(false);
    expect(canMoveTicket('READY', 'NEW')).toBe(false);
  });

  it('cancel from every live state and from nothing else', () => {
    for (const from of TICKET_STATES)
      expect({ from, ok: canMoveTicket(from, 'CANCELLED') }).toEqual({
        from,
        ok: (LIVE_TICKET_STATES as readonly string[]).includes(from),
      });
  });
});

describe('call transitions', () => {
  it('let the guest withdraw only an open call, and close from open or acknowledged', () => {
    expect(Object.keys(CALL_TRANSITIONS).sort()).toEqual([...CALL_STATES].sort());
    expect(canMoveCall('OPEN', 'WITHDRAWN')).toBe(true);
    expect(canMoveCall('ACKNOWLEDGED', 'WITHDRAWN')).toBe(false);
    expect(canMoveCall('OPEN', 'DONE')).toBe(true);
    expect(canMoveCall('ACKNOWLEDGED', 'DONE')).toBe(true);
    expect(canMoveCall('DONE', 'OPEN')).toBe(false);
  });
});

describe('guestRoundStatus', () => {
  it('shows PENDING while waiting and the end of an ended round', () => {
    for (const state of AWAITING_ROUND_STATES) expect(guestRoundStatus(state, [])).toBe('PENDING');
    expect(guestRoundStatus('REJECTED', [])).toBe('REJECTED');
    expect(guestRoundStatus('CANCELLED', ['CANCELLED'])).toBe('CANCELLED');
    expect(guestRoundStatus('WITHDRAWN', [])).toBe('WITHDRAWN');
  });

  it('follows the slowest ticket that was not cancelled', () => {
    const cases: [TicketState[], string][] = [
      [['NEW', 'READY'], 'RECEIVED'],
      [['IN_PROGRESS', 'SERVED'], 'PREPARING'],
      [['READY', 'SERVED'], 'READY'],
      [['READY', 'CANCELLED'], 'READY'],
      [['SERVED', 'CANCELLED'], 'SERVED'],
    ];
    for (const [tickets, status] of cases)
      expect({ tickets, status: guestRoundStatus('ACCEPTED', tickets) }).toEqual({
        tickets,
        status,
      });
    expect(guestRoundStatus('COMPLETED', ['SERVED'])).toBe('SERVED');
    expect(guestRoundStatus('ACCEPTED', [])).toBe('RECEIVED');
  });
});

describe('guards', () => {
  it('recognise names exactly', () => {
    expect(isRoundState('ACCEPTED')).toBe(true);
    expect(isRoundState('accepted')).toBe(false);
    expect(isCallKind('BILL')).toBe(true);
    expect(isCallKind('CHECK')).toBe(false);
    expect(isSettlementMethod('CASH')).toBe(true);
    expect(isSettlementMethod('ONLINE')).toBe(false);
  });
});
