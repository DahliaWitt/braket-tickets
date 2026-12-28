import '../../../../../test-setup';
import {ChangeDetectionStrategy, Component, signal} from '@angular/core';
import {type ComponentFixture, TestBed} from '@angular/core/testing';
import {ComponentHarness, type HarnessLoader} from '@angular/cdk/testing';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {ZardCardComponent} from './card.component';
import {ZardCardComponentHarness} from './card.component.harness';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <z-card
      [zTitle]="'Primary Title'"
      [zDescription]="'Primary Description'"
      [zAction]="'Manage'"
      [zActionAriaLabel]="actionAriaLabel()"
      (zActionClick)="onActionClick()"
    >
      <div>Primary content</div>
      <div card-footer>Primary footer</div>
    </z-card>

    <z-card>
      <div>Secondary content</div>
    </z-card>
  `,
  imports: [ZardCardComponent],
})
class CardHarnessHostComponent {
  readonly actionAriaLabel = signal<string | undefined>(undefined);
  readonly actionClicks = signal(0);

  onActionClick(): void {
    this.actionClicks.update((value) => value + 1);
  }
}

class CardActionHarness extends ComponentHarness {
  static hostSelector = '[data-slot="card-action"]';

  async getAriaLabel(): Promise<string | null> {
    return (await this.host()).getAttribute('aria-label');
  }

  async click(): Promise<void> {
    await (await this.host()).click();
  }
}

describe('ZardCardComponentHarness', () => {
  let fixture: ComponentFixture<CardHarnessHostComponent>;
  let component: CardHarnessHostComponent;
  let loader: HarnessLoader;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [CardHarnessHostComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(CardHarnessHostComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
    loader = TestbedHarnessEnvironment.loader(fixture);
  });

  it('should read title and text content through harness', async () => {
    const cards = await loader.getAllHarnesses(ZardCardComponentHarness);

    expect(cards).toHaveLength(2);
    expect(await cards[0].getTitleText()).toContain('Primary Title');
    expect(await cards[0].getText()).toContain('Primary content');
  });

  it('should return empty title text when no title is rendered', async () => {
    const cards = await loader.getAllHarnesses(ZardCardComponentHarness);

    expect(await cards[1].getTitleText()).toBe('');
    expect(await cards[1].getText()).toContain('Secondary content');
  });

  it('should use action text as fallback aria-label and allow overrides', async () => {
    const action = await loader.getHarness(CardActionHarness);
    expect(await action.getAriaLabel()).toBe('Manage');

    component.actionAriaLabel.set('Open management panel');
    await fixture.whenStable();

    expect(await action.getAriaLabel()).toBe('Open management panel');
  });

  it('should emit action click events', async () => {
    const action = await loader.getHarness(CardActionHarness);
    await action.click();
    await action.click();

    expect(component.actionClicks()).toBe(2);
  });
});
