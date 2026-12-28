import type {ConvexClient} from 'convex/browser';
import {api} from '@convex/_generated/api';
import type {Id} from '@convex/_generated/dataModel';
import type {StorageUploadService} from '@/core/services/storage-upload.service';

import type {CommunityProfileFormValue} from './community-admin-settings.helpers';

export async function saveCommunityProfile(
  convex: ConvexClient,
  storageUpload: StorageUploadService,
  communityId: Id<'organizers'>,
  profile: CommunityProfileFormValue,
  file: File | null,
  isLogoRemoved: boolean,
): Promise<void> {
  let logoStorageId: Id<'_storage'> | null | undefined = undefined;

  if (file) {
    const {storageId} = await storageUpload.uploadValidatedFile(file);
    logoStorageId = storageId;
  } else if (isLogoRemoved) {
    logoStorageId = null;
  }

  await convex.mutation(api.communities.profile.update, {
    id: communityId,
    name: profile.name,
    // `null` explicitly clears the field; `|| undefined` would omit it and the
    // backend would treat that as "leave unchanged", so cleared values never
    // persisted. This is always an update of an existing community.
    email: profile.email || null,
    contactInfo: profile.contactInfo || null,
    description: profile.description || null,
    website: profile.website || null,
    // slug is not clearable (it is the public URL key); a blank value is a
    // no-op. `|| undefined` leaves the stored slug unchanged.
    slug: profile.slug || undefined,
    status: profile.status,
    isPublicDirectory: profile.isPublicDirectory,
    codeOfConduct: profile.codeOfConduct,
    ...(logoStorageId !== undefined ? {logoStorageId} : {}),
  });
}

export async function grantCommunityAdmin(
  convex: ConvexClient,
  emailInput: string,
  organizerId: Id<'organizers'>,
): Promise<void> {
  const user = await convex.query(api.users.profile.findByExactEmailForAdmin, {
    email: emailInput,
    organizerId,
  });
  if (!user) {
    throw new Error('No Braket account exists for that email yet.');
  }

  await convex.mutation(api.communities.admins.grant, {
    userId: user._id,
    organizerId,
  });
}

export async function revokeCommunityAdmin(
  convex: ConvexClient,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
): Promise<void> {
  await convex.mutation(api.communities.admins.revoke, {
    userId,
    organizerId,
  });
}

export async function grantCommunityScanner(
  convex: ConvexClient,
  emailInput: string,
  organizerId: Id<'organizers'>,
): Promise<void> {
  const user = await convex.query(api.users.profile.findByExactEmailForAdmin, {
    email: emailInput,
    organizerId,
  });
  if (!user) {
    throw new Error('No Braket account exists for that email yet.');
  }

  await convex.mutation(api.communities.scanners.grant, {
    userId: user._id,
    organizerId,
  });
}

export async function grantCommunityScannerById(
  convex: ConvexClient,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
): Promise<void> {
  await convex.mutation(api.communities.scanners.grant, {
    userId,
    organizerId,
  });
}

export async function revokeCommunityScanner(
  convex: ConvexClient,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
): Promise<void> {
  await convex.mutation(api.communities.scanners.revoke, {
    userId,
    organizerId,
  });
}
