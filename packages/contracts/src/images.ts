/** Largest photo the API accepts before processing. Phones shoot 3 to 8 MB JPEG/HEIC. */
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

/** Formats the API decodes. HEIC/HEIF covers photos straight from an iPhone. */
export const imageMimeTypes = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  'image/avif',
  'image/gif',
] as const;

/** What the API stores and serves: every photo is re-encoded to this size, as WebP. */
export const imageSizes = {
  avatar: { width: 512, height: 512 },
  cover: { width: 1800, height: 600 },
} as const;

/** The household's two photos: the round one beside its name and the wide banner. */
export const workspacePhotoSlots = ['avatar', 'cover'] as const;
export type WorkspacePhotoSlot = (typeof workspacePhotoSlots)[number];

/** API path of a stored photo, relative to the API prefix. */
export function imagePath(id: string): string {
  return `/images/${id}`;
}
