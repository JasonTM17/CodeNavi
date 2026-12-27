import { createRequire } from 'node:module';

const requireHere = createRequire(import.meta.url);

/**
 * The single typed entry to the domain rules.
 *
 * `validation.cjs` exports the facade as plain CommonJS; `validation.d.cts` is its
 * static contract (including `fail(...): never`). Services import this module
 * instead of calling `require` themselves, so a guard like
 *
 *     if (!capability) domain.fail('CAPABILITY_UNAVAILABLE', 503);
 *     capability.execute(...)
 *
 * is checked instead of silently widening to `any`.
 */
const domain: typeof import('./validation.cjs') = requireHere('./validation.cjs');

export type DomainRules = typeof domain;

export default domain;
