import {
  MAX_SLUG_LENGTH,
  generateSlugSuffix,
  slugifyTitle,
} from './video-slug.util';

describe('video-slug.util', () => {
  describe('slugifyTitle', () => {
    it('lowercases, ASCII-folds and collapses separators into dashes', () => {
      expect(slugifyTitle('Meu Vídeo Legal!')).toBe('meu-video-legal');
      expect(slugifyTitle('Açúcar & Café  com leite')).toBe(
        'acucar-cafe-com-leite',
      );
      expect(slugifyTitle('  --Multi   Spaces--  ')).toBe('multi-spaces');
    });

    it('strips non-ascii characters that have no ASCII fold', () => {
      expect(slugifyTitle('日本語テスト video')).toBe('video');
      expect(slugifyTitle('emoji 🎉 title')).toBe('emoji-title');
    });

    it('falls back to "video" when nothing survives folding', () => {
      expect(slugifyTitle('???')).toBe('video');
      expect(slugifyTitle('')).toBe('video');
    });

    it('caps the base length so base + suffix fit the column limit', () => {
      const longTitle = 'a'.repeat(500);
      const base = slugifyTitle(longTitle);

      expect(base).toBe('a'.repeat(MAX_SLUG_LENGTH - 9));
      expect(`${base}-${generateSlugSuffix()}`.length).toBeLessThanOrEqual(
        MAX_SLUG_LENGTH,
      );
    });
  });

  describe('generateSlugSuffix', () => {
    it('returns 8 characters from the unambiguous alphabet', () => {
      for (let i = 0; i < 50; i++) {
        const suffix = generateSlugSuffix();

        expect(suffix).toHaveLength(8);
        expect(suffix).toMatch(/^[23456789abcdefghjkmnpqrstuvwxyz]{8}$/);
      }
    });

    it('produces varied suffixes across calls', () => {
      const suffixes = new Set(
        Array.from({ length: 20 }, () => generateSlugSuffix()),
      );

      expect(suffixes.size).toBeGreaterThan(1);
    });
  });
});
