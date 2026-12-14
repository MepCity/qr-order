import type {
  CallKind,
  CallState,
  Currency,
  FeedKind,
  LocalizedText,
  PaymentMethod,
  RoundEndReasonCode,
  RoundState,
  SettlementMethod,
  TicketItemStatus,
  TicketState,
  VisitMode,
} from '@qr/domain';

export interface TicketSelectionDto {
  readonly groupName: string;
  readonly choiceName: string;
  readonly elsewhere: boolean;
}

export interface TicketItemDto {
  readonly itemNo: number;
  readonly status: TicketItemStatus;
  readonly quantity: number;
  readonly linePosition: number;
  readonly selectionPosition: number | null;
  readonly name: string;
  readonly lineName: string;
  readonly note: string;
  readonly voidReason: string | null;
  readonly selections: readonly TicketSelectionDto[];
}

export interface TicketDto {
  readonly id: string;
  readonly version: number;
  readonly state: TicketState;
  readonly roundId: string;
  readonly stationId: string;
  readonly visitId: string;
  readonly pointId: string;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly firstStartedAt: string | null;
  readonly readyAt: string | null;
  readonly servedAt: string | null;
  readonly cancelledAt: string | null;
  readonly cancelledBy: string | null;
  readonly cancelReason: string | null;
}

export interface TicketCardDto extends TicketDto {
  readonly round: {
    readonly id: string;
    readonly number: number | null;
    readonly state: RoundState;
    readonly pointLabel: string;
    readonly note: string;
    readonly createdAt: string;
  };
  readonly items: readonly TicketItemDto[];
}

export interface StationBoardDto {
  readonly seq: number;
  readonly tickets: readonly TicketCardDto[];
}

export interface ServiceCallDto {
  readonly id: string;
  readonly version: number;
  readonly kind: CallKind;
  readonly state: CallState;
  readonly visitId: string;
  readonly pointId: string;
  readonly createdAt: string;
  readonly acknowledgedAt: string | null;
  readonly acknowledgedBy: string | null;
  readonly doneAt: string | null;
  readonly doneBy: string | null;
  readonly withdrawnAt: string | null;
}

export interface BoardCallDto extends ServiceCallDto {
  readonly pointLabel: LocalizedText;
}

export interface PassBoardDto {
  readonly seq: number;
  readonly tickets: readonly TicketCardDto[];
  readonly calls: readonly BoardCallDto[];
}

export interface LineSelectionDto {
  readonly position: number;
  readonly groupName: string;
  readonly choiceName: string;
  readonly priceDeltaMinor: number;
  readonly productId: string | null;
}

export interface LineVoidDto {
  readonly amountMinor: number;
  readonly reason: string;
  readonly voidedBy: string | null;
  readonly voidedAt: string;
}

export interface RoundLineDto {
  readonly position: number;
  readonly productId: string;
  readonly name: string;
  readonly quantity: number;
  readonly unitMinor: number;
  readonly totalMinor: number;
  readonly note: string;
  readonly selections: readonly LineSelectionDto[];
  readonly void: LineVoidDto | null;
}

export interface RoundDto {
  readonly id: string;
  readonly version: number;
  readonly state: RoundState;
  readonly number: number | null;
  readonly businessDay: string;
  readonly branchId: string;
  readonly visitId: string;
  readonly guestId: string;
  readonly pointId: string;
  readonly pointLabel: string;
  readonly paymentMethod: PaymentMethod;
  readonly currency: Currency;
  readonly totalMinor: number;
  readonly note: string;
  readonly createdAt: string;
  readonly acceptedAt: string | null;
  readonly acceptedBy: string | null;
  readonly approvalRef: string | null;
  readonly completedAt: string | null;
  readonly endedAt: string | null;
  readonly endedBy: string | null;
  readonly endReason: string | null;
  readonly endReasonCode?: RoundEndReasonCode | null;
}

export interface InboxRoundDto extends RoundDto {
  readonly lines: readonly RoundLineDto[];
}

export interface InboxDto {
  readonly seq: number;
  readonly rounds: readonly InboxRoundDto[];
  readonly calls: readonly BoardCallDto[];
}

export interface RoundSettlementDto {
  readonly id?: string;
  readonly method: SettlementMethod;
  readonly amountMinor: number;
  readonly reference: string | null;
  readonly source: string;
  readonly paymentId?: string | null;
  readonly afterClose: boolean;
  readonly recordedBy: string | null;
  readonly recordedAt: string;
  readonly voidedAfter: boolean;
  readonly sameActorVoided: boolean;
}

export interface RoundDetailDto extends RoundDto {
  readonly dueMinor: number;
  /** What a settlement can record now (the server's round_payable). */
  readonly payableMinor: number;
  /** Held by online payments under way (ledger.round_held). */
  readonly heldMinor: number;
  /** What the round owes back to guests: max(-due, 0), as the day-end report counts it. */
  readonly refundDebtMinor: number;
  readonly roomChargeMinor: number;
  readonly lines: readonly RoundLineDto[];
  readonly tickets: readonly TicketDto[];
  readonly settlement: RoundSettlementDto | null;
  readonly settlements: readonly RoundSettlementDto[];
}

export interface VisitDto {
  readonly id: string;
  readonly version: number;
  readonly pointId: string;
  readonly branchId: string;
  readonly mode: VisitMode;
  readonly idleMinutes: number | null;
  readonly openedAt: string;
  readonly openedBy: string | null;
  readonly lastActivityAt: string;
  readonly closedAt: string | null;
  readonly closedBy: string | null;
  readonly closeReason: string | null;
}

export interface OpenVisitRowDto extends VisitDto {
  readonly pointLabel: LocalizedText;
  readonly currency?: Currency;
  readonly rounds: number;
  readonly awaitingRounds: number;
  readonly liveTickets: number;
  readonly openCalls: number;
  readonly spendMinor: number;
  readonly dueMinor: number;
  readonly roomChargeMinor: number;
}

export interface OpenVisitsDto {
  readonly seq: number;
  readonly visits: readonly OpenVisitRowDto[];
}

export interface VisitDetailDto {
  readonly seq: number;
  readonly visit: VisitDto;
  readonly currency?: Currency;
  readonly spendMinor: number;
  readonly dueMinor: number;
  readonly payableMinor: number;
  /** The rounds' refund debts summed by the server. */
  readonly refundDebtMinor: number;
  readonly roomChargeMinor: number;
  readonly rounds: readonly RoundDetailDto[];
  readonly guests: readonly {
    readonly guestId: string;
    readonly rounds: number;
    readonly spendMinor: number;
  }[];
  readonly calls: readonly ServiceCallDto[];
}

export interface FeedEventDto {
  readonly seq: number;
  readonly kind: FeedKind;
  readonly entityId: string;
  readonly visitId: string | null;
  readonly stationId: string | null;
  readonly at: string;
}

export type { StationDto, StationListDto, StationRouteDto, StockOutDto } from './ops-station-types';
