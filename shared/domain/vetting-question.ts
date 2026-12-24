export const MAX_VETTING_QUESTION_LENGTH = 1000;
export const MAX_VETTING_OPTION_LENGTH = 200;
export const MAX_VETTING_OPTIONS = 50;

/** Whether the question offers choices, so it needs a list of options. */
export function needsVettingOptions(type: string | undefined): boolean {
  return type === 'select' || type === 'checkbox';
}

/** What is wrong with a vetting question, and which of its fields to fix. */
export interface VettingQuestionProblem {
  field: 'question' | 'options';
  message: string;
}

/**
 * What stops a vetting question from being saved, in words for the person
 * editing it, or null. The server refuses with it and the editors show it at
 * the question, so both follow the same rules.
 */
export function vettingQuestionProblem(question: {
  question: string;
  type: string;
  options?: readonly string[];
}): VettingQuestionProblem | null {
  if (question.question.trim() === '') {
    return {field: 'question', message: 'Fill in or remove the empty question'};
  }
  if (question.question.length > MAX_VETTING_QUESTION_LENGTH) {
    return {
      field: 'question',
      message: `Shorten the question to ${MAX_VETTING_QUESTION_LENGTH} characters`,
    };
  }
  const options = question.options ?? [];
  if (options.length > MAX_VETTING_OPTIONS) {
    return {
      field: 'options',
      message: `Use at most ${MAX_VETTING_OPTIONS} options`,
    };
  }
  if (options.some((option) => option.length > MAX_VETTING_OPTION_LENGTH)) {
    return {
      field: 'options',
      message: `Shorten each option to ${MAX_VETTING_OPTION_LENGTH} characters`,
    };
  }
  if (!needsVettingOptions(question.type)) return null;
  if (options.length === 0) {
    return {
      field: 'options',
      message: `Add at least one option to "${question.question}"`,
    };
  }
  if (options.some((option) => option.trim() === '')) {
    return {
      field: 'options',
      message: `Remove the blank option from "${question.question}"`,
    };
  }
  return null;
}

/**
 * Whether an applicant can answer a vetting question. A choice question needs
 * at least one non-blank option; one saved without any cannot be answered, so
 * the application form leaves it out and the backend does not require it.
 * Saving such a question is refused, but communities saved before that check
 * can still hold one.
 */
export function isAnswerableVettingQuestion(question: {
  type: string;
  options?: readonly string[];
}): boolean {
  if (!needsVettingOptions(question.type)) return true;
  return (question.options ?? []).some((option) => option.trim() !== '');
}
