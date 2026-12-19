import {describe, expect, it} from 'vitest';
import {createEmptyEventFormModel} from './event-editor.form-model';
import {
  accessSummary,
  descriptionSummary,
  detailsSummary,
  endsOvernight,
  firstFlaggedSection,
  formatTimeLabel,
  isEditorSectionId,
  ticketsSummary,
  impliedEndDate,
  needsEndDateField,
  whenHelpText,
  withImpliedEndDate,
} from './event-editor.sections';

describe('event editor sections', () => {
  it('recognises section ids', () => {
    expect(isEditorSectionId('tickets')).toBe(true);
    expect(isEditorSectionId('pricing')).toBe(false);
    expect(isEditorSectionId(null)).toBe(false);
  });

  it('finds the first flagged section in page order', () => {
    expect(
      firstFlaggedSection({
        details: false,
        tickets: true,
        access: true,
        description: false,
      }),
    ).toBe('tickets');
    expect(
      firstFlaggedSection({
        details: false,
        tickets: false,
        access: false,
        description: false,
      }),
    ).toBeNull();
  });

  it('formats 24-hour times for people', () => {
    expect(formatTimeLabel('20:00')).toBe('8:00 PM');
    expect(formatTimeLabel('00:30')).toBe('12:30 AM');
    expect(formatTimeLabel('12:05')).toBe('12:05 PM');
    expect(formatTimeLabel('')).toBe('');
  });

  it('summarises details from title, date and start time', () => {
    expect(
      detailsSummary({
        title: ' warehouse night ',
        date: new Date(2030, 11, 14),
        time: '20:00',
      }),
    ).toBe('warehouse night, Sat, Dec 14, 8:00 PM');
    expect(detailsSummary({title: '', date: null, time: '20:00'})).toBe(
      'not filled in yet',
    );
  });

  it('summarises tickets, access and description', () => {
    const open = {};
    const members = {visibility: 'public_viewable' as const};
    const hidden = {visibility: 'private' as const};
    const publicEvent = {totalTickets: '150', visibility: 'public' as const};
    expect(ticketsSummary([open, open, open], publicEvent)).toBe(
      '3 tiers, 150 tickets total',
    );
    expect(
      ticketsSummary([open], {totalTickets: ' ', visibility: 'public'}),
    ).toBe('1 tier');
    expect(ticketsSummary([open, members, hidden], publicEvent)).toBe(
      '3 tiers, 2 vetted-only, 150 tickets total',
    );
    expect(
      ticketsSummary([members, hidden], {
        totalTickets: '',
        visibility: 'public_viewable',
      }),
    ).toBe('2 tiers, 1 vetted-only');
    expect(
      ticketsSummary([members, hidden], {
        totalTickets: '',
        visibility: 'private',
      }),
    ).toBe('2 tiers');
    expect(accessSummary('public_viewable')).toBe('publicly viewable');
    expect(descriptionSummary('  ')).toBe('not written yet');
    expect(descriptionSummary('hi')).toBe('written');
  });

  it('treats an end time at or before the start as the next day', () => {
    expect(endsOvernight({time: '22:00', endTime: '02:00'})).toBe(true);
    expect(endsOvernight({time: '22:00', endTime: '22:00'})).toBe(true);
    expect(endsOvernight({time: '22:00', endTime: '23:00'})).toBe(false);
    expect(endsOvernight({time: '22:00', endTime: ''})).toBe(false);

    const date = new Date(2030, 11, 14);
    expect(impliedEndDate({date, time: '22:00', endTime: '02:00'})).toEqual(
      new Date(2030, 11, 15),
    );
    expect(impliedEndDate({date, time: '20:00', endTime: '23:00'})).toEqual(
      date,
    );
    expect(impliedEndDate({date, time: '20:00', endTime: ''})).toBeNull();
  });

  it('needs an end date field only when the times do not imply the end day', () => {
    const date = new Date(2030, 11, 14);
    const base = {date, time: '22:00', endTime: '06:00'};
    expect(needsEndDateField({...base, endDate: null})).toBe(false);
    expect(needsEndDateField({...base, endDate: new Date(2030, 11, 15)})).toBe(
      false,
    );
    expect(needsEndDateField({...base, endDate: new Date(2030, 11, 16)})).toBe(
      true,
    );
    expect(
      needsEndDateField({
        ...base,
        endTime: '23:00',
        endDate: new Date(2030, 11, 14),
      }),
    ).toBe(false);
    // Same day but ending before the start: show the field the error is about.
    expect(needsEndDateField({...base, endDate: new Date(2030, 11, 14)})).toBe(
      true,
    );
  });

  it('keeps a hidden end date on the day the times imply', () => {
    const base = {
      ...createEmptyEventFormModel(),
      date: new Date(2030, 11, 14),
      time: '20:00',
    };
    expect(withImpliedEndDate({...base, endTime: '23:00'}).endDate).toEqual(
      new Date(2030, 11, 14),
    );
    expect(withImpliedEndDate({...base, endTime: '04:00'}).endDate).toEqual(
      new Date(2030, 11, 15),
    );
    expect(
      withImpliedEndDate({
        ...base,
        endTime: '',
        endDate: new Date(2030, 11, 14),
      }).endDate,
    ).toBeNull();
    const unchanged = {...base, endTime: '23:00', endDate: base.date};
    expect(withImpliedEndDate(unchanged)).toBe(unchanged);
  });

  it('describes the time window under the when band', () => {
    const model = {time: '20:00', endTime: '', endDate: null};
    expect(whenHelpText(model, false)).toBe(
      'no end time. buyers see the start time only.',
    );
    expect(whenHelpText({...model, endTime: '23:30'}, false)).toBe(
      'runs 8:00 PM to 11:30 PM. an end time before the start counts as the next morning.',
    );
    expect(whenHelpText({...model, endTime: '04:00'}, false)).toBe(
      'runs 8:00 PM to 4:00 AM the next morning.',
    );
    expect(
      whenHelpText({...model, time: '22:00', endTime: '13:00'}, false),
    ).toBe('runs 10:00 PM to 1:00 PM the next day.');
    expect(
      whenHelpText(
        {...model, endTime: '06:00', endDate: new Date(2030, 11, 15)},
        true,
      ),
    ).toBe('runs 8:00 PM to 6:00 AM, ending Dec 15.');
  });
});
