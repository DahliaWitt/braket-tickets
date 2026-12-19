import {LiveAnnouncer} from '@angular/cdk/a11y';
import {
  ChangeDetectionStrategy,
  Component,
  provideZonelessChangeDetection,
  signal,
  viewChild,
} from '@angular/core';
import {type ComponentFixture, TestBed} from '@angular/core/testing';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {BraAlertDialogComponentHarness} from '@ui/components/composites/alert-dialog/alert-dialog.component.harness';
import {BraAlertDialogService} from '@ui/components/composites/alert-dialog/alert-dialog.service';
import {
  CLASSIC_TICKET_TIER_PRESET,
  type TicketTierPreset,
  type TicketTierValidationError,
} from '@shared/domain/ticket-tier';
import {type EventVisibility} from '@shared/domain/event-visibility';
import {
  createTicketTierDrafts,
  type TicketTierDraft,
} from '../event-editor.form-model';
import {
  EventTicketTiersEditorComponent,
  IN_USE_TIER_DELETE_REASON,
  LAST_TIER_DELETE_REASON,
  type TicketTierStatsById,
} from './ticket-tiers-editor.component';
import {EventTicketTiersEditorHarness} from './ticket-tiers-editor.component.harness';

const PRESETS: TicketTierPreset[] = [
  {
    id: 'two-step',
    name: 'Early + Door',
    description: 'A cheaper early tier and a door price.',
    tiers: [
      {name: 'Early', pricing: {kind: 'fixed', priceCents: 1000}, limit: 50},
      {name: 'Door', pricing: {kind: 'fixed', priceCents: 1500}},
    ],
  },
  {
    id: 'pwyc',
    name: 'Pay what you can',
    description: 'One open range.',
    tiers: [{name: 'Pay what you can', pricing: {kind: 'range', minCents: 0}}],
  },
];

@Component({
  imports: [EventTicketTiersEditorComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-event-ticket-tiers-editor
      [(tiers)]="tiers"
      [(openTierKey)]="openTierKey"
      [tierStats]="tierStats()"
      [errors]="errors()"
      [hasUnsavedChanges]="hasUnsavedChanges()"
      [presets]="presets()"
      [totalTickets]="totalTickets()"
      [saveAttempted]="saveAttempted()"
      [eventVisibility]="eventVisibility()"
      inputClasses="input"
      errorClasses="input-error"
    />
  `,
})
class HostComponent {
  readonly tiers = signal<TicketTierDraft[]>(
    createTicketTierDrafts([
      {
        id: 'regular',
        name: 'Regular',
        description: 'Standard admission',
        pricing: {kind: 'fixed', priceCents: 2000},
      },
      {
        id: 'community',
        name: 'Community',
        pricing: {kind: 'range', minCents: 0, maxCents: 1000},
        limit: 20,
      },
    ]),
  );
  readonly openTierKey = signal<string | null>(null);
  readonly tierStats = signal<TicketTierStatsById>({
    regular: {soldCount: 0, canRemove: true},
    community: {soldCount: 20, canRemove: false},
  });
  readonly errors = signal<readonly TicketTierValidationError[]>([]);
  readonly hasUnsavedChanges = signal(false);
  readonly presets = signal<readonly TicketTierPreset[]>(PRESETS);
  readonly totalTickets = signal<string | number | null>('100');
  readonly saveAttempted = signal(false);
  readonly eventVisibility = signal<EventVisibility>('public');
  readonly editor = viewChild.required(EventTicketTiersEditorComponent);
}

describe('EventTicketTiersEditorComponent', () => {
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;
  let harness: EventTicketTiersEditorHarness;
  let alertDialogMock: {confirm: ReturnType<typeof vi.fn>};
  let announce: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    alertDialogMock = {confirm: vi.fn()};
    await TestBed.configureTestingModule({
      imports: [HostComponent],
      providers: [
        provideZonelessChangeDetection(),
        {provide: BraAlertDialogService, useValue: alertDialogMock},
      ],
    }).compileComponents();

    announce = vi
      .spyOn(TestBed.inject(LiveAnnouncer), 'announce')
      .mockResolvedValue();
    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
    harness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      EventTicketTiersEditorHarness,
    );
    await fixture.whenStable();
  });

  describe('rows', () => {
    it('starts with every row collapsed, showing name, subtext, price and sales', async () => {
      expect(await harness.getOpenTierIndex()).toBeNull();
      const [regular, community] = await harness.getTiers();

      expect(await regular.getTitle()).toBe('Regular');
      expect(await regular.getSummary()).toBe('Standard admission');
      expect(await regular.getRowPrice()).toBe('$20.00');
      expect(await regular.getRowSoldText()).toBe('0 sold');
      expect(await community.getSummary()).toBe('no subtext');
      expect(await community.getRowPrice()).toBe('free to $10.00');
      expect(await community.getRowSoldText()).toBe('20 of 20 sold');
    });

    it('repeats price and sales under the name for the phone layout', async () => {
      const [regular, community] = await harness.getTiers();
      expect(await regular.getCompactMeta()).toBe('$20.00 0 sold');
      expect(await community.getCompactMeta()).toBe(
        'free to $10.00 20 of 20 sold',
      );

      host.tiers.update(([first, second]) => [
        first,
        {...second, salesStopped: true},
      ]);
      await fixture.whenStable();
      expect(await community.getCompactMeta()).toBe(
        'free to $10.00 sales stopped, 20 of 20 sold',
      );
      expect(await community.getSummary()).toBe('no subtext');
    });

    it('opens one row at a time', async () => {
      const [regular, community] = await harness.getTiers();
      await regular.open();
      expect(await harness.getOpenTierIndex()).toBe(0);

      await community.open();
      expect(await regular.isOpen()).toBe(false);
      expect(await harness.getOpenTierIndex()).toBe(1);

      await community.done();
      expect(await harness.getOpenTierIndex()).toBeNull();
      expect(host.openTierKey()).toBeNull();
    });

    it('opens the row whose key the page sets, and reports the row the organizer opens', async () => {
      host.openTierKey.set('community');
      await fixture.whenStable();
      expect(await harness.getOpenTierIndex()).toBe(1);

      await (await harness.getTier(0)).open();
      expect(host.openTierKey()).toBe('regular');

      await (await harness.getTier(0)).close();
      expect(host.openTierKey()).toBeNull();
    });

    it('shows "untitled tier" for a blank name', async () => {
      await harness.addTier();
      expect(await (await harness.getTier(2)).getTitle()).toBe('untitled tier');
    });

    it('tells a blank price apart from one filled in wrong', async () => {
      const regular = await harness.getTier(0);
      await regular.setPrice('');
      await regular.close();
      expect(await regular.getRowPrice()).toBe('no price yet');

      await regular.setPrice('12.345');
      await regular.close();
      expect(await regular.getRowPrice()).toBe('fix the price');

      await regular.setPrice('12.50');
      await regular.close();
      expect(await regular.getRowPrice()).toBe('$12.50');
    });
  });

  describe('visibility', () => {
    it('shows no marker on rows that follow the event', async () => {
      for (const row of await harness.getTiers()) {
        expect(await row.getVisibilityMarker()).toBeNull();
      }
      expect(await harness.getVisibilityWarnings()).toEqual([]);
    });

    it('marks a collapsed row as vetted-to-buy or hidden, apart from sales stopped', async () => {
      host.tiers.update(([regular, community]) => [
        {...regular, visibility: 'public_viewable'},
        {...community, visibility: 'private', salesStopped: true},
      ]);
      await fixture.whenStable();
      const [regular, community] = await harness.getTiers();
      expect(await regular.getVisibilityMarker()).toEqual({
        text: 'vetted only',
        spoken: 'visibility: vetted only',
        active: true,
      });
      expect(await community.getVisibilityMarker()).toEqual({
        text: 'vetted only, hidden',
        spoken: 'visibility: vetted only, hidden',
        active: true,
      });
      expect(await community.getSummary()).toBe('no subtext');
      expect(await community.getRowSoldText()).toBe(
        'sales stopped, 20 of 20 sold',
      );
    });

    it('keeps a stored marker on a private event but says it has no effect', async () => {
      host.tiers.update(([regular, community]) => [
        {...regular, visibility: 'private'},
        community,
      ]);
      host.eventVisibility.set('private');
      await fixture.whenStable();
      expect(await (await harness.getTier(0)).getVisibilityMarker()).toEqual({
        text: 'vetted only, hidden (no effect now)',
        spoken: 'visibility: vetted only, hidden (no effect now)',
        active: false,
      });
    });

    it('updates markers live as the event visibility changes', async () => {
      host.tiers.update(([regular, community]) => [
        {...regular, visibility: 'public_viewable'},
        {...community, visibility: 'private'},
      ]);
      host.eventVisibility.set('public_viewable');
      await fixture.whenStable();
      const [regular, community] = await harness.getTiers();
      expect((await regular.getVisibilityMarker())?.text).toBe(
        'vetted only (no effect now)',
      );
      expect((await community.getVisibilityMarker())?.text).toBe(
        'vetted only, hidden',
      );

      host.eventVisibility.set('public');
      await fixture.whenStable();
      expect((await regular.getVisibilityMarker())?.text).toBe('vetted only');
    });

    it('writes a picked visibility to the bound draft, and passes the event visibility to the form', async () => {
      host.eventVisibility.set('public_viewable');
      await fixture.whenStable();
      const regular = await harness.getTier(0);
      expect(await regular.getVisibility()).toBe('public');
      const form = await regular.form();
      expect(
        (await form.getVisibilityChoices()).map((choice) => choice.moot),
      ).toEqual([false, true, false]);
      await regular.setVisibility('private');
      expect(host.tiers()[0].visibility).toBe('private');
    });

    it('adds new tiers following the event', async () => {
      await harness.addTier();
      expect(host.tiers()[2].visibility).toBe('public');
      expect(await (await harness.getTier(2)).getVisibility()).toBe('public');
    });

    it('keeps visibility through delete and undo', async () => {
      host.tiers.update(([regular, community]) => [
        {...regular, visibility: 'private'},
        community,
      ]);
      await fixture.whenStable();
      await (await harness.getTier(0)).remove();
      await harness.undoRemove();
      await fixture.whenStable();
      expect(host.tiers()[0].visibility).toBe('private');
    });

    it('keeps visibility on a saved tier the server refused to drop', async () => {
      host.tiers.update(([regular, community]) => [
        {...regular, visibility: 'public_viewable'},
        community,
      ]);
      await fixture.whenStable();
      await (await harness.getTier(0)).remove();
      host.editor().restoreRemovedTiers(['regular']);
      await fixture.whenStable();
      expect(host.tiers()[0]).toMatchObject({
        id: 'regular',
        visibility: 'public_viewable',
      });
    });

    it('carries visibility from a preset and keeps it on tiers a preset keeps', async () => {
      host.tiers.update(([regular, community]) => [
        regular,
        {...community, visibility: 'private'},
      ]);
      host.presets.set([
        {
          id: 'members',
          name: 'Members + Door',
          description: 'A vetted-only tier and a door price.',
          tiers: [
            {
              name: 'Members',
              pricing: {kind: 'fixed', priceCents: 1000},
              visibility: 'public_viewable',
            },
            {name: 'Door', pricing: {kind: 'fixed', priceCents: 1500}},
          ],
        },
      ]);
      await fixture.whenStable();
      await harness.applyPreset('Members + Door');
      const config = alertDialogMock.confirm.mock.calls[0][0] as {
        zOnOk: () => void;
      };
      config.zOnOk();
      await fixture.whenStable();
      expect(host.tiers().map((tier) => [tier.name, tier.visibility])).toEqual([
        ['Community', 'private'],
        ['Members', 'public_viewable'],
        ['Door', 'public'],
      ]);
    });

    it('warns when a public event leaves nothing for people who are not vetted to buy', async () => {
      host.tiers.update(([regular, community]) => [
        {...regular, visibility: 'public_viewable'},
        community,
      ]);
      await fixture.whenStable();
      expect(await harness.getVisibilityWarnings()).toEqual([]);

      host.tiers.update(([regular, community]) => [
        regular,
        {...community, salesStopped: true},
      ]);
      await fixture.whenStable();
      const [warning] = await harness.getVisibilityWarnings();
      expect(warning.id).toBe('none-buyable');
      expect(warning.text).toContain('make the event publicly viewable');
      const warnings = await harness.getVisibilityWarningsHarness();
      expect(await warnings.getAccessLinkLabels()).toEqual([
        '[ go to who can buy ]',
      ]);

      host.eventVisibility.set('public_viewable');
      await fixture.whenStable();
      expect(await harness.getVisibilityWarnings()).toEqual([]);
    });

    it('warns when every tier is hidden, and never on a private event', async () => {
      host.tiers.update((tiers) =>
        tiers.map((tier) => ({...tier, visibility: 'private' as const})),
      );
      await fixture.whenStable();
      expect(
        (await harness.getVisibilityWarnings()).map((warning) => warning.id),
      ).toEqual(['all-hidden']);

      host.eventVisibility.set('public_viewable');
      await fixture.whenStable();
      expect(
        (await harness.getVisibilityWarnings()).map((warning) => warning.id),
      ).toEqual(['all-hidden']);

      host.eventVisibility.set('private');
      await fixture.whenStable();
      expect(await harness.getVisibilityWarnings()).toEqual([]);
    });

    it('asks the page to show who can buy from a warning', async () => {
      let requests = 0;
      host.editor().goToAccess.subscribe(() => requests++);
      host.tiers.update((tiers) =>
        tiers.map((tier) => ({...tier, visibility: 'private' as const})),
      );
      await fixture.whenStable();
      await (await harness.getVisibilityWarningsHarness()).goToAccess();
      expect(requests).toBe(1);
    });
  });

  describe('reordering', () => {
    it('names each arrow after its tier and disables moves past either end', async () => {
      const [first, second] = await harness.getTiers();
      expect(await first.getMoveUpLabel()).toBe('move Regular up');
      expect(await second.getMoveDownLabel()).toBe('move Community down');
      expect(await first.isMoveUpDisabled()).toBe(true);
      expect(await second.isMoveDownDisabled()).toBe(true);
    });

    it('keeps keyboard focus on the moved row, switching arrows at either end', async () => {
      await (await harness.getTier(1)).moveUp();
      await fixture.whenStable();
      expect(await (await harness.getTier(0)).getFocusedMoveButton()).toBe(
        'down',
      );

      await (await harness.getTier(0)).moveDown();
      await fixture.whenStable();
      expect(await (await harness.getTier(1)).getFocusedMoveButton()).toBe(
        'up',
      );
    });

    it('moves a collapsed row and leaves the open row open on its own tier', async () => {
      await (await harness.getTier(0)).open();

      await (await harness.getTier(1)).moveUp();

      expect(await harness.getTierNames()).toEqual(['Community', 'Regular']);
      expect(host.tiers().map((tier) => tier.id)).toEqual([
        'community',
        'regular',
      ]);
      expect(host.openTierKey()).toBe('regular');
      expect(await harness.getOpenTierIndex()).toBe(1);

      await (await harness.getTier(0)).moveDown();
      expect(await harness.getTierNames()).toEqual(['Regular', 'Community']);
      expect(await harness.getOpenTierIndex()).toBe(0);
    });
  });

  describe('adding and deleting', () => {
    it('adds a blank fixed-price tier at the end and opens it', async () => {
      await harness.addTier();

      expect(await harness.getTierCount()).toBe(3);
      expect(await harness.getOpenTierIndex()).toBe(2);
      expect(host.openTierKey()).toBe(host.tiers()[2].key);
      const added = await harness.getTier(2);
      expect(await added.getName()).toBe('');
      expect(await added.getPricingKind()).toBe('fixed');
      expect(host.tiers()[2]).toMatchObject({salesStopped: false});
      expect(host.tiers()[2].id).toBeUndefined();
    });

    it('says why a tier cannot be deleted instead of hiding delete silently', async () => {
      // 0 sold after a refund, but tickets or holds still reference it.
      host.tierStats.set({
        regular: {soldCount: 0, canRemove: true},
        community: {soldCount: 0, canRemove: false},
      });
      await fixture.whenStable();
      expect(await (await harness.getTier(0)).getDeleteBlockedReason()).toBe(
        null,
      );
      expect(await (await harness.getTier(1)).getDeleteBlockedReason()).toBe(
        IN_USE_TIER_DELETE_REASON,
      );

      await (await harness.getTier(0)).remove();
      expect(await (await harness.getTier(0)).getDeleteBlockedReason()).toBe(
        IN_USE_TIER_DELETE_REASON,
      );
      host.tierStats.set({community: {soldCount: 0, canRemove: true}});
      await fixture.whenStable();
      expect(await (await harness.getTier(0)).getDeleteBlockedReason()).toBe(
        LAST_TIER_DELETE_REASON,
      );
    });

    it('offers delete for an unsaved tier', async () => {
      host.tierStats.set({
        regular: {soldCount: 4, canRemove: false},
        community: {soldCount: 20, canRemove: false},
      });
      await harness.addTier();
      expect(await (await harness.getTier(2)).isDeleteOffered()).toBe(true);
    });

    it('clears the open key when the open tier is deleted', async () => {
      const regular = await harness.getTier(0);
      await regular.open();
      await regular.remove();

      expect(host.openTierKey()).toBeNull();
      expect(await harness.getOpenTierIndex()).toBeNull();
      expect(host.tiers().map((tier) => tier.id)).toEqual(['community']);
    });

    it('offers undo after a delete and puts the tier back where it was', async () => {
      await harness.addTier();
      await (await harness.getTier(2)).setName('Door');
      await (await harness.getTier(0)).remove();

      expect(await harness.getTierNames()).toEqual(['Community', 'Door']);
      expect(await harness.getUndoText()).toBe('Regular deleted.');
      expect(announce).toHaveBeenCalledWith(
        'Regular deleted. undo is after the tier list.',
        'polite',
      );

      await harness.undoRemove();
      await fixture.whenStable();
      expect(await harness.getTierNames()).toEqual([
        'Regular',
        'Community',
        'Door',
      ]);
      expect(host.tiers()[0].id).toBe('regular');
      expect(await harness.getUndoText()).toBeNull();
      expect(announce).toHaveBeenCalledWith('Regular restored', 'polite');
    });

    it('undoes only the latest delete, including an unsaved tier', async () => {
      await harness.addTier();
      await (await harness.getTier(2)).setName('Door');
      await (await harness.getTier(0)).remove();
      await (await harness.getTier(1)).remove();
      expect(await harness.getUndoText()).toBe('Door deleted.');

      await harness.undoRemove();
      await fixture.whenStable();
      expect(await harness.getTierNames()).toEqual(['Community', 'Door']);
      expect(await harness.getUndoText()).toBeNull();
    });

    it('drops undo once the page reloads stats after a save', async () => {
      await (await harness.getTier(0)).remove();
      host.tierStats.set({community: {soldCount: 20, canRemove: false}});
      await fixture.whenStable();
      expect(await harness.getUndoText()).toBeNull();
      expect(host.editor().restoreRemovedTiers(['regular'])).toEqual([]);
    });

    it('clears an open key that no longer matches a tier', async () => {
      host.openTierKey.set('regular');
      await fixture.whenStable();
      host.tiers.update((tiers) => tiers.filter((t) => t.id !== 'regular'));
      await fixture.whenStable();

      expect(host.openTierKey()).toBeNull();
    });
  });

  describe('tier form', () => {
    it('writes typed values back to the bound drafts', async () => {
      const community = await harness.getTier(1);
      await community.setName('Sliding');
      await community.setDescription('No one turned away');
      await community.setDetails('Pay what works for you.');
      await community.setLimit('25');

      expect(host.tiers()[1]).toMatchObject({
        id: 'community',
        name: 'Sliding',
        showDescription: true,
        description: 'No one turned away',
        details: 'Pay what works for you.',
        limit: '25',
      });
      expect(await community.getName()).toBe('Sliding');
    });

    it('keeps typed amounts when switching between one price and a range', async () => {
      const regular = await harness.getTier(0);
      await regular.setPricingKind('range');
      expect(await regular.getMinPrice()).toBe('20');
      expect(await regular.getMaxPrice()).toBe('');

      await regular.setMinPrice('12');
      await regular.setPricingKind('fixed');
      expect(await regular.getPrice()).toBe('20');
      await regular.setPricingKind('range');
      expect(await regular.getMinPrice()).toBe('12');
    });

    it('shows its pricing problem in the buyers-pay readout', async () => {
      host.errors.set([{index: 0, field: 'pricing', message: 'Enter a price'}]);
      const regular = await harness.getTier(0);
      await regular.setPrice('');

      expect(await regular.getBuyersPayText()).toBe('Enter a price');
      expect(await regular.isBuyersPayError()).toBe(true);
      expect(await regular.getErrorText()).toBe('Enter a price');
    });

    it('stops and resumes sales on the bound draft', async () => {
      const regular = await harness.getTier(0);
      await regular.setSalesStopped(true);
      expect(host.tiers()[0].salesStopped).toBe(true);
      await regular.close();
      expect(await regular.getRowSoldText()).toBe('sales stopped, 0 sold');

      await regular.setSalesStopped(false);
      expect(host.tiers()[0].salesStopped).toBe(false);
    });

    it('suggests names the other tiers do not use', async () => {
      await harness.addTier();
      const added = await harness.getTier(2);
      expect(await added.getNameSuggestions()).toEqual([
        'Early bird',
        'General',
        'Door',
        'Supporter',
      ]);

      await (await added.form()).pickNameSuggestion('Door');
      expect(host.tiers()[2].name).toBe('Door');
      expect(await added.getNameSuggestions()).toEqual([]);
    });

    it('treats names that differ in spacing or case as used, like the validator', async () => {
      await harness.addTier();
      await (await harness.getTier(2)).setName('  early   BIRD ');
      await harness.addTier();
      const added = await harness.getTier(3);
      expect(await added.getNameSuggestions()).toEqual([
        'General',
        'Door',
        'Supporter',
      ]);
    });

    it('turns the subtext on for tiers that have one and off for the rest', async () => {
      const regular = await harness.getTier(0);
      expect(await regular.isSubtextEnabled()).toBe(true);
      expect(await regular.getDescription()).toBe('Standard admission');

      const community = await harness.getTier(1);
      expect(await community.isSubtextEnabled()).toBe(false);
      expect(await community.getDescription()).toBeNull();
    });

    it('keeps the subtext text when the switch goes off and back on', async () => {
      const regular = await harness.getTier(0);
      await regular.setSubtextEnabled(false);
      expect(await regular.getDescription()).toBeNull();
      expect(host.tiers()[0]).toMatchObject({
        showDescription: false,
        description: 'Standard admission',
      });

      await regular.setSubtextEnabled(true);
      expect(await regular.getDescription()).toBe('Standard admission');
    });
  });

  describe('restoring removed tiers', () => {
    it('restores saved tiers deleted since the last load, as they were', async () => {
      host.tiers.update((tiers) => [
        ...tiers,
        ...createTicketTierDrafts([
          {
            id: 'door',
            name: 'Door',
            pricing: {kind: 'fixed', priceCents: 2500},
          },
        ]),
      ]);
      host.tierStats.update((stats) => ({
        ...stats,
        door: {soldCount: 0, canRemove: true},
      }));
      await fixture.whenStable();
      await (await harness.getTier(0)).setName('Regular admission');
      await (await harness.getTier(0)).remove();
      await (await harness.getTier(1)).remove();
      await harness.addTier();
      expect(await harness.getTierNames()).toEqual(['Community', '']);
      expect(host.editor().restorableTiers()).toHaveLength(2);

      expect(
        host.editor().restoreRemovedTiers(['regular', 'door']),
      ).toHaveLength(2);
      await fixture.whenStable();

      expect(await harness.getTierNames()).toEqual([
        'Regular admission',
        'Community',
        'Door',
        '',
      ]);
      expect(host.tiers().map((tier) => tier.id)).toEqual([
        'regular',
        'community',
        'door',
        undefined,
      ]);
      expect(host.editor().restorableTiers()).toEqual([]);
      expect(await harness.getUndoText()).toBeNull();
      expect(announce).toHaveBeenCalledWith(
        'Regular admission, Door restored',
        'polite',
      );
    });

    it('restores only the tiers it is asked for', async () => {
      host.tierStats.set({
        regular: {soldCount: 0, canRemove: true},
        community: {soldCount: 0, canRemove: true},
      });
      await fixture.whenStable();
      await harness.addTier();
      await (await harness.getTier(1)).remove();
      await (await harness.getTier(0)).remove();
      expect(await harness.getTierNames()).toEqual(['']);

      const [communityKey] = host.editor().restoreRemovedTiers(['community']);
      await fixture.whenStable();

      expect(await harness.getTierNames()).toEqual(['', 'Community']);
      expect(host.tiers()[1].key).toBe(communityKey);
      expect(host.editor().restorableTiers()).toHaveLength(1);
    });

    it('restores nothing for deleted unsaved tiers', async () => {
      await harness.addTier();
      await (await harness.getTier(2)).remove();
      expect(host.editor().restoreRemovedTiers(['regular'])).toEqual([]);
      expect(await harness.getTierCount()).toBe(2);
    });

    it('restores saved tiers a preset dropped', async () => {
      host.tierStats.set({
        regular: {soldCount: 0, canRemove: true},
        community: {soldCount: 20, canRemove: false},
      });
      await fixture.whenStable();
      await harness.applyPreset('Early + Door');
      (alertDialogMock.confirm.mock.calls[0][0] as {zOnOk: () => void}).zOnOk();
      await fixture.whenStable();
      expect(await harness.getTierNames()).toEqual([
        'Community',
        'Early',
        'Door',
      ]);

      expect(host.editor().restoreRemovedTiers(['regular'])).toHaveLength(1);
      expect(await harness.getTierNames()).toEqual([
        'Regular',
        'Community',
        'Early',
        'Door',
      ]);
    });
  });

  describe('capacity', () => {
    it('warns when every on-sale tier has a limit and they fall short of total tickets', async () => {
      expect(await harness.getCapacityWarning()).toBeNull();

      await (await harness.getTier(0)).setLimit('50');
      expect(await harness.getCapacityWarning()).toBe(
        'tier limits add up to 70 of 100 total tickets, so 30 cannot be sold. raise a tier limit or lower total tickets.',
      );

      host.totalTickets.set('70');
      await fixture.whenStable();
      expect(await harness.getCapacityWarning()).toBeNull();
    });

    it('ignores stopped tiers beyond what they sold', async () => {
      await (await harness.getTier(1)).setSalesStopped(true);
      expect(await harness.getCapacityWarning()).toBeNull();

      await (await harness.getTier(0)).setLimit('60');
      expect(await harness.getCapacityWarning()).toBe(
        'tier limits add up to 80 of 100 total tickets, so 20 cannot be sold. raise a tier limit or lower total tickets.',
      );
    });

    it('passes total tickets to the open tier for its limit warnings', async () => {
      const regular = await harness.getTier(0);
      await regular.setLimit('150');
      expect(await (await regular.form()).getLimitWarnings()).toEqual([
        "tier limit is above the event's 100 total tickets. the event sells out first.",
      ]);
    });
  });

  describe('errors', () => {
    it('keeps a problem quiet until the tier is left or a save is tried', async () => {
      host.errors.set([
        {
          index: 1,
          field: 'name',
          message: 'Tier name is required',
        },
      ]);
      await fixture.whenStable();
      const [regular, community] = await harness.getTiers();
      expect(await community.hasErrorMarker()).toBe(false);

      await community.open();
      expect(await community.getErrorText()).toBeNull();

      // Leaving the tier counts as touching it.
      await regular.open();
      await fixture.whenStable();
      expect(await community.hasErrorMarker()).toBe(true);
    });

    it('marks a collapsed row that has a problem', async () => {
      host.saveAttempted.set(true);
      host.errors.set([
        {
          index: 1,
          field: 'name',
          message: 'Tier name is required',
        },
      ]);
      await fixture.whenStable();

      const [regular, community] = await harness.getTiers();
      expect(await regular.hasErrorMarker()).toBe(false);
      expect(await community.hasErrorMarker()).toBe(true);
      expect(await community.getErrorText()).toBe('Tier name is required');

      await community.open();
      expect(await community.hasErrorMarker()).toBe(false);
      expect(await community.getErrorText()).toBe('Tier name is required');
      expect(await regular.getErrorText()).toBeNull();
    });

    it('marks every tier that has a problem', async () => {
      host.tiers.update((tiers) => [
        ...tiers,
        ...createTicketTierDrafts([
          {name: 'Door', pricing: {kind: 'fixed', priceCents: 1500}},
        ]),
      ]);
      host.saveAttempted.set(true);
      host.errors.set([
        {index: null, field: 'tiers', message: 'List problem'},
        {index: 0, field: 'name', message: 'Tier names must be unique'},
        {index: 2, field: 'pricing', message: 'Enter a price'},
      ]);
      await fixture.whenStable();

      const [regular, community, door] = await harness.getTiers();
      expect(await regular.getErrorText()).toBe('Tier names must be unique');
      expect(await community.hasErrorMarker()).toBe(false);
      expect(await door.getErrorText()).toBe('Enter a price');
      expect(await harness.getListErrorText()).toBe('List problem');
    });
  });

  describe('presets', () => {
    it('lists every preset under "create from preset"', async () => {
      expect(await harness.isPresetListOpen()).toBe(false);
      expect(await harness.getPresetNames()).toEqual([
        'Early + Door',
        'Pay what you can',
      ]);
      expect(await harness.isPresetListOpen()).toBe(true);
    });

    /** A list with no saved tiers, so a preset has nothing to keep or ask about. */
    function useUnsavedTiers(): void {
      host.tiers.set(
        createTicketTierDrafts([
          {name: 'Regular', pricing: {kind: 'fixed', priceCents: 2000}},
          {name: 'Community', pricing: {kind: 'range', minCents: 0}},
        ]),
      );
    }

    it('replaces an unsaved list with fresh, id-less tiers and closes rows', async () => {
      useUnsavedTiers();
      await fixture.whenStable();
      await (await harness.getTier(0)).open();
      await harness.applyPreset('Early + Door');

      expect(alertDialogMock.confirm).not.toHaveBeenCalled();
      expect(await harness.getTierNames()).toEqual(['Early', 'Door']);
      expect(host.tiers().map((tier) => tier.id)).toEqual([
        undefined,
        undefined,
      ]);
      expect(host.openTierKey()).toBeNull();
      expect(await harness.isPresetListOpen()).toBe(false);
      expect(await (await harness.getTier(0)).getLimit()).toBe('50');
    });

    it('hides the control when there are no presets', async () => {
      host.presets.set([]);
      await fixture.whenStable();
      expect(await harness.hasPresets()).toBe(false);
    });

    it('asks before replacing unsaved changes, and waits for the answer', async () => {
      // No saved tiers, so the unsaved changes are the only reason to ask.
      useUnsavedTiers();
      host.hasUnsavedChanges.set(true);
      await fixture.whenStable();

      await harness.applyPreset('Pay what you can');

      expect(alertDialogMock.confirm).toHaveBeenCalledWith(
        expect.objectContaining({
          zTitle: 'replace ticket tiers',
          zDescription:
            'apply "Pay what you can"? it replaces the tiers below, including your unsaved changes to them.',
          zOkText: 'replace tiers',
          zCancelText: 'keep my tiers',
        }),
      );
      expect(await harness.getTierNames()).toEqual(['Regular', 'Community']);
    });

    it('asks again when the tiers to replace change while it asks', async () => {
      await harness.applyPreset('Early + Door');
      const first = alertDialogMock.confirm.mock.calls[0][0] as {
        zOnOk: () => void;
      };

      // Community's sales are freed while the dialog is open.
      host.tierStats.set({
        regular: {soldCount: 0, canRemove: true},
        community: {soldCount: 0, canRemove: true},
      });
      await fixture.whenStable();
      first.zOnOk();
      await fixture.whenStable();

      expect(alertDialogMock.confirm).toHaveBeenCalledTimes(2);
      expect(await harness.getTierNames()).toEqual(['Regular', 'Community']);

      const second = alertDialogMock.confirm.mock.calls[1][0] as {
        zDescription: string;
        zOnOk: () => void;
      };
      expect(second.zDescription).toBe(
        'apply "Early + Door"? it replaces the saved tiers below.',
      );
      second.zOnOk();
      await fixture.whenStable();
      expect(await harness.getTierNames()).toEqual(['Early', 'Door']);
    });

    it('keeps a tier that became locked while it asked', async () => {
      await harness.applyPreset('Early + Door');
      const config = alertDialogMock.confirm.mock.calls[0][0] as {
        zOnOk: () => void;
      };

      // Regular sells a ticket while the dialog is open.
      host.tierStats.set({
        regular: {soldCount: 1, canRemove: false},
        community: {soldCount: 20, canRemove: false},
      });
      await fixture.whenStable();
      config.zOnOk();
      await fixture.whenStable();

      // Nothing saved would be dropped now, so it applies without asking again.
      expect(alertDialogMock.confirm).toHaveBeenCalledTimes(1);
      expect(host.tiers().map((tier) => tier.id)).toEqual([
        'regular',
        'community',
        undefined,
        undefined,
      ]);
    });

    it('keeps tiers that cannot be removed and adds the preset after them', async () => {
      expect(await harness.getPresetNote()).toBe(
        'tiers that may have sales stay. a preset adds its tiers after them.',
      );

      await harness.applyPreset('Early + Door');

      const config = alertDialogMock.confirm.mock.calls[0][0] as {
        zDescription: string;
        zOnOk: () => void;
      };
      expect(config.zDescription).toBe(
        'apply "Early + Door"? it replaces the saved tiers below. tiers that may have sales stay, and the preset adds its tiers after them.',
      );
      config.zOnOk();
      await fixture.whenStable();

      expect(await harness.getTierNames()).toEqual([
        'Community',
        'Early',
        'Door',
      ]);
      expect(host.tiers().map((tier) => tier.id)).toEqual([
        'community',
        undefined,
        undefined,
      ]);
    });

    it('skips preset tiers whose names a kept tier already uses', async () => {
      host.tierStats.set({
        regular: {soldCount: 3, canRemove: false},
        community: {soldCount: 0, canRemove: true},
      });
      host.presets.set([CLASSIC_TICKET_TIER_PRESET]);
      await fixture.whenStable();

      await harness.applyPreset(CLASSIC_TICKET_TIER_PRESET.name);
      (alertDialogMock.confirm.mock.calls[0][0] as {zOnOk: () => void}).zOnOk();
      await fixture.whenStable();

      expect(await harness.getTierNames()).toEqual([
        'Regular',
        'Supporter',
        'Community',
      ]);
      expect(host.tiers()[0].id).toBe('regular');
      expect(host.tiers()[2].id).toBeUndefined();
    });

    it('returns focus to the presets toggle once a preset is applied', async () => {
      useUnsavedTiers();
      await fixture.whenStable();
      await harness.applyPreset('Early + Door');
      await fixture.whenStable();

      expect(alertDialogMock.confirm).not.toHaveBeenCalled();

      expect(await harness.isPresetsToggleFocused()).toBe(true);
    });

    it('matches kept tier names the way the validator does', async () => {
      host.tiers.set(
        createTicketTierDrafts([
          {
            id: 'early',
            name: ' EARLY   bird ',
            pricing: {kind: 'fixed', priceCents: 2000},
          },
        ]),
      );
      host.tierStats.set({early: {soldCount: 3, canRemove: false}});
      host.presets.set([
        {
          id: 'early-door',
          name: 'Early bird + Door',
          description: 'Two tiers.',
          tiers: [
            {name: 'Early bird', pricing: {kind: 'fixed', priceCents: 1000}},
            {name: 'Door', pricing: {kind: 'fixed', priceCents: 1500}},
          ],
        },
      ]);
      await fixture.whenStable();

      await harness.applyPreset('Early bird + Door');
      await fixture.whenStable();

      expect(await harness.getTierNames()).toEqual([' EARLY   bird ', 'Door']);
    });

    it('asks before discarding saved tiers even with no unsaved edits', async () => {
      host.tierStats.set({
        regular: {soldCount: 0, canRemove: true},
        community: {soldCount: 0, canRemove: true},
      });
      await fixture.whenStable();
      expect(await harness.getPresetNote()).toBeNull();

      await harness.applyPreset('Pay what you can');

      expect(alertDialogMock.confirm).toHaveBeenCalledWith(
        expect.objectContaining({
          zDescription:
            'apply "Pay what you can"? it replaces the saved tiers below.',
        }),
      );
      expect(await harness.getTierNames()).toEqual(['Regular', 'Community']);
    });

    it("says when a saved tier's sales are not counted yet, and keeps it", async () => {
      host.tierStats.set({
        regular: {soldCount: null, canRemove: false},
        community: {soldCount: 0, canRemove: true},
      });
      await fixture.whenStable();

      const regular = await harness.getTier(0);
      expect(await regular.getRowSoldText()).toBe('sales not counted yet');
      expect(await regular.getSoldText()).toBe('sales not counted yet');
      expect(await regular.isDeleteOffered()).toBe(false);
      expect(await harness.getPresetNote()).not.toBeNull();
    });

    it('treats a saved tier without stats as one that cannot be removed', async () => {
      host.tierStats.set({regular: {soldCount: 0, canRemove: true}});
      await fixture.whenStable();

      expect(await (await harness.getTier(1)).isDeleteOffered()).toBe(false);
      expect(await harness.getPresetNote()).not.toBeNull();
    });
  });

  it('disables adding past the tier limit', async () => {
    for (let i = 0; i < 8; i++) await harness.addTier();
    expect(await harness.getTierCount()).toBe(10);
    expect(await harness.isAddTierDisabled()).toBe(true);
  });

  it('restores a server-refused in-use tier even at the 10-tier cap and locks deletion until reload', async () => {
    host.tierStats.set({
      regular: {soldCount: 0, canRemove: true},
      community: {soldCount: 0, canRemove: true},
    });
    await fixture.whenStable();

    // Delete saved tier 'community', then fill the list up to 10 tiers.
    const community = await harness.getTier(1);
    await community.open();
    await community.remove();
    for (let i = 0; i < 9; i++) await harness.addTier();
    expect(await harness.getTierCount()).toBe(10);

    const restoredKeys = host.editor().restoreRemovedTiers(['community']);
    await fixture.whenStable();

    expect(restoredKeys).toHaveLength(1);
    expect(await harness.getTierCount()).toBe(11);
    const restoredTier = await harness.getTier(1);
    await restoredTier.open();
    expect(await restoredTier.isDeleteOffered()).toBe(false);

    // Fresh stats still saying it can go are authoritative again.
    host.tierStats.set({
      regular: {soldCount: 0, canRemove: true},
      community: {soldCount: 0, canRemove: true},
    });
    await fixture.whenStable();
    expect(await (await harness.getTier(1)).isDeleteOffered()).toBe(true);
  });

  it('surfaces duplicate-name errors on an untouched later tier when an earlier tier is edited to match it', async () => {
    const first = await harness.getTier(0);
    await first.open();
    await first.setName('Community');
    await first.done();
    host.errors.set([
      {index: 1, field: 'name', message: 'Tier names must be unique'},
    ]);
    await fixture.whenStable();

    const second = await harness.getTier(1);
    expect(await second.hasErrorMarker()).toBe(true);
  });

  describe('with the real confirmation dialog', () => {
    beforeEach(async () => {
      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [HostComponent],
        providers: [provideZonelessChangeDetection()],
      }).compileComponents();
      fixture = TestBed.createComponent(HostComponent);
      host = fixture.componentInstance;
      harness = await TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        EventTicketTiersEditorHarness,
      );
      await fixture.whenStable();
    });

    it('keeps the tiers when the organizer picks "keep my tiers"', async () => {
      await harness.applyPreset('Early + Door');
      const dialog = await TestbedHarnessEnvironment.documentRootLoader(
        fixture,
      ).getHarness(BraAlertDialogComponentHarness);
      expect(await dialog.getCancelText()).toBe('keep my tiers');

      await dialog.clickCancel();
      await fixture.whenStable();

      expect(await harness.getTierNames()).toEqual(['Regular', 'Community']);
      expect(host.tiers().map((tier) => tier.id)).toEqual([
        'regular',
        'community',
      ]);
    });
  });
});
