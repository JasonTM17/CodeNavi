import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { simulateArchitecture } from '../../packages/judge-sysdesign/src/index.ts';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const contracts = require('../../packages/contracts/index.cjs');

/**
 * Golden regression net for the deterministic system-design engine.
 *
 * The campaign publishes a cost threshold per star, so an engine edit that moves a verdict,
 * a cost or a crash point would silently re-grade levels players already cleared. These
 * vectors freeze the engine's decisions for every published level; changing them must be a
 * deliberate act through `node infra/scripts/certify/golden-vectors.mjs --update`, landed with the
 * executor version bump it implies.
 */

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const vectors = JSON.parse(readFileSync(resolve(ROOT, 'tests/sysdesign/golden-vectors.json'), 'utf8')).vectors;
const problemDir = (slug: string) => JSON.parse(readFileSync(resolve(ROOT, 'content/problems/system-design', slug, 'problem.json'), 'utf8'));

/**
 * The published set is read from disk, never hardcoded: a level folder added without a frozen
 * vector (or a vector left behind for a retired level) has to turn this test red, not silently
 * shrink the regression net.
 */
const publishedLevels = readdirSync(resolve(ROOT, 'content/problems/system-design'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\d\d-/.test(entry.name))
    .map((entry) => entry.name)
    .filter((slug) => existsSync(resolve(ROOT, 'content/problems/system-design', slug, 'problem.json')))
    .sort();

/** `>= 3` is the campaign contract that content-certify and the catalog test already enforce. */
const MIN_MUTANTS = 3;

function freeze(result: any, purpose: string) {
    const preview = result.systemDesignPreview || {};
    const firstCrash = (result.crashReport?.crashes || [])[0] || null;
    return {
        verdict: result.verdict,
        reasonCode: result.reasonCode,
        stars: result.stars,
        monthlyCostUsd: result.monthlyCostUsd,
        sloMet: result.sloMet,
        previewDigest: contracts.sha256(preview),
        crashDigest: result.crashReport?.digest ?? null,
        nodeCount: (preview.nodeLoad || []).length,
        overloadedCount: (preview.nodeLoad || []).filter((node: any) => node.overloaded).length,
        firstCrash: firstCrash
            ? {
                reasonCode: firstCrash.reasonCode,
                nodeId: firstCrash.nodeId,
                ...(firstCrash.metric !== undefined ? { metric: firstCrash.metric } : {}),
                ...(firstCrash.threshold !== undefined ? { threshold: firstCrash.threshold } : {}),
            }
            : null,
        purpose,
    };
}

test('golden vectors cover every published system-design level', () => {
    assert.deepEqual(
        vectors.map((vector: any) => vector.slug),
        publishedLevels,
        'expected exactly one vector per published system-design level, in folder order',
    );
    for (const vector of vectors) {
        assert.equal(vector.reference.verdict, 'AC', `${vector.slug} reference must pass`);
        assert.equal(vector.starter.verdict, 'WA', `${vector.slug} starter must fail`);
        assert.ok(vector.mutants.length >= MIN_MUTANTS, `${vector.slug} must carry at least ${MIN_MUTANTS} mutants`);
        assert.equal(
            vector.mutants.length,
            problemDir(vector.slug).mutantSolutions.sysdesign_sim.length,
            `${vector.slug} must freeze every published mutant, not a subset`,
        );
        for (const mutant of vector.mutants) assert.equal(mutant.verdict, 'WA', `${vector.slug} mutant must fail`);
    }
});

test('the engine still decides exactly what the golden vectors froze', () => {
    for (const vector of vectors) {
        const problem = problemDir(vector.slug);
        const spec = problem.systemDesign;
        const checks: Array<[string, any, any]> = [
            ['reference', problem.referenceSolutions.sysdesign_sim, vector.reference],
            ['starter', problem.starterCode.sysdesign_sim, vector.starter],
        ];
        for (const [label, topology, expected] of checks) {
            const actual = freeze(simulateArchitecture(spec, topology, { purpose: 'submit' }), 'submit');
            assert.deepEqual(actual, expected, `${vector.slug}.${label} drifted from the frozen decision`);
        }
        vector.mutants.forEach((expected: any, index: number) => {
            const actual = freeze(
                simulateArchitecture(spec, problem.mutantSolutions.sysdesign_sim[index], { purpose: 'submit' }),
                'submit',
            );
            assert.deepEqual(actual, expected, `${vector.slug}.mutants[${index}] drifted from the frozen decision`);
        });
    }
});

test('node load reaches the sanitized preview so a failure can be stated numerically', () => {
    const problem = problemDir('06-order-outbox-reliability');
    const result = simulateArchitecture(problem.systemDesign, problem.starterCode.sysdesign_sim, { purpose: 'submit' });
    const load = result.systemDesignPreview?.nodeLoad;
    assert.ok(Array.isArray(load) && load.length > 0, 'nodeLoad must survive sanitization for submit');
    for (const node of load) {
        assert.deepEqual(
            Object.keys(node).sort(),
            ['capacityRps', 'droppedRpsTotal', 'nodeId', 'overloaded', 'peakRps', 'peakUtilization', 'tier', 'type'],
        );
        assert.ok(node.capacityRps >= 0);
    }
    const saturated = load.filter((node: any) => node.overloaded);
    assert.ok(saturated.length >= 0);
    const firstCrash = result.crashReport.crashes[0];
    if (firstCrash?.nodeId) {
        assert.ok(load.some((node: any) => node.nodeId === firstCrash.nodeId), 'the crashed node must appear in nodeLoad');
    }
});

test('a run purpose preview keeps hidden waves out while still carrying node load', () => {
    const problem = problemDir('12-autonomous-agent-harness');
    const run = simulateArchitecture(problem.systemDesign, problem.starterCode.sysdesign_sim, { purpose: 'run' });
    const json = JSON.stringify(run.systemDesignPreview);
    assert.ok(!json.includes('attest-hidden-chaos'), 'hidden fault ids must not appear in a run preview');
    assert.ok(Array.isArray(run.systemDesignPreview.nodeLoad), 'nodeLoad is the player own topology, so it stays');
    const submit = simulateArchitecture(problem.systemDesign, problem.referenceSolutions.sysdesign_sim, { purpose: 'submit' });
    assert.notEqual(
        contracts.canonicalJson(run.systemDesignPreview),
        contracts.canonicalJson(submit.systemDesignPreview),
    );
});
