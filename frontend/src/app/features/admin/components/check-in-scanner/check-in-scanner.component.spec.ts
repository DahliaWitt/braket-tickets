import '../../../../../test-setup';
import {type ComponentFixture, TestBed} from '@angular/core/testing';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {ZardButtonComponentHarness} from '@ui/components/primitives/button/button.component.harness';
import QrScanner from 'qr-scanner';
import {vi} from 'vitest';
import {CheckInScannerComponent} from './check-in-scanner.component';
import {CheckInScannerComponentHarness} from './check-in-scanner.component.harness';
import {QR_SCANNER_CTOR} from './qr-scanner.token';

class MockQrScanner {
  static readonly NO_QR_CODE_FOUND = QrScanner.NO_QR_CODE_FOUND;
  static decode: (result: {data: string}) => void;
  static miss: (error: Error | string) => void;

  constructor(
    _video: HTMLVideoElement,
    decode: typeof MockQrScanner.decode,
    options: {onDecodeError: typeof MockQrScanner.miss},
  ) {
    MockQrScanner.decode = decode;
    MockQrScanner.miss = options.onDecodeError;
  }

  start = vi.fn().mockResolvedValue(undefined);
  stop = vi.fn();
  destroy = vi.fn();
}

class FailingQrScanner {
  start = vi.fn().mockRejectedValue(new Error('Permission denied'));
  stop = vi.fn();
  destroy = vi.fn();
}

describe('CheckInScannerComponent', () => {
  let fixture: ComponentFixture<CheckInScannerComponent>;
  let harness: CheckInScannerComponentHarness;

  beforeEach(async () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      value: {
        enumerateDevices: vi
          .fn()
          .mockResolvedValue([{kind: 'videoinput', deviceId: '1'}]),
      },
      writable: true,
    });

    await TestBed.configureTestingModule({
      imports: [CheckInScannerComponent],
      providers: [{provide: QR_SCANNER_CTOR, useValue: MockQrScanner}],
    }).compileComponents();

    fixture = TestBed.createComponent(CheckInScannerComponent);
    fixture.componentRef.setInput('isExpanded', false);
    fixture.componentRef.setInput('isProcessing', false);
    await fixture.whenStable();
    harness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      CheckInScannerComponentHarness,
    );
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('should have aria-live region present in the DOM when no result is set', async () => {
    expect(await harness.isScanResultRegionPresent()).toBe(true);
    expect(await harness.isCheckInResultVisible()).toBe(false);
  });

  it('should show scan result inside the live region when a success result is set', async () => {
    fixture.componentRef.setInput('lastResult', {
      success: true,
      message: 'Successfully checked in',
      ticket: {
        _id: 'ticket-abc123',
        tier: 'tier-7f2c',
        tierName: 'Early bird',
        user: {name: 'Test User', email: 'test@example.com'},
      },
    });
    await fixture.whenStable();

    expect(await harness.isScanResultRegionPresent()).toBe(true);
    expect(await harness.isCheckInResultVisible()).toBe(true);
    expect(await harness.getResultTierText()).toBe('Early bird');
  });

  it('should show scan result inside the live region when a failure result is set', async () => {
    fixture.componentRef.setInput('lastResult', {
      success: false,
      message: 'Ticket is already used',
      ticket: null,
    });
    await fixture.whenStable();

    expect(await harness.isScanResultRegionPresent()).toBe(true);
    expect(await harness.isCheckInResultVisible()).toBe(true);
  });

  it('ignores a held rejection but accepts a different code immediately', async () => {
    const scans: string[] = [];
    fixture.componentInstance.scanned.subscribe((data) => scans.push(data));
    await harness.clickStartScanner();
    const ticket = {data: 'ticket-retry'};
    MockQrScanner.decode(ticket);
    MockQrScanner.decode(ticket);
    fixture.componentRef.setInput('lastResult', {
      success: false,
      message: 'Temporary scanner failure',
      ticket: null,
    });
    await fixture.whenStable();

    MockQrScanner.decode(ticket);
    MockQrScanner.decode({data: 'next-ticket'});
    expect(scans).toEqual(['ticket-retry', 'next-ticket']);
  });

  it('retries the same code after sustained absence, ignoring brief gaps', async () => {
    const scans: string[] = [];
    fixture.componentInstance.scanned.subscribe((data) => scans.push(data));
    await harness.clickStartScanner();
    const ticket = {data: 'ticket-retry'};
    MockQrScanner.decode(ticket);
    const clock = vi.spyOn(performance, 'now');
    clock.mockReturnValueOnce(0);
    MockQrScanner.miss(QrScanner.NO_QR_CODE_FOUND);
    clock.mockReturnValueOnce(100);
    MockQrScanner.miss(QrScanner.NO_QR_CODE_FOUND);
    MockQrScanner.decode(ticket);
    expect(scans).toEqual(['ticket-retry']);

    clock.mockReturnValueOnce(1000);
    MockQrScanner.miss(QrScanner.NO_QR_CODE_FOUND);
    clock.mockReturnValueOnce(1500);
    MockQrScanner.miss(`Scanner error: ${QrScanner.NO_QR_CODE_FOUND}`);
    clock.mockRestore();
    MockQrScanner.decode(ticket);
    expect(scans).toEqual(['ticket-retry', 'ticket-retry']);
  });

  it('keeps a pending ticket suppressed through Stop, restart and success', async () => {
    const scans: string[] = [];
    fixture.componentInstance.scanned.subscribe((data) => scans.push(data));
    await harness.clickStartScanner();
    const ticket = {data: 'pending-ticket'};
    MockQrScanner.decode(ticket);
    fixture.componentRef.setInput('isProcessing', true);
    await fixture.whenStable();

    const stop = await TestbedHarnessEnvironment.loader(fixture).getHarness(
      ZardButtonComponentHarness.with({text: /STOP SCANNER/}),
    );
    expect(await stop.isDisabled()).toBe(false);
    await stop.click();
    await harness.clickStartScanner();
    MockQrScanner.decode(ticket);
    fixture.componentRef.setInput('lastResult', {
      success: true,
      message: 'Checked in',
    });
    fixture.componentRef.setInput('isProcessing', false);
    await fixture.whenStable();

    MockQrScanner.decode(ticket);
    expect(scans).toEqual(['pending-ticket']);
  });

  it('should hide result content but keep aria-live region after result is cleared', async () => {
    fixture.componentRef.setInput('lastResult', {
      success: true,
      message: 'Successfully checked in',
      ticket: null,
    });
    await fixture.whenStable();
    expect(await harness.isCheckInResultVisible()).toBe(true);

    fixture.componentRef.setInput('lastResult', null);
    await fixture.whenStable();

    expect(await harness.isScanResultRegionPresent()).toBe(true);
    expect(await harness.isCheckInResultVisible()).toBe(false);
  });

  it('shows actionable recovery guidance and allows retry when camera startup fails', async () => {
    TestBed.resetTestingModule();

    Object.defineProperty(navigator, 'mediaDevices', {
      value: {
        enumerateDevices: vi
          .fn()
          .mockResolvedValue([{kind: 'videoinput', deviceId: '1'}]),
      },
      writable: true,
    });

    await TestBed.configureTestingModule({
      imports: [CheckInScannerComponent],
      providers: [{provide: QR_SCANNER_CTOR, useValue: FailingQrScanner}],
    }).compileComponents();

    const failingFixture = TestBed.createComponent(CheckInScannerComponent);
    failingFixture.componentRef.setInput('isExpanded', true);
    failingFixture.componentRef.setInput('isProcessing', false);
    await failingFixture.whenStable();
    const failingHarness = await TestbedHarnessEnvironment.harnessForFixture(
      failingFixture,
      CheckInScannerComponentHarness,
    );

    await failingHarness.clickStartScanner();
    await failingFixture.whenStable();

    const errorText = await failingHarness.getCameraStartupErrorText();
    expect(errorText).toMatch(/could not start/i);
    expect(errorText).toMatch(/camera permission/i);
    expect(failingFixture.componentInstance.hasCamera()).toBe(true);
  });
});
