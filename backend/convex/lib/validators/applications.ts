import {v, type Infer} from 'convex/values';
import {literals} from 'convex-helpers/validators';
import {
  APPLICATION_STATUSES,
  type ApplicationStatus as SharedApplicationStatus,
} from '@shared/domain/application-status';
import type {AssertEqual} from '../type_utils';

export type ApplicationStatus = SharedApplicationStatus;

export const applicationStatusValidator = literals(...APPLICATION_STATUSES);

export const applicationAnswersValidator = v.record(
  v.string(),
  v.union(v.string(), v.array(v.string()), v.boolean(), v.number()),
);

const _applicationStatusValidatorMatchesShared: AssertEqual<
  Infer<typeof applicationStatusValidator>,
  SharedApplicationStatus
> = true;
