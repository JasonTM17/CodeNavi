import { createRequire } from 'node:module';

const requireHere = createRequire(import.meta.url);

/**
 * The single typed entry to the domain rules.
 *
 * Each module is plain CommonJS so it runs under a bare node loader, from `.cjs` tests
 * and from CJS-to-CJS requires; its sibling `.d.cts` is the static contract. Services
 * import from here instead of calling `require` themselves, so a guard like
 *
 *     if (!capability) domain.fail('CAPABILITY_UNAVAILABLE', 503);
 *     capability.execute(...)
 *
 * is checked instead of silently widening to `any`. `validation.cjs` is the default
 * export because it is the facade every caller needs; the other rule modules are
 * named so their contracts stay distinct.
 */
const domain: typeof import('./validation.cjs') = requireHere('./validation.cjs');
const contest: typeof import('./contest.cjs') = requireHere('./contest.cjs');
const leaderboard: typeof import('./leaderboard.cjs') = requireHere('./leaderboard.cjs');
const archive: typeof import('./archive.cjs') = requireHere('./archive.cjs');
const progression: typeof import('./progression.cjs') = requireHere('./progression.cjs');

export type DomainRules = typeof domain;

export { contest, leaderboard, archive, progression };
export default domain;
