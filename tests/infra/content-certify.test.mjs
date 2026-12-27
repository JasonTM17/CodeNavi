import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import {
    ALGORITHM_GATES,
    SQL_GATES,
    certifyAlgorithm,
    certifySql,
    certifySystemDesign,
    SYSTEM_DESIGN_GATES,
} from '../../infra/scripts/content/content-certify.mjs';

const require = createRequire(import.meta.url);
const progression = require('../../apps/api/src/domain/progression.cjs');

/**
 * The campaign gate has to be able to fail. A gate that can only ever print a green line is how a
 * game ends up grading things the engine never measured, so each of the seven system-design gates
 * is driven red on a synthetic level here, and the real campaign is certified on disk.
 */

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const TOPICS = JSON.parse(readFileSync(resolve(ROOT, 'content/game/topics.json'), 'utf8'));

function level(overrides = {}) {
    return { levelId: '41', slug: 'synthetic', pillar: 'system_design', worldId: 'w1', chapterId: 'w1-c01', topics: ['cache'], ...overrides };
}

function problem(overrides = {}) {
    return {
        systemDesign: {
            sla: { maxP95Ms: 200, hardBudgetUsd: 500, silverBudgetUsd: 425, goldBudgetUsd: 325 },
            hiddenWaves: [{ waveId: 'hidden-chaos' }],
            ...overrides.systemDesign,
        },
        referenceSolutions: { sysdesign_sim: 'REF' },
        starterCode: { sysdesign_sim: 'STARTER' },
        mutantSolutions: { sysdesign_sim: ['M1', 'M2', 'M3'] },
        ...overrides,
    };
}

function runner(behaviour = {}) {
    return (spec, topology, purpose) => {
        const stars = purpose === 'submit' && topology === 'REF' ? (behaviour.referenceStars ?? 3) : 0;
        return {
            verdict: behaviour.verdict ?? (topology === 'REF' ? 'AC' : 'WA'),
            stars,
            monthlyCostUsd: behaviour.cost ?? 300,
            crashReport: { digest: behaviour.digest ?? 'digest-stable' },
            systemDesignPreview:
                purpose === 'run'
                    ? { nodeLoad: [], leak: behaviour.leakHidden ? 'hidden-chaos' : null }
                    : { nodeLoad: [], value: behaviour.previewValue ?? 'same' },
        };
    };
}

test('every system-design gate can be driven red, and a clean level passes all of them', () => {
    assert.deepEqual(SYSTEM_DESIGN_GATES, [
        'ref-ac-3star',
        'starter-crash',
        'mutants-fail',
        'thresholds-monotonic',
        'digest-stable',
        'privacy',
        'capability',
    ]);

    const clean = certifySystemDesign(level(), problem(), TOPICS, runner());
    assert.deepEqual(clean.findings, [], 'a well-formed level must certify');
    assert.deepEqual(clean.partial, []);

    const cases = [
        ['ref-ac-3star', level(), problem(), { referenceStars: 2 }],
        ['starter-crash', level(), problem(), { verdict: 'AC' }],
        ['mutants-fail', level(), problem({ mutantSolutions: { sysdesign_sim: ['M1', 'M2'] } }), {}],
        ['thresholds-monotonic', level(), problem({ systemDesign: { sla: { hardBudgetUsd: 500, silverBudgetUsd: 300, goldBudgetUsd: 400 } } }), {}],
        ['digest-stable', level(), problem(), { digest: 'digest-stable' }],
        ['privacy', level(), problem(), { leakHidden: true }],
        ['capability', level({ topics: ['circuit-breaker'] }), problem(), {}],
        ['capability', level({ topics: ['invented-topic'] }), problem(), {}],
    ];
    for (const [gate, gateLevel, gateProblem, behaviour] of cases) {
        const inject = gate === 'digest-stable' ? { digest: undefined } : behaviour;
        const run = runner(inject);
        if (gate === 'digest-stable') {
            let calls = 0;
            var unstable = () => {
                calls += 1;
                return {
                    verdict: calls === 1 ? 'AC' : 'WA',
                    stars: calls === 1 ? 3 : 0,
                    monthlyCostUsd: 300,
                    crashReport: { digest: calls === 1 ? 'a' : 'b' },
                    systemDesignPreview: { nodeLoad: [], value: calls === 1 ? 'x' : 'y' },
                };
            };
            assert.ok(certifySystemDesign(gateLevel, gateProblem, TOPICS, unstable).findings.includes('digest-stable'), 'digest gate');
            continue;
        }
        if (gate === 'starter-crash') {
            const alwaysAc = () => ({ verdict: 'AC', stars: 3, monthlyCostUsd: 300, crashReport: { digest: 'd' }, systemDesignPreview: { nodeLoad: [] } });
            assert.ok(certifySystemDesign(gateLevel, gateProblem, TOPICS, alwaysAc).findings.includes('starter-crash'), 'starter gate');
            continue;
        }
        const outcome = certifySystemDesign(gateLevel, gateProblem, TOPICS, run);
        assert.ok(outcome.findings.includes(gate), `${gate} must fire on its illegal fixture, got ${outcome.findings.join(',')}`);
    }
});

test('the campaign manifest is derived from the catalogs and regenerates byte-identical', () => {
    const before = readFileSync(resolve(ROOT, 'content/game/campaign.json'), 'utf8');
    execFileSync(process.execPath, [resolve(ROOT, 'infra/scripts/content/content-campaign.mjs'), '--check'], { cwd: ROOT });
    const after = readFileSync(resolve(ROOT, 'content/game/campaign.json'), 'utf8');
    assert.equal(after, before, 'the committed manifest must equal what the generator derives');
    const manifest = JSON.parse(after);
    assert.equal(manifest.totals.levels, 99, 'campaign spans all four reviewed pillars');
    assert.equal(manifest.totals.worlds, 12);
    assert.equal(manifest.rules.timezone, 'Asia/Ho_Chi_Minh');
    assert.equal(manifest.rules.worldUnlockStarRatio, 0.7);
    const pillarCounts = {};
    for (const entry of manifest.levels) pillarCounts[entry.pillar] = (pillarCounts[entry.pillar] || 0) + 1;
    assert.deepEqual(pillarCounts, { system_design: 20, design_pattern: 15, algorithm: 32, sql: 32 });
    assert.equal(manifest.levels[0].levelId, '41', 'campaign position starts in the system-design world');
    for (const chapter of [...new Set(manifest.levels.map((level) => level.chapterId))]) {
        const levels = manifest.levels.filter((level) => level.chapterId === chapter);
        assert.equal(levels.filter((level) => level.isBoss).length, 1, `${chapter} needs exactly one boss`);
        assert.equal(levels[levels.length - 1].isBoss, true, `${chapter} boss must close the chapter`);
    }
});

test('algorithm and SQL campaign gates pass real manifests and fire on each missing contract', () => {
    assert.deepEqual(ALGORITHM_GATES, [
        'spec-valid',
        'reference-present',
        'mutants-present',
        'starter-present',
        'testcases-present',
    ]);
    assert.deepEqual(SQL_GATES, [
        'manifest-valid',
        'dialects-present',
        'reference-present',
        'mutants-present',
        'starter-present',
    ]);
    const algorithmManifest = JSON.parse(
        readFileSync(resolve(ROOT, 'content/problems/algorithms/01-warehouse-totals/problem.json'), 'utf8'),
    );
    const sqlManifest = JSON.parse(
        readFileSync(resolve(ROOT, 'content/problems/sql/01-paid-orders/manifest.json'), 'utf8'),
    );
    const algorithmLevel = level({ pillar: 'algorithm' });
    const sqlLevel = level({ pillar: 'sql' });
    assert.deepEqual(certifyAlgorithm(algorithmLevel, algorithmManifest).findings, []);
    assert.deepEqual(certifySql(sqlLevel, sqlManifest).findings, []);

    const algorithmCases = [
        ['spec-valid', (problem) => { problem.algorithm = {}; }],
        ['reference-present', (problem) => { delete problem.referenceSolutions.python; }],
        ['mutants-present', (problem) => { problem.mutantSolutions.cpp = []; }],
        ['starter-present', (problem) => { delete problem.starterCode.java; }],
        ['testcases-present', (problem) => { problem.testcases = problem.testcases.slice(0, 2); }],
    ];
    for (const [gate, mutate] of algorithmCases) {
        const problem = structuredClone(algorithmManifest);
        mutate(problem);
        const outcome = certifyAlgorithm(algorithmLevel, problem);
        assert.ok(outcome.findings.includes(gate), `algorithm gate ${gate} must fire, got ${outcome.findings.join(',')}`);
    }
    const sqlCases = [
        ['manifest-valid', (problem) => { problem.mode = 'stdin_stdout'; }],
        ['dialects-present', (problem) => { delete problem.testcases[0].expected.mysql; }],
        ['reference-present', (problem) => { delete problem.referenceSolutions.mysql; }],
        ['mutants-present', (problem) => { problem.mutantSolutions.postgresql = []; }],
        ['starter-present', (problem) => { delete problem.starterCode.mysql; }],
    ];
    for (const [gate, mutate] of sqlCases) {
        const problem = structuredClone(sqlManifest);
        mutate(problem);
        const outcome = certifySql(sqlLevel, problem);
        assert.ok(outcome.findings.includes(gate), `SQL gate ${gate} must fire, got ${outcome.findings.join(',')}`);
    }
});

test('world unlock gates inside a pillar and never across pillars', () => {
    const campaign = {
        worlds: [
            { id: 'sd-1', pillar: 'system_design', maxStars: 30 },
            { id: 'sd-2', pillar: 'system_design', maxStars: 30 },
            { id: 'dp-1', pillar: 'design_pattern', maxStars: 30 },
        ],
        levels: [],
    };
    const totals = { 'sd-1': { earned: 0 }, 'dp-1': { earned: 30 } };
    assert.equal(progression.worldUnlocked(campaign, totals, 'sd-2'), false, 'pattern stars must not open a system-design world');
    assert.equal(progression.worldUnlocked(campaign, totals, 'dp-1'), true, 'the first world of a pillar is always open');
});
