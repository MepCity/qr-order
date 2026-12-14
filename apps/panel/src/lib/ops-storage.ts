const STORAGE_KEY = 'qr:panel:ops-device:v1';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface OpsDeviceSelection {
  readonly branchId: string | null;
  readonly stationId: string | null;
}

/** Reads the per-device branch/station selection from localStorage (UUIDs only, no sensitive data). */
export function readOpsSelection(storage?: Storage): OpsDeviceSelection {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  if (!store) return { branchId: null, stationId: null };
  try {
    const raw = store.getItem(STORAGE_KEY);
    if (!raw) return { branchId: null, stationId: null };
    const parsed = JSON.parse(raw) as { branchId?: unknown; stationId?: unknown };
    const branchId =
      typeof parsed.branchId === 'string' && UUID_RE.test(parsed.branchId) ? parsed.branchId : null;
    const stationId =
      typeof parsed.stationId === 'string' && UUID_RE.test(parsed.stationId)
        ? parsed.stationId
        : null;
    return { branchId, stationId };
  } catch {
    return { branchId: null, stationId: null };
  }
}

/** Persists the per-device branch/station UUIDs to localStorage. */
export function writeOpsSelection(selection: OpsDeviceSelection, storage?: Storage): void {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  if (!store) return;
  try {
    store.setItem(
      STORAGE_KEY,
      JSON.stringify({
        branchId:
          selection.branchId && UUID_RE.test(selection.branchId) ? selection.branchId : null,
        stationId:
          selection.stationId && UUID_RE.test(selection.stationId) ? selection.stationId : null,
      }),
    );
  } catch {
    // Ignore storage quota or private-mode failures.
  }
}
