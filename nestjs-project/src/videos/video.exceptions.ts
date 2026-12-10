import { DomainException } from '../common/exceptions/domain.exception';

/** Error catalog (phase 03): id/slug does not exist. */
export class VideoNotFoundException extends DomainException {
  constructor() {
    super('VIDEO_NOT_FOUND', 404, 'Video not found');
  }
}

/** Error catalog (phase 03): actor is not the channel owner. */
export class VideoNotOwnedException extends DomainException {
  constructor() {
    super('VIDEO_NOT_OWNED', 403, 'You do not own this video');
  }
}

/** Error catalog (phase 03): sizeBytes exceeds MAX_VIDEO_SIZE_BYTES. */
export class VideoTooLargeException extends DomainException {
  constructor() {
    super(
      'VIDEO_TOO_LARGE',
      413,
      'Video file exceeds the maximum allowed size',
    );
  }
}

/** Error catalog (phase 03): contentType outside the video allowlist. */
export class VideoInvalidMimeTypeException extends DomainException {
  constructor() {
    super(
      'VIDEO_INVALID_MIME',
      422,
      'contentType must be a supported video MIME type',
    );
  }
}

/** Error catalog (phase 03): complete called with no multipart session open. */
export class UploadNotInitializedException extends DomainException {
  constructor() {
    super(
      'UPLOAD_NOT_INITIALIZED',
      409,
      'No multipart upload session is open for this video',
    );
  }
}

/** Error catalog (phase 03): upload action on a video in the wrong state. */
export class UploadStateConflictException extends DomainException {
  constructor(message = 'Upload is not allowed in the current video state') {
    super('UPLOAD_STATE_CONFLICT', 409, message);
  }
}

/** Error catalog (phase 03): part list not ascending/unique, count mismatch or empty. */
export class InvalidPartListException extends DomainException {
  constructor(message = 'Invalid part list') {
    super('INVALID_PART_LIST', 422, message);
  }
}

/** Error catalog (phase 03): stream/download requested while video is not ready. */
export class VideoNotReadyException extends DomainException {
  constructor() {
    super(
      'VIDEO_NOT_READY',
      409,
      'Video is still processing and is not ready for playback or download yet',
    );
  }
}

/** Slug generation could not produce an unused slug after the retry budget. */
export class VideoSlugExhaustedException extends DomainException {
  constructor() {
    super(
      'VIDEO_SLUG_EXHAUSTED',
      500,
      'Could not generate a unique video slug after repeated attempts',
    );
  }
}

/** Defensive: JWT-authenticated users always have a channel (created on register). */
export class ChannelNotFoundException extends DomainException {
  constructor() {
    super('CHANNEL_NOT_FOUND', 404, 'Channel not found for the current user');
  }
}
