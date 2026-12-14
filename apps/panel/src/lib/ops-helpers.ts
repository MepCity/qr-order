import {
  OPERATION_LIMITS,
  canMoveTicket,
  type LIVE_TICKET_STATES,
  type TicketState,
} from '@qr/domain';
import type { TicketCardDto } from './ops-types';

export type BoardColumns = Readonly<Record<(typeof LIVE_TICKET_STATES)[number], TicketCardDto[]>>;

/** Groups live tickets into NEW / IN_PROGRESS / READY columns, oldest first within each column. */
export function groupBoardTickets(tickets: readonly TicketCardDto[]): BoardColumns {
  const cols: Record<(typeof LIVE_TICKET_STATES)[number], TicketCardDto[]> = {
    NEW: [],
    IN_PROGRESS: [],
    READY: [],
  };
  const sorted = [...tickets].sort((a, b) => {
    const diff = Date.parse(a.createdAt) - Date.parse(b.createdAt);
    return diff !== 0 ? diff : a.id.localeCompare(b.id);
  });
  for (const ticket of sorted) {
    if (ticket.state === 'NEW' || ticket.state === 'IN_PROGRESS' || ticket.state === 'READY') {
      cols[ticket.state].push(ticket);
    }
  }
  return cols;
}

export interface PointTicketGroup {
  readonly pointId: string;
  readonly pointLabel: TicketCardDto['round']['pointLabel'];
  readonly tickets: readonly TicketCardDto[];
}

/** Groups READY tickets by service point in order of the oldest ready ticket per point. */
export function groupReadyByPoint(tickets: readonly TicketCardDto[]): PointTicketGroup[] {
  const ready = tickets
    .filter((t) => t.state === 'READY')
    .sort((a, b) => {
      const aTime = Date.parse(a.readyAt ?? a.createdAt);
      const bTime = Date.parse(b.readyAt ?? b.createdAt);
      return aTime !== bTime ? aTime - bTime : a.id.localeCompare(b.id);
    });
  const byPoint = new Map<
    string,
    { pointLabel: TicketCardDto['round']['pointLabel']; list: TicketCardDto[] }
  >();
  for (const ticket of ready) {
    const existing = byPoint.get(ticket.pointId);
    if (existing) existing.list.push(ticket);
    else byPoint.set(ticket.pointId, { pointLabel: ticket.round.pointLabel, list: [ticket] });
  }
  return [...byPoint.entries()].map(([pointId, entry]) => ({
    pointId,
    pointLabel: entry.pointLabel,
    tickets: entry.list,
  }));
}

/** Formats elapsed time since `createdAtIso` as MM:SS under 1 h, or HH:MM:SS at 1 h+. */
export function formatAge(createdAtIso: string, nowMs: number): string {
  const start = Date.parse(createdAtIso);
  if (!Number.isFinite(start)) return '00:00';
  const totalSec = Math.max(0, Math.floor((nowMs - start) / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) return `${pad(hours)}:${pad(mins)}:${pad(secs)}`;
  return `${pad(mins)}:${pad(secs)}`;
}

/** Formats an epoch timestamp as local HH:MM for the offline status banner. */
export function formatClockTime(epochMs: number): string {
  const d = new Date(epochMs);
  if (!Number.isFinite(d.getTime())) return '--:--';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export type ReasonValidationError = 'required' | 'tooLong' | null;

/** Validates a required or optional operations reason against OPERATION_LIMITS.reasonMaxLength. */
export function validateReason(raw: string, required: boolean): ReasonValidationError {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return required ? 'required' : null;
  if ([...trimmed].length > OPERATION_LIMITS.reasonMaxLength) return 'tooLong';
  return null;
}

/** Validates an optional external reference against OPERATION_LIMITS.referenceMaxLength. */
export function validateReference(raw: string): 'tooLong' | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  return [...trimmed].length > OPERATION_LIMITS.referenceMaxLength ? 'tooLong' : null;
}

/** Next forward state of a live ticket, if allowed by @qr/domain. */
export function nextTicketState(state: TicketState): TicketState | null {
  if (state === 'NEW' && canMoveTicket('NEW', 'IN_PROGRESS')) return 'IN_PROGRESS';
  if (state === 'IN_PROGRESS' && canMoveTicket('IN_PROGRESS', 'READY')) return 'READY';
  if (state === 'READY' && canMoveTicket('READY', 'SERVED')) return 'SERVED';
  return null;
}

/** Whether the current actor may revert `ticket` one step back (docs/operasyon.md). */
export function canRevertTicket(
  ticket: Pick<TicketCardDto, 'state'>,
  canManage: boolean,
  canVoid: boolean,
): boolean {
  if (ticket.state === 'READY' && canMoveTicket('READY', 'IN_PROGRESS')) return canManage;
  if (ticket.state === 'IN_PROGRESS' && canMoveTicket('IN_PROGRESS', 'NEW')) return canVoid;
  return false;
}

/**
 * Whether the current actor may void an item or cancel `ticket`.
 * STAFF (`orders.manage` only) may void/cancel only a ticket that has never started
 * (`state === 'NEW' && firstStartedAt === null`); started work requires `orders.void`.
 */
export function canVoidTicket(
  ticket: Pick<TicketCardDto, 'state' | 'firstStartedAt'>,
  canManage: boolean,
  canVoid: boolean,
): boolean {
  if (!canMoveTicket(ticket.state, 'CANCELLED')) return false;
  if (canVoid) return true;
  return canManage && ticket.state === 'NEW' && ticket.firstStartedAt === null;
}

/** Returns IDs of tickets newly seen after the initial snapshot. */
export function detectNewTicketIds(
  previousIds: ReadonlySet<string>,
  current: readonly Pick<TicketCardDto, 'id'>[],
): string[] {
  const added: string[] = [];
  for (const ticket of current) {
    if (!previousIds.has(ticket.id)) added.push(ticket.id);
  }
  return added;
}

/**
 * The station a board shows after its branch's stations were (re)loaded. Device storage is only
 * the first default: once this screen chose (a station, or all of them), that in-memory choice
 * stays while the station exists, so two windows on one device (bar and kitchen) never take each
 * other's station when a STATION or STOCK change reloads the list.
 */
export function resolveStationSelection(input: {
  readonly initialized: boolean;
  readonly current: string | null;
  readonly saved: { readonly branchId: string | null; readonly stationId: string | null };
  readonly branchId: string;
  readonly liveStationIds: readonly string[];
}): string | null {
  const live = (id: string | null) => id !== null && input.liveStationIds.includes(id);
  if (input.initialized) return live(input.current) ? input.current : null;
  return input.saved.branchId === input.branchId && live(input.saved.stationId)
    ? input.saved.stationId
    : null;
}
