import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {ChangeDetectionStrategy, Component} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {vi} from 'vitest';

import {BraAlertDialogComponentHarness} from './alert-dialog.component.harness';
import {BraAlertDialogService} from './alert-dialog.service';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '',
})
class HostComponent {}

describe('BraAlertDialogService', () => {
  function setup() {
    const fixture = TestBed.createComponent(HostComponent);
    const loader = TestbedHarnessEnvironment.documentRootLoader(fixture);
    return {alerts: TestBed.inject(BraAlertDialogService), loader};
  }

  it('opens an alertdialog without a header close button', async () => {
    const {alerts, loader} = setup();
    alerts.confirm({zTitle: 'Delete event', zOkText: 'Delete'});

    const dialog = await loader.getHarness(BraAlertDialogComponentHarness);
    expect(await dialog.hasCloseHeaderButton()).toBe(false);
    expect(await dialog.getCancelText()).toBe('Cancel');
    expect(await dialog.getOkText()).toBe('Delete');
  });

  it('offers a single action for info', async () => {
    const {alerts, loader} = setup();
    alerts.info({zTitle: 'Contact'});

    const dialog = await loader.getHarness(BraAlertDialogComponentHarness);
    expect(await dialog.hasCancelButton()).toBe(false);
    expect(await dialog.getOkText()).toBe('OK');
  });

  // Callers wait on zOnCancel to settle a promise, so a dismissal that skips it
  // would hang them.
  it.each([
    [
      'Escape',
      (dialog: BraAlertDialogComponentHarness) => dialog.pressEscape(),
    ],
    [
      'the backdrop',
      (dialog: BraAlertDialogComponentHarness) => dialog.clickBackdrop(),
    ],
  ])('treats %s as cancel', async (_name, dismiss) => {
    const {alerts, loader} = setup();
    const onOk = vi.fn();
    const onCancel = vi.fn();
    alerts.confirm({zTitle: 'Leave?', zOnOk: onOk, zOnCancel: onCancel});

    await dismiss(await loader.getHarness(BraAlertDialogComponentHarness));

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onOk).not.toHaveBeenCalled();
    expect(await loader.hasHarness(BraAlertDialogComponentHarness)).toBe(false);
  });
});
