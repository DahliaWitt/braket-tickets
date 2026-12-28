import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {type ComponentFixture, TestBed} from '@angular/core/testing';

import {BraCalendarComponent} from './calendar.component';
import {BraCalendarComponentHarness} from './calendar.harness';

describe('BraCalendarComponent', () => {
  let fixture: ComponentFixture<BraCalendarComponent>;
  let calendar: BraCalendarComponentHarness;
  let picked: Date[];

  beforeEach(async () => {
    fixture = TestBed.createComponent(BraCalendarComponent);
    fixture.componentRef.setInput('value', new Date(2026, 0, 31));
    picked = [];
    fixture.componentInstance.dateChange.subscribe((date) => picked.push(date));
    calendar = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      BraCalendarComponentHarness,
    );
  });

  it('emits the picked day as local midnight', async () => {
    await calendar.clickDay('Tuesday, January 13, 2026');

    expect(picked).toEqual([new Date(2026, 0, 13)]);
  });

  it('confirms the selected day instead of clearing it when it is picked again', async () => {
    await calendar.clickDay('Saturday, January 31, 2026');

    expect(picked).toEqual([new Date(2026, 0, 31)]);
    expect(await calendar.getSelectedDay()).toBe('Saturday, January 31, 2026');
  });

  it('goes from January 31 to February without skipping it, and keeps focus on the button', async () => {
    await calendar.focusNextMonthButton();
    await calendar.clickNextMonth();
    expect(await calendar.getMonth()).toBe('Feb 2026');
    expect(await calendar.isNextMonthButtonFocused()).toBe(true);

    await calendar.clickNextMonth();
    expect(await calendar.getMonth()).toBe('Mar 2026');
  });

  it('only offers days and months inside the limits, both ends included', async () => {
    fixture.componentRef.setInput('minDate', new Date(2026, 0, 29));
    fixture.componentRef.setInput('maxDate', new Date(2026, 1, 1));

    expect(await calendar.getEnabledDays()).toEqual(['29', '30', '31']);
    expect(await calendar.isPreviousMonthDisabled()).toBe(true);
    expect(await calendar.isNextMonthDisabled()).toBe(false);

    await calendar.clickNextMonth();
    expect(await calendar.getEnabledDays()).toEqual(['1']);
    expect(await calendar.isNextMonthDisabled()).toBe(true);
  });

  it('opens on the first allowed month when nothing is selected', async () => {
    fixture.componentRef.setInput('value', null);
    fixture.componentRef.setInput('minDate', new Date(2030, 11, 15));

    expect(await calendar.getMonth()).toBe('Dec 2030');
  });

  it('treats an Invalid Date as empty instead of hanging the page', async () => {
    fixture.componentRef.setInput('minDate', new Date(2030, 11, 15));
    fixture.componentRef.setInput('value', new Date('garbage'));

    expect(await calendar.getMonth()).toBe('Dec 2030');
    expect(await calendar.getSelectedDay()).toBeNull();
  });
});
