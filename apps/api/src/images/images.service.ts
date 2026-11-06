import { imageSizes } from '@facilitu/contracts';
import type { ImageKind, Prisma } from '@facilitu/db';
import { Injectable, Logger } from '@nestjs/common';
import sharp from 'sharp';

import { ApiException } from '../errors/api.exception.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** What multer hands over for a multipart `file` field. */
export interface UploadedImage {
  buffer: Buffer;
}

export interface StoredImage {
  contentType: string;
  bytes: Uint8Array;
}

/** A 24-megapixel phone photo is about 24M pixels; anything far bigger is refused undecoded. */
const MAX_INPUT_PIXELS = 100_000_000;

const sizeOf: Record<ImageKind, { width: number; height: number }> = {
  USER_AVATAR: imageSizes.avatar,
  WORKSPACE_AVATAR: imageSizes.avatar,
  WORKSPACE_COVER: imageSizes.cover,
};

/**
 * Turns an upload into a WebP of a fixed size, so whatever the phone sends (HEIC, a 20 MB JPEG,
 * a rotated photo) comes out small and upright. Re-encoding drops EXIF, GPS included, and a
 * file that only pretends to be an image fails to decode.
 */
export async function processImage(
  input: Buffer,
  kind: ImageKind,
): Promise<{ bytes: Buffer; width: number; height: number }> {
  const size = sizeOf[kind];
  try {
    const { data, info } = await sharp(input, {
      limitInputPixels: MAX_INPUT_PIXELS,
      failOn: 'error',
      // An animated GIF becomes its first frame.
      animated: false,
    })
      // Applies the EXIF orientation before the metadata is dropped.
      .rotate()
      .resize(size.width, size.height, { fit: 'cover', position: 'attention' })
      .webp({ quality: 82 })
      .toBuffer({ resolveWithObject: true });
    return { bytes: data, width: info.width, height: info.height };
  } catch {
    throw new ApiException('IMAGE_UNREADABLE');
  }
}

type Slot =
  | { owner: 'user'; id: string }
  | { owner: 'workspace'; id: string; kind: 'WORKSPACE_AVATAR' | 'WORKSPACE_COVER' };

/** Stores and replaces the photos of people and households. */
@Injectable()
export class ImagesService {
  private readonly logger = new Logger(ImagesService.name);

  constructor(private readonly prisma: PrismaService) {}

  async find(id: string): Promise<StoredImage | null> {
    return this.prisma.image.findUnique({
      where: { id },
      select: { contentType: true, bytes: true },
    });
  }

  /** Puts a new photo in the slot (or clears it with null) and deletes the one it replaced. */
  async replace(slot: Slot, file: UploadedImage | null): Promise<void> {
    const kind: ImageKind = slot.owner === 'user' ? 'USER_AVATAR' : slot.kind;
    const processed = file ? await processImage(file.buffer, kind) : null;
    await this.prisma.$transaction(async (tx) => {
      const previous = await this.currentId(tx, slot);
      const created = processed
        ? await tx.image.create({
            data: {
              kind,
              contentType: 'image/webp',
              width: processed.width,
              height: processed.height,
              bytes: new Uint8Array(processed.bytes),
            },
            select: { id: true },
          })
        : null;
      const imageId = created?.id ?? null;
      if (slot.owner === 'user') {
        await tx.user.update({ where: { id: slot.id }, data: { avatarImageId: imageId } });
      } else {
        await tx.workspace.update({
          where: { id: slot.id },
          data:
            slot.kind === 'WORKSPACE_AVATAR'
              ? { avatarImageId: imageId }
              : { coverImageId: imageId },
        });
      }
      if (previous) await tx.image.delete({ where: { id: previous } });
    });
    this.logger.log(`${kind} ${processed ? 'replaced' : 'removed'}`);
  }

  private async currentId(tx: Prisma.TransactionClient, slot: Slot): Promise<string | null> {
    if (slot.owner === 'user') {
      const user = await tx.user.findUniqueOrThrow({
        where: { id: slot.id },
        select: { avatarImageId: true },
      });
      return user.avatarImageId;
    }
    const workspace = await tx.workspace.findUniqueOrThrow({
      where: { id: slot.id },
      select: { avatarImageId: true, coverImageId: true },
    });
    return slot.kind === 'WORKSPACE_AVATAR' ? workspace.avatarImageId : workspace.coverImageId;
  }
}
