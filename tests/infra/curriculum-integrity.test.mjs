/**
 * F6/F13/F16/F17/F20 structural acceptance gate for the shipped curriculum.
 *
 * The campaign manifest, every level manifest and the topic coverage table are
 * treated as one contract: exact counts per pillar/world, contiguous world
 * blocks, unique level identities, complete per-runtime starter/reference/mutant
 * coverage, bilingual statements, hidden + public testcases, and an explicit
 * topic-coverage inventory. This proves the compiled curriculum is complete and
 * self-consistent; it does NOT prove pedagogical acceptance (06C/06E learner
 * trials) and it does not re-certify what content:certify already covers.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { RUNTIMES, EXECUTION_MODES, ALGORITHM_MODES } = require('../../packages/contracts/index.cjs');

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const PROBLEMS = join(ROOT, 'content/problems');
const CAMPAIGN = JSON.parse(readFileSync(join(ROOT, 'content/game/campaign.json'), 'utf8'));
const TOPICS = JSON.parse(readFileSync(join(ROOT, 'content/game/topics.json'), 'utf8'));

const PILLARS = ['algorithm', 'sql', 'system_design', 'design_pattern'];
const EXPECTED_LEVELS = { algorithm: 32, sql: 32, system_design: 20, design_pattern: 15 };
const EXPECTED_WORLDS = { algorithm: 2, sql: 2, system_design: 4, design_pattern: 4 };
const MODE_OF = { algorithm: ALGORITHM_MODES, sql: ['sql_query'], system_design: ['system_design'], design_pattern: ['design_pattern'] };
const MANIFEST_OF = (level) => (level.track === 'sql' ? 'manifest.json' : 'problem.json');

function manifestPath(level) {
    return join(PROBLEMS, level.track, level.slug, MANIFEST_OF(level));
}

function readManifest(level) {
    return JSON.parse(readFileSync(manifestPath(level), 'utf8'));
}

test('campaign totals, pillar split, worlds and star caps are exactly the plan contract', () => {
    assert.deepEqual(CAMPAIGN.totals, { worlds: 12, chapters: 14, levels: 99 });
    assert.equal(CAMPAIGN.levels.length, 99);
    assert.equal(CAMPAIGN.worlds.length, 12);
    assert.equal(CAMPAIGN.levels.filter((level) => level.status === 'published').length, 99, 'no draft level ships');

    for (const pillar of PILLARS) {
        const levels = CAMPAIGN.levels.filter((level) => level.pillar === pillar);
        assert.equal(levels.length, EXPECTED_LEVELS[pillar], `${pillar} level count`);
        const worldIds = new Set(levels.map((level) => level.worldId));
        assert.equal(worldIds.size, EXPECTED_WORLDS[pillar], `${pillar} world count`);
        for (const worldId of worldIds) {
            const world = CAMPAIGN.worlds.find((entry) => entry.id === worldId);
            assert.ok(world, `world ${worldId} exists in the world table`);
            assert.equal(world.pillar, pillar, `world ${worldId} stays inside its pillar`);
            const worldLevels = levels.filter((level) => level.worldId === worldId);
            assert.equal(world.maxStars, worldLevels.length * 3, `${worldId}: maxStars = 3 per level`);
            assert.ok(worldLevels.length >= 1);
        }
    }

    assert.deepEqual(CAMPAIGN.rules, {
        worldUnlockStarRatio: 0.7,
        dailyRunQuota: 100,
        timezone: 'Asia/Ho_Chi_Minh',
        solutionHintStarCap: 1,
    });
});

test('worlds appear as contiguous blocks and every level identity is unique', () => {
    const seen = new Map();
    for (const [index, level] of CAMPAIGN.levels.entries()) {
        if (seen.has(level.worldId)) {
            assert.equal(seen.get(level.worldId), index - 1, `world ${level.worldId} is contiguous`);
        }
        seen.set(level.worldId, index);
    }

    assert.equal(new Set(CAMPAIGN.levels.map((level) => level.levelId)).size, 99, 'levelId is globally unique');
    assert.equal(new Set(CAMPAIGN.levels.map((level) => `${level.track}/${level.slug}`)).size, 99, 'track/slug is unique');
    for (const level of CAMPAIGN.levels) {
        assert.match(level.levelId, /^[0-9]+$/, 'levelId is a numeric problem id');
        assert.ok(Number.isSafeInteger(Number(level.levelId)));
        assert.ok(['easy', 'medium', 'hard'].includes(level.difficulty), `${level.slug} difficulty is known`);
        assert.ok(Array.isArray(level.topics) && level.topics.length >= 1, `${level.slug} declares topics`);
        assert.equal(typeof level.isBoss, 'boolean');
    }
});

test('every published level has a complete manifest and no orphan problem directory', () => {
    const referenced = new Set();
    for (const level of CAMPAIGN.levels) {
        const path = manifestPath(level);
        assert.ok(existsSync(path), `${level.slug}: ${MANIFEST_OF(level)} exists`);
        referenced.add(`${level.track}/${level.slug}`);
        const manifest = readManifest(level);

        assert.equal(manifest.contractVersion, 1);
        assert.ok(EXECUTION_MODES.includes(manifest.mode), `${level.slug}: mode is in the contract`);
        assert.ok(MODE_OF[level.pillar].includes(manifest.mode), `${level.slug}: mode matches ${level.pillar}`);
        assert.ok(Array.isArray(manifest.runtimes) && manifest.runtimes.length >= 1);
        for (const runtime of manifest.runtimes) {
            assert.ok(RUNTIMES.includes(runtime), `${level.slug}: runtime ${runtime} is in the contract`);
        }
        assert.ok(manifest.statement && typeof manifest.statement.vi === 'string' && manifest.statement.vi.trim());
        assert.ok(typeof manifest.statement.en === 'string' && manifest.statement.en.trim(), `${level.slug}: English statement`);
        assert.ok(Array.isArray(manifest.samples) && manifest.samples.length >= 1, `${level.slug}: public sample`);
        assert.ok(Array.isArray(manifest.testcases) && manifest.testcases.length >= 2, `${level.slug}: at least two cases`);
        assert.equal(new Set(manifest.testcases.map((entry) => entry.id)).size, manifest.testcases.length, `${level.slug}: case ids unique`);
        for (const testcase of manifest.testcases) {
            assert.ok(testcase.input !== undefined && testcase.input !== null, `${level.slug}: case input present`);
            assert.ok(testcase.expected !== undefined && testcase.expected !== null, `${level.slug}: case expected present`);
            assert.equal(typeof testcase.hidden, 'boolean');
        }
        assert.ok(manifest.testcases.some((entry) => entry.hidden === true), `${level.slug}: has hidden cases`);
        assert.ok(manifest.samples.some((sample) => sample.input !== undefined && sample.expected !== undefined));

        for (const runtime of manifest.runtimes) {
            assert.equal(typeof manifest.starterCode[runtime], 'string', `${level.slug}: starter for ${runtime}`);
            assert.equal(typeof manifest.referenceSolutions[runtime], 'string', `${level.slug}: reference for ${runtime}`);
            assert.ok(Array.isArray(manifest.mutantSolutions[runtime]) && manifest.mutantSolutions[runtime].length >= 1,
                `${level.slug}: mutant for ${runtime}`);
        }
        assert.ok(manifest.provenance && typeof manifest.provenance.license === 'string' && manifest.provenance.license.trim());
        assert.ok(typeof manifest.provenance.origin === 'string' && manifest.provenance.origin.trim());

        if (level.pillar === 'sql') {
            assert.ok(manifest.sql && typeof manifest.sql.dialects === 'object', `${level.slug}: dialects`);
            assert.ok(typeof manifest.sql.publicSchema === 'string' && manifest.sql.publicSchema.trim(), `${level.slug}: public schema`);
            for (const runtime of manifest.runtimes) {
                const dialect = manifest.sql.dialects[runtime];
                assert.ok(dialect && dialect.dialect === runtime, `${level.slug}: dialect ${runtime}`);
                assert.ok(Array.isArray(dialect.tables) && dialect.tables.length >= 1, `${level.slug}: dialect tables ${runtime}`);
            }
        }
        if (level.pillar === 'system_design') {
            const design = manifest.systemDesign;
            assert.ok(design && typeof design === 'object', `${level.slug}: systemDesign block`);
            assert.ok(typeof design.scenarioBrief === 'string' && design.scenarioBrief.trim(), `${level.slug}: scenario brief`);
            assert.ok(Array.isArray(design.allowedComponents) && design.allowedComponents.length >= 1);
            assert.ok(Array.isArray(design.publicWaves) && design.publicWaves.length >= 1);
            assert.ok(Array.isArray(design.hiddenWaves) && design.hiddenWaves.length >= 1);
            assert.ok(design.starterTopology && typeof design.starterTopology === 'object');
            assert.ok(design.sla && typeof design.sla === 'object');
        }
        if (level.pillar === 'design_pattern') {
            const pattern = manifest.designPattern;
            assert.ok(pattern && typeof pattern === 'object', `${level.slug}: designPattern block`);
            assert.ok(['behavioral', 'creational', 'structural', 'resilience'].includes(pattern.patternFamily), `${level.slug}: family`);
            assert.ok(typeof pattern.patternId === 'string' && pattern.patternId.trim(), `${level.slug}: patternId`);
            for (const phase of ['phaseA', 'phaseB', 'phaseC']) {
                assert.ok(pattern.phases && pattern.phases[phase], `${level.slug}: ${phase}`);
            }
        }
    }

    const problemDirs = readdirSync(PROBLEMS)
        .filter((track) => statSync(join(PROBLEMS, track)).isDirectory())
        .flatMap((track) => readdirSync(join(PROBLEMS, track))
            .filter((slug) => slug !== 'packs' && statSync(join(PROBLEMS, track, slug)).isDirectory())
            .map((slug) => `${track}/${slug}`));
    assert.equal(problemDirs.length, 99, 'exactly 99 problem directories');
    const orphans = problemDirs.filter((entry) => !referenced.has(entry));
    assert.deepEqual(orphans, [], 'every problem directory is referenced by a published level');
});

test('topic coverage is fully inventoried with pinned partial and unused sets', () => {
    // `topics.json` is the system-design/pattern simulation catalog; algorithm
    // and SQL levels carry free-form skill tags that intentionally live outside it.
    for (const level of CAMPAIGN.levels.filter((entry) => entry.pillar === 'system_design' || entry.pillar === 'design_pattern')) {
        for (const topic of level.topics) {
            assert.ok(Object.hasOwn(TOPICS, topic), `${level.slug}: simulation topic ${topic} exists in topics.json`);
        }
    }
    const verdicts = Object.values(TOPICS);
    assert.equal(verdicts.length, 45);
    for (const verdict of verdicts) {
        assert.ok(['SIMULABLE', 'PARTIAL', 'NOT-SIMULABLE'].includes(verdict), `unknown topic verdict ${verdict}`);
    }
    assert.equal(verdicts.filter((verdict) => verdict === 'SIMULABLE').length, 25);
    assert.equal(verdicts.filter((verdict) => verdict === 'NOT-SIMULABLE').length, 11);
    // F13/F20 acceptance: these nine topics are only partially simulated. Any
    // change to this set must be a reviewed content decision, not a silent drift.
    const partial = Object.entries(TOPICS).filter(([, verdict]) => verdict === 'PARTIAL').map(([topic]) => topic).sort();
    assert.deepEqual(partial, [
        'agent-loop-cost',
        'backoff',
        'durable-execution',
        'multi-zone',
        'per-tenant-budget',
        'prompt-caching',
        'rate-limiting',
        'resilience',
        'semantic-cache',
    ]);

    // Catalog topics that no shipped level exercises yet: a recorded coverage
    // gap (not a failure), pinned so growth/shrink needs a content review.
    const usedBySimulation = new Set(CAMPAIGN.levels
        .filter((level) => level.pillar === 'system_design' || level.pillar === 'design_pattern')
        .flatMap((level) => level.topics));
    const unused = Object.keys(TOPICS).filter((topic) => !usedBySimulation.has(topic)).sort();
    assert.deepEqual(unused, [
        'bulkhead',
        'circuit-breaker',
        'context-compaction',
        'durable-execution',
        'human-in-the-loop',
        'index-tuning',
        'least-privilege',
        'per-tenant-budget',
        'prompt-caching',
        'provider-fallback',
        'replication-lag',
        'reranking',
        'scale-up',
        'streaming',
        'structured-output',
        'token-saturation',
        'tool-timeout',
    ]);
});
