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

  const includeAttribution = args.includeAttribution ?? true;
  const loadMemberOrgSets =
    args.lane === 'trusted' &&
    includeAttribution &&
    args.trustedOrganizerIds.length > 1;

  const [userMap, preferences, directMembershipFlags, memberOrgSets] =
    await Promise.all([
      batchGetUsers(ctx, userIds),
      Promise.all(
        userIds.map((userId) =>
          findMarketingPreferenceByUserAndOrganizer(ctx.db, {
            userId,
            organizerId: args.hostOrganizerId,
          }),
        ),
      ),
      args.lane === 'trusted' && !loadMemberOrgSets
        ? Promise.all(
            userIds.map((userId) =>
              isCommunityMember(ctx, userId, args.hostOrganizerId),
            ),
          )
        : Promise.resolve<boolean[]>([]),
      loadMemberOrgSets
        ? Promise.all(
            userIds.map(
              async (userId) =>
                new Set(
                  await listUserOrganizerIdsByRoles(ctx, userId, ['member']),
                ),
            ),
          )
        : Promise.resolve<Set<Id<'organizers'>>[]>([]),
    ]);

  const distinctByEmail = new Map<string, MarketingAnnouncementRecipient>();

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
    const memberOrgSet = memberOrgSets[index];
    const isDirectMember = memberOrgSet
      ? memberOrgSet.has(args.hostOrganizerId)
      : directMembershipFlags[index];
    if (isDirectMember) continue;

    const globalOptOut = user?.globalMarketingOptOut === true;
    const passes = evaluateConsent(
      {kind: 'marketing-opt-out'},
      {
        globalOptOut,
        userPreference: preference,
      },
    );
    if (!passes) continue;

    const vettedViaOrganizerIds = memberOrgSet
      ? args.trustedOrganizerIds.filter(
          (orgId) => orgId === args.laneOrganizerId || memberOrgSet.has(orgId),
        )
      : [args.laneOrganizerId];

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
      vettedViaOrganizerIds,
      globalMarketingOptOut: globalOptOut,
    });
  }

  return {
    recipients: [...distinctByEmail.values()],
    scannedMembers: memberPage.page.length,
    isDone: memberPage.isDone,
    continueCursor: memberPage.continueCursor,
  };
}
