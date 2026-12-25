import {describe, expect, it} from 'vitest';
import {
  combineLocalEventDateTime,
  compareEventDatesDescending,
  formatEventTimeInput,
  isEventEnded,
  isEventHappeningNow,
  parseEventDate,
  parseEventDateInEventTimeZone,
} from './event-date.utils';

describe('event date utilities', () => {
  it('parses ISO event dates using the platform event timezone', () => {
    expect(parseEventDate('2026-02-27T07:30:00.000Z')).toEqual(
      new Date(2026, 1, 26),
    );
  });

  it('sorts event dates by platform calendar day', () => {
    expect(
      compareEventDatesDescending(
        '2026-02-27T07:30:00.000Z',
        '2026-02-27T20:00:00.000Z',
      ),
    ).toBeGreaterThan(0);
  });

  it('keeps date-only values as literal local calendar dates', () => {
    expect(parseEventDate('2026-02-27')).toEqual(new Date(2026, 1, 27));
  });

  it('rejects invalid date-only values instead of normalizing them', () => {
    expect(parseEventDate('2026-02-31')).toBeNull();
    expect(parseEventDateInEventTimeZone('2026-02-31')).toBeNull();
    expect(formatEventTimeInput('2026-02-31')).toBe('20:00');
  });

  it('rejects raw Date strings so event sorting cannot use browser-local parsing', () => {
    expect(parseEventDate('Dec 15, 2030')).toBeNull();
  });

  it('parses UTC instants as event-local calendar dates for forms', () => {
    expect(parseEventDateInEventTimeZone('2026-02-27T07:30:00.000Z')).toEqual(
      new Date(2026, 1, 26),
    );
  });

  it('combines event-local form date and time into a UTC instant', () => {
    expect(
      combineLocalEventDateTime(new Date(2026, 1, 26), '23:30').toISOString(),
    ).toBe('2026-02-27T07:30:00.000Z');
  });

  it('treats missing or invalid dates as not ended', () => {
    expect(isEventEnded(null)).toBe(false);
    expect(isEventEnded(undefined)).toBe(false);
    expect(isEventEnded('')).toBe(false);
    expect(isEventEnded('2026-02-31')).toBe(false);
    expect(isEventEnded('Dec 15, 2030')).toBe(false);
  });

  it('reports happening-now only inside the event window', () => {
    const fourHoursAgo = new Date(Date.now() - 4 * 3_600_000).toISOString();
    const inFourHours = new Date(Date.now() + 4 * 3_600_000).toISOString();

    expect(isEventHappeningNow(fourHoursAgo, inFourHours)).toBe(true);
    expect(
      isEventHappeningNow(
        new Date(Date.now() + 2 * 86_400_000).toISOString(),
        new Date(Date.now() + 3 * 86_400_000).toISOString(),
      ),
    ).toBe(false);
    expect(
      isEventHappeningNow(
        new Date(Date.now() - 2 * 86_400_000).toISOString(),
        new Date(Date.now() - 1 * 86_400_000).toISOString(),
      ),
    ).toBe(false);
    expect(isEventHappeningNow(null)).toBe(false);
    expect(isEventHappeningNow('Dec 15, 2030')).toBe(false);
  });
});
