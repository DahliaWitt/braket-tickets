import { PLATFORM_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';

import { DevOverlayComponent } from './dev-overlay.component';

describe('DevOverlayComponent', () => {
  it('treats server rendering as non-local', () => {
    TestBed.configureTestingModule({
      providers: [{ provide: PLATFORM_ID, useValue: 'server' }],
    });

    const component = TestBed.runInInjectionContext(() => new DevOverlayComponent());

    expect(component.isLocal()).toBe(false);
  });
});
