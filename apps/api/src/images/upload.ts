import { ApiException } from '../errors/api.exception.js';
import type { UploadedImage } from './images.service.js';

/** The multipart `file` field, or a validation error naming it. */
export function requireImage(file: UploadedImage | undefined): UploadedImage {
  if (!file) {
    throw new ApiException('VALIDATION_FAILED', undefined, [{ path: ['file'], code: 'REQUIRED' }]);
  }
  return file;
}
