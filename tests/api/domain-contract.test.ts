import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import domain from '../../apps/api/src/domain/bridge.ts';
import type { DomainRules } from '../../apps/api/src/domain/bridge.ts';

const require = createRequire(import.meta.url);

/**
 * `validation.d.cts` is a hand-written contract over a CommonJS module, so nothing
 * in the compiler can notice when the facade grows or loses a member. This test is
 * that link: the declared member list must equal the runtime export keys, which is
 * how 24 TypeScript call sites keep getting real types instead of `any`.
 */
function declaredMembers(): string[] {
    const text = readFileSync(new URL('../../apps/api/src/domain/validation.d.cts', import.meta.url), 'utf8');
    const start = text.indexOf('declare const domainFacade: {');
    const end = text.indexOf('export = domainFacade;');
    assert.ok(start !== -1 && end > start, 'the facade declaration is present and well formed');
    const body = text
        .slice(start, end)
        .replace(/\/\*\*[\s\S]*?\*\//g, '')
        .replace(/\/\/[^\n]*/g, '');
    const names = [...body.matchAll(/^\s{4}(?:readonly )?([A-Za-z_][\w]*)\s*[(:]/gm)].map((match) => match[1]);
    return [...new Set(names)].sort();
}

test('the domain declaration lists exactly the runtime exports', () => {
    const runtime = require('../../apps/api/src/domain/validation.cjs');
    assert.deepEqual(declaredMembers(), Object.keys(runtime).sort());
});

test('the typed bridge returns the same object services used to require', () => {
    const runtime = require('../../apps/api/src/domain/validation.cjs');
    assert.equal(domain, runtime, 'bridge.ts is a typed view, not a copy');
});

test('fail is declared never, which is what the guard style relies on', () => {
    // Compile-time assertion: the guards in services narrow only because the call
    // cannot return. A contract that widened this to void would break them silently.
    type FailReturnsNever = ReturnType<DomainRules['fail']> extends never ? true : false;
    const failReturnsNever: FailReturnsNever = true;
    assert.equal(failReturnsNever, true);

    assert.throws(
        () => domain.fail('DOMAIN_CONTRACT_PROBE'),
        (error: any) => error.code === 'DOMAIN_CONTRACT_PROBE' && error.status === 400,
    );
    assert.throws(
        () => domain.fail('DOMAIN_CONTRACT_PROBE', 409),
        (error: any) => error.code === 'DOMAIN_CONTRACT_PROBE' && error.status === 409,
    );
    assert.equal(domain.fail instanceof Function, true);
});
