import {ChangeDetectionStrategy, Component, ErrorHandler} from '@angular/core';
import {provideZonelessChangeDetection} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {provideRouter, Router} from '@angular/router';
import {App} from './app';
import {AppHarness} from './app.harness';
import {SeoService} from '@/core/services/seo.service';
import {provideFailingDeferBlockLoads} from '@/testing/defer-load-failure';
import {DEFER_LOAD_FAILURE_MESSAGE} from '@/core/error-handling/defer-load-failure';

const {captureSentryMessage} = vi.hoisted(() => ({
  captureSentryMessage: vi.fn().mockResolvedValue(true),
}));
vi.mock('@/core/services/sentry-loader', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  captureSentryMessage,
}));

// Lives apart from app.spec.ts: Angular caches @defer load state per
// component type, so a failed load would leak into the other App tests.

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<p>Ready</p>`,
})
class ReadyComponent {}

describe('App when deferred chunks fail to load (COMMUNITY-26)', () => {
  it('keeps the app running without the toast host, reports it to Sentry, and raises no NG0750', async () => {
    const handleError = vi.fn();
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([{path: 'ready', component: ReadyComponent}]),
        provideFailingDeferBlockLoads(),
        {provide: SeoService, useValue: {init: vi.fn()}},
        {provide: ErrorHandler, useValue: {handleError}},
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(App);
    const harness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      AppHarness,
    );

    await TestBed.inject(Router).navigateByUrl('/ready');
    await fixture.whenStable();

    expect(await harness.isInitialRouteShellVisible()).toBe(false);
    expect(await harness.isToastHostRendered()).toBe(false);
    expect(handleError).not.toHaveBeenCalled();
    expect(captureSentryMessage).toHaveBeenCalledWith(
      DEFER_LOAD_FAILURE_MESSAGE,
      {level: 'warning', tags: {defer_block: 'toast'}},
      expect.anything(),
    );
    expect(captureSentryMessage).toHaveBeenCalledWith(
      DEFER_LOAD_FAILURE_MESSAGE,
      {level: 'warning', tags: {defer_block: 'dev-overlay'}},
      expect.anything(),
    );
  });
});
