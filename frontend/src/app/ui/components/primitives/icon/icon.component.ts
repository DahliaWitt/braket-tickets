import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  ViewEncapsulation,
} from '@angular/core';
import {DomSanitizer} from '@angular/platform-browser';

import type {ClassValue} from 'clsx';

import {iconVariants, type ZardIconVariants} from './icon.variants';
import {ZARD_ICONS, type LucideIconData, type ZardIcon} from './icons';

import {mergeClasses} from '@ui/utils/merge-classes';

@Component({
  selector: 'z-icon, [z-icon]',
  template: `
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-linecap="round"
      stroke-linejoin="round"
      [attr.stroke-width]="zStrokeWidth()"
      [class.stroke-none]="zStrokeWidth() === 0"
      [innerHTML]="svgContent()"
    ></svg>
  `,
  // Host display lives in the `components` layer so consumer utilities
  // (`hidden`, `block`, `md:inline-flex`) on <z-icon> still win. The svg rule
  // stays unlayered: the svg always fills the host, and parents size icons by
  // targeting the host (`[&_z-icon]:size-4`), not the svg.
  styles: `
    @layer components {
      z-icon,
      [z-icon] {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        line-height: 0;
        vertical-align: middle;
        transform-origin: center;
      }
    }

    z-icon > svg,
    [z-icon] > svg {
      display: block;
      width: 100%;
      height: 100%;
      flex-shrink: 0;
      transform-origin: center;
      transform-box: fill-box;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  // Consumer classes style the host only. A static `class="..."` always lands
  // on the host, so forwarding it to the svg as well applied it twice
  // (doubled margins, compounded opacity, double-speed spin).
  host: {
    '[attr.aria-hidden]': '"true"',
    '[class]': 'classes()',
  },
})
export class ZardIconComponent {
  private readonly sanitizer = inject(DomSanitizer);

  readonly zType = input.required<ZardIcon>();
  readonly zSize = input<ZardIconVariants['zSize']>('default');
  readonly zStrokeWidth = input<number>(2);
  readonly zAbsoluteStrokeWidth = input<boolean>(false);
  readonly class = input<ClassValue>('');

  protected readonly classes = computed(() =>
    mergeClasses(iconVariants({zSize: this.zSize()}), this.class()),
  );

  protected readonly icon = computed(() => {
    const type = this.zType();
    if (typeof type === 'string') {
      return ZARD_ICONS[type];
    }

    return type;
  });

  protected readonly svgContent = computed(() =>
    this.sanitizer.bypassSecurityTrustHtml(
      renderIconMarkup(this.icon(), this.zAbsoluteStrokeWidth()),
    ),
  );
}

function renderIconMarkup(
  icon: LucideIconData,
  absoluteStrokeWidth: boolean,
): string {
  return icon
    .map(([nodeName, attrs]) => {
      const mergedAttrs = absoluteStrokeWidth
        ? {...attrs, 'vector-effect': 'non-scaling-stroke'}
        : attrs;

      return `<${nodeName}${serializeAttributes(mergedAttrs)}></${nodeName}>`;
    })
    .join('');
}

function serializeAttributes(attrs: LucideIconData[number][1]): string {
  return Object.entries(attrs)
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => ` ${name}="${escapeAttribute(String(value))}"`)
    .join('');
}

function escapeAttribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}
