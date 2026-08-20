import { describe, it, expect, vi, beforeEach } from 'vitest';

const sharpCtor = vi.fn((input, opts) => ({
  input,
  opts,
  metadata: vi.fn().mockResolvedValue({ width: 1, height: 1 }),
}));

vi.mock('sharp', () => ({ default: sharpCtor }));

describe('openRasterForDecode', () => {
  beforeEach(() => {
    sharpCtor.mockClear();
  });

  it('invokes sharp with failOn none for a Buffer', async () => {
    const { openRasterForDecode } = await import('./sharp-decode.js');
    const buf = Buffer.from([0, 1, 2]);
    const inst = openRasterForDecode(buf);
    expect(sharpCtor).toHaveBeenCalledTimes(1);
    expect(sharpCtor).toHaveBeenCalledWith(buf, { failOn: 'none' });
    await expect(inst.metadata()).resolves.toMatchObject({ width: 1, height: 1 });
  });

  it('invokes sharp with failOn none for a path string', async () => {
    const { openRasterForDecode } = await import('./sharp-decode.js');
    const p = 'D:\\tmp\\x.png';
    openRasterForDecode(p);
    expect(sharpCtor).toHaveBeenCalledWith(p, { failOn: 'none' });
  });
});
