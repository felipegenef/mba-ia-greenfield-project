import { customAlphabet } from 'nanoid';

/**
 * Slug column limit (videos.slug varchar(160)); the random suffix is appended
 * with a separating dash, so the title-derived base must leave room for it.
 */
export const MAX_SLUG_LENGTH = 160;
const SUFFIX_LENGTH = 8;
const MAX_BASE_LENGTH = MAX_SLUG_LENGTH - SUFFIX_LENGTH - 1;

/**
 * Lowercase alphanumeric alphabet without ambiguous characters
 * (no 0/O, 1/l/I) — same trade-off as machine-readable codes.
 */
const SLUG_SUFFIX_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';
const slugSuffix = customAlphabet(SLUG_SUFFIX_ALPHABET, SUFFIX_LENGTH);

/**
 * Folds a video title into a URL-safe base slug: lowercase, ASCII-folded
 * (accents stripped), non-alphanumerics collapsed into single dashes,
 * leading/trailing dashes removed. Never empty — falls back to "video".
 */
export function slugifyTitle(title: string): string {
  const folded = title
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_BASE_LENGTH)
    .replace(/^-+|-+$/g, '');

  return folded || 'video';
}

/** Short random suffix that disambiguates slugs of same-titled videos. */
export function generateSlugSuffix(): string {
  return slugSuffix();
}
