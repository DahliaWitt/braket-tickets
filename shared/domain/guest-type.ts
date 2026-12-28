export const GUEST_TYPES = ['guest', 'artist guest', 'staff'] as const;
export type GuestType = (typeof GUEST_TYPES)[number];
