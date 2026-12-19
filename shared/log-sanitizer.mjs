/**
 * Shared log sanitizer for frontend, Convex backend, and ops logging.
 *
 * Keep PII field matching and string redaction centralized so every runtime
 * scrubs the same data classes.
 */

export const REDACTED_VALUE = '[REDACTED]';
export const CIRCULAR_VALUE = '[Circular]';
export const UNSANITIZABLE_VALUE = '[Unsanitizable]';

const SENSITIVE_FIELD_PATTERNS = [
  // Authentication & Authorization
  'password',
  'token',
  'accessToken',
  'refreshToken',
  'idToken',
  'authToken',
  'apiKey',
  'apiSecret',
  'secret',
  'secretKey',
  'privateKey',
  'credential',
  'credentials',
  // Personal Identifiable Information (PII)
  'email',
  'phone',
  'phoneNumber',
  'ssn',
  'socialSecurity',
  'dob',
  'dateOfBirth',
  'address',
  'street',
  'creditCard',
  'cardNumber',
  'cvv',
  'iban',
  'accountNumber',
  'routingNumber',
  // Session & Security
  'sessionId',
  'sessionToken',
  'csrfToken',
  'xsrfToken',
  'nonce',
  // Payment
  'paymentToken',
  'cardToken',
  'sourceId',
  // Convex specific
  'convexToken',
  'adminKey',
];

const KEY_PART_PATTERN = /[A-Z]+(?=[A-Z][a-z]|\b)|[A-Z]?[a-z]+|\d+/g;
const EMAIL_PATTERN = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const SSN_PATTERN = /\b\d{3}-\d{2}-\d{4}\b/g;
const US_PHONE_PATTERN =
  /(?:\+?1[-.\s]?)?(?:\(\d{3}\)|\d{3})[-.\s]?\d{3}[-.\s]?\d{4}/g;
const CARD_NUMBER_CANDIDATE_PATTERN = /\b(?:\d[ -]?){12,18}\d\b/g;
const STRIPE_SECRET_PATTERN = /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9_]+\b/g;
const STRIPE_WEBHOOK_SECRET_PATTERN = /\bwhsec_[A-Za-z0-9_]+\b/g;
// Separator matches either a `:`/`=` delimiter (with optional surrounding
// whitespace, as in `token=abc`, `token:abc`, and URL query strings) or
// whitespace alone (as in `Bearer abc`). Requiring a delimiter OR whitespace —
// rather than mandatory trailing whitespace — is what lets URL/query/header
// secrets like `?token=<value>` and `authorization:<value>` get redacted.
const LABELED_SECRET_VALUE_PATTERN =
  /\b(token|secret|api[_ -]?key|authorization|bearer)(\s*[:=]\s*|\s+)([A-Za-z0-9._~+/=-]{8,})\b/gi;

// OAuth `state` values, as Better Auth logs them (`state: '<value>'`) and as
// they appear in callback URLs (`?state=<value>`). The 16-char floor keeps
// ordinary status words such as `state: 'submitted'` readable.
const OAUTH_STATE_VALUE_PATTERN =
  /\b(state['"]?\s*[:=]\s*)(['"]?)([A-Za-z0-9._~+/=-]{16,})\2/gi;

const NORMALIZED_SENSITIVE_FIELD_PATTERNS = SENSITIVE_FIELD_PATTERNS.map(
  (pattern) => normalizeKeyParts(pattern),
);

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeKey(key) {
  return key.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function normalizeKeyParts(key) {
  return key
    .split(/[^a-zA-Z0-9]+/)
    .flatMap((segment) => segment.match(KEY_PART_PATTERN) ?? [])
    .map((part) => part.toLowerCase());
}

function containsContiguousKeyParts(keyParts, patternParts) {
  if (patternParts.length === 0 || patternParts.length > keyParts.length) {
    return false;
  }

  for (
    let index = 0;
    index <= keyParts.length - patternParts.length;
    index += 1
  ) {
    const matches = patternParts.every(
      (part, offset) => keyParts[index + offset] === part,
    );
    if (matches) {
      return true;
    }
  }

  return false;
}

function isSensitiveKey(key) {
  const normalizedKey = normalizeKey(key);
  const keyParts = normalizeKeyParts(key);
  if (keyParts.length === 0) {
    return false;
  }

  return NORMALIZED_SENSITIVE_FIELD_PATTERNS.some((patternParts) => {
    if (containsContiguousKeyParts(keyParts, patternParts)) {
      return true;
    }

    return patternParts.length > 1 && normalizedKey === patternParts.join('');
  });
}

function isLuhnValid(raw) {
  const digits = raw.replace(/[^\d]/g, '');
  if (digits.length < 13 || digits.length > 19) {
    return false;
  }

  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    const charCode = digits.charCodeAt(i) - 48;
    if (charCode < 0 || charCode > 9) {
      return false;
    }

    let digit = charCode;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) {
        digit -= 9;
      }
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }

  return sum % 10 === 0;
}

export function sanitizeString(value) {
  // State runs first so a digit run inside it cannot be half-redacted by the
  // phone pattern and then slip past the state match.
  const withCommonPiiRedacted = value
    .replace(
      OAUTH_STATE_VALUE_PATTERN,
      (_match, label, quote) => `${label}${quote}${REDACTED_VALUE}${quote}`,
    )
    .replace(EMAIL_PATTERN, REDACTED_VALUE)
    .replace(SSN_PATTERN, REDACTED_VALUE)
    .replace(US_PHONE_PATTERN, REDACTED_VALUE)
    .replace(STRIPE_SECRET_PATTERN, REDACTED_VALUE)
    .replace(STRIPE_WEBHOOK_SECRET_PATTERN, REDACTED_VALUE)
    .replace(
      LABELED_SECRET_VALUE_PATTERN,
      (_match, label, separator) => `${label}${separator}${REDACTED_VALUE}`,
    );

  return withCommonPiiRedacted.replace(
    CARD_NUMBER_CANDIDATE_PATTERN,
    (match) => (isLuhnValid(match) ? REDACTED_VALUE : match),
  );
}

/**
 * Deep-copies `value` with sensitive keys and string PII redacted.
 *
 * Safe on any input: a reference back to an object that is still being copied
 * becomes CIRCULAR_VALUE, an object reached twice is copied once and shared,
 * and any failure (a throwing getter, a revoked Proxy) yields
 * UNSANITIZABLE_VALUE instead of an exception. A shared copy keeps the
 * CIRCULAR_VALUE markers from the path that first built it, so in a cyclic
 * graph a later path can show a marker where the full object appears earlier
 * in the same output. Loggers call this before error reporting, so a throw
 * here would drop the original error.
 */
export function sanitize(value) {
  if (typeof value !== 'object' || value === null) {
    return typeof value === 'string' ? sanitizeString(value) : value;
  }
  try {
    return sanitizeValue(value, new WeakSet(), new WeakMap());
  } catch {
    return UNSANITIZABLE_VALUE;
  }
}

/**
 * @param {unknown} value
 * @param {WeakSet<object>} inProgress objects on the current copy path
 * @param {WeakMap<object, unknown>} copies finished copies, keyed by original
 */
function sanitizeValue(value, inProgress, copies) {
  if (typeof value === 'string') {
    return sanitizeString(value);
  }

  if (typeof value !== 'object' || value === null) {
    return value;
  }

  if (inProgress.has(value)) {
    return CIRCULAR_VALUE;
  }

  if (copies.has(value)) {
    return copies.get(value);
  }

  inProgress.add(value);
  try {
    const sanitized = copyObject(value, (child) =>
      sanitizeValue(child, inProgress, copies),
    );
    copies.set(value, sanitized);
    return sanitized;
  } finally {
    inProgress.delete(value);
  }
}

/**
 * Copies own enumerable fields. A field whose getter throws becomes
 * UNSANITIZABLE_VALUE so the rest of the object still gets logged.
 */
function copyFields(source, target, recurse) {
  for (const key of Object.keys(source)) {
    const fieldValue = isSensitiveKey(key)
      ? REDACTED_VALUE
      : orUnsanitizable(() => recurse(Reflect.get(source, key)));
    Reflect.set(target, key, fieldValue);
  }
}

/** Runs `read`, turning a throw into UNSANITIZABLE_VALUE. */
function orUnsanitizable(read) {
  try {
    return read();
  } catch {
    return UNSANITIZABLE_VALUE;
  }
}

function copyObject(value, recurse) {
  if (value instanceof Error) {
    const sanitized = new Error();
    // recurse, not sanitizeString: code can assign a non-string message.
    sanitized.message = orUnsanitizable(() => recurse(value.message));
    sanitized.name = orUnsanitizable(() => value.name);
    const stack = orUnsanitizable(() => value.stack);
    if (stack) {
      sanitized.stack = orUnsanitizable(() => recurse(stack));
    }
    copyFields(value, sanitized, recurse);
    return sanitized;
  }

  if (value instanceof Date) {
    return new Date(value.getTime());
  }

  if (Array.isArray(value)) {
    return value.map((item) => orUnsanitizable(() => recurse(item)));
  }

  if (value instanceof Map) {
    const sanitized = new Map();
    for (const [key, val] of value) {
      sanitized.set(
        orUnsanitizable(() => recurse(key)),
        orUnsanitizable(() => recurse(val)),
      );
    }
    return sanitized;
  }

  if (value instanceof Set) {
    const sanitized = new Set();
    for (const item of value) {
      sanitized.add(orUnsanitizable(() => recurse(item)));
    }
    return sanitized;
  }

  if (value instanceof RegExp) {
    return new RegExp(value.source, value.flags);
  }

  if (isRecord(value)) {
    const sanitized = {};
    copyFields(value, sanitized, recurse);
    return sanitized;
  }

  return value;
}
