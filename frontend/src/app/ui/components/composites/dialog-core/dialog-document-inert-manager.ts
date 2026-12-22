import {isPlatformBrowser} from '@angular/common';
import {
  computed,
  DOCUMENT,
  inject,
  Injectable,
  PLATFORM_ID,
  signal,
  untracked,
} from '@angular/core';

import {noopFn} from '@ui/utils/noop';

interface InertRestoreState {
  element: HTMLElement;
  previousInert: string | null;
}

@Injectable({
  providedIn: 'root',
})
export class BraDialogDocumentInertManager {
  private readonly document = inject(DOCUMENT);
  private readonly platformId = inject(PLATFORM_ID);
  private readonly panes = signal<HTMLElement[]>([]);
  readonly activePane = computed(() => this.panes().at(-1));
  private restoreStates: InertRestoreState[] = [];

  activate(pane: HTMLElement): () => void {
    if (!isPlatformBrowser(this.platformId)) {
      return noopFn;
    }

    // Capture the trigger before setting `inert` on `<app-root>`, which blurs
    // any focused descendant and would otherwise make CdkTrapFocus remember `body`.
    const previousActiveElement =
      this.document.activeElement instanceof HTMLElement &&
      this.document.activeElement !== this.document.body
        ? this.document.activeElement
        : null;

    const previousPanes = untracked(this.panes);
    if (previousPanes.length === 0) {
      this.applyInert();
    }
    this.panes.set([...previousPanes, pane]);

    let released = false;
    return () => {
      if (released) {
        return;
      }

      released = true;
      const remaining = untracked(this.panes).filter((item) => item !== pane);
      this.panes.set(remaining);
      if (remaining.length === 0) {
        this.restoreInert();
      }

      const currentActive = this.document.activeElement;
      if (
        previousActiveElement &&
        previousActiveElement.isConnected &&
        (currentActive === null ||
          currentActive === this.document.body ||
          !currentActive.isConnected)
      ) {
        previousActiveElement.focus();
      }
    };
  }

  private applyInert(): void {
    const body = this.document.body;
    const overlayContainer = this.document.querySelector(
      '.cdk-overlay-container',
    );

    this.restoreStates = Array.from(body.children)
      .filter(
        (child) =>
          child !== overlayContainer && !child.contains(overlayContainer),
      )
      .map((element) => ({
        element: element as HTMLElement,
        previousInert: element.getAttribute('inert'),
      }));

    for (const {element} of this.restoreStates) {
      element.setAttribute('inert', '');
    }
  }

  private restoreInert(): void {
    for (const {element, previousInert} of this.restoreStates) {
      if (previousInert === null) {
        element.removeAttribute('inert');
      } else {
        element.setAttribute('inert', previousInert);
      }
    }

    this.restoreStates = [];
  }
}
