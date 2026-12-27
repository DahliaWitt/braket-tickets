import {Injectable} from '@angular/core';
import {injectConvex} from 'convex-angular';
import {api} from '@convex/_generated/api';
import {type Id} from '@convex/_generated/dataModel';
import {type FunctionArgs, type FunctionReturnType} from 'convex/server';

/**
 * Service for managing vetting applications.
 * Handles submission, review, approval, rejection, and revocation of applications.
 *
 * @remarks
 * Applications are used to vet users before allowing ticket purchases for
 * certain events. Admins can review, approve, reject, or revoke applications.
 */
@Injectable({
  providedIn: 'root',
})
export class ApplicationsService {
  private convex = injectConvex();

  /**
   * Submits a new vetting application for the current user.
   *
   * @param args - Application submission data including answers to vetting questions
   * @returns The created application ID
   */
  create(
    args: FunctionArgs<typeof api.communities.applications.submit>,
  ): Promise<Id<'applications'>> {
    return this.convex.mutation(api.communities.applications.submit, args);
  }

  /**
   * Approves a pending application, granting organizer-scoped access.
   * Requires admin authentication.
   */
  async approve(applicationId: Id<'applications'>): Promise<void> {
    await this.convex.mutation(api.communities.applications.review, {
      applicationId,
      status: 'approved',
    });
  }

  /**
   * Rejects a pending application.
   * Requires admin authentication.
   *
   * @param applicationId - ID of the application to reject
   * @param denyReason - Optional reason shown to the applicant
   */
  async reject(
    applicationId: Id<'applications'>,
    denyReason?: string,
  ): Promise<void> {
    await this.convex.mutation(api.communities.applications.review, {
      applicationId,
      status: 'rejected',
      ...(denyReason ? {denyReason} : {}),
    });
  }

  /**
   * Revokes a previously approved application.
   * Removes organizer-scoped access by revoking the application. Requires admin authentication.
   *
   * @param applicationId - ID of the application to revoke
   * @param reason - Optional reason shown to the member
   */
  async revoke(
    applicationId: Id<'applications'>,
    reason?: string,
  ): Promise<void> {
    await this.convex.mutation(api.communities.applications.revoke, {
      applicationId,
      ...(reason ? {reason} : {}),
    });
  }

  async reinstate(
    applicationId: Id<'applications'>,
    force?: boolean,
  ): Promise<
    FunctionReturnType<typeof api.communities.applications.reinstate>
  > {
    return this.convex.mutation(api.communities.applications.reinstate, {
      applicationId,
      ...(force ? {force} : {}),
    });
  }
}
