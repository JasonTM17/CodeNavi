import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

/**
 * The golden vectors prove the engine is stable; this proves the published star thresholds are
 * honest. The oracle re-derives cost straight from COMPONENT_CATALOG prices and only borrows
 * `sloMet` for feasibility, so a mis-wired star mapping or an unreachable threshold fails here
 * even if the engine keeps producing the same numbers as before.
 *
 * Candidate budget is reduced for the unit run so the suite stays quick; the full walk is the
 * `npm run oracle:sysdesign` gate used at phase boundaries and in CI nightly.
 */

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

test('the scoring oracle finds a witness for every published threshold', () => {
    const output = execFileSync(process.execPath, [resolve(ROOT, 'infra/scripts/certify/sysdesign-oracle.mjs')], {
        cwd: ROOT,
        encoding: 'utf8',
        env: { ...process.env, CODENAVI_ORACLE_CANDIDATES: '80' },
        timeout: 180000,
    });
    assert.match(output, /ORACLE_PASSED levels=\d+ witnesses=\d+ unreachable=0/);
});

test('every level publishes strictly monotonic star thresholds', () => {
    const slugs = readFileSync(resolve(ROOT, 'content/problems/system-design/catalog.json'), 'utf8');
    const { problems } = JSON.parse(slugs);
    for (const problem of problems) {
        const spec = JSON.parse(readFileSync(resolve(ROOT, 'content/problems/system-design', problem.slug, 'problem.json'), 'utf8')).systemDesign;
        const hard = spec.sla.hardBudgetUsd ?? spec.sla.maxMonthlyCostUsd;
        const silver = spec.sla.silverBudgetUsd ?? hard * 0.85;
        const gold = spec.sla.goldBudgetUsd ?? hard * 0.65;
        assert.ok(gold < silver && silver < hard, `${problem.slug} thresholds are not monotonic`);
    }
});
