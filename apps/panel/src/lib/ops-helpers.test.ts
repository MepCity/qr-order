import { OPERATION_LIMITS } from '@qr/domain';
import { describe, expect, it } from 'vitest';
import {
  resolveStationSelection,
  canRevertTicket,
  canVoidTicket,
  detectNewTicketIds,
  formatAge,
  formatClockTime,
  groupBoardTickets,
  groupReadyByPoint,
  nextTicketState,
  validateReason,
  validateReference,
} from './ops-helpers';
import { readOpsSelection, writeOpsSelection } from './ops-storage';
import type { TicketCardDto } from './ops-types';

function makeTicket(overrides: Partial<TicketCardDto> = {}): TicketCardDto {
  return {
    id: 't1',
    version: 1,
    state: 'NEW',
    roundId: 'r1',
    stationId: 's1',
    visitId: 'v1',
    pointId: 'p1',
    createdAt: '2026-12-14T10:00:00.000Z',
    startedAt: null,
    firstStartedAt: null,
    readyAt: null,
    servedAt: null,
    cancelledAt: null,
    cancelledBy: null,
    cancelReason: null,
    round: {
      id: 'r1',
      number: 1,
      state: 'ACCEPTED',
      pointLabel: 'Masa 1',
      note: '',
      createdAt: '2026-12-14T10:00:00.000Z',
    },
    items: [],
    ...overrides,
  };
}

describe('operations board grouping and sorting', () => {
  it('groups live tickets into NEW / IN_PROGRESS / READY oldest first', () => {
    const tNewLate = makeTicket({ id: 'b', state: 'NEW', createdAt: '2026-12-14T10:05:00.000Z' });
    const tNewEarly = makeTicket({ id: 'a', state: 'NEW', createdAt: '2026-12-14T10:01:00.000Z' });
    const tProg = makeTicket({ id: 'c', state: 'IN_PROGRESS' });
    const tReady = makeTicket({ id: 'd', state: 'READY' });
    const tServed = makeTicket({ id: 'e', state: 'SERVED' });
    const cols = groupBoardTickets([tNewLate, tProg, tNewEarly, tReady, tServed]);
    expect(cols.NEW.map((t) => t.id)).toEqual(['a', 'b']);
    expect(cols.IN_PROGRESS.map((t) => t.id)).toEqual(['c']);
    expect(cols.READY.map((t) => t.id)).toEqual(['d']);
  });

  it('groups READY tickets by point in order of oldest readyAt', () => {
    const p2 = makeTicket({
      id: 't2',
      state: 'READY',
      pointId: 'p2',
      readyAt: '2026-12-14T10:01:00.000Z',
    });
    const p1a = makeTicket({
      id: 't1',
      state: 'READY',
      pointId: 'p1',
      readyAt: '2026-12-14T10:02:00.000Z',
    });
    const p1b = makeTicket({
      id: 't3',
      state: 'READY',
      pointId: 'p1',
      readyAt: '2026-12-14T10:03:00.000Z',
    });
    const groups = groupReadyByPoint([p1b, p2, p1a]);
    expect(groups.map((g) => [g.pointId, g.tickets.map((t) => t.id)])).toEqual([
      ['p2', ['t2']],
      ['p1', ['t1', 't3']],
    ]);
  });

  it('detects newly arrived ticket IDs after initial load', () => {
    expect(
      detectNewTicketIds(new Set(['a']), [makeTicket({ id: 'a' }), makeTicket({ id: 'b' })]),
    ).toEqual(['b']);
  });
});

describe('age formatting and validation', () => {
  it('formats elapsed durations and HH:MM clock times safely', () => {
    const base = Date.parse('2026-12-14T10:00:00.000Z');
    expect(formatAge('2026-12-14T10:00:00.000Z', base + 42_000)).toBe('00:42');
    expect(formatAge('2026-12-14T10:00:00.000Z', base + 312_000)).toBe('05:12');
    expect(formatAge('2026-12-14T10:00:00.000Z', base + 3_725_000)).toBe('01:02:05');
    expect(formatAge('bad', base)).toBe('00:00');
    expect(formatClockTime(Date.UTC(2026, 11, 14, 9, 5))).toMatch(/^\d{2}:\d{2}$/);
  });

  it('validates reasons and references against @qr/domain OPERATION_LIMITS', () => {
    expect(validateReason('   ', true)).toBe('required');
    expect(validateReason('   ', false)).toBeNull();
    expect(validateReason('x'.repeat(OPERATION_LIMITS.reasonMaxLength), true)).toBeNull();
    expect(validateReason('x'.repeat(OPERATION_LIMITS.reasonMaxLength + 1), true)).toBe('tooLong');
    expect(validateReference('')).toBeNull();
    expect(validateReference('x'.repeat(OPERATION_LIMITS.referenceMaxLength))).toBeNull();
    expect(validateReference('x'.repeat(OPERATION_LIMITS.referenceMaxLength + 1))).toBe('tooLong');
  });
});

describe('ticket transitions and permissions', () => {
  it('gates revert and void strictly by state, firstStartedAt, and orders.void', () => {
    expect(nextTicketState('NEW')).toBe('IN_PROGRESS');
    expect(nextTicketState('IN_PROGRESS')).toBe('READY');
    expect(nextTicketState('READY')).toBe('SERVED');
    expect(nextTicketState('SERVED')).toBeNull();

    expect(canRevertTicket({ state: 'READY' }, true, false)).toBe(true);
    expect(canRevertTicket({ state: 'IN_PROGRESS' }, true, false)).toBe(false);
    expect(canRevertTicket({ state: 'IN_PROGRESS' }, true, true)).toBe(true);
    expect(canRevertTicket({ state: 'NEW' }, true, true)).toBe(false);

    // STAFF may void/cancel only a never-started NEW ticket.
    expect(canVoidTicket({ state: 'NEW', firstStartedAt: null }, true, false)).toBe(true);
    expect(
      canVoidTicket({ state: 'NEW', firstStartedAt: '2026-12-14T10:00:00Z' }, true, false),
    ).toBe(false);
    expect(
      canVoidTicket({ state: 'IN_PROGRESS', firstStartedAt: '2026-12-14T10:00:00Z' }, true, false),
    ).toBe(false);
    // MANAGER (orders.void) may void any live ticket.
    expect(
      canVoidTicket({ state: 'IN_PROGRESS', firstStartedAt: '2026-12-14T10:00:00Z' }, true, true),
    ).toBe(true);
  });
});

describe('device branch/station selection storage', () => {
  it('stores only valid UUIDs and ignores malformed data', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
    } as unknown as Storage;
    const b = '11111111-1111-4111-8111-111111111111';
    const s = '22222222-2222-4222-8222-222222222222';
    writeOpsSelection({ branchId: b, stationId: s }, storage);
    expect(readOpsSelection(storage)).toEqual({ branchId: b, stationId: s });
    writeOpsSelection({ branchId: 'not-a-uuid', stationId: null }, storage);
    expect(readOpsSelection(storage)).toEqual({ branchId: null, stationId: null });
  });
});

describe('station selection across reloads (two windows on one device)', () => {
  const branchId = 'b1';
  const liveStationIds = ['bar', 'kitchen'];

  it('takes the device default once, then keeps its own choice whatever storage says', () => {
    // First load: storage (written by whichever window chose last) is the default.
    expect(
      resolveStationSelection({
        initialized: false,
        current: null,
        saved: { branchId, stationId: 'kitchen' },
        branchId,
        liveStationIds,
      }),
    ).toBe('kitchen');
    // This window picked the bar; the other window then wrote the kitchen to storage. A STATION
    // or STOCK reload keeps the bar.
    expect(
      resolveStationSelection({
        initialized: true,
        current: 'bar',
        saved: { branchId, stationId: 'kitchen' },
        branchId,
        liveStationIds,
      }),
    ).toBe('bar');
    // "All stations" is a choice too, not an absence.
    expect(
      resolveStationSelection({
        initialized: true,
        current: null,
        saved: { branchId, stationId: 'kitchen' },
        branchId,
        liveStationIds,
      }),
    ).toBeNull();
  });

  it("drops a choice whose station is gone, and ignores another branch's default", () => {
    expect(
      resolveStationSelection({
        initialized: true,
        current: 'bar',
        saved: { branchId, stationId: 'kitchen' },
        branchId,
        liveStationIds: ['kitchen'],
      }),
    ).toBeNull();
    expect(
      resolveStationSelection({
        initialized: false,
        current: null,
        saved: { branchId: 'b2', stationId: 'bar' },
        branchId,
        liveStationIds,
      }),
    ).toBeNull();
  });
});
