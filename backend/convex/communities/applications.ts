import {v} from 'convex/values';
import {paginationOptsValidator} from 'convex/server';
import {literals} from 'convex-helpers/validators';
import {mutation, query} from '../_generated/server';
import {
  applicationAnswersValidator,
  applicationDocValidator,
  applicationListPageValidator,
  applicationSearchResultValidator,
  applicationStatusValidator,
  applicationWithOrganizerValidator,
} from '../lib/applications/validators';
import {
  getMyApplication as getMyApplicationHandler,
  getMyApplicationForOrganizer as getMyApplicationForOrganizerHandler,
  getMyApplications as getMyApplicationsHandler,
  listApplications as listApplicationsHandler,
  reinstateApplication as reinstateApplicationHandler,
  revokeApplication as revokeApplicationHandler,
  reviewApplication as reviewApplicationHandler,
  searchApplications as searchApplicationsHandler,
  submitApplication as submitApplicationHandler,
} from './_impl/applications';

export const submit = mutation({
  args: {
    organizerId: v.optional(v.id('organizers')),
    answers: applicationAnswersValidator,
  },
  returns: v.id('applications'),
  handler: submitApplicationHandler,
});

export const getMyApplication = query({
  args: {},
  returns: v.nullable(applicationDocValidator),
  handler: getMyApplicationHandler,
});

export const getMyApplicationForOrganizer = query({
  args: {organizerId: v.id('organizers')},
  returns: v.nullable(applicationDocValidator),
  handler: getMyApplicationForOrganizerHandler,
});

export const getMyApplications = query({
  args: {},
  returns: v.array(applicationWithOrganizerValidator),
  handler: getMyApplicationsHandler,
});

export const review = mutation({
  args: {
    applicationId: v.id('applications'),
    status: literals('approved', 'rejected'),
    denyReason: v.optional(v.string()),
    reason: v.optional(v.string()),
  },
  returns: v.null(),
  handler: reviewApplicationHandler,
});

export const revoke = mutation({
  args: {
    applicationId: v.id('applications'),
    reason: v.optional(v.string()),
  },
  returns: v.null(),
  handler: revokeApplicationHandler,
});

export const reinstate = mutation({
  args: {
    applicationId: v.id('applications'),
    force: v.optional(v.boolean()),
  },
  returns: v.union(
    v.null(),
    v.object({
      conflict: v.literal('newer_application'),
      newerStatus: applicationStatusValidator,
    }),
  ),
  handler: reinstateApplicationHandler,
});

export const list = query({
  args: {
    paginationOpts: paginationOptsValidator,
    status: v.optional(applicationStatusValidator),
    excludeStatus: v.optional(applicationStatusValidator),
    organizerId: v.optional(v.id('organizers')),
  },
  returns: applicationListPageValidator,
  handler: listApplicationsHandler,
});

export const search = query({
  args: {
    searchTerm: v.string(),
    status: v.optional(applicationStatusValidator),
    excludeStatus: v.optional(applicationStatusValidator),
    organizerId: v.optional(v.id('organizers')),
    limit: v.optional(v.number()),
  },
  returns: applicationSearchResultValidator,
  handler: searchApplicationsHandler,
});
