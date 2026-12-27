import {type FunctionReturnType} from 'convex/server';
import {type api} from '@convex/_generated/api';

/** Enriched application row returned by `api.communities.applications.list`. */
export type Application = FunctionReturnType<
  typeof api.communities.applications.list
>[number];

/** Caller's own application document returned by `getMyApplicationForOrganizer`. */
export type MyApplication = NonNullable<
  FunctionReturnType<
    typeof api.communities.applications.getMyApplicationForOrganizer
  >
>;
