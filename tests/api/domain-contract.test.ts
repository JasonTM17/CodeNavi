import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import domain, { contest, leaderboard, archive, progression } from '../../apps/api/src/domain/bridge.ts';
import type { DomainRules } from '../../apps/api/src/domain/bridge.ts';

const require = createRequire(import.meta.url);
const DOMAIN = new URL('../../apps/api/src/domain/', import.meta.url);

/**
 * Each `.d.cts` is a hand-written contract over a CommonJS module, so nothing in the
 * compiler can notice when the module grows or loses a member. This table is that
 * link: every declared member list must equal the runtime export keys, which is how
 * the TypeScript call sites keep getting real types instead of `any`.
 */
const FACADES = [
    { module: 'validation.cjs', declaration: 'validation.d.cts', typed: domain },
    { module: 'contest.cjs', declaration: 'contest.d.cts', typed: contest },
    { module: 'leaderboard.cjs', declaration: 'leaderboard.d.cts', typed: leaderboard },
    { module: 'archive.cjs', declaration: 'archive.d.cts', typed: archive },
    { module: 'progression.cjs', declaration: 'progression.d.cts', typed: progression },
];

function declaredMembers(declarationName: string): string[] {
    const text = readFileSync(new URL(declarationName, DOMAIN), 'utf8');
    const start = text.indexOf('declare const ');
    const end = text.lastIndexOf('export = ');
    assert.ok(start !== -1 && end > start, `${declarationName} is present and well formed`);
    const body = text
        .slice(start, end)
        .replace(/\/\*\*[\s\S]*?\*\//g, '')
        .replace(/\/\/[^\n]*/g, '');
    const names = [...body.matchAll(/^\s{4}(?:readonly )?([A-Za-z_][\w]*)\s*[(:]/gm)].map((match) => match[1]);
    return [...new Set(names)].sort();
}

for (const facade of FACADES) {
    test(`the ${facade.module} declaration lists exactly the runtime exports`, () => {
        const runtime = require(`../../apps/api/src/domain/${facade.module}`);
        assert.deepEqual(declaredMembers(facade.declaration), Object.keys(runtime).sort());
    });

    test(`the typed bridge returns the same ${facade.module} object, not a copy`, () => {
        const runtime = require(`../../apps/api/src/domain/${facade.module}`);
        assert.equal(facade.typed, runtime, 'bridge.ts is a typed view of the real module');
    });
}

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
