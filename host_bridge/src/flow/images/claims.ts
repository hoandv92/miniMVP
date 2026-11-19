/**
 * Exclusive image claims (Flow spec 9.1). One registry is shared by every scene and job in a Project,
 * so two scenes can never take the same image. Check-and-add happens in one synchronous step.
 */

export interface ImageIdentity {
  mediaId?: string;
  imageKey?: string;
}

export interface Exclusions {
  mediaIds?: Iterable<string>;
  imageKeys?: Iterable<string>;
}

export class ClaimRegistry {
  private readonly mediaIds = new Set<string>();
  private readonly imageKeys = new Set<string>();

  /** Marks images that existed before Send (Project history, uploaded references) as unavailable. */
  exclude(exclusions: Exclusions): void {
    for (const id of exclusions.mediaIds ?? []) this.mediaIds.add(id);
    for (const key of exclusions.imageKeys ?? []) this.imageKeys.add(key);
  }

  /** Claims the image if none of its identifiers is taken. A refused attempt claims nothing. */
  tryClaim(image: ImageIdentity): boolean {
    const { mediaId, imageKey } = image;
    if (mediaId === undefined && imageKey === undefined) {
      return false;
    }
    if ((mediaId !== undefined && this.mediaIds.has(mediaId)) || (imageKey !== undefined && this.imageKeys.has(imageKey))) {
      return false;
    }
    if (mediaId !== undefined) this.mediaIds.add(mediaId);
    if (imageKey !== undefined) this.imageKeys.add(imageKey);
    return true;
  }
}
