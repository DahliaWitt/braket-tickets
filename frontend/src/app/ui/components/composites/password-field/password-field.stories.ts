import {ChangeDetectionStrategy, Component, signal} from '@angular/core';
import {form, required} from '@angular/forms/signals';
import type {Meta, StoryObj} from '@storybook/angular-vite';
import {BraPasswordFieldComponent} from './password-field.component';

@Component({
  selector: 'bra-password-field-story',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BraPasswordFieldComponent],
  template: `
    <div class="w-80 space-y-4">
      <bra-password-field
        inputId="new-password"
        label="New Password"
        autocomplete="new-password"
        [field]="fields.password"
        [invalid]="fields.password().touched() && fields.password().invalid()"
        >Password is required</bra-password-field
      >
      <bra-password-field
        inputId="confirm-password"
        label="Confirm Password"
        autocomplete="new-password"
        [field]="fields.confirm"
        [invalid]="
          fields.confirm().touched() &&
          fields.confirm().value() !== fields.password().value()
        "
        >Passwords do not match</bra-password-field
      >
    </div>
  `,
})
class PasswordFieldStory {
  readonly fields = form(signal({password: '', confirm: ''}), (f) => {
    required(f.password);
  });
}

export default {
  title: 'Braket/Composites/PasswordField',
  component: PasswordFieldStory,
  parameters: {layout: 'centered'},
} satisfies Meta<PasswordFieldStory>;

export const NewPassword: StoryObj<PasswordFieldStory> = {};
