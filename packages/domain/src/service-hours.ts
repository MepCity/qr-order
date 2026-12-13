/** ISO weekday: 1 = Monday … 7 = Sunday. */
export type IsoWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

/**
 * A weekly opening window in the branch's local wall-clock time. `open` and `close` are `HH:MM`;
 * `close` may be `24:00`. A window whose `close` is earlier than `open` runs past midnight and ends
 * on the following day, e.g. `{ days: [5], open: "18:00", close: "02:00" }` is Friday evening
 * until Saturday 02:00.
 */
export interface ServiceWindow {
  readonly days: readonly IsoWeekday[];
  readonly open: string;
  readonly close: string;
}

export const MAX_SERVICE_WINDOWS = 28;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Minutes after midnight, or undefined for anything that is not `HH:MM` (or `24:00` as a close). */
function minutes(value: string, allowEndOfDay: boolean): number | undefined {
  if (allowEndOfDay && value === '24:00') return 24 * 60;
  const match = TIME.exec(value);
  return match ? Number(match[1]) * 60 + Number(match[2]) : undefined;
}

/** Describes every problem with an untrusted schedule; an empty list means it is valid. */
export function serviceHoursIssues(value: unknown, path: string): string[] {
  if (!Array.isArray(value)) return [path + ': must be a list or null'];
  if (value.length > MAX_SERVICE_WINDOWS)
    return [path + ': at most ' + MAX_SERVICE_WINDOWS + ' windows'];
  const issues: string[] = [];
  value.forEach((window: unknown, index) => {
    const at = path + '[' + index + ']';
    if (typeof window !== 'object' || window === null || Array.isArray(window)) {
      issues.push(at + ': must be an object');
      return;
    }
    const { days, open, close, ...rest } = window as Record<string, unknown>;
    for (const key of Object.keys(rest)) issues.push(at + '.' + key + ': unknown key');
    if (
      !Array.isArray(days) ||
      !days.length ||
      new Set(days).size !== days.length ||
      !days.every((day) => Number.isInteger(day) && (day as number) >= 1 && (day as number) <= 7)
    ) {
      issues.push(at + '.days: distinct weekdays 1–7');
    }
    const from = typeof open === 'string' ? minutes(open, false) : undefined;
    const to = typeof close === 'string' ? minutes(close, true) : undefined;
    if (from === undefined) issues.push(at + '.open: HH:MM');
    if (to === undefined) issues.push(at + '.close: HH:MM or 24:00');
    if (from !== undefined && to !== undefined && from === to) {
      issues.push(at + ': open and close must differ');
    }
  });
  return issues;
}

const WEEKDAYS: Readonly<Record<string, IsoWeekday>> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7,
};
const clocks = new Map<string, Intl.DateTimeFormat>();

/** True if `timeZone` is an IANA zone this runtime knows. */
export function isTimeZone(timeZone: string): boolean {
  try {
    clock(timeZone);
    return true;
  } catch {
    return false;
  }
}

function clock(timeZone: string): Intl.DateTimeFormat {
  let format = clocks.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    clocks.set(timeZone, format);
  }
  return format;
}

/** The local weekday and minute of day of an instant in `timeZone` (DST handled by Intl). */
export function localTime(at: Date, timeZone: string): { day: IsoWeekday; minute: number } {
  const parts = clock(timeZone).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((entry) => entry.type === type)?.value ?? '';
  const day = WEEKDAYS[part('weekday')];
  const hour = Number(part('hour'));
  const minute = Number(part('minute'));
  if (!day || !Number.isInteger(hour) || !Number.isInteger(minute)) {
    throw new RangeError('Yerel saat okunamadı.');
  }
  return { day, minute: (hour % 24) * 60 + minute };
}

const previousDay = (day: IsoWeekday): IsoWeekday => (day === 1 ? 7 : ((day - 1) as IsoWeekday));

/** Whether a validated schedule is open at `at`, evaluated in the branch time zone. */
export function isWithinServiceHours(
  windows: readonly ServiceWindow[],
  at: Date,
  timeZone: string,
): boolean {
  const { day, minute } = localTime(at, timeZone);
  return windows.some((window) => {
    const from = minutes(window.open, false);
    const to = minutes(window.close, true);
    if (from === undefined || to === undefined) return false;
    if (from < to) return window.days.includes(day) && minute >= from && minute < to;
    // Past midnight: the evening part on a listed day, the early part on the day after.
    return (
      (window.days.includes(day) && minute >= from) ||
      (window.days.includes(previousDay(day)) && minute < to)
    );
  });
}
