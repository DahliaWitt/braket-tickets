import {Menu, MenuItem, MenuTrigger} from '@angular/aria/menu';
import {
  CdkConnectedOverlay,
  CdkOverlayOrigin,
  type ConnectedPosition,
} from '@angular/cdk/overlay';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  viewChild,
} from '@angular/core';
import {
  BraDarkMode,
  EDarkModes,
  type DarkModeOptions,
} from '@ui/services/dark-mode';
import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';

@Component({
  selector: 'app-theme-toggle',
  imports: [
    CdkConnectedOverlay,
    CdkOverlayOrigin,
    Menu,
    MenuItem,
    MenuTrigger,
    ZardIconComponent,
    ZardButtonComponent,
  ],
  template: `
    <div
      class="flex rounded-md border border-border"
      data-testid="theme-toggle-root"
    >
      <!-- Primary: one-click toggle -->
      <button
        type="button"
        z-button
        zType="ghost"
        [attr.aria-label]="primaryAriaLabel()"
        data-testid="theme-primary-btn"
        class="group w-9 rounded-none rounded-l-md border-0 px-0"
        (click)="toggleQuick()"
      >
        <z-icon
          [zType]="currentIcon()"
          class="h-[1.2rem] w-[1.2rem] text-muted-foreground transition-colors group-hover:text-foreground"
        />
      </button>

      <!-- Internal divider -->
      <div class="w-px self-stretch bg-border" aria-hidden="true"></div>

      <!-- Trailing: chevron opens the theme menu -->
      <button
        type="button"
        z-button
        ngMenuTrigger
        #trigger="ngMenuTrigger"
        [menu]="menu()"
        cdkOverlayOrigin
        #origin="cdkOverlayOrigin"
        zType="ghost"
        aria-label="Theme options"
        data-testid="theme-chevron-btn"
        class="group w-7 rounded-none rounded-r-md border-0 px-0"
      >
        <z-icon
          zType="chevron-down"
          class="h-3 w-3 text-muted-foreground transition-colors group-hover:text-foreground"
        />
      </button>
    </div>

    <ng-template
      [cdkConnectedOverlay]="{origin, usePopover: 'inline'}"
      [cdkConnectedOverlayOpen]="trigger.expanded()"
      [cdkConnectedOverlayPositions]="menuPositions"
    >
      <div
        ngMenu
        aria-label="Theme"
        class="w-50 origin-top-right rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-lg duration-150"
        animate.enter="animate-in fade-in-0 zoom-in-95"
        animate.leave="animate-out fade-out-0 zoom-out-95"
        (itemSelected)="setTheme($event)"
      >
        @for (option of themeOptions; track option.mode) {
          <button
            type="button"
            ngMenuItem
            role="menuitemradio"
            [value]="option.mode"
            [attr.aria-checked]="darkMode.theme() === option.mode"
            class="flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 font-mono text-xs tracking-widest uppercase outline-none focus:bg-primary/10"
          >
            <z-icon [zType]="option.icon" class="size-4" />
            <span class="grow text-left">{{ option.label }}</span>
            @if (darkMode.theme() === option.mode) {
              <z-icon zType="check" class="size-4 text-primary" />
            }
          </button>
        }
      </div>
    </ng-template>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ThemeToggleComponent {
  protected readonly darkMode = inject(BraDarkMode);
  protected readonly menu = viewChild<Menu<DarkModeOptions>>(Menu);

  protected readonly themeOptions = [
    {mode: EDarkModes.LIGHT, label: 'Light', icon: 'sun'},
    {mode: EDarkModes.DARK, label: 'Dark', icon: 'moon'},
    {mode: EDarkModes.SYSTEM, label: 'System', icon: 'sun-moon'},
  ] as const;

  protected readonly menuPositions: ConnectedPosition[] = [
    {
      originX: 'end',
      originY: 'bottom',
      overlayX: 'end',
      overlayY: 'top',
      offsetY: 4,
    },
  ];

  protected readonly currentIcon = computed(() => {
    const theme = this.darkMode.theme();
    if (theme === EDarkModes.LIGHT) return 'sun';
    if (theme === EDarkModes.DARK) return 'moon';
    return 'sun-moon';
  });

  readonly primaryAriaLabel = computed(() => {
    const mode = this.darkMode.themeMode();
    return mode === EDarkModes.DARK
      ? 'Switch to light theme'
      : 'Switch to dark theme';
  });

  toggleQuick(): void {
    this.darkMode.toggleTheme();
  }

  setTheme(mode: DarkModeOptions) {
    this.darkMode.toggleTheme(mode);
  }
}
