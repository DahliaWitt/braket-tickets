import {type FunctionReturnType} from 'convex/server';
import {type api} from '@convex/_generated/api';

type ApplicationsPage = FunctionReturnType<
  typeof api.communities.applications.list
>;

/** Enriched application row returned by `api.communities.applications.list`. */
export type Application = ApplicationsPage['page'][number];

/** Caller's own application document returned by `getMyApplicationForOrganizer`. */
export type MyApplication = NonNullable<
  FunctionReturnType<
    typeof api.communities.applications.getMyApplicationForOrganizer
  >
>;
