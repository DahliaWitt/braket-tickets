import {CdkDialogContainer} from '@angular/cdk/dialog';
import {CdkPortalOutlet} from '@angular/cdk/portal';
import {
  ChangeDetectionStrategy,
  Component,
  inject,
  type TemplateRef,
  type Type,
  type ViewContainerRef,
} from '@angular/core';

import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import {mergeClasses} from '@ui/utils/merge-classes';

import type {BraDialogRef} from './dialog-ref';
import {type BraDialogVariant, dialogVariants} from './dialog.variants';

export type OnClickCallback<R> = (instance: R) => false | void | object;

export class BraDialogOptions<T, U> {
  zCancelText?: string | null;
  zClosable?: boolean;
  zContent?: string | TemplateRef<T> | Type<T>;
  zCustomClasses?: string;
  zData?: U;
  zDescription?: string;
  zHideFooter?: boolean;
  zMaskClosable?: boolean;
  zOkDestructive?: boolean;
  zOkText?: string | null;
  /** Runs on every dismissal except `close()`. Return `false` to stay open, except on Back. */
  zOnCancel?: OnClickCallback<T>;
  /** Return `false` to stay open. */
  zOnOk?: OnClickCallback<T>;
  zTitle?: string;
  zVariant?: BraDialogVariant;
  zViewContainerRef?: ViewContainerRef;
  zWidth?: string;
}

/** CDK only attaches components and templates, so string content needs a host. */
@Component({
  selector: 'bra-dialog-text',
  template: `{{ text }}`,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {'data-testid': 'z-content'},
})
export class BraDialogTextComponent {
  protected readonly text = inject(BraDialogOptions).zContent;
}

@Component({
  selector: 'bra-dialog',
  imports: [CdkPortalOutlet, ZardButtonComponent, ZardIconComponent],
  template: `
    @if (options.zClosable !== false) {
      <button
        type="button"
        data-testid="z-close-header-button"
        z-button
        zType="ghost"
        zSize="sm"
        class="absolute top-1 right-1"
        aria-label="Close dialog"
        (click)="dialogRef.cancel()"
      >
        <z-icon zType="x" />
      </button>
    }

    @if (options.zTitle || options.zDescription) {
      <header class="flex flex-col space-y-1.5 text-center sm:text-left">
        @if (options.zTitle) {
          <h2
            data-testid="z-title"
            [id]="_config.ariaLabelledBy"
            class="bra-dialog-title sm:pl-0"
            [class.px-5]="options.zClosable !== false"
          >
            {{ options.zTitle }}
          </h2>
        }

        @if (options.zDescription) {
          <p
            data-testid="z-description"
            [id]="_config.ariaDescribedBy"
            class="text-sm text-muted-foreground"
          >
            {{ options.zDescription }}
          </p>
        }
      </header>
    }

    <div
      class="flex min-h-0 flex-col space-y-4 overflow-y-auto"
      data-testid="z-body"
    >
      <ng-template cdkPortalOutlet />
    </div>

    @if (!options.zHideFooter) {
      <footer class="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        @if (options.zCancelText !== null) {
          <button
            type="button"
            data-testid="z-cancel-button"
            z-button
            zType="outline"
            cdkFocusInitial
            (click)="dialogRef.cancel()"
          >
            {{ options.zCancelText || 'cancel' }}
          </button>
        }

        @if (options.zOkText !== null) {
          <button
            type="button"
            data-testid="z-ok-button"
            z-button
            [zType]="options.zOkDestructive ? 'destructive' : 'default'"
            (click)="dialogRef.ok()"
          >
            {{ options.zOkText || 'confirm' }}
          </button>
        }
      </footer>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class]': 'classes',
    '[style.width]': 'options.zWidth',
    '[attr.data-variant]': 'options.zVariant ?? "default"',
    'animate.enter': 'animate-in',
    'animate.leave': 'dialog-leave animate-out',
  },
})
export class BraDialogComponent extends CdkDialogContainer {
  protected readonly options =
    inject<BraDialogOptions<unknown, unknown>>(BraDialogOptions);
  protected readonly classes = mergeClasses(
    dialogVariants({zVariant: this.options.zVariant}),
    this.options.zCustomClasses,
  );

  /** Set by the service before content attaches. */
  dialogRef!: Pick<BraDialogRef, 'ok' | 'cancel'>;

  /** Angular removes the element when `animate.leave` ends, or at once without motion. */
  whenRemoved(): Promise<void> {
    const element = this._elementRef.nativeElement;
    const pane = element.parentElement;
    if (!element.isConnected || !pane) return Promise.resolve();

    return new Promise((resolve) => {
      new MutationObserver((_records, observer) => {
        if (element.isConnected) return;
        observer.disconnect();
        resolve();
      }).observe(pane, {childList: true});
    });
  }
}
