import {
  needsVettingOptions,
  vettingQuestionProblem,
  type VettingQuestionProblem,
} from '@shared/domain/vetting-question';

export const VETTING_QUESTION_TYPES = [
  'text',
  'long_text',
  'boolean',
  'select',
  'checkbox',
] as const;

export type VettingQuestionType = (typeof VETTING_QUESTION_TYPES)[number];

export const VETTING_QUESTION_TYPE_OPTIONS: readonly {
  value: VettingQuestionType;
  label: string;
}[] = [
  {value: 'text', label: 'Short Text'},
  {value: 'long_text', label: 'Long Text'},
  {value: 'boolean', label: 'Yes/No'},
  {value: 'select', label: 'Dropdown'},
  {value: 'checkbox', label: 'Checkboxes'},
];

export function isVettingQuestionType(
  value: string,
): value is VettingQuestionType {
  return (VETTING_QUESTION_TYPES as readonly string[]).includes(value);
}

export interface VettingQuestionFormValue {
  id: string;
  question: string;
  type: VettingQuestionType;
  required: boolean;
  options: string[];
  optionsString: string;
}

export interface StoredVettingQuestion {
  id: string;
  question: string;
  type: string;
  required: boolean;
  options?: string[];
}

export function createEmptyVettingQuestion(): VettingQuestionFormValue {
  return {
    id: crypto.randomUUID(),
    question: '',
    type: 'text',
    required: true,
    options: [],
    optionsString: '',
  };
}

export function mapVettingQuestionsToForm(
  questions: readonly StoredVettingQuestion[] | undefined,
): VettingQuestionFormValue[] {
  return (questions ?? []).map((q) => ({
    id: q.id,
    question: q.question,
    type: isVettingQuestionType(q.type) ? q.type : 'text',
    required: q.required,
    options: q.options ?? [],
    optionsString: q.options?.join(', ') ?? '',
  }));
}

export function normalizeVettingQuestionsForSave(
  questions: readonly VettingQuestionFormValue[],
): {
  id: string;
  question: string;
  type: VettingQuestionType;
  required: boolean;
  options?: string[];
}[] {
  return questions.map((q) => {
    // The options input is hidden for other types, so leftovers are not sent.
    const options = needsVettingOptions(q.type)
      ? q.optionsString
          .split(',')
          .map((s) => s.trim())
          .filter((s) => !!s)
      : [];

    return {
      id: q.id || crypto.randomUUID(),
      question: q.question,
      type: q.type,
      required: q.required,
      options: options.length > 0 ? options : undefined,
    };
  });
}

/** What stops the save, by question id. Checks the questions as they are sent. */
export function vettingQuestionProblems(
  questions: readonly VettingQuestionFormValue[],
): Map<string, VettingQuestionProblem> {
  const problems = new Map<string, VettingQuestionProblem>();
  for (const question of normalizeVettingQuestionsForSave(questions)) {
    const problem = vettingQuestionProblem(question);
    if (problem) problems.set(question.id, problem);
  }
  return problems;
}

export function addVettingQuestion(
  questions: readonly VettingQuestionFormValue[],
): VettingQuestionFormValue[] {
  return [...questions, createEmptyVettingQuestion()];
}

export function removeVettingQuestion(
  questions: readonly VettingQuestionFormValue[],
  index: number,
): VettingQuestionFormValue[] {
  return questions.filter((_, i) => i !== index);
}

export function moveVettingQuestion(
  questions: readonly VettingQuestionFormValue[],
  index: number,
  direction: -1 | 1,
): VettingQuestionFormValue[] {
  const target = index + direction;
  if (target < 0 || target >= questions.length) return [...questions];
  const copy = [...questions];
  [copy[index], copy[target]] = [copy[target], copy[index]];
  return copy;
}

export function onVettingQuestionTypeChange(
  questions: readonly VettingQuestionFormValue[],
  index: number,
  value: VettingQuestionType,
): VettingQuestionFormValue[] {
  return questions.map((q, i) => (i === index ? {...q, type: value} : q));
}

export function onVettingQuestionFieldChange(
  questions: readonly VettingQuestionFormValue[],
  index: number,
  field: 'question' | 'optionsString',
  value: string,
): VettingQuestionFormValue[] {
  return questions.map((q, i) => (i === index ? {...q, [field]: value} : q));
}

export function onVettingQuestionRequiredChange(
  questions: readonly VettingQuestionFormValue[],
  index: number,
  checked: boolean,
): VettingQuestionFormValue[] {
  return questions.map((q, i) => (i === index ? {...q, required: checked} : q));
}
