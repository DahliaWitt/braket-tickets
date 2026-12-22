import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {Component} from '@angular/core';
import {type ComponentFixture, TestBed} from '@angular/core/testing';
import {vi} from 'vitest';
import {BraDatePickerComponent} from './date-picker.component';
import {BraDatePickerComponentHarness} from './date-picker.component.harness';

interface DatePickerTestApi {
  displayText: () => string;
  onDateChange: (date: Date | Date[]) => void;
  onPopoverVisibilityChange: (visible: boolean) => void;
}

describe('BraDatePickerComponent', () => {
  let fixture: ComponentFixture<BraDatePickerComponent>;
  let component: BraDatePickerComponent;

  const getApi = (): DatePickerTestApi =>
    component as unknown as DatePickerTestApi;

  const getPicker = (): Promise<BraDatePickerComponentHarness> =>
    TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      BraDatePickerComponentHarness,
    );

  const setPopoverDirectiveStub = (
    hideSpy = vi.fn(),
  ): ReturnType<typeof vi.fn> => {
    Object.defineProperty(component, 'popoverDirective', {
      configurable: true,
      value: () => ({hide: hideSpy}),
    });
    return hideSpy;
  };

  const setCalendarStub = (resetSpy = vi.fn()): ReturnType<typeof vi.fn> => {
    Object.defineProperty(component, 'calendar', {
      configurable: true,
      value: () => ({resetNavigation: resetSpy}),
    });
    return resetSpy;
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [BraDatePickerComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(BraDatePickerComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('should render placeholder when no date is selected', async () => {
    fixture.componentRef.setInput('placeholder', 'Select event date');
    component.writeValue(null);
    await fixture.whenStable();

    const picker = await getPicker();
    expect(getApi().displayText()).toBe('Select event date');
    expect(await picker.getDisplayText()).toContain('Select event date');
  });

  it('should format selected date using configured format', async () => {
    fixture.componentRef.setInput('zFormat', 'yyyy-MM-dd');
    component.writeValue(new Date(2026, 0, 2, 12, 0, 0));
    await fixture.whenStable();

    expect(getApi().displayText()).toBe('2026-01-02');
  });

  it('should normalize array date selection and notify CVA/output callbacks', () => {
    const hideSpy = setPopoverDirectiveStub();
    const onChange = vi.fn();
    const onTouched = vi.fn();
    const emitSpy = vi.spyOn(component.dateChange, 'emit');
    const selectedDate = new Date(2026, 1, 14);

    component.registerOnChange(onChange);
    component.registerOnTouched(onTouched);
    getApi().onDateChange([selectedDate]);

    expect(component.value()?.toDateString()).toBe(selectedDate.toDateString());
    expect(onChange).toHaveBeenCalledWith(selectedDate);
    expect(onTouched).toHaveBeenCalledTimes(1);
    expect(emitSpy).toHaveBeenCalledWith(selectedDate);
    expect(hideSpy).toHaveBeenCalledTimes(1);
  });

  it('component harness should find the trigger after placeholder and selected-date label changes', async () => {
    const hideSpy = setPopoverDirectiveStub();
    fixture.componentRef.setInput('placeholder', 'Pick a date');
    fixture.componentRef.setInput('zFormat', 'yyyy-MM-dd');
    await fixture.whenStable();

    const picker = await getPicker();
    expect(await picker.getDisplayText()).toContain('Pick a date');
    expect(await picker.getAriaLabel()).toBe('Pick a date');

    getApi().onDateChange(new Date(2026, 3, 21));
    await fixture.whenStable();

    expect(await picker.getDisplayText()).toContain('2026-04-21');
    expect(await picker.getAriaLabel()).toBe('Selected date 2026-04-21');
    expect(hideSpy).toHaveBeenCalledTimes(1);
  });

  it('starts the trigger name with the field label, with or without a date', async () => {
    setPopoverDirectiveStub();
    fixture.componentRef.setInput('label', 'end date');
    fixture.componentRef.setInput('placeholder', 'Pick a date');
    fixture.componentRef.setInput('zFormat', 'yyyy-MM-dd');
    await fixture.whenStable();

    const picker = await getPicker();
    expect(await picker.getAriaLabel()).toBe('end date, Pick a date');

    getApi().onDateChange(new Date(2026, 3, 21));
    await fixture.whenStable();

    expect(await picker.getAriaLabel()).toBe('end date, 2026-04-21');
  });

  it('should map empty date arrays to null and still notify consumers', () => {
    const hideSpy = setPopoverDirectiveStub();
    const onChange = vi.fn();
    const emitSpy = vi.spyOn(component.dateChange, 'emit');

    component.registerOnChange(onChange);
    getApi().onDateChange([]);

    expect(component.value()).toBeNull();
    expect(onChange).toHaveBeenCalledWith(null);
    expect(emitSpy).toHaveBeenCalledWith(null);
    expect(hideSpy).toHaveBeenCalledTimes(1);
  });

  it('should reset calendar navigation when popover becomes visible', () => {
    vi.useFakeTimers();
    const resetSpy = setCalendarStub();

    getApi().onPopoverVisibilityChange(true);
    expect(component.isOpen()).toBe(true);
    expect(resetSpy).not.toHaveBeenCalled();

    vi.runAllTimers();
    expect(resetSpy).toHaveBeenCalledTimes(1);
  });

  it('should not reset calendar navigation when the popover closes before it renders', () => {
    vi.useFakeTimers();
    const resetSpy = setCalendarStub();

    getApi().onPopoverVisibilityChange(true);
    getApi().onPopoverVisibilityChange(false);
    vi.runAllTimers();

    expect(resetSpy).not.toHaveBeenCalled();
  });

  it('should not reset calendar navigation when popover stays hidden', () => {
    const resetSpy = setCalendarStub();

    getApi().onPopoverVisibilityChange(false);

    expect(component.isOpen()).toBe(false);
    expect(resetSpy).not.toHaveBeenCalled();
  });

  it('should propagate disabled state to trigger button', async () => {
    component.setDisabledState(true);
    await fixture.whenStable();

    const picker = await getPicker();
    expect(await picker.isDisabled()).toBe(true);
  });

  describe('clearable', () => {
    it('should not render a clear button by default even when populated', async () => {
      component.writeValue(new Date(2026, 5, 20));
      await fixture.whenStable();

      const picker = await getPicker();
      expect(await picker.hasClearButton()).toBe(false);
    });

    it('should swap the calendar icon for the clear button when populated', async () => {
      fixture.componentRef.setInput('clearable', true);
      component.writeValue(null);
      await fixture.whenStable();

      const picker = await getPicker();
      expect(await picker.isCalendarIconVisible()).toBe(true);

      component.writeValue(new Date(2026, 5, 20));
      await fixture.whenStable();

      expect(await picker.hasClearButton()).toBe(true);
      expect(await picker.isCalendarIconVisible()).toBe(false);
    });

    it('should not render a clear button when clearable but empty', async () => {
      fixture.componentRef.setInput('clearable', true);
      component.writeValue(null);
      await fixture.whenStable();

      const picker = await getPicker();
      expect(await picker.hasClearButton()).toBe(false);
    });

    it('should render an accessible clear button when clearable and populated', async () => {
      fixture.componentRef.setInput('clearable', true);
      component.writeValue(new Date(2026, 5, 20));
      await fixture.whenStable();

      const picker = await getPicker();
      expect(await picker.hasClearButton()).toBe(true);
      expect(await picker.getClearButtonLabel()).toBe('clear date');
      expect(await picker.clearButtonHasPointerCursor()).toBe(true);
    });

    it('should close the open popover when Escape comes from the clear button', async () => {
      fixture.componentRef.setInput('clearable', true);
      component.writeValue(new Date(2026, 5, 20));
      await fixture.whenStable();

      const picker = await getPicker();
      await picker.open();
      await fixture.whenStable();
      await new Promise<void>((resolve) => setTimeout(resolve));
      expect(await picker.isOpen()).toBe(true);

      await picker.dispatchEscapeFromClearButton();
      await fixture.whenStable();

      expect(await picker.isOpen()).toBe(false);
      expect(component.value()).not.toBeNull();
    });

    it('should use the configured clear label', async () => {
      fixture.componentRef.setInput('clearable', true);
      fixture.componentRef.setInput('clearLabel', 'clear end date');
      component.writeValue(new Date(2026, 5, 20));
      await fixture.whenStable();

      const picker = await getPicker();
      expect(await picker.getClearButtonLabel()).toBe('clear end date');
    });

    it('should hide the clear button while disabled', async () => {
      fixture.componentRef.setInput('clearable', true);
      component.writeValue(new Date(2026, 5, 20));
      component.setDisabledState(true);
      await fixture.whenStable();

      const picker = await getPicker();
      expect(await picker.hasClearButton()).toBe(false);
    });

    it('should clear the value and notify CVA/output callbacks without opening the popover', async () => {
      fixture.componentRef.setInput('clearable', true);
      fixture.componentRef.setInput('placeholder', 'Same night (optional)');
      component.writeValue(new Date(2026, 5, 20));
      await fixture.whenStable();

      const onChange = vi.fn();
      const onTouched = vi.fn();
      const emitSpy = vi.spyOn(component.dateChange, 'emit');
      component.registerOnChange(onChange);
      component.registerOnTouched(onTouched);

      const picker = await getPicker();
      await picker.clear();
      await fixture.whenStable();

      expect(component.value()).toBeNull();
      expect(onChange).toHaveBeenCalledWith(null);
      expect(onTouched).toHaveBeenCalledTimes(1);
      expect(emitSpy).toHaveBeenCalledWith(null);
      expect(component.isOpen()).toBe(false);
      expect(await picker.hasClearButton()).toBe(false);
      expect(await picker.getDisplayText()).toContain('Same night (optional)');
    });

    it('should hand focus to the trigger after clearing so keyboard users are not dropped', async () => {
      fixture.componentRef.setInput('clearable', true);
      component.writeValue(new Date(2026, 5, 20));
      await fixture.whenStable();

      const picker = await getPicker();
      await picker.clear();
      await fixture.whenStable();

      expect(await picker.isTriggerFocused()).toBe(true);
    });
  });

  it('focus() moves focus to the trigger', async () => {
    const picker = await getPicker();
    expect(await picker.isTriggerFocused()).toBe(false);

    component.focus();

    expect(await picker.isTriggerFocused()).toBe(true);
  });

  it('puts aria-invalid and aria-describedby on the focusable trigger', async () => {
    fixture.componentRef.setInput('ariaInvalid', true);
    fixture.componentRef.setInput('ariaDescribedBy', 'some-error');
    await fixture.whenStable();

    const picker = await getPicker();
    expect(await picker.isAriaInvalid()).toBe(true);
    expect(await picker.getAriaDescribedBy()).toBe('some-error');

    fixture.componentRef.setInput('ariaInvalid', false);
    fixture.componentRef.setInput('ariaDescribedBy', '');
    await fixture.whenStable();

    expect(await picker.isAriaInvalid()).toBe(false);
    expect(await picker.getAriaDescribedBy()).toBeNull();
  });

  describe('class routing', () => {
    @Component({
      imports: [BraDatePickerComponent],
      template: `
        <bra-date-picker
          class="mt-4 border"
          triggerClass="rounded-sm border-border px-3"
          clearable
          [value]="value"
        />
      `,
    })
    class HostComponent {
      readonly value = new Date(2026, 0, 2);
    }

    let hostFixture: ComponentFixture<HostComponent>;

    const getHostPicker = (): Promise<BraDatePickerComponentHarness> =>
      TestbedHarnessEnvironment.loader(hostFixture).getHarness(
        BraDatePickerComponentHarness,
      );

    beforeEach(async () => {
      hostFixture = TestBed.createComponent(HostComponent);
      await hostFixture.whenStable();
    });

    it('keeps host classes off the trigger so the box is not drawn twice', async () => {
      const picker = await getHostPicker();
      const host = await picker.host();

      expect(await host.hasClass('mt-4')).toBe(true);
      expect(await host.hasClass('block')).toBe(true);
      expect(await picker.triggerHasClass('mt-4')).toBe(false);
    });

    it('applies triggerClass to the trigger button', async () => {
      const picker = await getHostPicker();

      expect(await picker.triggerHasClass('rounded-sm')).toBe(true);
      expect(await picker.triggerHasClass('border-border')).toBe(true);
      expect(await (await picker.host()).hasClass('rounded-sm')).toBe(false);
    });

    it('does not add extra right padding when clearable, so the icon lines up with non-clearable pickers', async () => {
      const picker = await getHostPicker();

      expect(await picker.triggerHasClass('px-3')).toBe(true);
      expect(await picker.triggerHasClass('pr-10')).toBe(false);
    });
  });
});
