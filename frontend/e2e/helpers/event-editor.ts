import type {Page} from '@playwright/test';
import {expect} from '@playwright/test';
import {EventEditorHarness} from '../../src/app/features/admin/pages/event-editor/event-editor.component.harness';
import {getHarnessWhenVisible} from './harness-helpers';

/**
 * Opens `/admin/events/:id/edit` and waits until the saved event has loaded
 * into the form (the sections render only after loading finishes).
 */
export async function openEventEditor(
  page: Page,
  eventId: string,
  eventTitle: string,
): Promise<EventEditorHarness> {
  await page.goto(`/admin/events/${eventId}/edit`);
  const editor = await getHarnessWhenVisible(page, EventEditorHarness);
  await expect
    .poll(
      async () => {
        try {
          return await editor.getTitle();
        } catch {
          return null;
        }
      },
      {timeout: 15000},
    )
    .toBe(eventTitle);
  return editor;
}
