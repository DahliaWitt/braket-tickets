import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {Location} from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  inject,
  type TemplateRef,
  viewChild,
} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {vi} from 'vitest';

import {BraDialogHarness} from './dialog.component.harness';
import {BraDialogRef} from './dialog-ref';
import {BRA_MODAL_DATA, BraDialogService} from './dialog.service';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button #opener type="button">Open</button>
    <ng-template #content let-dialogRef="dialogRef">
      <button type="button" (click)="dialogRef.close('from template')">
        Done
      </button>
    </ng-template>
  `,
})
class HostComponent {
  readonly content = viewChild.required<TemplateRef<unknown>>('content');
  readonly opener = viewChild.required<{nativeElement: HTMLButtonElement}>(
    'opener',
  );
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `{{ data.name }}`,
})
class ContentComponent {
  readonly data = inject<{name: string}>(BRA_MODAL_DATA);
  readonly dialogRef = inject(BraDialogRef);
}

describe('BraDialogService', () => {
  beforeEach(() => {
    // jsdom reports zero dimensions, so CDK would treat every control as hidden.
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(20);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function setup() {
    const fixture = TestBed.createComponent(HostComponent);
    await fixture.whenStable();
    const loader = TestbedHarnessEnvironment.documentRootLoader(fixture);
    const opener = fixture.componentInstance.opener().nativeElement;
    opener.focus();
    return {
      app: fixture.nativeElement as HTMLElement,
      content: fixture.componentInstance.content(),
      dialogs: TestBed.inject(BraDialogService),
      loader,
      opener,
    };
  }

  it('labels the dialog and renders string content as text, not HTML', async () => {
    const {dialogs, loader} = await setup();
    dialogs.create({
      zTitle: 'Delete ticket',
      zDescription: 'This cannot be undone.',
      zContent: '<img src=x onerror=alert(1)>',
    });

    const dialog = await loader.getHarness(BraDialogHarness);
    expect(await dialog.getContentText()).toBe('<img src=x onerror=alert(1)>');
    expect(await dialog.getLabelText()).toBe('Delete ticket');
    expect(await dialog.getDescribedByText()).toBe('This cannot be undone.');
  });

  it('hands component content its data and dialog ref', async () => {
    const {dialogs} = await setup();
    const dialogRef = dialogs.create({
      zContent: ContentComponent,
      zData: {name: 'Charlie'},
    });

    expect(dialogRef.componentInstance?.data).toEqual({name: 'Charlie'});
    expect(dialogRef.componentInstance?.dialogRef).toBe(dialogRef);
  });

  it('hands template content its dialog ref', async () => {
    const {content, dialogs, loader} = await setup();
    const dialogRef = dialogs.create({zContent: content, zHideFooter: true});
    const results: unknown[] = [];
    dialogRef.afterClosed$.subscribe((result) => results.push(result));

    const dialog = await loader.getHarness(BraDialogHarness);
    await dialog.clickButton('Done');

    expect(results).toEqual(['from template']);
  });

  it('loops focus, hides the app from assistive tech, then returns focus', async () => {
    const {app, dialogs, loader, opener} = await setup();
    dialogs.create({zTitle: 'Delete event', zOkText: 'Delete'});
    const dialog = await loader.getHarness(BraDialogHarness);

    await expect.poll(() => dialog.isCancelFocused()).toBe(true);
    expect(app.getAttribute('aria-hidden')).toBe('true');

    await dialog.focusEndTrapAnchor();
    expect(await dialog.isHeaderCloseFocused()).toBe(true);
    await dialog.focusStartTrapAnchor();
    expect(await dialog.isOkFocused()).toBe(true);

    await dialog.clickCancel();
    expect(document.activeElement).toBe(opener);
    await expect.poll(() => app.getAttribute('aria-hidden')).toBeNull();
  });

  it('focuses the dialog itself when it has no controls', async () => {
    const {dialogs, loader} = await setup();
    dialogs.create({zTitle: 'Wait', zClosable: false, zHideFooter: true});

    const dialog = await loader.getHarness(BraDialogHarness);
    await expect.poll(() => dialog.isDialogFocused()).toBe(true);
  });

  it('returns focus before the result, and replays the result to late subscribers', async () => {
    const {dialogs, opener} = await setup();
    const dialogRef = dialogs.create({zTitle: 'Pick'});
    const seen: unknown[] = [];
    dialogRef.afterClosed$.subscribe((result) =>
      seen.push(result, document.activeElement),
    );

    dialogRef.close('picked');
    dialogRef.close('ignored');
    expect(seen).toEqual(['picked', opener]);

    dialogRef.afterClosed$.subscribe((result) => seen.push(result));
    expect(seen.at(-1)).toBe('picked');
  });

  it('stays open when the ok callback returns false', async () => {
    const {dialogs, loader} = await setup();
    dialogs.create({zTitle: 'Save', zOnOk: () => false});

    const dialog = await loader.getHarness(BraDialogHarness);
    await dialog.clickOk();
    expect(await loader.hasHarness(BraDialogHarness)).toBe(true);
  });

  it('ignores the backdrop but not Escape when zMaskClosable is false', async () => {
    const {dialogs, loader} = await setup();
    dialogs.create({zTitle: 'Save', zMaskClosable: false});

    const dialog = await loader.getHarness(BraDialogHarness);
    await dialog.clickBackdrop();
    expect(await loader.hasHarness(BraDialogHarness)).toBe(true);
    await dialog.pressEscape();
    expect(await loader.hasHarness(BraDialogHarness)).toBe(false);
  });

  it('closes stacked dialogs one Escape at a time', async () => {
    const {app, dialogs, loader} = await setup();
    dialogs.create({zTitle: 'Lower'});
    dialogs.create({zTitle: 'Upper'});

    const [, upper] = await loader.getAllHarnesses(BraDialogHarness);
    await upper?.pressEscape();

    const [lower, ...rest] = await loader.getAllHarnesses(BraDialogHarness);
    expect(rest).toEqual([]);
    expect(await lower?.getTitleText()).toBe('Lower');
    expect(app.getAttribute('aria-hidden')).toBe('true');

    await lower?.pressEscape();
    expect(await loader.hasHarness(BraDialogHarness)).toBe(false);
  });

  it('cancels when the browser Back button closes it', async () => {
    const {dialogs, loader} = await setup();
    const location = TestBed.inject(Location);
    location.go('/next');
    const onCancel = vi.fn();
    dialogs.create({zTitle: 'Unsaved changes', zOnCancel: onCancel});

    location.back();

    expect(await loader.hasHarness(BraDialogHarness)).toBe(false);
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('anchors the sheet to the bottom on phones and lets its body scroll', async () => {
    const {dialogs, loader} = await setup();
    dialogs.create({zTitle: 'what buyers see', zVariant: 'sheet'});

    const dialog = await loader.getHarness(BraDialogHarness);
    expect(await dialog.getVariant()).toBe('sheet');
    expect(await dialog.isBottomAnchoredOnPhones()).toBe(true);
    expect(await dialog.hasViewportMaxHeight()).toBe(true);
    expect(await dialog.hasScrollableBody()).toBe(true);
  });
});
