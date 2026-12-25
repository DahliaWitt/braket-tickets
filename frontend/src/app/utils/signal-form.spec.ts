import {describe, expect, it} from 'vitest';
import {TestBed} from '@angular/core/testing';
import {signal} from '@angular/core';
import {email, form, minLength, required} from '@angular/forms/signals';
import {
  castSignalFormField,
  isSignalFormFieldInvalid,
  notBlank,
  signalFormFieldHasError,
} from './signal-form';

describe('Signal Forms helpers', () => {
  it('marks a field invalid only after touch or submission', () => {
    TestBed.runInInjectionContext(() => {
      const f = form(signal({name: ''}), (p) => {
        required(p.name);
      });

      expect(isSignalFormFieldInvalid(f.name)).toBe(false);
      expect(isSignalFormFieldInvalid(f.name, true)).toBe(true);

      f.name().markAsTouched();
      expect(isSignalFormFieldInvalid(f.name)).toBe(true);
    });
  });

  it('can include dirty state for forms that surface invalid edits before blur', () => {
    TestBed.runInInjectionContext(() => {
      const f = form(signal({name: ''}), (p) => {
        required(p.name);
      });
      f.name().markAsDirty();

      expect(isSignalFormFieldInvalid(f.name)).toBe(false);
      expect(
        isSignalFormFieldInvalid(f.name, false, {includeDirty: true}),
      ).toBe(true);
    });
  });

  it('reports no validation errors for missing fields', () => {
    expect(isSignalFormFieldInvalid(null)).toBe(false);
    expect(isSignalFormFieldInvalid(undefined, true)).toBe(false);
    expect(signalFormFieldHasError(null, 'required')).toBe(false);
  });

  it('matches validation error kinds case-insensitively', () => {
    TestBed.runInInjectionContext(() => {
      const f = form(signal({email: 'bad'}), (p) => {
        email(p.email);
        minLength(p.email, 10, {message: 'Too short'});
      });

      expect(signalFormFieldHasError(f.email, 'EMAIL')).toBe(true);
      expect(signalFormFieldHasError(f.email, 'minLength')).toBe(true);
      expect(signalFormFieldHasError(f.email, 'required')).toBe(false);
    });
  });

  it('casts a dynamic field while preserving null', () => {
    TestBed.runInInjectionContext(() => {
      const f = form(signal({name: ''}));

      expect(castSignalFormField<string>(f.name)).toBe(f.name);
      expect(castSignalFormField<string>(null)).toBeNull();
    });
  });
});

describe('notBlank validator', () => {
  it('marks whitespace-only string invalid with required error', () => {
    TestBed.runInInjectionContext(() => {
      const model = signal({name: ''});
      const f = form(model, (fb) => {
        required(fb.name);
        notBlank(fb.name);
      });

      expect(f().invalid()).toBe(true);

      model.set({name: '   '});
      expect(f().invalid()).toBe(true);
      expect(f.name().getError('required')).toBeDefined();

      model.set({name: 'Alice'});
      expect(f().invalid()).toBe(false);
    });
  });
});
