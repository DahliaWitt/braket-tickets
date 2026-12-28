import type {Doc, Id} from '../../_generated/dataModel';
import type {MutationCtx, QueryCtx} from '../../_generated/server';
import {getLatestApplicationForOrganizer} from '../applications/read_models';
import {
  countOrganizerMembers,
  hasDirectTrustLink,
  isCommunityMember,
  listCommunityAdminIds,
  listOrganizerMembers,
  paginateOrganizerMembers,
} from '../authz';
import {batchGetDocuments, batchGetUsers} from '../batch_utils';
import {collectAllQueryUnsafe} from '../query_scan';
import {stripSensitiveUserFields} from './helpers';

type MemberQueryCtx = QueryCtx | MutationCtx;

export type CommunityAccessSource =
  'approved_application' | 'magic_link' | 'direct_member' | 'shared';

export type UserApplicationRow = {
  user: ReturnType<typeof stripSensitiveUserFields>;
  application: {
    _id: Id<'applications'>;
    status: Doc<'applications'>['status'];
  } | null;
  isCommunityAdmin?: boolean;
  communityAccessSource?: CommunityAccessSource;
  trustedViaOrganizerName?: string;
};

export type UserApplicationPage = {
  page: UserApplicationRow[];
  isDone: boolean;
  continueCursor: string;
};

export type UserApplicationSearchResult = {
  results: UserApplicationRow[];
  searchCapped: boolean;
};

export const EMPTY_USER_APPLICATION_PAGE: UserApplicationPage = {
  page: [],
  isDone: true,
  continueCursor: '',
};

/** Max global candidates pulled per search branch before checking membership. */
export const GLOBAL_SEARCH_CANDIDATE_LIMIT = 200;

/**
 * Communities at or below this direct-member count fall back to an exact
 * in-community scan whenever a broad global prefix hits the candidate cap,
 * eliminating false caps for small and medium communities.
 */
export const SMALL_COMMUNITY_EXACT_SCAN_LIMIT = 500;

const MEMBERSHIP_CHECK_BATCH_SIZE = 50;

/**
 * Whether the user has ever redeemed one of this organizer's magic links.
 * Attribution for the member list only; never use it to decide access.
 */
export async function hasOrganizerMagicLinkRedemption(
  ctx: MemberQueryCtx,
  organizerId: Id<'organizers'>,
  userId: Id<'users'>,
): Promise<boolean> {
  const redemption = await ctx.db
    .query('magic_link_redemption_log')
    .withIndex('by_user_and_organizer', (query) =>
      query.eq('userId', userId).eq('organizerId', organizerId),
    )
    .first();
  if (redemption) {
    return true;
  }

  // Deliberate full scan: only covers rows written before `organizerId` existed,
  // so the set cannot grow, and `backfillMagicLinkRedemptionOrganizers` clears
  // every row whose link still exists.
  const redemptionsWithoutOrganizer = await collectAllQueryUnsafe(
    ctx.db
      .query('magic_link_redemption_log')
      .withIndex('by_user_and_organizer', (query) =>
        query.eq('userId', userId).eq('organizerId', undefined),
      ),
  );
  if (redemptionsWithoutOrganizer.length === 0) {
    return false;
  }
  const linksById = await batchGetDocuments(
    ctx,
    'magic_links',
    redemptionsWithoutOrganizer.map((row) => row.magicLinkId),
  );
  return [...linksById.values()].some(
    (link) => link.organizerId === organizerId,
  );
}

function toApplicationRowSnapshot(
  application: Doc<'applications'> | null,
): UserApplicationRow['application'] {
  if (!application) {
    return null;
  }

  return {
    _id: application._id,
    status: application.status,
  };
}

async function buildDirectMemberRows(
  ctx: MemberQueryCtx,
  organizerId: Id<'organizers'>,
  users: ReadonlyArray<Doc<'users'>>,
): Promise<UserApplicationRow[]> {
  if (users.length === 0) {
    return [];
  }

  const adminIds = new Set(await listCommunityAdminIds(ctx, organizerId));

  return await Promise.all(
    users.map(async (user) => {
      const latestApplication = await getLatestApplicationForOrganizer(
        {db: ctx.db},
        {organizerId, userId: user._id},
      );

      let communityAccessSource: Exclude<CommunityAccessSource, 'shared'>;
      if (latestApplication?.status === 'approved') {
        communityAccessSource = 'approved_application';
      } else if (
        await hasOrganizerMagicLinkRedemption(ctx, organizerId, user._id)
      ) {
        communityAccessSource = 'magic_link';
      } else {
        communityAccessSource = 'direct_member';
      }

      return {
        user: stripSensitiveUserFields(user),
        application: toApplicationRowSnapshot(latestApplication),
        ...(adminIds.has(user._id) ? {isCommunityAdmin: true} : {}),
        communityAccessSource,
      };
    }),
  );
}

async function buildSharedMemberRows(
  ctx: MemberQueryCtx,
  organizerId: Id<'organizers'>,
  trustedOrganizer: Doc<'organizers'>,
  users: ReadonlyArray<Doc<'users'>>,
): Promise<UserApplicationRow[]> {
  if (users.length === 0) {
    return [];
  }

  return await Promise.all(
    users.map(async (user) => {
      // Only expose the user's application to the viewing organizer, never
      // the trusted community's private vetting answers.
      const latestApplication = await getLatestApplicationForOrganizer(
        {db: ctx.db},
        {organizerId, userId: user._id},
      );

      return {
        user: stripSensitiveUserFields(user),
        application: toApplicationRowSnapshot(latestApplication),
        communityAccessSource: 'shared' as const,
        trustedViaOrganizerName: trustedOrganizer.name,
      };
    }),
  );
}

async function loadOrderedUsers(
  ctx: MemberQueryCtx,
  rawUserIds: ReadonlyArray<string>,
): Promise<Doc<'users'>[]> {
  const normalizedIds = rawUserIds
    .map((id) => ctx.db.normalizeId('users', id))
    .filter((id): id is Id<'users'> => id !== null);
  const usersById = await batchGetUsers(ctx, normalizedIds);
  const users: Doc<'users'>[] = [];
  for (const userId of normalizedIds) {
    const user = usersById.get(userId);
    if (user) {
      users.push(user);
    }
  }
  return users;
}

/**
 * Pages newest members first. Authz reports `isDone: false` whenever it fills a
 * page exactly, so this looks one member ahead. Without that, a community whose
 * size is a multiple of the page size offers a "load more" that loads nothing.
 */
async function paginateNewestMembers(
  ctx: MemberQueryCtx,
  organizerId: Id<'organizers'>,
  paginationOpts: {
    numItems: number;
    cursor: string | null;
  },
) {
  const result = await paginateOrganizerMembers(
    ctx,
    organizerId,
    paginationOpts,
    'desc',
  );
  if (result.isDone) return result;

  const next = await paginateOrganizerMembers(
    ctx,
    organizerId,
    {cursor: result.continueCursor, numItems: 1},
    'desc',
  );
  return {...result, isDone: next.isDone && next.page.length === 0};
}

export async function loadDirectCommunityMemberPage(
  ctx: MemberQueryCtx,
  organizerId: Id<'organizers'>,
  paginationOpts: {
    numItems: number;
    cursor: string | null;
  },
): Promise<UserApplicationPage> {
  if (paginationOpts.numItems <= 0) {
    return {
      page: [],
      isDone: false,
      continueCursor: paginationOpts.cursor ?? '',
    };
  }

  const result = await paginateNewestMembers(ctx, organizerId, paginationOpts);
  const users = await loadOrderedUsers(
    ctx,
    result.page.map((entry) => entry.userId),
  );
  const page = await buildDirectMemberRows(ctx, organizerId, users);

  return {
    page,
    isDone: result.isDone,
    continueCursor: result.continueCursor,
  };
}

export async function loadSharedCommunityMemberPage(
  ctx: MemberQueryCtx,
  organizerId: Id<'organizers'>,
  trustedOrganizerId: Id<'organizers'>,
  paginationOpts: {
    numItems: number;
    cursor: string | null;
  },
): Promise<UserApplicationPage> {
  if (paginationOpts.numItems <= 0) {
    return {
      page: [],
      isDone: false,
      continueCursor: paginationOpts.cursor ?? '',
    };
  }

  const [isTrusted, trustedOrganizer] = await Promise.all([
    hasDirectTrustLink(ctx, organizerId, trustedOrganizerId),
    ctx.db.get('organizers', trustedOrganizerId),
  ]);
  if (!isTrusted || !trustedOrganizer) {
    return EMPTY_USER_APPLICATION_PAGE;
  }

  const result = await paginateNewestMembers(
    ctx,
    trustedOrganizerId,
    paginationOpts,
  );
  const users = await loadOrderedUsers(
    ctx,
    result.page.map((entry) => entry.userId),
  );
  const page = await buildSharedMemberRows(
    ctx,
    organizerId,
    trustedOrganizer,
    users,
  );

  return {
    page,
    isDone: result.isDone,
    continueCursor: result.continueCursor,
  };
}

function nextLexicographicPrefix(prefix: string): string | null {
  if (prefix.length === 0) return null;
  const lastCode = prefix.charCodeAt(prefix.length - 1);
  if (lastCode === 0xffff) return null;
  return prefix.slice(0, -1) + String.fromCharCode(lastCode + 1);
}

/**
 * Searches a community's direct members (`source: 'ours'`) or a specific
 * trusted community's members (`source: 'shared'`) using "Search, Then Check":
 *
 * 1. Exact email lookup via `users.email` (O(1), never capped).
 * 2. Bounded global name search (`search_name_email`) + email prefix range
 *    (`users.email`), checking membership via O(1) `isCommunityMember`.
 * 3. If either global branch hits `GLOBAL_SEARCH_CANDIDATE_LIMIT`:
 *    - When the community has `<= SMALL_COMMUNITY_EXACT_SCAN_LIMIT` members
 *      (known in O(1) from the sharded member counter), scan the community's
 *      members directly for exact recall with zero false caps.
 *    - Otherwise return the checked matches and set `searchCapped: true` so
 *      the UI displays a loud prompt to enter a fuller name or exact email.
 */
export async function searchCommunityMembers(
  ctx: MemberQueryCtx,
  organizerId: Id<'organizers'>,
  searchTerm: string,
  options?: {
    source?: 'ours' | 'shared';
    trustedOrganizerId?: Id<'organizers'>;
    scopedLimit?: number;
  },
): Promise<UserApplicationSearchResult> {
  const trimmedTerm = searchTerm.trim();
  if (!trimmedTerm) {
    return {results: [], searchCapped: false};
  }

  const source = options?.source ?? 'ours';
  const scopedLimit = options?.scopedLimit ?? 50;
  let targetOrganizerId: Id<'organizers'> = organizerId;
  let trustedOrganizer: Doc<'organizers'> | null = null;

  if (source === 'shared') {
    const trustedId = options?.trustedOrganizerId;
    if (!trustedId) {
      return {results: [], searchCapped: false};
    }
    const [isTrusted, org] = await Promise.all([
      hasDirectTrustLink(ctx, organizerId, trustedId),
      ctx.db.get('organizers', trustedId),
    ]);
    if (!isTrusted || !org) {
      return {results: [], searchCapped: false};
    }
    targetOrganizerId = trustedId;
    trustedOrganizer = org;
  }

  const lowerTerm = trimmedTerm.toLowerCase();
  const emailPrefixEnd = nextLexicographicPrefix(lowerTerm);

  const [exactEmailMatches, nameCandidates, emailPrefixCandidates] =
    await Promise.all([
      ctx.db
        .query('users')
        .withIndex('email', (q) => q.eq('email', lowerTerm))
        .take(10),
      ctx.db
        .query('users')
        .withSearchIndex('search_name_email', (q) =>
          q.search('name', trimmedTerm),
        )
        .take(GLOBAL_SEARCH_CANDIDATE_LIMIT + 1),
      emailPrefixEnd
        ? ctx.db
            .query('users')
            .withIndex('email', (q) =>
              q.gte('email', lowerTerm).lt('email', emailPrefixEnd),
            )
            .take(GLOBAL_SEARCH_CANDIDATE_LIMIT + 1)
        : Promise.resolve([]),
    ]);

  const globalScanHitCap =
    nameCandidates.length > GLOBAL_SEARCH_CANDIDATE_LIMIT ||
    emailPrefixCandidates.length > GLOBAL_SEARCH_CANDIDATE_LIMIT;

  const hydrate = (users: ReadonlyArray<Doc<'users'>>) =>
    trustedOrganizer
      ? buildSharedMemberRows(ctx, organizerId, trustedOrganizer, users)
      : buildDirectMemberRows(ctx, organizerId, users);

  if (globalScanHitCap) {
    const memberCount = await countOrganizerMembers(ctx, targetOrganizerId);
    if (memberCount <= SMALL_COMMUNITY_EXACT_SCAN_LIMIT) {
      const memberIds = await listOrganizerMembers(ctx, targetOrganizerId);
      const memberUsers = await loadOrderedUsers(ctx, memberIds);
      const matching = memberUsers
        .filter((user) => {
          const name = user.name?.toLowerCase() ?? '';
          const email = user.email?.toLowerCase() ?? '';
          return name.includes(lowerTerm) || email.startsWith(lowerTerm);
        })
        .sort((left, right) =>
          (left.name ?? left.email ?? '').localeCompare(
            right.name ?? right.email ?? '',
          ),
        );

      return {
        results: await hydrate(matching.slice(0, scopedLimit)),
        searchCapped: matching.length > scopedLimit,
      };
    }
  }

  // Deduplicate candidates preserving priority: exact email first, then name,
  // then email prefix.
  const seen = new Set<Id<'users'>>();
  const candidates: Doc<'users'>[] = [];
  for (const list of [
    exactEmailMatches,
    nameCandidates.slice(0, GLOBAL_SEARCH_CANDIDATE_LIMIT),
    emailPrefixCandidates.slice(0, GLOBAL_SEARCH_CANDIDATE_LIMIT),
  ]) {
    for (const user of list) {
      if (seen.has(user._id)) continue;
      seen.add(user._id);
      candidates.push(user);
    }
  }

  const matchedUsers: Doc<'users'>[] = [];
  let hasMoreMatchesThanLimit = false;

  for (
    let offset = 0;
    offset < candidates.length;
    offset += MEMBERSHIP_CHECK_BATCH_SIZE
  ) {
    const batch = candidates.slice(
      offset,
      offset + MEMBERSHIP_CHECK_BATCH_SIZE,
    );
    const membershipFlags = await Promise.all(
      batch.map((candidate) =>
        isCommunityMember(ctx, candidate._id, targetOrganizerId),
      ),
    );

    for (let index = 0; index < batch.length; index += 1) {
      if (!membershipFlags[index]) continue;
      if (matchedUsers.length >= scopedLimit) {
        hasMoreMatchesThanLimit = true;
        break;
      }
      matchedUsers.push(batch[index]!);
    }

    if (hasMoreMatchesThanLimit) break;
  }

  return {
    results: await hydrate(matchedUsers),
    searchCapped: globalScanHitCap || hasMoreMatchesThanLimit,
  };
}
