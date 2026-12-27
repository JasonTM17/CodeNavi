#!/usr/bin/env node
// Per-level campaign certification gate.
//
// A campaign level is not playable until every gate below passes for it. The point is not
// tidiness: a level whose reference solution does not reach three stars, or whose threshold no
// topology can hit, teaches players that the game grades something it does not measure.
//
// The gate logic is exported so tests can drive each gate red on a synthetic level without
// touching the repository; running this file certifies the campaign on disk.
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { simulateArchitecture } from '../../../packages/judge-sysdesign/src/index.ts';
import { validateAlgorithmSpec } from '../../../packages/judge-algorithm/src/index.ts';

const require = createRequire(import.meta.url);
const contracts = require('../../../packages/contracts/index.cjs');

export const SYSTEM_DESIGN_GATES = [
    'ref-ac-3star',
    'starter-crash',
    'mutants-fail',
    'thresholds-monotonic',
    'digest-stable',
    'privacy',
    'capability',
];

/** Runs every system-design gate against one level. `run` is injectable for tests. */
export function certifySystemDesign(level, problem, topicVerdicts, run = (spec, topology, purpose) => simulateArchitecture(spec, topology, { purpose })) {
    const findings = [];
    const spec = problem.systemDesign;
    const reference = run(spec, problem.referenceSolutions.sysdesign_sim, 'submit');
    if (!(reference.verdict === 'AC' && reference.stars === 3)) findings.push('ref-ac-3star');

    const starter = run(spec, problem.starterCode.sysdesign_sim, 'submit');
    if (starter.verdict !== 'WA') findings.push('starter-crash');

    const mutants = problem.mutantSolutions?.sysdesign_sim ?? [];
    if (mutants.length < 3 || !mutants.every((topology) => run(spec, topology, 'submit').verdict === 'WA')) findings.push('mutants-fail');

    const hard = spec.sla.hardBudgetUsd ?? spec.sla.maxMonthlyCostUsd;
    const silver = spec.sla.silverBudgetUsd ?? hard * 0.85;
    const gold = spec.sla.goldBudgetUsd ?? hard * 0.65;
    if (!(gold > 0 && gold < silver && silver < hard)) findings.push('thresholds-monotonic');

    const replay = run(spec, problem.referenceSolutions.sysdesign_sim, 'submit');
    if (
        replay.crashReport?.digest !== reference.crashReport?.digest ||
        contracts.canonicalJson(replay.systemDesignPreview) !== contracts.canonicalJson(reference.systemDesignPreview)
    ) {
        findings.push('digest-stable');
    }

    const runPreview = JSON.stringify(run(spec, problem.starterCode.sysdesign_sim, 'run').systemDesignPreview);
    const hidden = (spec.hiddenWaves ?? []).map((wave) => wave.waveId ?? wave.id).filter((id) => id && runPreview.includes(id));
    if (hidden.length) findings.push('privacy');

    const unknown = (level.topics ?? []).filter((topic) => !topicVerdicts[topic]);
    const forbidden = (level.topics ?? []).filter((topic) => topicVerdicts[topic] === 'NOT-SIMULABLE');
    if (unknown.length || forbidden.length) findings.push('capability');

    return {
        findings,
        partial: (level.topics ?? []).filter((topic) => topicVerdicts[topic] === 'PARTIAL'),
        detail: { stars: reference.stars, cost: reference.monthlyCostUsd, digest: reference.crashReport?.digest?.slice(0, 16) ?? null },
    };
}

/** Pattern levels: shape only here, because structural/OCP grading is certified by tests/patterns. */
export function certifyDesignPattern(level, problem) {
    const findings = [];
    if (!problem.testcases?.length && !problem.mutants) findings.push('mutants-present');
    return { findings, partial: [], detail: { difficulty: problem.difficulty } };
}

export const ALGORITHM_GATES = [
    'spec-valid',
    'reference-present',
    'mutants-present',
    'starter-present',
    'testcases-present',
];

/**
 * Algorithm campaign levels: the spec schema and payload shapes are checked here; every
 * JavaScript/Python reference and mutant is executed by tests/algorithm/reference-exec.test.ts.
 */
export function certifyAlgorithm(level, problem) {
    const findings = [];
    try {
        const spec = validateAlgorithmSpec(problem?.algorithm);
        if (typeof problem?.mode !== 'string' || spec.mode !== problem.mode) findings.push('spec-valid');
    } catch {
        findings.push('spec-valid');
    }
    const runtimes = Array.isArray(problem?.runtimes) ? problem.runtimes : [];
    const hasEveryRuntime = (test) => runtimes.length >= 4 && runtimes.every(test);
    if (!hasEveryRuntime((runtime) => typeof problem?.referenceSolutions?.[runtime] === 'string' && problem.referenceSolutions[runtime].trim().length > 0)) {
        findings.push('reference-present');
    }
    if (!hasEveryRuntime((runtime) => Array.isArray(problem?.mutantSolutions?.[runtime]) && problem.mutantSolutions[runtime].length > 0)) {
        findings.push('mutants-present');
    }
    if (!hasEveryRuntime((runtime) => typeof problem?.starterCode?.[runtime] === 'string' && problem.starterCode[runtime].trim().length > 0)) {
        findings.push('starter-present');
    }
    const cases = Array.isArray(problem?.testcases) ? problem.testcases : [];
    const samples = Array.isArray(problem?.samples) ? problem.samples : [];
    const casesValid =
        cases.length >= 3 &&
        samples.length >= 1 &&
        cases.every((entry) => entry && typeof entry.id === 'string' && entry.input !== undefined && entry.expected !== undefined);
    if (!casesValid) findings.push('testcases-present');
    return { findings, partial: [], detail: { cases: cases.length, samples: samples.length, runtimes: runtimes.length } };
}

export const SQL_GATES = [
    'manifest-valid',
    'dialects-present',
    'reference-present',
    'mutants-present',
    'starter-present',
];

/**
 * SQL campaign levels: static manifest/dialect shape only. Native PostgreSQL/MySQL
 * execution is certified separately by infra/scripts/certify/certify-local-sql.mjs.
 */
export function certifySql(level, problem) {
    const findings = [];
    const dialects = ['postgresql', 'mysql'];
    if (problem?.mode !== 'sql_query' || typeof problem?.title !== 'string' || !problem.title.trim()) {
        findings.push('manifest-valid');
    }
    const cases = Array.isArray(problem?.testcases) ? problem.testcases : [];
    const casesValid =
        cases.length >= 3 &&
        cases.every((entry) =>
            dialects.every(
                (dialect) =>
                    entry?.input?.[dialect] &&
                    Array.isArray(entry.input[dialect].schema) &&
                    Array.isArray(entry.input[dialect].seed) &&
                    entry.expected?.[dialect] !== undefined,
            ),
        );
    if (!casesValid) findings.push('dialects-present');
    if (!dialects.every((dialect) => typeof problem?.referenceSolutions?.[dialect] === 'string' && problem.referenceSolutions[dialect].trim().length > 0)) {
        findings.push('reference-present');
    }
    if (!dialects.every((dialect) => Array.isArray(problem?.mutantSolutions?.[dialect]) && problem.mutantSolutions[dialect].length > 0)) {
        findings.push('mutants-present');
    }
    if (!dialects.every((dialect) => typeof problem?.starterCode?.[dialect] === 'string' && problem.starterCode[dialect].trim().length > 0)) {
        findings.push('starter-present');
    }
    return { findings, partial: [], detail: { cases: cases.length, dialects: dialects.length } };
}

function certifyLevel(level, problem, topicVerdicts) {
    if (level.pillar === 'system_design') return certifySystemDesign(level, problem, topicVerdicts);
    if (level.pillar === 'design_pattern') return certifyDesignPattern(level, problem);
    if (level.pillar === 'algorithm') return certifyAlgorithm(level, problem);
    if (level.pillar === 'sql') return certifySql(level, problem);
    return { findings: ['unknown-pillar'], partial: [], detail: {} };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
    const ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
    const PROBLEMS = join(ROOT, 'content', 'problems');
    const campaign = JSON.parse(readFileSync(join(ROOT, 'content/game/campaign.json'), 'utf8'));
    const topicVerdicts = JSON.parse(readFileSync(join(ROOT, 'content/game/topics.json'), 'utf8'));
    const args = process.argv.slice(2);
    const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
    const pillarFilter = flag('--pillar');
    const worldFilter = flag('--world');

    let certified = 0;
    let drafts = 0;
    let partialWarnings = 0;
    const failures = [];
    for (const level of campaign.levels) {
        if (pillarFilter && level.pillar !== pillarFilter) continue;
        if (worldFilter && level.worldId !== worldFilter) continue;
        if (level.status !== 'published') {
            drafts += 1;
            continue;
        }
        const manifestFile = level.track === 'sql' ? 'manifest.json' : 'problem.json';
        const path = join(PROBLEMS, level.track, level.slug, manifestFile);
        if (!existsSync(path)) {
            failures.push(`${level.slug}: manifest points at a missing ${manifestFile}`);
            continue;
        }
        const problem = JSON.parse(readFileSync(path, 'utf8'));
        const outcome = certifyLevel(level, problem, topicVerdicts);
        if (outcome.findings.length) failures.push(`${level.slug}: ${outcome.findings.join(', ')}`);
        else certified += 1;
        partialWarnings += outcome.partial.length;
    }
    if (failures.length) {
        console.error(`CONTENT_CERT_FAILED certified=${certified} drafts=${drafts} failures=${failures.length}`);
        for (const failure of failures.slice(0, 25)) console.error(`  ${failure}`);
        process.exit(1);
    }
    console.log(`CONTENT_CERTIFIED levels=${certified + drafts} certified=${certified} drafts=${drafts} partialTopicWarnings=${partialWarnings} failures=0`);
}
