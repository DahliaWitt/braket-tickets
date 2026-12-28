import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import {
  email,
  form,
  FormField,
  maxLength,
  required,
  validate,
  type MaybeFieldTree,
} from '@angular/forms/signals';
import {Router, RouterLink} from '@angular/router';
import {toast} from 'ngx-sonner';
import {CommunitiesService} from '@/core/services/communities.service';
import {extractErrorMessage} from '@/core/utils/error-message.utils';
import {logger} from '@/utils/logger';
import {
  isSignalFormFieldInvalid,
  notBlank,
  signalFormFieldHasError,
} from '@/utils/signal-form';
import {
  generateCommunitySlug,
  isCommunitySlug,
} from '@shared/domain/community-slug';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import {ZardSwitchComponent} from '@ui/components/primitives/switch/switch.component';
import {ZardCardComponent} from '@ui/components/primitives/card/card.component';
import {ZardInputDirective} from '@ui/components/primitives/input/input.directive';
import {VettingQuestionsEditorComponent} from '@/features/admin/components/vetting-questions-editor/vetting-questions-editor.component';
import {
  addVettingQuestion,
  normalizeVettingQuestionsForSave,
  type VettingQuestionFormValue,
  vettingQuestionProblems,
} from '@/features/admin/components/vetting-questions-editor/vetting-questions.helpers';
import {COMMUNITY_SLUG_ERROR} from '../../community-admin-settings/community-admin-settings.helpers';
import {type HasUnsavedChanges} from '@/features/admin/guards/unsaved-changes.guard';

@Component({
  selector: 'app-admin-create-community',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    FormField,
    ZardButtonComponent,
    ZardIconComponent,
    ZardCardComponent,
    ZardSwitchComponent,
    ZardInputDirective,
    VettingQuestionsEditorComponent,
  ],
  templateUrl: './create-community.component.html',
  host: {
    '(window:beforeunload)': 'onBeforeUnload($event)',
  },
})
export class AdminCreateCommunityComponent implements HasUnsavedChanges {
  private readonly router = inject(Router);
  private readonly communitiesService = inject(CommunitiesService);

  readonly communityModel = signal({
    name: '',
    slug: '',
    email: '',
    contactInfo: '',
    description: '',
    isPublicDirectory: false,
    vettingQuestions: [] as VettingQuestionFormValue[],
  });

  readonly f = form(this.communityModel, (f) => {
    required(f.name);
    notBlank(f.name);
    maxLength(f.name, 200);
    required(f.slug);
    validate(f.slug, ({value}) => {
      const slug = value();
      if (!slug) return undefined;
      return isCommunitySlug(slug)
        ? undefined
        : {kind: 'communitySlug', message: COMMUNITY_SLUG_ERROR};
    });
    email(f.email);
    maxLength(f.description, 2000);
  });

  readonly submitted = signal(false);
  readonly isSaving = signal(false);
  private readonly saved = signal(false);
  private readonly slugManuallyEdited = signal(false);

  readonly isDirty = computed(() => {
    if (this.saved()) return false;
    const m = this.communityModel();
    return (
      m.name !== '' ||
      m.slug !== '' ||
      m.email !== '' ||
      m.contactInfo !== '' ||
      m.description !== '' ||
      m.isPublicDirectory ||
      m.vettingQuestions.length > 0
    );
  });

  onBeforeUnload(event: BeforeUnloadEvent): void {
    if (this.isDirty()) {
      event.preventDefault();
    }
  }

  readonly questionProblems = computed(() =>
    vettingQuestionProblems(this.communityModel().vettingQuestions),
  );

  readonly isSubmitDisabled = computed(
    () =>
      this.f().invalid() || this.questionProblems().size > 0 || this.isSaving(),
  );

  readonly autoSlug = computed(() =>
    generateCommunitySlug(this.communityModel().name || ''),
  );

  readonly displaySlug = computed(
    () => this.communityModel().slug || this.autoSlug(),
  );

  onNameInput(): void {
    if (this.slugManuallyEdited()) return;
    const auto = this.autoSlug();
    if (this.communityModel().slug !== auto) {
      this.communityModel.update((m) => ({...m, slug: auto}));
    }
  }

  onSlugInput(): void {
    const slug = this.communityModel().slug;
    this.slugManuallyEdited.set(slug !== '' && slug !== this.autoSlug());
  }

  isSlugInvalid(): boolean {
    return isSignalFormFieldInvalid(this.f.slug, this.submitted(), {
      includeDirty: true,
    });
  }

  protected isSlugErrorVisible(): boolean {
    return this.isSlugInvalid() && this.hasError(this.f.slug, 'communitySlug');
  }

  hasError<T>(field: MaybeFieldTree<T>, errorKind: string): boolean {
    return signalFormFieldHasError(field, errorKind);
  }

  addQuestion(): void {
    this.communityModel.update((m) => ({
      ...m,
      vettingQuestions: addVettingQuestion(m.vettingQuestions),
    }));
  }

  onVettingQuestionsChange(questions: VettingQuestionFormValue[]): void {
    this.communityModel.update((m) => ({
      ...m,
      vettingQuestions: questions,
    }));
  }

  setPublicDirectory(isPublicDirectory: boolean): void {
    this.communityModel.update((m) => ({
      ...m,
      isPublicDirectory,
    }));
  }

  async onSubmit(): Promise<void> {
    this.submitted.set(true);
    if (this.f().invalid() || this.questionProblems().size > 0) return;

    const formValue = this.communityModel();
    const trimmedName = formValue.name.trim();
    if (!trimmedName) return;

    this.isSaving.set(true);
    try {
      await this.communitiesService.create({
        name: trimmedName,
        slug: this.displaySlug(),
        email: formValue.email || undefined,
        contactInfo: formValue.contactInfo || undefined,
        description: formValue.description || undefined,
        status: 'draft',
        isPublicDirectory: formValue.isPublicDirectory,
        vettingQuestions: normalizeVettingQuestionsForSave(
          formValue.vettingQuestions,
        ),
      });

      this.saved.set(true);
      void this.router.navigate(['/admin/communities']);
    } catch (error) {
      logger.error('Failed to save community', error);
      toast.error(extractErrorMessage(error) || 'Failed to save community');
    } finally {
      this.isSaving.set(false);
    }
  }
}
