import {
  Component,
  ChangeDetectionStrategy,
  input,
  output,
  signal,
  computed,
  inject,
} from '@angular/core';
import {NgTemplateOutlet} from '@angular/common';
import {toast} from 'ngx-sonner';
import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import {
  ACCEPTED_IMAGE_FILE_INPUT,
  getAcceptedImageFormatsMessage,
  getUnsupportedImageTypeMessage,
  isAcceptedImageMimeType,
} from '@/features/admin/utils/image-upload-policy';
import {BrowserPlatformService} from '@/core/services/browser-platform.service';

@Component({
  selector: 'app-event-poster-uploader',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ZardIconComponent, NgTemplateOutlet],
  host: {class: 'block'},
  template: `
    <div [class]="wrapperClasses()">
      <!-- Upload zone / preview pane -->
      <div
        data-testid="poster-upload-zone"
        [class]="
          'group relative aspect-4/5 flex-none overflow-hidden rounded-sm ' +
          zoneWidthClass() +
          ' ' +
          'border-2 transition-colors duration-150 ' +
          'focus-within:ring-2 focus-within:ring-primary focus-within:ring-offset-2 ' +
          uploadZoneClasses()
        "
        (dragenter)="onDragEnter($event)"
        (dragover)="onDragOver($event)"
        (dragleave)="onDragLeave($event)"
        (drop)="onDrop($event)"
      >
        <!-- The native input is the sole interactive control for the entire zone. -->
        <input
          #fileInput
          id="posterUpload"
          data-testid="poster-file-input"
          type="file"
          class="absolute inset-0 z-20 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
          (change)="onFileChange($event)"
          [attr.accept]="acceptedImageFileInput"
          [attr.aria-label]="uploadZoneAriaLabel()"
          [disabled]="uploadProgress() !== null"
        />

        @if (effectivePosterUrl()) {
          <!-- Preview state: image fills the zone -->
          @if (posterPreviewUrl()) {
            <img
              data-testid="poster-preview-image"
              [src]="posterPreviewUrl()!"
              alt="Selected poster preview"
              class="h-full w-full object-cover"
            />
          } @else {
            <img
              data-testid="poster-current-image"
              [src]="currentPosterUrl()!"
              loading="eager"
              decoding="async"
              alt="Current Poster"
              class="absolute inset-0 h-full w-full object-cover"
            />
          }

          <!-- Hover overlay on preview state -->
          @if (!isDragging()) {
            <div
              data-testid="poster-hover-overlay"
              class="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-background/0 text-foreground/0 transition-all duration-150 group-focus-within:bg-background/60 group-focus-within:text-foreground group-hover:bg-background/60 group-hover:text-foreground"
            >
              <z-icon zType="upload-cloud" class="h-6 w-6" />
              <span class="font-mono text-2xs tracking-widest uppercase"
                >Change poster</span
              >
            </div>
          }
        } @else {
          <!-- Empty state -->
          <div
            data-testid="poster-empty"
            class="flex h-full w-full flex-col items-center justify-center gap-2 p-4 text-center"
          >
            <z-icon
              zType="upload-cloud"
              [class]="
                'h-8 w-8 transition-transform duration-150 ' +
                (isDragOver()
                  ? 'scale-110 text-primary'
                  : 'text-muted-foreground')
              "
            />
            <span
              [class]="
                'font-mono text-2xs leading-tight tracking-widest uppercase ' +
                (isDragOver() ? 'text-primary' : 'text-muted-foreground')
              "
            >
              {{ isDragOver() ? 'Release to upload' : 'Drop poster here' }}
            </span>
            @if (!isDragOver()) {
              <span
                data-testid="poster-browse-hint"
                class="font-mono text-2xs text-muted-foreground"
                >or click to browse</span
              >
            }
          </div>
        }

        <!-- Drag-over highlight ring (shown over both empty and preview states) -->
        @if (isDragOver()) {
          <div
            data-testid="drag-over-overlay"
            class="pointer-events-none absolute inset-0 rounded-sm border-2 border-primary"
          ></div>
        }

        <!-- Upload progress overlay -->
        @if (uploadProgress() !== null) {
          <div
            data-testid="upload-progress-overlay"
            class="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-background/80"
          >
            <span
              class="font-mono text-xs tracking-widest text-foreground uppercase"
              >Uploading...</span
            >
            <div
              class="h-1.5 w-3/4 overflow-hidden rounded-full bg-foreground/20"
            >
              <div
                class="h-full rounded-full bg-primary transition-[width] duration-200"
                [style.width.%]="uploadProgress()"
              ></div>
            </div>
            <span class="font-mono text-2xs text-foreground/70"
              >{{ uploadProgress() }}%</span
            >
          </div>
        }
      </div>

      <ng-template #clearButton>
        <button
          type="button"
          data-testid="poster-clear-btn"
          (click)="clearFile(); $event.stopPropagation()"
          class="min-h-6 shrink-0 font-mono text-xs text-destructive-text uppercase hover:text-destructive-text"
          aria-label="Cancel file upload"
        >
          [ cancel ]
        </button>
      </ng-template>

      @if (layout() === 'compact') {
        <!-- The zone is the picker, so compact drops the separate choose-file control. -->
        <div class="w-full space-y-1.5" data-testid="poster-compact-controls">
          @if (fileName()) {
            <div class="flex items-center justify-between gap-2">
              <span
                data-testid="poster-file-name"
                class="min-w-0 truncate font-mono text-2xs text-muted-foreground"
                >{{ fileName() }}</span
              >
              <ng-container [ngTemplateOutlet]="clearButton" />
            </div>
          }
          <p class="font-mono text-2xs leading-snug text-muted-foreground">
            Recommended: 4:5 or 1:1 ratio, max 5MB.
            {{ acceptedImageFormatsMessage }}
          </p>
        </div>
      } @else {
        <!-- Controls -->
        <div class="grow space-y-4">
          <div class="space-y-2">
            <span
              class="block font-mono text-xs tracking-wider text-muted-foreground uppercase"
              data-testid="poster-controls-label"
              >{{ effectivePosterUrl() ? 'Replace Flyer' : 'Add Flyer' }}</span
            >
            <div class="flex items-center gap-4">
              <label
                for="posterUpload"
                class="cursor-pointer rounded-sm border border-border bg-muted px-4 py-2 font-mono text-xs tracking-widest text-foreground/80 uppercase transition-colors hover:border-primary/30 hover:bg-accent/10"
              >
                [ choose file ]
              </label>
              <span
                data-testid="poster-file-name"
                class="max-w-[200px] truncate font-mono text-xs text-muted-foreground"
              >
                {{ fileName() || 'no file selected' }}
              </span>
              @if (fileName()) {
                <ng-container [ngTemplateOutlet]="clearButton" />
              }
            </div>
            <p class="font-mono text-2xs text-muted-foreground italic">
              Recommended: 4:5 or 1:1 ratio, max 5MB
            </p>
            <p class="font-mono text-2xs text-muted-foreground">
              {{ acceptedImageFormatsMessage }}
            </p>
          </div>
        </div>
      }
    </div>
  `,
})
export class EventPosterUploaderComponent {
  private readonly browser = inject(BrowserPlatformService);

  protected readonly acceptedImageFileInput = ACCEPTED_IMAGE_FILE_INPUT;
  protected readonly acceptedImageFormatsMessage =
    getAcceptedImageFormatsMessage();

  /** Existing poster URL from the event record (shown when no local preview is selected). */
  readonly currentPosterUrl = input<string | null>(null);

  /**
   * Upload progress percentage (0–100) or null when no upload is in progress.
   * Passed down from the parent, which owns the upload operation.
   */
  readonly uploadProgress = input<number | null>(null);

  /**
   * `default`: drop zone with a replace-file panel beside it (stacked on
   * narrow screens). `compact`: zone fills the host's width with only the
   * picked file name and hints under it, for a narrow side column.
   */
  readonly layout = input<'default' | 'compact'>('default');

  protected readonly wrapperClasses = computed(() =>
    this.layout() === 'compact'
      ? 'flex flex-col items-start gap-2'
      : 'flex flex-col items-start gap-6 sm:flex-row',
  );

  protected readonly zoneWidthClass = computed(() =>
    this.layout() === 'compact' ? 'w-full' : 'w-48',
  );

  /** Emits the selected File when the user picks one, or null when they clear the selection. */
  fileChanged = output<File | null>();

  // ── Internal signals ────────────────────────────────────────────────────────

  readonly posterPreviewUrl = signal<string | null>(null);
  readonly fileName = signal<string>('');
  readonly isDragOver = signal(false);

  /** True while a drag is anywhere over the zone (dragenter fires before dragleave). */
  readonly isDragging = computed(() => this.isDragOver());

  /** Displays the local preview when available, otherwise falls back to the server URL. */
  readonly effectivePosterUrl = computed(
    () => this.posterPreviewUrl() || this.currentPosterUrl(),
  );

  /** CSS classes applied to the upload zone based on current state. */
  protected readonly uploadZoneClasses = computed(() => {
    if (this.isDragOver()) {
      return 'border-primary bg-primary/10';
    }
    if (this.effectivePosterUrl()) {
      return 'border-border';
    }
    return 'border-dashed border-border bg-muted/30 hover:border-primary/50 hover:bg-muted/50';
  });

  protected readonly uploadZoneAriaLabel = computed(() => {
    if (this.effectivePosterUrl()) {
      return 'Change event poster. Click or drag a new image here';
    }
    return 'Upload event poster. Click or drag an image here';
  });

  // ── Drag-and-drop handlers ───────────────────────────────────────────────────

  onDragEnter(event: DragEvent): void {
    event.preventDefault();
    this.isDragOver.set(true);
  }

  onDragOver(event: DragEvent): void {
    event.preventDefault(); // required to allow drop
  }

  onDragLeave(event: DragEvent): void {
    // Only clear if leaving the component entirely (not entering a child element)
    const current = event.currentTarget as Element;
    const related = event.relatedTarget as Node | null;
    if (!related || !current.contains(related)) {
      this.isDragOver.set(false);
    }
  }

  onDrop(event: DragEvent): void {
    event.preventDefault();
    this.isDragOver.set(false);

    // Ignore drops during an active upload
    if (this.uploadProgress() !== null) return;

    const file = event.dataTransfer?.files[0];
    if (file instanceof File) {
      this.handleFile(file);
    }
  }

  // ── File input handler ───────────────────────────────────────────────────────

  onFileChange(event: globalThis.Event): void {
    const target = event.target;
    if (!target || typeof target !== 'object' || !('files' in target)) return;
    const inputTarget = target as HTMLInputElement;
    // FileList in real browsers; may be an array-like in tests
    const fileList = inputTarget.files;
    const file = fileList ? fileList[0] : null;
    if (!(file instanceof File)) return;
    // Browsers skip `change` when the same file is picked again, so forget it.
    inputTarget.value = '';
    this.handleFile(file);
  }

  clearFile(): void {
    this.clearSelectedFileState();
    this.fileChanged.emit(null);
  }

  // ── Shared file handling ─────────────────────────────────────────────────────

  private handleFile(file: File): void {
    if (!isAcceptedImageMimeType(file.type)) {
      this.clearSelectedFileState();
      toast.error(getUnsupportedImageTypeMessage());
      this.fileChanged.emit(null);
      return;
    }

    this.clearSelectedFileState();
    this.posterPreviewUrl.set(this.browser.createObjectUrl(file));
    this.fileName.set(file.name);
    this.fileChanged.emit(file);
  }

  private clearSelectedFileState(): void {
    const prev = this.posterPreviewUrl();
    if (prev) this.browser.revokeObjectUrl(prev);
    this.posterPreviewUrl.set(null);
    this.fileName.set('');
  }
}
