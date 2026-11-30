import fc from 'fast-check';

/**
 * Run budget and seed policy for every `*.property.test.ts` / `*.property.spec.ts` file.
 *
 * - Default: a fixed seed (20261130) and the per-property run count written in the test, so a
 *   CI failure is reproducible and the whole property set stays fast (a few seconds).
 * - `ANWC_PROPERTY_SCALE=N` multiplies every run count (a soak run: `ANWC_PROPERTY_SCALE=50`).
 * - `ANWC_PROPERTY_SEED=<integer>` pins another seed; `ANWC_PROPERTY_SEED=random` lets fast-check
 *   pick one per property. fast-check prints the seed and shrink path of any failure, so a random
 *   failure can be replayed with `ANWC_PROPERTY_SEED=<seed>`.
 */
export const DEFAULT_SEED = 20261130;

const scale = Math.max(0.01, Number(process.env.ANWC_PROPERTY_SCALE ?? '1') || 1);
const seedSetting = process.env.ANWC_PROPERTY_SEED;
const seed = seedSetting === 'random' ? undefined : seedSetting ? Number(seedSetting) : DEFAULT_SEED;

export function runs(base: number): number {
  return Math.max(1, Math.round(base * scale));
}

export function params<T = unknown>(base: number, extra: fc.Parameters<T> = {}): fc.Parameters<T> {
  return { numRuns: runs(base), ...(seed === undefined ? {} : { seed }), ...extra };
}

/** A bounded generated corpus (for browser property tests, which judge many cases per page load). */
export function corpus<T>(arbitrary: fc.Arbitrary<T>, base: number): T[] {
  return fc.sample(arbitrary, { numRuns: runs(base), ...(seed === undefined ? {} : { seed }) });
}

/** Assert a property with the shared policy. */
export function check<Ts extends [unknown, ...unknown[]]>(base: number, property: fc.IPropertyWithHooks<Ts> | fc.IProperty<Ts>): void {
  fc.assert(property as fc.IProperty<Ts>, params(base));
}
