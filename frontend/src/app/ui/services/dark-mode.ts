import {isPlatformBrowser, DOCUMENT} from '@angular/common';
import {
  DestroyRef,
  Injectable,
  PLATFORM_ID,
  computed,
  inject,
  signal,
} from '@angular/core';
import {BrowserPlatformService} from '@/core/services/browser-platform.service';

export enum EDarkModes {
  LIGHT = 'light',
  DARK = 'dark',
  SYSTEM = 'system',
}
export type DarkModeOptions =
  EDarkModes.LIGHT | EDarkModes.DARK | EDarkModes.SYSTEM;

@Injectable({
  providedIn: 'root',
})
export class BraDarkMode {
  private readonly document = inject(DOCUMENT);
  private readonly destroyRef = inject(DestroyRef);
  private readonly browser = inject(BrowserPlatformService);

  private static readonly STORAGE_KEY = 'theme';
  private handleThemeChange = (event: MediaQueryListEvent) => {
    this.systemPrefersDarkSignal.set(event.matches);
    this.updateThemeMode();
  };
  private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
  private readonly themeSignal = signal<DarkModeOptions>(EDarkModes.SYSTEM);
  private readonly systemPrefersDarkSignal = signal(false);
  private darkModeQuery?: MediaQueryList;

  readonly theme = this.themeSignal.asReadonly();

  constructor() {
    if (this.isBrowser) {
      const storedTheme = this.getStoredTheme() || EDarkModes.SYSTEM;
      this.themeSignal.set(storedTheme);

      this.darkModeQuery = this.getDarkModeQuery();
      this.systemPrefersDarkSignal.set(this.darkModeQuery?.matches ?? false);

      this.updateThemeMode();

      if (storedTheme === EDarkModes.SYSTEM) {
        this.handleSystemChanges(true);
      }
    }

    this.destroyRef.onDestroy(() => {
      this.handleSystemChanges(false);
    });
  }

  readonly themeMode = computed(() => {
    if (this.themeSignal() === EDarkModes.SYSTEM) {
      return this.systemPrefersDarkSignal()
        ? EDarkModes.DARK
        : EDarkModes.LIGHT;
    }
    return this.themeSignal();
  });

  toggleTheme(targetMode?: DarkModeOptions): void {
    if (!this.isBrowser) {
      return;
    }

    if (targetMode) {
      this.applyTheme(targetMode);
    } else {
      const next =
        this.themeMode() === EDarkModes.DARK
          ? EDarkModes.LIGHT
          : EDarkModes.DARK;
      this.applyTheme(next);
    }
  }

  getCurrentTheme(): DarkModeOptions {
    return this.themeSignal();
  }

  private applyTheme(theme: DarkModeOptions): void {
    if (!this.isBrowser) {
      return;
    }

    this.browser.setLocalStorageItem(BraDarkMode.STORAGE_KEY, theme);
    this.themeSignal.set(theme);
    if (theme === EDarkModes.SYSTEM) {
      this.darkModeQuery ??= this.getDarkModeQuery();
      this.systemPrefersDarkSignal.set(this.darkModeQuery?.matches ?? false);
    }
    this.handleSystemChanges(theme === EDarkModes.SYSTEM);
    this.updateThemeMode();
  }

  private getStoredTheme(): DarkModeOptions | undefined {
    if (!this.isBrowser) {
      return undefined;
    }

    const value = this.browser.getLocalStorageItem(BraDarkMode.STORAGE_KEY);
    if (
      value === EDarkModes.LIGHT ||
      value === EDarkModes.DARK ||
      value === EDarkModes.SYSTEM
    ) {
      return value;
    }
    return undefined;
  }

  private updateThemeMode(): void {
    const themeMode = this.themeMode();
    const html = this.document.documentElement;
    html.classList.toggle('dark', themeMode === EDarkModes.DARK);
    html.setAttribute('data-theme', themeMode);
    html.style.colorScheme = themeMode;
  }

  private getDarkModeQuery(): MediaQueryList | undefined {
    if (!this.isBrowser) {
      return;
    }
    return this.document.defaultView?.matchMedia(
      '(prefers-color-scheme: dark)',
    );
  }

  private handleSystemChanges(addListener: boolean): void {
    if (addListener) {
      this.darkModeQuery?.addEventListener('change', this.handleThemeChange);
    } else {
      this.darkModeQuery?.removeEventListener('change', this.handleThemeChange);
    }
  }
}
