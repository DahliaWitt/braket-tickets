import {describe, it, expect, vi, afterEach} from 'vitest';
import {
  toDateKeyInEventTimeZone,
  ongoingEventStartLowerBound,
  hasEventEnded,
} from './timezone';

describe('timezone utilities', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe('toDateKeyInEventTimeZone', () => {
    it('should format a Date into YYYY-MM-DD in America/Los_Angeles', () => {
      // 2026-03-15 noon UTC is still 2026-03-15 in LA (UTC-7 PDT)
      const date = new Date('2026-03-15T12:00:00Z');
      expect(toDateKeyInEventTimeZone(date)).toBe('2026-03-15');
    });

    it('should roll back to previous day when UTC is past midnight but LA is not', () => {
      // 2026-02-27T07:30:00Z => 2026-02-26 23:30 in America/Los_Angeles (UTC-8 PST)
      const date = new Date('2026-02-27T07:30:00Z');
      expect(toDateKeyInEventTimeZone(date)).toBe('2026-02-26');
    });

    it('should stay on same day when UTC midnight has not crossed', () => {
      // 2026-02-26T20:00:00Z => 2026-02-26 12:00 in America/Los_Angeles
      const date = new Date('2026-02-26T20:00:00Z');
      expect(toDateKeyInEventTimeZone(date)).toBe('2026-02-26');
    });
  });

  describe('ongoingEventStartLowerBound', () => {
    it('is MAX_EVENT_DURATION before the start of today (LA)', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-06-01T20:00:00.000Z'));
      // startOfToday (LA) is 2026-06-01T07:00:00Z; minus 30 days.
      expect(ongoingEventStartLowerBound()).toBe('2026-05-02T07:00:00.000Z');
    });
  });

  // hasEventEnded with no endDate is the platform-timezone day cutoff (the
  // fallback that replaced hasEventDatePassed). These cases pin that
  // day-granularity behavior, including the DST edges and the original
  // UTC-crossed-midnight-but-LA-has-not bug.
  describe('hasEventEnded (day-granularity fallback, no endDate)', () => {
    // Event rows store full ISO timestamps; use noon UTC so the LA calendar
    // day matches the intended event date across DST.
    const iso = (dateKey: string) => `${dateKey}T12:00:00.000Z`;
    const ended = (date: string) => hasEventEnded({date});

    it('should support legacy date-only rows for runtime event gates', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-06-15T20:00:00Z'));
      expect(ended('2026-06-15')).toBe(false);

      vi.setSystemTime(new Date('2026-06-16T20:00:00Z'));
      expect(ended('2026-06-15')).toBe(true);
    });

    it('should return false when UTC crossed midnight but LA has not (the original bug)', () => {
      vi.useFakeTimers();
      // 2026-02-27T07:30:00Z => 2026-02-26 23:30 in LA (PST, UTC-8)
      // Event date is 2026-02-27 => event is "tomorrow" in LA, should NOT be past
      vi.setSystemTime(new Date('2026-02-27T07:30:00Z'));
      expect(ended(iso('2026-02-27'))).toBe(false);
    });

    it('should return true when LA has also crossed midnight past event day', () => {
      vi.useFakeTimers();
      // 2026-02-28T08:01:00Z => 2026-02-28 00:01 in LA (PST)
      // Event date was 2026-02-27 => event is yesterday in LA
      vi.setSystemTime(new Date('2026-02-28T08:01:00Z'));
      expect(ended(iso('2026-02-27'))).toBe(true);
    });

    it('should handle DST transition (spring forward)', () => {
      vi.useFakeTimers();
      // Spring forward 2026: Mar 8, 2:00 AM -> 3:00 AM
      // 2026-03-08T10:00:00Z => 2026-03-08 03:00 in LA (PDT, UTC-7)
      vi.setSystemTime(new Date('2026-03-08T10:00:00Z'));
      expect(ended(iso('2026-03-08'))).toBe(false);
      expect(ended(iso('2026-03-07'))).toBe(true);
    });

    it('should handle DST transition (fall back)', () => {
      vi.useFakeTimers();
      // Fall back 2026: Nov 1, 2:00 AM -> 1:00 AM
      // 2026-11-01T09:00:00Z => 2026-11-01 01:00 in LA (PST, UTC-8)
      vi.setSystemTime(new Date('2026-11-01T09:00:00Z'));
      expect(ended(iso('2026-11-01'))).toBe(false);
      expect(ended(iso('2026-10-31'))).toBe(true);
    });
  });
});
