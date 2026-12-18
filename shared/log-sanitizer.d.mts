export const REDACTED_VALUE: '[REDACTED]';
export const CIRCULAR_VALUE: '[Circular]';
export const UNSANITIZABLE_VALUE: '[Unsanitizable]';

export function sanitizeString(value: string): string;

export function sanitize<T>(value: T): T;
