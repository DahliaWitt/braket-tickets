import type {Doc, Id} from '../../_generated/dataModel';
import type {MutationCtx, QueryCtx} from '../../_generated/server';
import {batchGetUsers} from '../../lib/batch_utils';
import {normalizeEmailOrNull} from '../../lib/validation';
import {
  isCommunityMember,
  listUserOrganizerIdsByRoles,
  paginateOrganizerMembers,
} from '../../lib/authz';
import {evaluateConsent} from '../audience/policy';
import {findMarketingPreferenceByUserAndOrganizer} from './preferences';

export const MARKETING_AUDIENCE_PAGE_SIZE = 100;
export const RECIPIENT_COUNT_PAGE_SIZE = 250;

export type MarketingAnnouncementRecipient = {
  userId: Id<'users'>;
  email: string;
  marketingPreference?: Pick<
    Doc<'marketingEmailPreferences'>,
    '_id' | 'userId' | 'organizerId'
  >;
  vettedViaOrganizerIds?: Id<'organizers'>[]; // present for trust-linked recipients
  /**
   * Snapshot of the user's `globalMarketingOptOut` flag at audience-build
   * time. Trust-linked users without a preference row need this passed
   * through to the delivery sender so `ensureUserMarketingPreferenceForSend`
   * can seed the per-organizer preference row with the correct opt-in
   * default instead of hardcoding `false`.
   */
  globalMarketingOptOut?: boolean;
};

type AudienceCtx = QueryCtx | MutationCtx;

export type AnnouncementAudienceLane = 'direct' | 'trusted';

export type AnnouncementAudiencePageResult = {
  recipients: MarketingAnnouncementRecipient[];
  scannedMembers: number;
  isDone: boolean;
  continueCursor: string;
};

/**
 * Resolves one bounded page of eligible announcement recipients for either the
 * host community's direct lane (`marketing-opt-in`) or a single published
 * trusted community lane (`marketing-opt-out`).
 *
 * Shared by both `getRecipientCount` (paginated action) and
 * `sendScheduledAnnouncementPage` (paginated mutation chain) so preview counts
 * and actual deliveries apply identical consent, direct-priority, and
 * attribution rules without scanning an entire community in one transaction.
 */
export async function resolveAnnouncementAudiencePage(
  ctx: AudienceCtx,
  args: {
    hostOrganizerId: Id<'organizers'>;
    laneOrganizerId: Id<'organizers'>;
    lane: AnnouncementAudienceLane;
    trustedOrganizerIds: ReadonlyArray<Id<'organizers'>>;
    cursor: string | null;
    numItems: number;
    includeAttribution?: boolean;
  },
): Promise<AnnouncementAudiencePageResult> {
  const memberPage = await paginateOrganizerMembers(ctx, args.laneOrganizerId, {
    cursor: args.cursor,
    numItems: args.numItems,
  });

  const userIds = memberPage.page
    .map((entry) => ctx.db.normalizeId('users', entry.userId))
    .filter((id): id is Id<'users'> => id !== null);

  if (userIds.length === 0) {
    return {
      recipients: [],
      scannedMembers: memberPage.page.length,
      isDone: memberPage.isDone,
      continueCursor: memberPage.continueCursor,
    };
  }

  const [userMap, preferences, directMembershipFlags] = await Promise.all([
    batchGetUsers(ctx, userIds),
    Promise.all(
      userIds.map((userId) =>
        findMarketingPreferenceByUserAndOrganizer(ctx.db, {
          userId,
          organizerId: args.hostOrganizerId,
        }),
      ),
    ),
    // Always run an exact indexed host-membership check (never a bounded role
    // list) so direct members who have not opted in can never be emailed via a
    // trusted lane.
    args.lane === 'trusted'
      ? Promise.all(
          userIds.map((userId) =>
            isCommunityMember(ctx, userId, args.hostOrganizerId),
          ),
        )
      : Promise.resolve<boolean[]>([]),
  ]);

  const distinctByEmail = new Map<string, MarketingAnnouncementRecipient>();
  const includeAttribution = args.includeAttribution ?? true;

  for (let index = 0; index < userIds.length; index += 1) {
    const userId = userIds[index]!;
    const user = userMap.get(userId);
    const email = normalizeEmailOrNull(user?.email);
    if (!email || distinctByEmail.has(email)) continue;

    const preference = preferences[index] ?? null;

    if (args.lane === 'direct') {
      // Direct lane: marketing-opt-in requires an explicit opted-in row.
      if (!preference?.optedIn) continue;

      distinctByEmail.set(email, {
        userId,
        email,
        marketingPreference: {
          _id: preference._id,
          userId: preference.userId,
          organizerId: preference.organizerId,
        },
      });
      continue;
    }

    // Direct takes priority: a direct member (even if opted out of direct
    // marketing) must never be emailed via a trust-linked opt-out lane.
    if (directMembershipFlags[index]) continue;

    const globalOptOut = user?.globalMarketingOptOut === true;
    const passes = evaluateConsent(
      {kind: 'marketing-opt-out'},
      {
        globalOptOut,
        userPreference: preference,
      },
    );
    if (!passes) continue;

    distinctByEmail.set(email, {
      userId,
      email,
      ...(preference
        ? {
            marketingPreference: {
              _id: preference._id,
              userId: preference.userId,
              organizerId: preference.organizerId,
            },
          }
        : {}),
      vettedViaOrganizerIds: [args.laneOrganizerId],
      globalMarketingOptOut: globalOptOut,
    });
  }

  const recipients = [...distinctByEmail.values()];
  if (
    args.lane === 'trusted' &&
    includeAttribution &&
    args.trustedOrganizerIds.length > 1 &&
    recipients.length > 0
  ) {
    // Load each eligible recipient's member communities in one authz query
    // instead of N-1 per-link hasRole calls, keeping full 100-member pages
    // O(1) per member even at 20 trust links.
    await Promise.all(
      recipients.map(async (recipient) => {
        const memberOrgSet = new Set(
          await listUserOrganizerIdsByRoles(ctx, recipient.userId, ['member']),
        );
        recipient.vettedViaOrganizerIds = args.trustedOrganizerIds.filter(
          (orgId) => orgId === args.laneOrganizerId || memberOrgSet.has(orgId),
        );
      }),
    );
  }

  return {
    recipients,
    scannedMembers: memberPage.page.length,
    isDone: memberPage.isDone,
    continueCursor: memberPage.continueCursor,
  };
}
