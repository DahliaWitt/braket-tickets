/**
 * Scroll-and-focus moves the editor makes after opening part of the page.
 * They take the editor's host element so they stay free of component state.
 */

function scrollBehavior(root: HTMLElement): ScrollBehavior {
  const reduceMotion =
    root.ownerDocument.defaultView?.matchMedia(
      '(prefers-reduced-motion: reduce)',
    ).matches ?? true;
  return reduceMotion ? 'auto' : 'smooth';
}

/**
 * Scrolls a tier's row into view and focuses its first invalid field, or its
 * header when nothing in it is invalid. False when the row is missing.
 */
export function revealTierRow(root: HTMLElement, key: string): boolean {
  const row = Array.from(
    root.querySelectorAll<HTMLElement>('[data-tier-key]'),
  ).find((element) => element.dataset['tierKey'] === key);
  if (!row) return false;
  row.scrollIntoView({block: 'nearest', behavior: scrollBehavior(root)});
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
export function revealVisibilityOptions(root: HTMLElement): boolean {
  const group = root.querySelector<HTMLElement>(
    '[data-testid="visibility-selector"]',
  );
  if (!group) return false;
  group.scrollIntoView({block: 'nearest', behavior: scrollBehavior(root)});
  const radio =
    group.querySelector<HTMLInputElement>('input[type="radio"]:checked') ??
    group.querySelector<HTMLInputElement>('input[type="radio"]');
  radio?.focus({preventScroll: true});
  return true;
}
