import {Meta, StoryObj} from '@storybook/angular-vite';
import {ChangeDetectionStrategy, Component} from '@angular/core';
import {ZardButtonComponent} from '../app/ui/components/primitives/button/button.component';
import {BraStatusBadgeComponent} from '../app/ui/components/primitives/status-badge/status-badge.component';

@Component({
  selector: 'bt-story-brand-patterns',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BraStatusBadgeComponent, ZardButtonComponent],
  template: `
    <!-- The Mono Signature -->
    <section class="mb-12">
      <h2 class="mb-6 font-display text-2xl font-bold">The Mono Signature</h2>
      <p class="mb-4 text-sm text-muted-foreground">
        The brand's DNA:
        <code>font-mono lowercase tracking-widest text-2xs</code>. This pattern
        appears on 400+ elements. It IS the brand.
      </p>
      <div class="flex flex-wrap items-center gap-6">
        <span
          class="font-mono text-2xs tracking-widest text-muted-foreground lowercase"
          >Navigation Label</span
        >
        <span class="font-mono text-2xs tracking-widest text-primary lowercase"
          >Active State</span
        >
        <span
          class="font-mono text-2xs tracking-widest text-muted-foreground/60 lowercase"
          >Disabled Label</span
        >
        <bra-status-badge status="success">Status</bra-status-badge>
      </div>
    </section>

    <!-- Gradient Text -->
    <section class="mb-12">
      <h2 class="mb-6 font-display text-2xl font-bold">Gradient Text</h2>
      <p class="mb-4 text-sm text-muted-foreground">
        Plum → Violet gradient for emphasis. Use sparingly — headings and hero
        text only.
      </p>
      <h3
        class="bg-linear-to-r from-primary to-secondary bg-clip-text font-display text-4xl font-bold text-transparent"
      >
        Braket
      </h3>
    </section>

    <!-- Accent Color -->
    <section class="mb-12">
      <h2 class="mb-6 font-display text-2xl font-bold">Accent: Burnt Amber</h2>
      <p class="mb-4 text-sm text-muted-foreground">
        Warm accent for highlights, emphasis, and secondary CTAs. Derived from
        the waterfall texture.
      </p>
      <div class="flex items-center gap-6">
        <div class="rounded-sm border border-border bg-accent p-6">
          <span
            class="font-mono text-2xs tracking-widest text-accent-foreground lowercase"
            >Amber Card</span
          >
        </div>
        <span class="font-mono text-2xs tracking-widest text-accent lowercase"
          >Amber Label</span
        >
      </div>
    </section>

    <!-- Focus Ring -->
    <section class="mb-12">
      <h2 class="mb-6 font-display text-2xl font-bold">Focus Rings</h2>
      <p class="mb-4 text-sm text-muted-foreground">
        2px solid primary, 2px offset, box-shadow halo. Tab through to see it
        live.
      </p>
      <div class="flex gap-4">
        <button z-button>Tab to me</button>
        <button z-button zType="outline">And me</button>
      </div>
    </section>
  `,
})
class BrandPatternsComponent {}

const meta: Meta<BrandPatternsComponent> = {
  title: 'Design System/Brand Patterns',
  component: BrandPatternsComponent,
};

export default meta;
type Story = StoryObj<BrandPatternsComponent>;

export const Overview: Story = {};
