const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True for a canonical textual UUID, the only shape a point, area or branch id takes. */
export function isUuid(value: string): boolean {
  return UUID.test(value);
}
