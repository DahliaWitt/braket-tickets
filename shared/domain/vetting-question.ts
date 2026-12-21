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
  if (question.type !== 'select' && question.type !== 'checkbox') {
    return true;
  }
  return (question.options ?? []).some((option) => option.trim() !== '');
}
