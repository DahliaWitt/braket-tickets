import '../../../../../test-setup';
import {type ComponentFixture, TestBed} from '@angular/core/testing';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {ReasonDialogComponent} from './reason-dialog.component';
import {ReasonDialogHarness} from './reason-dialog.harness';
import {BRA_MODAL_DATA} from '@ui/components/composites/dialog/dialog.service';
import {describe, it, expect, beforeEach} from 'vitest';

describe('ReasonDialogComponent', () => {
  let fixture: ComponentFixture<ReasonDialogComponent>;
  let component: ReasonDialogComponent;
  let harness: ReasonDialogHarness;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ReasonDialogComponent],
      providers: [
        {
          provide: BRA_MODAL_DATA,
          useValue: {visibilityLabel: 'VISIBLE TO THE APPLICANT'},
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(ReasonDialogComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();

    harness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      ReasonDialogHarness,
    );
  });

  it('should render the textarea', async () => {
    const reason = await harness.getReason();
    expect(reason).toBe('');
  });

  it('should render the label', async () => {
    const label = await harness.getLabelText();
    expect(label).toContain('Reason');
  });

  it('should show the visibility label in helper text', async () => {
    const label = await harness.getVisibilityLabel();
    expect(label).toBe('VISIBLE TO THE APPLICANT');
  });

  it('should update the reason signal when input changes', async () => {
    await harness.setReason('This is the reason');
    await fixture.whenStable();
    expect(component.reason()).toBe('This is the reason');
  });
});
