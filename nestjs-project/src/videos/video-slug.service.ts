import { Injectable } from '@nestjs/common';
import { Repository } from 'typeorm';
import { Video } from './entities/video.entity';
import { generateSlugSuffix, slugifyTitle } from './video-slug.util';
import { VideoSlugExhaustedException } from './video.exceptions';

const MAX_SLUG_ATTEMPTS = 5;

/**
 * Generates a globally unique public slug for a video: title-derived base
 * plus a short random suffix. Collisions are re-rolled within a bounded
 * retry budget; the UNIQUE index on videos.slug remains the hard guarantee
 * (concurrent inserts surface as 23505 and are retried by the caller).
 */
@Injectable()
export class VideoSlugService {
  async generateUnique(
    title: string,
    videoRepository: Pick<Repository<Video>, 'findOne'>,
  ): Promise<string> {
    const base = slugifyTitle(title);

    for (let attempt = 0; attempt < MAX_SLUG_ATTEMPTS; attempt++) {
      const candidate = `${base}-${generateSlugSuffix()}`;

      const existing = await videoRepository.findOne({
        where: { slug: candidate },
        select: { id: true },
      });
      if (!existing) return candidate;
    }

    throw new VideoSlugExhaustedException();
  }
}
