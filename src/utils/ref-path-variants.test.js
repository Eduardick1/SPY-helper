import { describe, it, expect } from 'vitest';
import { localRefPathVariants } from './ref-path-variants.js';

describe('localRefPathVariants', () => {
  it('handles malformed percent-encoding safely', () => {
    const variants = localRefPathVariants('%E0%A4%A');
    expect(variants).toContain('%E0%A4%A');
  });

  it('keeps double-encoded behavior deterministic (single decode pass)', () => {
    const variants = localRefPathVariants('%252E%252E%252Fupload%252Fa.png');
    expect(variants).toContain('%252E%252E%252Fupload%252Fa.png');
    expect(variants).toContain('%2E%2E%2Fupload%2Fa.png');
    expect(variants).not.toContain('../upload/a.png');
  });

  it('does not emit flattened aliases for normal refs', () => {
    const variants = localRefPathVariants('images/photo.png');
    expect(variants).toContain('images/photo.png');
    expect(variants).not.toContain('images_photo.png');
  });
});
