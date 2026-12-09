/**
 * Supported upload MIME types (phase 03 API contract) and their canonical
 * file extensions — used to derive the storage key `original.{ext}` and the
 * download filename, since the uploaded file name itself is not persisted.
 */
export const ALLOWED_VIDEO_MIME_TYPES = [
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/x-matroska',
  'video/x-msvideo',
  'video/mpeg',
] as const;

export type AllowedVideoMimeType = (typeof ALLOWED_VIDEO_MIME_TYPES)[number];

const ALLOWED_VIDEO_MIME_SET = new Set<string>(ALLOWED_VIDEO_MIME_TYPES);

const MIME_EXTENSIONS: Record<AllowedVideoMimeType, string> = {
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'video/x-matroska': 'mkv',
  'video/x-msvideo': 'avi',
  'video/mpeg': 'mpeg',
};

export function isAllowedVideoMime(contentType: string): boolean {
  return ALLOWED_VIDEO_MIME_SET.has(contentType);
}

/** Canonical extension for an allowed video MIME type. */
export function extensionForMime(contentType: string): string {
  return MIME_EXTENSIONS[contentType as AllowedVideoMimeType];
}
