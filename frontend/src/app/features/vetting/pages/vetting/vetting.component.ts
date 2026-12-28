import {
  Component,
  DOCUMENT,
  inject,
  signal,
  ChangeDetectionStrategy,
  effect,
  input,
  untracked,
  resource,
  computed,
  DestroyRef,
} from '@angular/core';
import {
  FormField,
  applyEach,
  form,
  required,
  requiredError,
  minLength,
  maxLength,
  submit,
  validate,
  type MaybeFieldTree,
} from '@angular/forms/signals';
import {AuthService} from '@/core/services/auth.service';
import {type MyApplication} from '@/features/vetting/models/application.model';
import {ApplicationsService} from '@/features/vetting/services/applications.service';
import {
  CommunitiesService,
  type VettingQuestion as CommunityVettingQuestion,
} from '@/core/services/communities.service';
import {Router, RouterLink} from '@angular/router';
import {toast} from 'ngx-sonner';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardInputDirective} from '@ui/components/primitives/input/input.directive';
import {ZardSkeletonComponent} from '@ui/components/primitives/skeleton/skeleton.component';
import {BraCodeOfConductLinkComponent} from '@ui/components/primitives/code-of-conduct-link/code-of-conduct-link.component';
import {type Id} from '@convex/_generated/dataModel';
import {api} from '@convex/_generated/api';
import {skipToken} from 'convex-angular';
import {injectScopedQuery} from '@/core/utils/scoped-query';
import type {CommunityPublicationStatus} from '@shared/domain/community-publication-status';
import {MAX_ANSWER_STRING_LENGTH} from '@shared/constants';
import {logger} from '@/utils/logger';
import {
  extractErrorMessage,
  getConvexErrorData,
} from '@/core/utils/error-message.utils';
import {vettingDraftKey} from '@/core/utils/vetting-drafts';
import {isAnswerableVettingQuestion} from '@shared/domain/vetting-question';
import {safeResourceValue} from '@/utils/resource';
import {readInputChecked} from '@ui/utils/dom-event';
import {generateId} from '@ui/utils/merge-classes';
import {
  castSignalFormField,
  isSignalFormFieldInvalid,
} from '@/utils/signal-form';

interface DisplayQuestion {
  id: string;
  label: string;
  type: string;
  required: boolean;
  options?: string[];
  placeholder?: string;
  minLength?: number;
}

interface QuestionsResourceResult {
  routeId: string | null;
  questions: DisplayQuestion[];
  organizerId: Id<'organizers'> | null;
  isApplicationUnavailable: boolean;
  unavailableMessage?: string;
  codeOfConduct?: string;
  communityName?: string;
}

type VettingAnswerValue = string | string[];

interface VettingFormModel {
  conduct: boolean;
  answers: Record<string, VettingAnswerValue>;
}

interface StoredVettingDraft {
  conduct: boolean;
  answers: Record<string, string | boolean | string[]>;
}

function isTextQuestionType(type: string): boolean {
  return type === 'text' || type === 'long_text' || type === 'paragraph';
}

function normalizeCodeOfConduct(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((entry) => typeof entry === 'string')
  );
}

function sanitizeStoredVettingData(value: unknown): StoredVettingDraft | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }

  const answers: Record<string, string | boolean | string[]> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === 'timestamp' || key === 'conduct') continue;
    if (
      typeof entry === 'string' ||
      typeof entry === 'boolean' ||
      isStringArray(entry)
    ) {
      answers[key] = entry;
    }
  }

  return {
    conduct: Reflect.get(value, 'conduct') === true,
    answers,
  };
}

function hasRestorableVettingDraft(
  conduct: boolean,
  answers: Record<string, VettingAnswerValue>,
): boolean {
  return conduct || Object.values(answers).some((value) => value.length > 0);
}

/**
 * The answer key a backend answer-validation error points at, if any.
 * Production redacts the message, so only ConvexError `data` is readable.
 * Only INVALID_INPUT counts: other codes can carry a `fieldName` that has
 * nothing to do with the applicant's answers.
 */
function readRejectedFieldName(err: unknown): string | null {
  const data = getConvexErrorData(err);
  if (!data || data['code'] !== 'INVALID_INPUT') return null;
  const fieldName: unknown = data['fieldName'];
  return typeof fieldName === 'string' ? fieldName : null;
}

function deriveCommunityStatus(community: {
  status?: CommunityPublicationStatus;
  vettingQuestions?: {id: string}[];
}): CommunityPublicationStatus {
  if (community.status) return community.status;
  return community.vettingQuestions && community.vettingQuestions.length > 0
    ? 'published'
    : 'draft';
}

@Component({
  selector: 'app-vetting',
  imports: [
    FormField,
    RouterLink,
    BraCodeOfConductLinkComponent,
    ZardButtonComponent,
    ZardInputDirective,
    ZardSkeletonComponent,
  ],
  templateUrl: './vetting.component.html',
  host: {
    '(document:visibilitychange)': 'onVisibilityChange()',
    '(window:beforeunload)': 'onBeforeUnload()',
  },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class VettingComponent {
  private readonly auth = inject(AuthService);
  private readonly appsService = inject(ApplicationsService);
  private readonly communitiesService = inject(CommunitiesService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly document = inject(DOCUMENT);

  readonly MAX_ANSWER_STRING_LENGTH = MAX_ANSWER_STRING_LENGTH;

  readonly id = input<string | undefined>();

  readonly errorMsg = signal('');
  /** Backend rejections keyed by question id, shown under that question. */
  readonly serverFieldErrors = signal<Record<string, string>>({});
  /** Shows success state after submission before navigation */
  readonly submissionComplete = signal(false);

  private readonly existingApplicationScope = computed(
    () => this.auth.user()?._id ?? null,
  );

  /**
   * Pre-check for existing application for the specific community.
   * If the user already has a pending or approved application for THIS organizer,
   * we show a status message instead of the form.
   * Note: Uses the resolved organizerId (from questionsResource) so slug-based
   * routes work correctly — the raw route param may be a slug, not a Convex ID.
   */
  private existingApplicationQuery = injectScopedQuery(
    api.communities.applications.getMyApplicationForOrganizer,
    this.existingApplicationScope,
    () => {
      const organizerId = this.organizerIdFromResource();
      return organizerId ? {organizerId} : skipToken;
    },
  );

  /** The user's existing application, exposed for template access */
  readonly existingApplication = computed<MyApplication | null>(
    () => this.existingApplicationQuery.data() ?? null,
  );

  /**
   * Resource that loads questions AND captures the organizerId that was used.
   * This prevents race conditions where the route param changes after questions load
   * but before submission - we submit with the same organizerId whose questions were shown.
   */
  questionsResource = resource({
    params: () => ({id: this.id(), user: this.auth.user()}),
    loader: async ({params}): Promise<QuestionsResourceResult> => {
      if (!params.user) {
        return {
          routeId: params.id ?? null,
          questions: [],
          organizerId: null,
          isApplicationUnavailable: false,
        };
      }

      const id = params.id;
      if (id) {
        const community = await this.communitiesService.getBySlugOrId(id);
        if (!community) {
          return {
            routeId: id,
            questions: [],
            organizerId: null,
            isApplicationUnavailable: true,
            unavailableMessage: 'This community was not found.',
          };
        }

        const status = deriveCommunityStatus(community);
        const vettingQuestions = community.vettingQuestions ?? [];
        if (status !== 'published' || vettingQuestions.length === 0) {
          return {
            routeId: id,
            questions: [],
            organizerId: community._id,
            isApplicationUnavailable: true,
            unavailableMessage:
              "This community isn't accepting applications right now.",
            communityName: community.name,
          };
        }

        return {
          routeId: id,
          // An unanswerable question would leave the applicant stuck behind a
          // disabled submit button, and the backend does not require it.
          questions: vettingQuestions
            .filter(isAnswerableVettingQuestion)
            .map((q: CommunityVettingQuestion) => ({
              id: q.id,
              label: q.question,
              type: q.type,
              required: q.required,
              options: q.options,
              placeholder:
                q.type === 'text' || q.type === 'long_text'
                  ? 'Enter your answer...'
                  : undefined,
              minLength: undefined,
            })),
          organizerId: community._id,
          isApplicationUnavailable: false,
          codeOfConduct: community.codeOfConduct,
          communityName: community.name,
        };
      } else {
        // No organizer specified - cannot show vetting form
        return {
          routeId: null,
          questions: [],
          organizerId: null,
          isApplicationUnavailable: true,
          unavailableMessage: 'No community was selected for vetting.',
        };
      }
    },
  });

  readonly questions = computed(
    () => safeResourceValue(this.questionsResource)?.questions ?? [],
  );
  readonly applicationUnavailable = computed(
    () =>
      safeResourceValue(this.questionsResource)?.isApplicationUnavailable ===
      true,
  );
  readonly isRejected = computed(
    () => this.existingApplication()?.status === 'rejected',
  );
  readonly rejectionReason = computed(() => {
    const application = this.existingApplication();
    return application?.denyReason ?? application?.reason ?? null;
  });
  readonly unavailableMessage = computed(
    () =>
      safeResourceValue(this.questionsResource)?.unavailableMessage ??
      "This community isn't accepting applications right now.",
  );
  protected readonly conductId = generateId('conduct');
  readonly codeOfConduct = computed(() =>
    normalizeCodeOfConduct(
      safeResourceValue(this.questionsResource)?.codeOfConduct,
    ),
  );
  readonly hasCodeOfConduct = computed(() => this.codeOfConduct() !== null);
  readonly communityName = computed(
    () => safeResourceValue(this.questionsResource)?.communityName,
  );
  isLoading = this.questionsResource.isLoading;
  readonly isExistingApplicationGateLoading = computed(() => {
    if (!this.id()) {
      return false;
    }

    // Optimistic activation window: the route was admitted on a cached
    // credential but auth has not settled, so the user-keyed resources have
    // not started. Show the gate skeleton instead of an empty question form.
    if (!this.auth.authSettled()) {
      return true;
    }

    if (!this.auth.user()) {
      return false;
    }

    if (this.questionsResource.error() || this.applicationUnavailable()) {
      return false;
    }

    if (this.questionsResource.isLoading()) {
      return true;
    }

    const organizerId = this.organizerIdFromResource();
    if (!organizerId) {
      return false;
    }

    return this.existingApplicationQuery.isLoading();
  });
  readonly existingApplicationGateErrorMessage = computed(() => {
    if (!this.auth.user() || !this.id()) {
      return null;
    }

    if (this.questionsResource.error()) {
      return "We couldn't load this community's application status right now. Refresh and try again.";
    }

    if (this.applicationUnavailable() || this.questionsResource.isLoading()) {
      return null;
    }

    if (!this.organizerIdFromResource()) {
      return "We couldn't load this community's application status right now. Refresh and try again.";
    }

    return this.existingApplicationQuery.error()
      ? "We couldn't check your application status right now. Refresh and try again."
      : null;
  });

  /**
   * The organizerId captured when questions were loaded - use this for submission,
   * NOT this.id() which could have changed after questions loaded.
   */
  readonly organizerIdFromResource = computed(
    () => safeResourceValue(this.questionsResource)?.organizerId ?? null,
  );

  private readonly questionById = computed(
    () => new Map(this.questions().map((q) => [q.id, q])),
  );

  readonly vettingModel = signal<VettingFormModel>({
    conduct: false,
    answers: {},
  });

  readonly vettingForm = form(this.vettingModel, (f) => {
    required(f.conduct, {when: () => this.hasCodeOfConduct()});
    applyEach(f.answers, (answer) => {
      required(answer, {
        when: ({key}) => {
          const q = this.questionById().get(key());
          return Boolean(q?.required && !(q.type === 'checkbox' && q.options));
        },
      });
      validate(answer, ({key, value}) => {
        const q = this.questionById().get(key());
        if (!q?.required || q.type !== 'checkbox' || !q.options) {
          return undefined;
        }
        const selected = value();
        return isStringArray(selected) && selected.length > 0
          ? undefined
          : requiredError();
      });
      minLength(answer, ({key}) => {
        const q = this.questionById().get(key());
        return q?.minLength && isTextQuestionType(q.type)
          ? q.minLength
          : undefined;
      });
      maxLength(answer, ({key}) => {
        const q = this.questionById().get(key());
        return q && isTextQuestionType(q.type)
          ? MAX_ANSWER_STRING_LENGTH
          : undefined;
      });
    });
  });

  readonly isSubmitting = computed(() => this.vettingForm().submitting());

  // Track if form was initialized for the active community
  readonly formInitialized = signal(false);

  private readonly activeStorageKey = signal<string | null>(null);
  private readonly activeDraftQuestions = signal<DisplayQuestion[]>([]);

  /**
   * Get the sessionStorage key for persisting form state.
   * Includes the account and the route community ID or slug: one draft per
   * account and form. Null when nobody is signed in.
   */
  private getStorageKey(routeId: string | null): string | null {
    const userId = this.auth.sessionUserId();
    return userId ? vettingDraftKey(userId, routeId ?? 'default') : null;
  }

  /**
   * Save current form values to sessionStorage for persistence across app switches.
   */
  private saveFormToStorage(storageKey = this.activeStorageKey()): void {
    if (!storageKey || !this.formInitialized()) return;
    // Save only while the account in the key is signed in.
    const userId = this.auth.sessionUserId();
    if (!userId || !storageKey.startsWith(vettingDraftKey(userId, ''))) return;

    try {
      const {conduct, answers} = this.vettingModel();
      const draftAnswers: Record<string, VettingAnswerValue> = {};
      for (const q of this.activeDraftQuestions()) {
        const value = answers[q.id];
        if (value !== undefined) {
          draftAnswers[q.id] = value;
        }
      }

      if (!hasRestorableVettingDraft(conduct, draftAnswers)) {
        sessionStorage.removeItem(storageKey);
        return;
      }

      sessionStorage.setItem(
        storageKey,
        JSON.stringify({
          ...draftAnswers,
          conduct,
          timestamp: Date.now(),
        }),
      );
    } catch (e) {
      // sessionStorage might be unavailable in private mode on some browsers
      logger.debug('[Vetting] Failed to save form to sessionStorage:', e);
    }
  }

  /**
   * Restore form values from sessionStorage if available.
   * Returns the saved draft or null if nothing saved.
   */
  private restoreFormFromStorage(
    storageKey: string,
  ): StoredVettingDraft | null {
    try {
      const saved = sessionStorage.getItem(storageKey);
      if (!saved) return null;

      const data: unknown = JSON.parse(saved);
      if (typeof data !== 'object' || data === null) {
        return null;
      }

      // Check if data is stale (older than 24 hours)
      const maxAge = 24 * 60 * 60 * 1000; // 24 hours
      const timestamp: unknown = Reflect.get(data, 'timestamp');
      if (typeof timestamp === 'number' && Date.now() - timestamp > maxAge) {
        sessionStorage.removeItem(storageKey);
        return null;
      }

      logger.debug('[Vetting] Restoring form from sessionStorage');
      return sanitizeStoredVettingData(data);
    } catch (e) {
      logger.debug('[Vetting] Failed to restore form from sessionStorage:', e);
      return null;
    }
  }

  /**
   * Clear saved form data from sessionStorage.
   * Called on successful submission.
   */
  private clearFormStorage(): void {
    const storageKey = this.activeStorageKey();
    if (!storageKey) return;

    try {
      sessionStorage.removeItem(storageKey);
    } catch (e) {
      logger.debug('[Vetting] Failed to clear sessionStorage:', e);
    } finally {
      if (this.saveDebounceTimeout) {
        clearTimeout(this.saveDebounceTimeout);
        this.saveDebounceTimeout = null;
      }
      this.formInitialized.set(false);
      this.activeStorageKey.set(null);
      this.activeDraftQuestions.set([]);
    }
  }

  private flushPendingSave(storageKey = this.activeStorageKey()): void {
    if (this.saveDebounceTimeout) {
      clearTimeout(this.saveDebounceTimeout);
      this.saveDebounceTimeout = null;
    }
    this.saveFormToStorage(storageKey);
  }

  constructor() {
    // Effect to initialize or reset the form model when questions load
    effect(() => {
      const error = this.questionsResource.error();
      if (error) {
        untracked(() => {
          logger.error('Failed to initialize vetting form', error);
          this.errorMsg.set('Failed to load vetting questions.');
          this.vettingForm().reset({conduct: false, answers: {}});
          this.formInitialized.set(false);
        });
        return;
      }

      const routeId = this.id() ?? null;
      const storageKey = this.getStorageKey(routeId);
      const activeStorageKey = untracked(() => this.activeStorageKey());
      if (activeStorageKey && activeStorageKey !== storageKey) {
        untracked(() => {
          this.flushPendingSave(activeStorageKey);
          this.vettingForm().reset({conduct: false, answers: {}});
          this.formInitialized.set(false);
          this.activeStorageKey.set(null);
          this.activeDraftQuestions.set([]);
        });
      }

      const result = safeResourceValue(this.questionsResource);
      if (result && result.routeId !== routeId) {
        return;
      }

      // Initialize for every community that accepts applications, even when
      // no question survives the answerable filter: the code of conduct and
      // submit button still belong to the form.
      if (
        storageKey &&
        result?.organizerId &&
        !result.isApplicationUnavailable
      ) {
        const qs = result.questions;
        untracked(() => {
          const savedData = this.restoreFormFromStorage(storageKey);
          const answers: Record<string, VettingAnswerValue> = {};

          for (const q of qs) {
            const savedValue = savedData?.answers[q.id];

            // Saved picks can name options the organizer has since removed.
            // Only current options are drawn, so a stale pick could never be
            // cleared and would fail every submit.
            if (q.type === 'checkbox') {
              answers[q.id] = Array.isArray(savedValue)
                ? savedValue.filter((value) => q.options?.includes(value))
                : [];
            } else if (q.type === 'select') {
              answers[q.id] =
                typeof savedValue === 'string' &&
                q.options?.includes(savedValue)
                  ? savedValue
                  : '';
            } else if (q.type === 'boolean') {
              // Radio buttons store string values
              if (typeof savedValue === 'string') {
                answers[q.id] = savedValue;
              } else if (typeof savedValue === 'boolean') {
                answers[q.id] = savedValue ? 'true' : 'false';
              } else {
                answers[q.id] = '';
              }
            } else {
              answers[q.id] = typeof savedValue === 'string' ? savedValue : '';
            }
          }

          this.vettingForm().reset({
            conduct: savedData?.conduct ?? false,
            answers,
          });
          this.activeStorageKey.set(storageKey);
          this.activeDraftQuestions.set(qs);
          this.formInitialized.set(true);

          if (savedData) {
            toast.info('Form restored', {
              description: 'Your previous answers have been restored.',
              duration: 3000,
            });
          }
        });
      } else {
        untracked(() => {
          this.vettingForm().reset({conduct: false, answers: {}});
          this.formInitialized.set(false);
          this.activeStorageKey.set(null);
          this.activeDraftQuestions.set([]);
        });
      }
    });

    // Apply dark mode to document root so accessibility tools compute contrast
    // against the actual dark background, not the light-mode body background.
    // The vetting page always renders in dark mode regardless of user preference.
    const htmlEl = this.document.documentElement;
    if (htmlEl) {
      const hadDark = htmlEl.classList.contains('dark');
      const prevColorScheme = htmlEl.style.colorScheme;
      htmlEl.classList.add('dark');
      htmlEl.style.colorScheme = 'dark';
      this.destroyRef.onDestroy(() => {
        if (!hadDark) htmlEl.classList.remove('dark');
        htmlEl.style.colorScheme = prevColorScheme;
      });
    }

    this.destroyRef.onDestroy(() => {
      this.flushPendingSave();
    });
  }

  /**
   * Called on form input events to trigger save.
   * Debounces saves to avoid excessive storage writes.
   */
  private saveDebounceTimeout: ReturnType<typeof setTimeout> | null = null;

  onFormInput(): void {
    const storageKey = this.activeStorageKey();
    if (!storageKey) return;

    // Debounce saves - wait 500ms after last input before saving
    if (this.saveDebounceTimeout) {
      clearTimeout(this.saveDebounceTimeout);
    }
    this.saveDebounceTimeout = setTimeout(() => {
      this.saveDebounceTimeout = null;
      this.saveFormToStorage(storageKey);
    }, 500);
  }

  protected onVisibilityChange(): void {
    if (this.document.visibilityState === 'hidden') {
      this.saveFormToStorage();
    }
  }

  protected onBeforeUnload(): void {
    this.saveFormToStorage();
  }

  onCheckboxChange(controlId: string, option: string, event: Event) {
    const checked = readInputChecked(event.target);
    if (checked === null) return;
    const field = this.vettingForm.answers[controlId];
    if (!field) return;
    const fieldState = field();
    const rawCurrent = fieldState.value();
    const current = isStringArray(rawCurrent) ? rawCurrent : [];
    if (checked) {
      if (!current.includes(option)) {
        fieldState.value.set([...current, option]);
      }
    } else {
      fieldState.value.set(current.filter((o) => o !== option));
    }
    fieldState.markAsTouched();
  }

  getField(fieldId: string): MaybeFieldTree<VettingAnswerValue> | null {
    return this.vettingForm.answers[fieldId] ?? null;
  }

  asStringField(
    field: MaybeFieldTree<VettingAnswerValue> | null,
  ): MaybeFieldTree<string> | null {
    return castSignalFormField<string>(field);
  }

  isCheckboxSelected(
    field: MaybeFieldTree<VettingAnswerValue> | null,
    option: string,
  ): boolean {
    if (!field) return false;
    const value = field().value();
    return isStringArray(value) && value.includes(option);
  }

  protected readonly isFieldInvalid = isSignalFormFieldInvalid;

  /**
   * Ids of the error messages currently shown for a question, for the
   * control's `aria-describedby`. Null when there is nothing to announce.
   */
  describedByIds(
    questionId: string,
    field: MaybeFieldTree<VettingAnswerValue> | null,
  ): string | null {
    const ids: string[] = [];
    if (field && this.isFieldInvalid(field)) {
      for (const {kind} of field().errors()) {
        ids.push(`${questionId}-${kind.toLowerCase()}-error`);
      }
    }
    if (this.serverFieldErrors()[questionId]) {
      ids.push(`${questionId}-server-error`);
    }
    return ids.length > 0 ? ids.join(' ') : null;
  }

  /**
   * Serialize answers from the form model for submission.
   * Radio-backed boolean answers convert `'true'`/`'false'` to real booleans
   * and omit the `''` sentinel so unanswered optional booleans stay unset.
   */
  private extractAnswersForSubmit(): Record<
    string,
    string | string[] | boolean
  > {
    const modelAnswers = this.vettingModel().answers;
    const values: Record<string, string | string[] | boolean> = {};

    for (const q of this.questions()) {
      const raw = modelAnswers[q.id];
      if (q.type === 'checkbox') {
        values[q.id] = isStringArray(raw) ? raw : [];
      } else if (q.type === 'boolean') {
        if (raw === 'true') {
          values[q.id] = true;
        } else if (raw === 'false') {
          values[q.id] = false;
        }
      } else {
        values[q.id] = typeof raw === 'string' ? raw : '';
      }
    }

    return values;
  }

  async onSubmit(event?: Event) {
    event?.preventDefault();

    // Early auth check - before form validation
    const user = this.auth.currentUser();
    if (!user) {
      this.errorMsg.set('You must be logged in to apply.');
      return;
    }

    if (!this.formInitialized() || this.isSubmitting()) return;

    this.serverFieldErrors.set({});
    this.errorMsg.set('');

    await submit(this.vettingForm, {
      onInvalid: (formTree) => {
        formTree().errorSummary()[0]?.fieldTree().focusBoundControl();
      },
      action: async () => {
        const questions = this.questions();

        try {
          const answers = this.extractAnswersForSubmit();

          logger.debug('[Vetting] Extracted form values:', answers);

          // Use organizerIdFromResource - the organizerId captured when questions loaded,
          // not the current route param which could have changed
          const appData = {
            organizerId: this.organizerIdFromResource() || undefined,
            answers: {
              ...answers,
              source: 'web',
            },
          };

          logger.debug('[Vetting] Final appData:', appData);

          await this.appsService.create(appData);

          // Clear saved form data since submission was successful
          this.clearFormStorage();

          // Show success state immediately - provides visual feedback even if toast fails
          this.submissionComplete.set(true);

          // Show success toast to confirm submission
          toast.success('application sent', {
            description: 'taking you home...',
            duration: 3000,
          });

          // Brief delay to let user see success state before navigation
          // This ensures users on slow devices/connections see confirmation
          if (this.destroyRef.destroyed) return;
          await new Promise<void>((resolve) => {
            const timer = setTimeout(() => {
              unregisterDestroy();
              resolve();
            }, 1500);
            const unregisterDestroy = this.destroyRef.onDestroy(() => {
              clearTimeout(timer);
              resolve();
            });
          });

          if (this.destroyRef.destroyed) return;
          await this.router.navigate(['/']);
        } catch (err: unknown) {
          logger.error('Operation failed', err);
          const rejectedFieldName = readRejectedFieldName(err);
          let error: string;
          if (rejectedFieldName === null) {
            error = extractErrorMessage(err) || 'Something went wrong';
          } else if (questions.some((q) => q.id === rejectedFieldName)) {
            this.serverFieldErrors.set({
              [rejectedFieldName]:
                "this answer wasn't accepted. refresh the page to load the latest questions, then try again.",
            });
            error =
              "one of your answers wasn't accepted. check the highlighted question.";
          } else {
            error =
              'this community may have updated its questions. refresh the page to load them, then try again.';
          }
          this.errorMsg.set(error);

          // Also show error toast for visibility
          toast.error('Submission failed', {
            description: error,
            duration: 6000,
          });
        }
      },
    });
  }
}
