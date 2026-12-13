import { describe, expect, it } from 'vitest';
import {
  isTimeZone,
  isWithinServiceHours,
  localTime,
  serviceHoursIssues,
  type ServiceWindow,
} from '../src/index.js';

const weekdays: ServiceWindow = { days: [1, 2, 3, 4, 5], open: '08:00', close: '22:00' };
// Friday and Saturday evenings until 02:00 the next morning.
const late: ServiceWindow = { days: [5, 6], open: '18:00', close: '02:00' };
const istanbul = 'Europe/Istanbul';

/** An instant given as Istanbul wall-clock time (UTC+3 all year). */
const local = (isoWithoutZone: string) => new Date(isoWithoutZone + '+03:00');

describe('service hours', () => {
  it('reads the local weekday and minute in the given zone', () => {
    // 2026-12-14 is a Monday.
    expect(localTime(local('2026-12-14T00:30:00'), istanbul)).toEqual({ day: 1, minute: 30 });
    expect(localTime(local('2026-12-14T00:30:00'), 'UTC')).toEqual({
      day: 7,
      minute: 21 * 60 + 30,
    });
  });

  it('opens at the opening minute and closes at the closing minute', () => {
    expect(isWithinServiceHours([weekdays], local('2026-12-14T07:59:00'), istanbul)).toBe(false);
    expect(isWithinServiceHours([weekdays], local('2026-12-14T08:00:00'), istanbul)).toBe(true);
    expect(isWithinServiceHours([weekdays], local('2026-12-14T21:59:00'), istanbul)).toBe(true);
    expect(isWithinServiceHours([weekdays], local('2026-12-14T22:00:00'), istanbul)).toBe(false);
    // Sunday is not listed.
    expect(isWithinServiceHours([weekdays], local('2026-12-13T12:00:00'), istanbul)).toBe(false);
  });

  it('carries an overnight window into the following day only', () => {
    const friday = '2026-12-18';
    expect(isWithinServiceHours([late], local(friday + 'T17:59:00'), istanbul)).toBe(false);
    expect(isWithinServiceHours([late], local(friday + 'T23:30:00'), istanbul)).toBe(true);
    expect(isWithinServiceHours([late], local('2026-12-19T01:59:00'), istanbul)).toBe(true);
    expect(isWithinServiceHours([late], local('2026-12-19T02:00:00'), istanbul)).toBe(false);
    // Sunday 01:00 belongs to Saturday's window; Monday 01:00 to nothing.
    expect(isWithinServiceHours([late], local('2026-12-20T01:00:00'), istanbul)).toBe(true);
    expect(isWithinServiceHours([late], local('2026-12-21T01:00:00'), istanbul)).toBe(false);
    // Thursday night is not listed.
    expect(isWithinServiceHours([late], local('2026-12-17T23:00:00'), istanbul)).toBe(false);
  });

  it('treats 24:00 as the end of the day', () => {
    const allDay: ServiceWindow = { days: [1], open: '00:00', close: '24:00' };
    expect(isWithinServiceHours([allDay], local('2026-12-14T23:59:00'), istanbul)).toBe(true);
    expect(isWithinServiceHours([allDay], local('2026-12-15T00:00:00'), istanbul)).toBe(false);
  });

  it('follows daylight saving time in zones that observe it', () => {
    // Berlin switches to summer time on 2026-03-29 at 02:00 local time.
    const morning: ServiceWindow = { days: [7], open: '09:00', close: '10:00' };
    expect(isWithinServiceHours([morning], new Date('2026-03-29T07:30:00Z'), 'Europe/Berlin')).toBe(
      true,
    );
    expect(isWithinServiceHours([morning], new Date('2026-03-29T08:30:00Z'), 'Europe/Berlin')).toBe(
      false,
    );
    expect(isWithinServiceHours([morning], new Date('2026-03-22T08:30:00Z'), 'Europe/Berlin')).toBe(
      true,
    );
  });

  it('is closed for an empty schedule', () => {
    expect(isWithinServiceHours([], local('2026-12-14T12:00:00'), istanbul)).toBe(false);
  });

  it('validates time zones and schedules', () => {
    expect(isTimeZone(istanbul)).toBe(true);
    expect(isTimeZone('Mars/Olympus')).toBe(false);
    expect(serviceHoursIssues([weekdays, late], 'h')).toEqual([]);
    expect(serviceHoursIssues('x', 'h')).toEqual(['h: must be a list or null']);
    expect(
      serviceHoursIssues(
        Array.from({ length: 29 }, () => weekdays),
        'h',
      ),
    ).toHaveLength(1);
    expect(serviceHoursIssues([null], 'h')).toEqual(['h[0]: must be an object']);
  });
});
