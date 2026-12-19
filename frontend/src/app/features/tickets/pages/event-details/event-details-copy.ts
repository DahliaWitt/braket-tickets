interface ContactDialogOrganizer {
  readonly email?: string | null;
  readonly contactInfo?: string | null;
}

export function getContactDialogDescription(
  org: ContactDialogOrganizer,
): string {
  if (org.email && org.contactInfo) {
    return "Choose email or use the community's preferred contact instructions.";
  }
  if (org.email) {
    return 'Open an email draft, or copy the address and write from wherever works for you.';
  }
  if (org.contactInfo) {
    return "Use the community's preferred contact instructions below.";
  }
  return 'This community has not shared a direct contact method yet.';
}

/** Reasons the only tickets left are for vetted members. */
export type VettedOnlyCopyReason =
  'all-locked' | 'sold-out' | 'sales-ended' | 'gone';

/** Rate names that make the vetted-only copy specific. */
export interface VettedOnlyRateNames {
  /** Rates the buyer could have bought, now sold out or stopped. */
  readonly goneRateNames: readonly string[];
  /** Locked rates still on sale to vetted community members. */
  readonly lockedRateNames: readonly string[];
}

const NO_RATE_NAMES: VettedOnlyRateNames = {
  goneRateNames: [],
  lockedRateNames: [],
};

/** "the {Name} rate", the one way buyer copy names a single tier. */
export function rateName(name: string): string {
  return `the ${name} rate`;
}

/**
 * What the buyer reads when every rate they could buy is gone, or never
 * existed, but some are still on sale to vetted community members. Names the
 * rate when there is exactly one, so the buyer knows which one is meant.
 */
export function getVettedOnlyMessage(
  reason: VettedOnlyCopyReason,
  names: VettedOnlyRateNames = NO_RATE_NAMES,
): string {
  const [onlyLocked] =
    names.lockedRateNames.length === 1 ? names.lockedRateNames : [];
  if (reason === 'all-locked') {
    return onlyLocked === undefined
      ? 'the rates for this event are for vetted community members'
      : `${rateName(onlyLocked)} is for vetted community members`;
  }
  const [onlyGone] =
    names.goneRateNames.length === 1 ? names.goneRateNames : [];
  const gone =
    onlyGone === undefined
      ? `the other rates are ${GONE_WORDS[reason]}`
      : `${rateName(onlyGone)} is ${GONE_WORDS[reason]}`;
  const left =
    onlyLocked === undefined
      ? 'the ones left are for vetted community members'
      : `${rateName(onlyLocked)} is still on sale for vetted community members`;
  return `${gone}; ${left}`;
}

const GONE_WORDS: Record<
  Exclude<VettedOnlyCopyReason, 'all-locked'>,
  string
> = {
  'sold-out': 'sold out',
  'sales-ended': 'no longer on sale',
  gone: 'sold out or no longer on sale',
};
