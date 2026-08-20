import { describe, it, expect } from 'vitest';
import { resolveExplicitThrottling, __test__, LighthouseStep } from './07-lighthouse.js';

describe('LighthouseStep.isEnabled', () => {
  it('runs only when lighthouse opt-in and not skipped', async () => {
    const step = new LighthouseStep();
    expect(await step.isEnabled({ flags: { lighthouse: false, skipLighthouse: false } })).toBe(false);
    expect(await step.isEnabled({ flags: { lighthouse: true, skipLighthouse: false } })).toBe(true);
    expect(await step.isEnabled({ flags: { lighthouse: true, skipLighthouse: true } })).toBe(false);
    expect(await step.isEnabled({ flags: { lighthouse: false, skipLighthouse: true } })).toBe(false);
  });
});

describe('Lighthouse throttling env', () => {
  it('default mode leaves throttling to Lighthouse merge', () => {
    expect(resolveExplicitThrottling('mobile', 'default')).toBeUndefined();
    expect(resolveExplicitThrottling('desktop', 'default')).toBeUndefined();
  });

  it('mobile mode pins preset objects', () => {
    const m = resolveExplicitThrottling('mobile', 'mobile');
    const d = resolveExplicitThrottling('desktop', 'mobile');
    expect(m).toBeDefined();
    expect(d).toBeDefined();
    expect(m).not.toEqual(d);
  });
});

describe('static server gzip', () => {
  it('exports createStaticServer for tests', () => {
    expect(typeof __test__.createStaticServer).toBe('function');
  });
});
