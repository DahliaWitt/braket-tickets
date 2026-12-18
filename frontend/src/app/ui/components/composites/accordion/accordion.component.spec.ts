import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  signal,
} from '@angular/core';
import {TestBed} from '@angular/core/testing';

import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardButtonComponentHarness} from '@ui/components/primitives/button/button.component.harness';
import {ZardInputDirective} from '@ui/components/primitives/input/input.directive';
import {ZardInputHarness} from '@ui/components/primitives/input/input.harness';
import {
  ZardAccordionComponent,
  ZardAccordionContentDirective,
  ZardAccordionItemComponent,
} from './accordion.component';
import {
  ZardAccordionHarness,
  ZardAccordionItemHarness,
} from './accordion.component.harness';

const lifecycle = {created: 0, destroyed: 0};

@Component({
  selector: 'app-test-heavy-body',
  template: `heavy body`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class HeavyBodyComponent {
  constructor() {
    lifecycle.created++;
    inject(DestroyRef).onDestroy(() => lifecycle.destroyed++);
  }
}

@Component({
  template: `
    <z-accordion
      [(zValue)]="open"
      [zCollapsible]="collapsible()"
      [zHeadingLevel]="2"
    >
      <z-accordion-item zValue="details">
        <span zAccordionTitle>details</span>
        <span zAccordionSummary>warehouse night vol. 4, sat, dec 15</span>
        <ng-template zAccordionContent>
          <app-test-heavy-body />
        </ng-template>
      </z-accordion-item>
      <z-accordion-item zValue="tickets" [zHeadingLevel]="3">
        <span zAccordionTitle>tickets</span>
        <span zAccordionSummary>3 tiers, 150 tickets total</span>
        <span zAccordionMeta>150</span>
        <input zInput aria-label="total tickets" />
      </z-accordion-item>
      <z-accordion-item zValue="locked" zDisabled>
        <span zAccordionTitle>locked</span>
      </z-accordion-item>
    </z-accordion>
  `,
  imports: [
    ZardAccordionComponent,
    ZardAccordionItemComponent,
    ZardAccordionContentDirective,
    ZardInputDirective,
    HeavyBodyComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class GroupHostComponent {
  readonly open = signal<string | null>(null);
  readonly collapsible = signal(true);
}

@Component({
  template: `
    <z-accordion-item zVariant="row" [(zOpen)]="open">
      <div zAccordionLeading>
        <button z-button type="button" (click)="moves.set(moves() + 1)">
          move up
        </button>
      </div>
      <span zAccordionTitle>Regular</span>
      <span zAccordionSummary>Standard admission</span>
      <span zAccordionMeta>$25.00</span>
      <p>tier form</p>
    </z-accordion-item>
  `,
  imports: [ZardAccordionItemComponent, ZardButtonComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class StandaloneHostComponent {
  readonly open = signal(false);
  readonly moves = signal(0);
}

@Component({
  template: `
    <z-accordion [(zValue)]="section">
      <z-accordion-item zValue="tickets">
        <span zAccordionTitle>tickets</span>
        <z-accordion-item class="advanced">
          <span zAccordionTitle>advanced</span>
          advanced body
        </z-accordion-item>
        <ng-template zAccordionContent>
          <z-accordion [(zValue)]="tier" zVariant="row" [zHeadingLevel]="3">
            <z-accordion-item zValue="regular">
              <span zAccordionTitle>Regular</span>
            </z-accordion-item>
            <z-accordion-item zValue="supporter">
              <span zAccordionTitle>Supporter</span>
            </z-accordion-item>
          </z-accordion>
        </ng-template>
      </z-accordion-item>
    </z-accordion>
  `,
  imports: [
    ZardAccordionComponent,
    ZardAccordionItemComponent,
    ZardAccordionContentDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class NestedHostComponent {
  readonly section = signal<string | null>('tickets');
  readonly tier = signal<string | null>(null);
}

async function setupGroup() {
  lifecycle.created = 0;
  lifecycle.destroyed = 0;
  TestBed.configureTestingModule({imports: [GroupHostComponent]});
  const fixture = TestBed.createComponent(GroupHostComponent);
  await fixture.whenStable();
  const loader = TestbedHarnessEnvironment.loader(fixture);
  const accordion = await loader.getHarness(ZardAccordionHarness);
  return {fixture, host: fixture.componentInstance, accordion};
}

async function setupStandalone() {
  TestBed.configureTestingModule({imports: [StandaloneHostComponent]});
  const fixture = TestBed.createComponent(StandaloneHostComponent);
  await fixture.whenStable();
  const loader = TestbedHarnessEnvironment.loader(fixture);
  const item = await loader.getHarness(ZardAccordionItemHarness);
  return {fixture, host: fixture.componentInstance, item};
}

describe('ZardAccordionComponent', () => {
  it('renders projected title, summary and meta', async () => {
    const {accordion} = await setupGroup();
    const tickets = await accordion.getItem({value: 'tickets'});

    expect(await tickets.getTitle()).toBe('tickets');
    expect(await tickets.getSummary()).toBe('3 tiers, 150 tickets total');
    expect(await tickets.getMeta()).toBe('150');
  });

  it('starts closed and keeps one item open at a time', async () => {
    const {accordion} = await setupGroup();
    expect(await accordion.getExpandedValues()).toEqual([]);

    await (await accordion.getItem({title: 'details'})).toggle();
    expect(await accordion.getExpandedValues()).toEqual(['details']);

    await (await accordion.getItem({title: 'tickets'})).toggle();
    expect(await accordion.getExpandedValues()).toEqual(['tickets']);
  });

  it('closes the open item when clicked again', async () => {
    const {accordion, host} = await setupGroup();
    const details = await accordion.getItem({value: 'details'});

    await details.expand();
    await details.toggle();

    expect(await details.isExpanded()).toBe(false);
    expect(host.open()).toBeNull();
  });

  it('keeps the open item open when zCollapsible is false', async () => {
    const {accordion, host, fixture} = await setupGroup();
    host.collapsible.set(false);
    await fixture.whenStable();
    const details = await accordion.getItem({value: 'details'});

    await details.toggle();
    await details.toggle();

    expect(await details.isExpanded()).toBe(true);
  });

  it('follows the parent-controlled value and writes clicks back', async () => {
    const {accordion, host, fixture} = await setupGroup();

    host.open.set('tickets');
    await fixture.whenStable();
    expect(await accordion.getExpandedValues()).toEqual(['tickets']);

    await (await accordion.getItem({value: 'details'})).toggle();
    expect(host.open()).toBe('details');
  });

  it('uses a native button trigger linked to a labelled region', async () => {
    const {accordion} = await setupGroup();

    for (const item of await accordion.getItems()) {
      expect(await item.getTriggerTagName()).toBe('button');
      expect(await item.hasLinkedRegion()).toBe(true);
    }
  });

  it('wraps triggers in headings from the group level, with per-item override', async () => {
    const {accordion} = await setupGroup();

    expect(
      await (await accordion.getItem({value: 'details'})).getHeadingLevel(),
    ).toBe(2);
    expect(
      await (await accordion.getItem({value: 'tickets'})).getHeadingLevel(),
    ).toBe(3);
  });

  it('does not open a disabled item', async () => {
    const {accordion} = await setupGroup();
    const locked = await accordion.getItem({value: 'locked'});

    expect(await locked.isDisabled()).toBe(true);
    await locked.toggle();
    expect(await locked.isExpanded()).toBe(false);
  });

  it('creates lazy content on open and destroys it on close', async () => {
    const {accordion} = await setupGroup();
    const details = await accordion.getItem({value: 'details'});

    expect(lifecycle.created).toBe(0);
    expect(await details.getPanelText()).toBe('');

    await details.expand();
    expect(lifecycle.created).toBe(1);
    expect(await details.getPanelText()).toContain('heavy body');

    await details.collapse();
    expect(lifecycle.destroyed).toBe(1);
    expect(await details.getPanelText()).toBe('');
  });

  it('hides eager content while closed and keeps its DOM state', async () => {
    const {accordion} = await setupGroup();
    const tickets = await accordion.getItem({value: 'tickets'});

    expect(await tickets.isPanelVisible()).toBe(false);

    await tickets.expand();
    expect(await tickets.isPanelVisible()).toBe(true);
    const input = await tickets.getHarness(ZardInputHarness);
    await input.setValue('150');

    await tickets.collapse();
    expect(await tickets.isPanelVisible()).toBe(false);
    await tickets.expand();
    expect(await (await tickets.getHarness(ZardInputHarness)).getValue()).toBe(
      '150',
    );
  });
});

describe('nested accordions', () => {
  async function setupNested() {
    TestBed.configureTestingModule({imports: [NestedHostComponent]});
    const fixture = TestBed.createComponent(NestedHostComponent);
    await fixture.whenStable();
    const loader = TestbedHarnessEnvironment.loader(fixture);
    return {fixture, host: fixture.componentInstance, loader};
  }

  it('keeps an item inside another item body out of the outer group', async () => {
    const {loader, host} = await setupNested();
    const advanced = await loader.getHarness(
      ZardAccordionItemHarness.with({title: 'advanced'}),
    );

    await advanced.toggle();

    expect(await advanced.isExpanded()).toBe(true);
    expect(host.section()).toBe('tickets');
  });

  it('runs an inner group independently of the outer one', async () => {
    const {loader, host} = await setupNested();
    const supporter = await loader.getHarness(
      ZardAccordionItemHarness.with({value: 'supporter'}),
    );

    await supporter.toggle();

    expect(host.tier()).toBe('supporter');
    expect(host.section()).toBe('tickets');
    const tickets = await loader.getHarness(
      ZardAccordionItemHarness.with({value: 'tickets'}),
    );
    expect(await tickets.isExpanded()).toBe(true);
    expect(await tickets.getHeadingLevel()).toBeNull();
    expect(await supporter.getHeadingLevel()).toBe(3);

    const outer = await loader.getHarness(ZardAccordionHarness);
    expect(await outer.getExpandedValues()).toEqual(['tickets']);
    expect(
      await Promise.all(
        (await outer.getItems()).map((item) => item.getValue()),
      ),
    ).toEqual(['tickets']);
    await expect(outer.getItem({value: 'supporter'})).rejects.toThrow();
    await expect(outer.getItem({title: 'advanced'})).rejects.toThrow();
  });
});

describe('ZardAccordionItemComponent (standalone)', () => {
  it('toggles its own zOpen model', async () => {
    const {item, host} = await setupStandalone();

    expect(await item.isExpanded()).toBe(false);
    await item.toggle();
    expect(await item.isExpanded()).toBe(true);
    expect(host.open()).toBe(true);
  });

  it('opens when the parent sets zOpen', async () => {
    const {item, host, fixture} = await setupStandalone();

    host.open.set(true);
    await fixture.whenStable();

    expect(await item.isExpanded()).toBe(true);
    expect(await item.getPanelText()).toContain('tier form');
  });

  it('keeps leading controls outside the trigger', async () => {
    const {item, host} = await setupStandalone();
    const moveUp = await item.getHarness(
      ZardButtonComponentHarness.with({text: /move up/}),
    );

    await moveUp.click();

    expect(host.moves()).toBe(1);
    expect(await item.isExpanded()).toBe(false);
    expect(await item.getTitle()).toBe('Regular');
  });

  it('has no heading wrapper unless a level is set', async () => {
    const {item} = await setupStandalone();
    expect(await item.getHeadingLevel()).toBeNull();
  });
});
