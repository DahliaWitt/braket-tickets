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

/**
 * What the buyer reads when every ticket they could buy is gone, or never
 * existed, but some are still on sale to vetted members.
 */
export function getVettedOnlyMessage(reason: VettedOnlyCopyReason): string {
  switch (reason) {
    case 'all-locked':
      return 'tickets for this event are for vetted community members';
    case 'sold-out':
      return 'open tickets are sold out — the ones left are for vetted community members';
    case 'sales-ended':
      return 'open ticket sales have ended — the ones left are for vetted community members';
    case 'gone':
      return 'open tickets are gone — the ones left are for vetted community members';
  }
}
