import '../../../../../test-setup';
import {ChangeDetectionStrategy, Component, signal} from '@angular/core';
import {type HarnessLoader} from '@angular/cdk/testing';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {type ComponentFixture, TestBed} from '@angular/core/testing';
import {By} from '@angular/platform-browser';
import {vi} from 'vitest';
import {ZardSelectItemComponent} from './select-item.component';
import {ZardSelectItemComponentHarness} from './select-item.component.harness';

interface SelectHostMock {
  selectedValue(): string[];
  selectItem(value: string, label: string): void;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <z-select-item
      [zValue]="value()"
      [zDisabled]="disabled()"
      [class]="itemClass()"
    >
      {{ label() }}
    </z-select-item>
  `,
  imports: [ZardSelectItemComponent],
})
class SelectItemHostComponent {
  readonly value = signal('alpha');
  readonly label = signal('Alpha Label');
  readonly disabled = signal(false);
  readonly itemClass = signal('custom-item');
}

describe('ZardSelectItemComponent', () => {
  let fixture: ComponentFixture<SelectItemHostComponent>;
  let loader: HarnessLoader;
  let component: ZardSelectItemComponent;
  let selectHost: SelectHostMock;

  const getComponent = (): ZardSelectItemComponent =>
    fixture.debugElement.query(By.directive(ZardSelectItemComponent))
      .componentInstance as ZardSelectItemComponent;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [SelectItemHostComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(SelectItemHostComponent);
    await fixture.whenStable();
    loader = TestbedHarnessEnvironment.loader(fixture);
    component = getComponent();

    selectHost = {
      selectedValue: vi.fn(() => []),
      selectItem: vi.fn(),
    };
    component.setSelectHost(selectHost);
  });

  it('should delegate click to select host with value and label', async () => {
    const harness = await loader.getHarness(ZardSelectItemComponentHarness);
    await harness.click();

    expect(selectHost.selectItem).toHaveBeenCalledWith('alpha', 'Alpha Label');
  });

  it('should ignore click when disabled and set data-disabled attribute', async () => {
    fixture.componentInstance.disabled.set(true);
    await fixture.whenStable();
    const harness = await loader.getHarness(ZardSelectItemComponentHarness);

    await harness.click();

    expect(await harness.isDisabled()).toBe(true);
    expect(selectHost.selectItem).not.toHaveBeenCalled();
  });

  it('should set data-selected when current value is selected', async () => {
    selectHost.selectedValue = vi.fn(() => ['alpha']);
    component.setSelectHost(selectHost);
    await fixture.whenStable();
    const harness = await loader.getHarness(ZardSelectItemComponentHarness);

    expect(await harness.isSelected()).toBe(true);
  });

  it('should fallback to false selected state when no select host is attached', async () => {
    const localFixture = TestBed.createComponent(SelectItemHostComponent);
    await localFixture.whenStable();
    const localComponent = localFixture.debugElement.query(
      By.directive(ZardSelectItemComponent),
    ).componentInstance as ZardSelectItemComponent;

    const isSelected = (
      localComponent as unknown as {isSelected: () => boolean}
    ).isSelected;
    expect(isSelected()).toBe(false);
  });

  it('should use compact stroke width branch for selected icon', async () => {
    const strokeWidth = (component as unknown as {strokeWidth: () => number})
      .strokeWidth;

    component.zMode.set('compact');
    await fixture.whenStable();
    expect(strokeWidth()).toBe(3);

    component.zMode.set('normal');
    await fixture.whenStable();
    expect(strokeWidth()).toBe(2);
  });

  it('should resolve label from innerText and fallback to empty string', async () => {
    const innerTextFixture = TestBed.createComponent(SelectItemHostComponent);
    await innerTextFixture.whenStable();
    const innerTextComponent = innerTextFixture.debugElement.query(
      By.directive(ZardSelectItemComponent),
    ).componentInstance as ZardSelectItemComponent;
    const innerTextElement = innerTextComponent.elementRef.nativeElement;

    Object.defineProperty(innerTextElement, 'textContent', {
      get: () => null,
      configurable: true,
    });
    Object.defineProperty(innerTextElement, 'innerText', {
      get: () => '  From innerText  ',
      configurable: true,
    });
    expect(innerTextComponent.label()).toBe('From innerText');

    const emptyFixture = TestBed.createComponent(SelectItemHostComponent);
    await emptyFixture.whenStable();
    const emptyComponent = emptyFixture.debugElement.query(
      By.directive(ZardSelectItemComponent),
    ).componentInstance as ZardSelectItemComponent;
    const emptyElement = emptyComponent.elementRef.nativeElement;

    Object.defineProperty(emptyElement, 'textContent', {
      get: () => null,
      configurable: true,
    });
    Object.defineProperty(emptyElement, 'innerText', {
      get: () => null,
      configurable: true,
    });
    expect(emptyComponent.label()).toBe('');
  });
});
