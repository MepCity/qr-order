export interface StationDto {
  readonly id: string;
  readonly version: number;
  readonly branchId: string;
  readonly name: string;
  readonly position: number;
  readonly createdAt: string;
  readonly archivedAt: string | null;
}

export interface StationRouteDto {
  readonly id: string;
  readonly areaId: string | null;
  readonly routingKey: string | null;
  readonly stationId: string;
}

export interface StockOutDto {
  readonly productId: string;
  readonly until: string | null;
  readonly createdBy: string | null;
  readonly createdAt: string;
}

export interface StationListDto {
  readonly seq: number;
  readonly stations: readonly StationDto[];
  readonly routes: readonly StationRouteDto[];
  readonly stockOuts: readonly StockOutDto[];
}
