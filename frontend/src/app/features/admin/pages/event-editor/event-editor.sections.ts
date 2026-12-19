import {type EventVisibility} from '@shared/domain/event-visibility';
import {type EventFormModel} from './event-editor.form-model';
import {countNarrowingTicketTiers} from './ticket-tiers-editor/ticket-tier-visibility';

/**
 * The editor's collapsible sections, in page order, and the pure helpers that
 * describe them: one-line summaries for closed headers and the end-date rules
 * of the "when" band.
 */
export const EDITOR_SECTIONS = [
  'details',
  'tickets',
  'access',
  'description',
] as const;

export type EditorSectionId = (typeof EDITOR_SECTIONS)[number];

export function isEditorSectionId(value: unknown): value is EditorSectionId {
  return EDITOR_SECTIONS.some((section) => section === value);
}

export type EditorSectionFlags = Record<EditorSectionId, boolean>;

/** First section (in page order) whose flag is set, or null. */
export function firstFlaggedSection(
  flags: EditorSectionFlags,
): EditorSectionId | null {
  return EDITOR_SECTIONS.find((section) => flags[section]) ?? null;
}

const SUMMARY_DATE_FORMAT = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
});

/** `20:00` → `8:00 PM`; anything that is not `HH:mm` comes back unchanged. */
export function formatTimeLabel(time: string): string {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!match) return time.trim();
  const hours = Number(match[1]);
  const suffix = hours < 12 ? 'AM' : 'PM';
  return `${hours % 12 || 12}:${match[2]} ${suffix}`;
}

export function detailsSummary(
  model: Pick<EventFormModel, 'title' | 'date' | 'time'>,
): string {
  const parts = [
    model.title.trim(),
    model.date ? SUMMARY_DATE_FORMAT.format(model.date) : '',
    model.date ? formatTimeLabel(model.time) : '',
  ].filter((part) => part !== '');
  return parts.length > 0 ? parts.join(', ') : 'not filled in yet';
}

/**
 * "3 tiers, 150 tickets total". When tiers keep people who are not vetted
 * out beyond what the event already does ("vetted only" or "vetted only,
 * hidden" in effect), "1 vetted only" follows the count.
 */
export function ticketsSummary(
  tiers: Parameters<typeof countNarrowingTicketTiers>[1],
  model: Pick<EventFormModel, 'totalTickets' | 'visibility'>,
): string {
  const count = `${tiers.length} ${tiers.length === 1 ? 'tier' : 'tiers'}`;
  const vettedOnly = countNarrowingTicketTiers(model.visibility, tiers);
  const total = model.totalTickets.trim();
  const parts = [
    count,
    vettedOnly > 0 ? `${vettedOnly} vetted only` : '',
    total === '' ? '' : `${total} tickets total`,
  ];
  return parts.filter((part) => part !== '').join(', ');
}

const VISIBILITY_SUMMARY: Record<EventVisibility, string> = {
  private: 'private',
  public_viewable: 'publicly viewable',
  public: 'public',
};

export function accessSummary(visibility: EventVisibility): string {
  return VISIBILITY_SUMMARY[visibility];
}

export function descriptionSummary(description: string): string {
  return description.trim() === '' ? 'not written yet' : 'written';
}

export function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function minutesOfDay(time: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/** An end time at or before the start time: the event ends the next day. */
export function endsOvernight(
  model: Pick<EventFormModel, 'time' | 'endTime'>,
): boolean {
  const start = minutesOfDay(model.time);
  const end = minutesOfDay(model.endTime);
  return start !== null && end !== null && end <= start;
}

/**
 * The end date implied by the times alone, used while the end date is hidden:
 * the start day, or the next day for an overnight event. Null without an end
 * time or a start date.
 */
export function impliedEndDate(
  model: Pick<EventFormModel, 'date' | 'time' | 'endTime'>,
): Date | null {
  if (model.endTime.trim() === '' || !model.date) return null;
  const endDate = new Date(model.date);
  if (endsOvernight(model)) endDate.setDate(endDate.getDate() + 1);
  return endDate;
}

/**
 * Whether the end date needs its own field: the event has one and the times
 * alone do not imply it (it is not the start day, nor the next morning of an
 * overnight event). Otherwise the end date stays hidden and follows the times.
 */
export function needsEndDateField(
  model: Pick<EventFormModel, 'date' | 'time' | 'endDate' | 'endTime'>,
): boolean {
  if (!model.endDate) return false;
  const implied = impliedEndDate(model);
  return !implied || !isSameDay(implied, model.endDate);
}

/** With the end date hidden, sets it to the date the times imply. */
export function withImpliedEndDate(model: EventFormModel): EventFormModel {
  const endDate = impliedEndDate(model);
  const unchanged =
    endDate === null
      ? model.endDate === null
      : model.endDate !== null && isSameDay(model.endDate, endDate);
  return unchanged ? model : {...model, endDate};
}

const HELP_DATE_FORMAT = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
});

/** The line under the "when" band describing the event's time window. */
export function whenHelpText(
  model: Pick<EventFormModel, 'time' | 'endTime' | 'endDate'>,
  endDayShown: boolean,
): string {
  if (model.endTime.trim() === '') {
    return 'no end time. buyers see the start time only.';
  }
  const window = `runs ${formatTimeLabel(model.time)} to ${formatTimeLabel(model.endTime)}`;
  if (endDayShown) {
    return model.endDate
      ? `${window}, ending ${HELP_DATE_FORMAT.format(model.endDate)}.`
      : `${window}.`;
  }
  if (endsOvernight(model)) {
    const morning = (minutesOfDay(model.endTime) ?? 0) < 12 * 60;
    return `${window} ${morning ? 'the next morning' : 'the next day'}.`;
  }
  return `${window}. an end time at or before the start uses the next day.`;
}

function scrollBehavior(host: HTMLElement): ScrollBehavior {
  const reduceMotion =
    host.ownerDocument.defaultView?.matchMedia(
      '(prefers-reduced-motion: reduce)',
    ).matches ?? true;
  return reduceMotion ? 'auto' : 'smooth';
}

/**
 * Scrolls a tier's row into view and focuses its first invalid field, or its
 * header when nothing in it is invalid. False when the row is missing.
 */
export function revealTierRow(host: HTMLElement, key: string): boolean {
  const row = Array.from(
    host.querySelectorAll<HTMLElement>('[data-tier-key]'),
  ).find((element) => element.dataset['tierKey'] === key);
  if (!row) return false;
  row.scrollIntoView({block: 'nearest', behavior: scrollBehavior(host)});
  const target =
    row.querySelector<HTMLElement>('[aria-invalid="true"]') ??
    row.querySelector<HTMLElement>('[data-slot="accordion-trigger"]');
  target?.focus({preventScroll: true});
  return true;
}

/**
 * Scrolls the event's visibility options into view and focuses the picked
 * one, so arrow keys change it straight away. False when they are not shown.
 */
export function revealVisibilityOptions(host: HTMLElement): boolean {
  const group = host.querySelector<HTMLElement>(
    '[data-testid="visibility-selector"]',
  );
  if (!group) return false;
  group.scrollIntoView({block: 'nearest', behavior: scrollBehavior(host)});
  const radio =
    group.querySelector<HTMLInputElement>('input[type="radio"]:checked') ??
    group.querySelector<HTMLInputElement>('input[type="radio"]');
  radio?.focus({preventScroll: true});
  return true;
}
