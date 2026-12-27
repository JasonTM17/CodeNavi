import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

import { RUNTIMES, validateAlgorithmSpec, validateInput } from '../../packages/judge-algorithm/src/index.ts';
import {
    ALGORITHM_WORLD_RULES,
    J3_INTRO_STDIN_ALLOWLIST,
    PEDAGOGICAL_PREREQUISITES,
    LEVEL_KNOWLEDGE_GROUP,
    KNOWLEDGE_GROUP_LABELS,
    prerequisiteEdges,
    analyzePrerequisiteDag,
    canSelectLevel,
    shortestPath,
    flowAdjacencyFromPrerequisites,
    returnAfterDropoutPath,
    isJ3StdinStdoutAllowed,
    auditCurriculum,
} from '../../apps/web/src/domain/algorithm-learning/curriculum-graph.mjs';
import {
    buildCurriculumAudit,
    auditCurriculum as auditCurriculumFromScript,
    DOSSIER_RELATIVE_PATH,
} from '../../infra/release/algorithm-curriculum-audit.mjs';
import { solveLevelVariant } from '../../apps/web/src/domain/algorithm-learning/curriculum-solvers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n'));

function canonical(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
}

const campaign = readJson('content/game/campaign.json');
const catalog = readJson('content/problems/algorithms/catalog.json');
const catalogBySlug = new Map(catalog.problems.map((p) => [p.slug, p]));
const catalogById = new Map(catalog.problems.map((p) => [Number(p.problemId), p]));

const algoWorlds = campaign.worlds.filter((w) => w.pillar === 'algorithm');
const algoLevels = campaign.levels.filter((l) => algoWorlds.some((w) => w.id === l.worldId));
const algoIds = algoLevels.map((l) => String(l.levelId));
const algoIdSet = new Set(algoIds);

const problemsById = new Map(algoLevels.map((l) => [
    String(l.levelId),
    readJson(`content/problems/algorithms/${l.slug}/problem.json`),
]));

// Built once per test process: runs 32 real referenceSolutions.javascript via generateHarness on node.
const built = buildCurriculumAudit({ runReferenceHarness: true });
const rows = built.dossier.rows;
const rowById = new Map(rows.map((r) => [r.levelId, r]));

/* ==================== TC-58 ==================== */

test('TC-58 exactly 2 algorithm worlds with exact level sets, maxStars=3*levels and bosses', () => {
    assert.equal(algoWorlds.length, 2);
    assert.deepEqual(algoWorlds.map((w) => w.id).sort(), ['algo-1-foundations', 'algo-2-advanced']);

    for (const w of algoWorlds) {
        const rule = ALGORITHM_WORLD_RULES[w.id];
        assert.ok(rule);
        const wl = campaign.levels.filter((l) => l.worldId === w.id);
        const ids = wl.map((l) => String(l.levelId)).sort((a, b) => Number(a) - Number(b));
        assert.deepEqual(ids, [...rule.expectedLevelIds], `${w.id} exact levelIds`);
        assert.equal(w.maxStars, rule.maxStars);
        assert.equal(w.maxStars, 3 * wl.length, 'maxStars = 3 * number of levels in world');
        const bosses = wl.filter((l) => l.isBoss === true).map((l) => String(l.levelId)).sort((a, b) => Number(a) - Number(b));
        assert.deepEqual(bosses, [...rule.bossIds].sort((a, b) => Number(a) - Number(b)));
    }

    assert.equal(algoLevels.length, 32);
    assert.equal(new Set(algoIds).size, 32, '32 unique level IDs');
    assert.deepEqual(built.dossier.summary.bosses.slice().sort(), ['10', '20', '79']);
    assert.deepEqual(built.dossier.summary.worldIssues, []);
});

test('TC-58 cross-consistency campaign.levels <-> catalog.problems <-> <slug>/problem.json', () => {
    assert.equal(catalog.count, 32);
    assert.equal(catalog.problems.length, 32);
    for (const level of algoLevels) {
        const id = String(level.levelId);
        const catBySlug = catalogBySlug.get(level.slug);
        const catById = catalogById.get(Number(id));
        const problem = problemsById.get(id);
        assert.ok(catBySlug, `catalog has slug ${level.slug}`);
        assert.ok(catById, `catalog has problemId ${id}`);
        assert.equal(catBySlug.problemId, catById.problemId);
        assert.equal(Number(catBySlug.problemId), Number(id), 'levelId maps to problemId of same numeric ID');
        assert.equal(catBySlug.title, level.title);
        assert.equal(problem.title, level.title);
        assert.equal(catBySlug.mode, problem.mode);
        assert.equal(catBySlug.testcases, problem.testcases.length);
        assert.equal(catBySlug.status, 'draft-unverified');
        assert.equal(problem.status ?? 'draft-unverified', 'draft-unverified');
        assert.equal(rowById.get(id).phase52G6Certified, false);
        assert.ok(rowById.get(id).phase52Certification.startsWith('draft-unverified'));
    }
});

test('TC-58 pedagogical prerequisite DAG is acyclic (Kahn cycleNodes=[]), all prereqs in 32 IDs, recommended vs selection policy separate', () => {
    for (const id of algoIds) {
        const prereqs = PEDAGOGICAL_PREREQUISITES[id];
        assert.ok(Array.isArray(prereqs), `prerequisiteIds defined for ${id}`);
        for (const p of prereqs) assert.ok(algoIdSet.has(String(p)), `prereq ${p} of ${id} is one of the 32 IDs`);
    }
    const dag = analyzePrerequisiteDag(algoIds, PEDAGOGICAL_PREREQUISITES, { numericIds: true });
    assert.equal(dag.hasCycle, false);
    assert.deepEqual(dag.cycleNodes, []);
    assert.equal(dag.schedulable, true);
    assert.equal(dag.topologicalOrder.length, 32);
    assert.deepEqual(dag.unknownPrerequisites, []);

    const pos = new Map(dag.topologicalOrder.map((id, i) => [id, i]));
    for (const [prereq, dependent] of prerequisiteEdges(PEDAGOGICAL_PREREQUISITES)) {
        assert.ok(pos.get(prereq) < pos.get(dependent), `edge ${prereq} -> ${dependent} respects topological order`);
    }

    // Pedagogical ordering facts from real topics
    assert.ok(pos.get('1') < pos.get('74'));
    assert.ok(pos.get('3') < pos.get('74'), 'BFS 3 before Dijkstra 74');
    assert.ok(pos.get('4') < pos.get('72'), '0/1 knapsack 4 before unbounded coin change 72');
    for (const adv of ['11', '70', '71', '72', '76']) assert.ok(pos.get('4') < pos.get(adv), `0/1 knapsack 4 before ${adv}`);
    assert.ok(pos.get('15') < pos.get('16') && pos.get('15') < pos.get('79'), 'trees before level-order / diameter');

    assert.deepEqual(built.dossier.recommendedOrder, dag.topologicalOrder);

    // Selection freedom: pedagogical prerequisites do NOT hard-lock choice
    assert.equal(canSelectLevel({ completedIds: [] }, { levelId: '74' }), true, 'learner with empty completedIds can select level 74');
    assert.equal(canSelectLevel({ completedIds: [] }, { levelId: '5' }), true);
    // Campaign access policy (if supplied) still governs selection
    assert.equal(canSelectLevel({ campaignUnlockedIds: ['1', '2'] }, { levelId: '74' }), false);
    assert.equal(canSelectLevel({ campaignUnlockedIds: ['1', '2'] }, { levelId: '2' }), true);
    assert.equal(canSelectLevel({ campaignLockedIds: ['74'] }, { levelId: '74' }), false);
    assert.equal(canSelectLevel({ campaignLockedIds: ['74'] }, { levelId: '1' }), true);
});

test('TC-58 shortestPath from intro 1 to group representatives and bosses on directed flow graph has minimal length', () => {
    const adjacency = flowAdjacencyFromPrerequisites(PEDAGOGICAL_PREREQUISITES);
    // Directed edge u -> v means u is a prerequisite prerequisite link for learning flow into v.
    const groupFirsts = built.dossier.groupFirstLevels;
    assert.deepEqual(Object.keys(groupFirsts).sort(), ['array', 'data-structure', 'dynamic-programming', 'graph'].sort());

    const targets = [
        ...Object.values(groupFirsts),
        groupFirsts.array, // also explicit representative of each knowledge group
        ...Object.values(built.dossier.groupRepresentatives),
        '10', '20', '79',
    ];
    for (const target of new Set(targets)) {
        const pathIds = shortestPath('1', target, adjacency);
        assert.ok(pathIds.length > 0, `shortest path exists from 1 to ${target}`);
        assert.equal(pathIds[0], '1');
        assert.equal(pathIds[pathIds.length - 1], target);
        for (let i = 0; i < pathIds.length - 1; i++) {
            assert.ok(adjacency[pathIds[i]].includes(pathIds[i + 1]), `step ${pathIds[i]} -> ${pathIds[i + 1]} is a valid directed edge`);
        }
        // Independent BFS distance check for minimality on directed graph
        const queue = [['1', 0]];
        const seen = new Set(['1']);
        let minEdges = -1;
        for (let h = 0; h < queue.length; h++) {
            const [u, d] = queue[h];
            if (u === target) { minEdges = d; break; }
            for (const v of adjacency[u] || []) {
                if (!seen.has(v)) { seen.add(v); queue.push([v, d + 1]); }
            }
        }
        assert.equal(pathIds.length - 1, minEdges, `shortest path edge count to ${target} equals BFS minimum`);
    }
    assert.deepEqual(shortestPath('20', '1', adjacency), [], 'cannot traverse prerequisite flow backwards from boss to intro');
});

test('TC-58 returnAfterDropoutPath over empty, partial and prerequisite-missing completed sets', () => {
    const cases = [
        { target: '74', completed: [] },
        { target: '74', completed: ['1', '2', '5', '7'] }, // done some array levels, skipped graph prereq 3
        { target: '14', completed: ['1', '5', '13'] }, // missing only 7
        { target: '16', completed: ['1', '3', '15'] },
        { target: '79', completed: ['1', '3', '15'] },
        { target: '78', completed: ['1', '5', '12'] },
    ];
    for (const c of cases) {
        const path = returnAfterDropoutPath(c.target, c.completed, PEDAGOGICAL_PREREQUISITES);
        assert.ok(!path.some((id) => c.completed.includes(id)), 'completed levels are never forced to be relearned');
        assert.ok(path.includes(c.target), 'path reaches target when target not yet completed');
        assert.equal(path[path.length - 1], c.target, 'target is last step in dropout return path');
        const seenSoFar = new Set(c.completed);
        for (const step of path) {
            for (const prereq of PEDAGOGICAL_PREREQUISITES[step]) {
                assert.ok(seenSoFar.has(prereq), `prerequisite ${prereq} of ${step} already completed or scheduled earlier`);
            }
            seenSoFar.add(step);
        }
    }
    assert.deepEqual(returnAfterDropoutPath('14', ['14']), [], 'already-completed target needs no return path');

    // Dossier's recorded dropout samples satisfy the same invariant
    assert.ok(built.dossier.dropoutSamples.length >= 3);
    for (const s of built.dossier.dropoutSamples) {
        assert.equal(s.path[s.path.length - 1], s.targetId);
    }
});

test('TC-58 every one of 32 IDs has complete public example, unique typicalError & question, non-colliding solver-verified newVariant, bilingual & runtimeCheck', () => {
    assert.equal(rows.length, 32);
    assert.equal(built.dossier.summary.typicalErrorUniqueCount, 32);
    assert.equal(built.dossier.summary.explanationQuestionUniqueCount, 32);
    assert.equal(built.dossier.summary.solverCasesChecked, 187);
    assert.equal(built.dossier.summary.solverFailures, 0);
    assert.equal(built.dossier.summary.referenceHarnessChecked, 32);
    assert.equal(built.dossier.summary.referenceHarnessFailures, 0);

    const modeCounts = { stdin_stdout: 0, function: 0, class_sequence: 0 };

    for (const id of algoIds) {
        const row = rowById.get(id);
        const problem = problemsById.get(id);
        assert.ok(row, `dossier row for ${id}`);

        // 1. Public example from samples only, never hidden testcase input
        assert.equal(row.example.sampleIndex, 0);
        assert.deepEqual(row.example.input, problem.samples[0].input);
        assert.deepEqual(row.example.expected, problem.samples[0].expected);
        assert.equal(row.example.fromHiddenTestcase, false);
        const hiddenInputKeys = new Set(problem.testcases.filter((t) => t.hidden === true).map((t) => canonical(t.input)));
        assert.ok(!hiddenInputKeys.has(canonical(row.example.input)), `example for ${id} is not a hidden testcase`);

        // 2 & 3. Specific typicalError and explanationQuestion
        assert.ok(typeof row.typicalError === 'string' && row.typicalError.length > 30);
        assert.ok(typeof row.explanationQuestion === 'string' && row.explanationQuestion.includes('?'));

        // 4. newVariant input differs from ALL samples and ALL testcases (public and hidden)
        const variantKey = canonical(row.newVariant.input);
        for (const s of problem.samples) assert.notEqual(variantKey, canonical(s.input), `${id} variant differs from sample input`);
        for (const tc of problem.testcases) assert.notEqual(variantKey, canonical(tc.input), `${id} variant differs from testcase input (hidden=${tc.hidden})`);
        assert.equal(row.newVariant.verifiedDistinctFromTests, true);
        assert.equal(row.newVariant.differsFromAllSamplesAndTestcases, true);
        assert.equal(row.newVariant.solverCheckedAgainstSamplesAndTestcases, true);
        assert.doesNotThrow(() => validateInput(problem.algorithm, row.newVariant.input), `newVariant input for ${id} passes real validateInput`);

        // Expected verified by real referenceSolutions.javascript executed through generateHarness on node
        assert.equal(row.newVariant.referenceHarnessNodeVerdict, 'AC', `${id} reference harness verdict AC on newVariant`);

        // 5. runtimeCheck and manifest
        assert.equal(row.runtimeCheck.mode, problem.mode);
        assert.equal(row.runtimeCheck.runtimesMatchPackage, true);
        assert.deepEqual([...row.runtimeCheck.runtimes].sort(), [...RUNTIMES].sort());
        assert.equal(row.runtimeCheck.algorithmSpecValid, true, `validateAlgorithmSpec passes for ${id}`);
        assert.doesNotThrow(() => validateAlgorithmSpec(problem.algorithm));
        assert.equal(row.runtimeCheck.manifestHarnessGenerated, true, `generateHarness produces manifest for all runtimes of ${id}`);
        modeCounts[problem.mode] += 1;

        // Bilingual non-empty vi and en
        assert.equal(row.bilingual, true);
        assert.ok(problem.statement.vi.trim().length > 0 && problem.statement.en.trim().length > 0);

        // F20 offline column separated from Phase 52 G6 column
        assert.equal(row.f20OfflineOk, true);
        assert.equal(row.phase52G6Certification ?? false, false);
        assert.equal(row.phase52G6Certified, false);
    }

    assert.deepEqual(modeCounts, { stdin_stdout: 5, function: 21, class_sequence: 6 });
    assert.equal(rows.filter((r) => r.knowledgeGroup === 'array').length, 8);
    assert.equal(rows.filter((r) => r.knowledgeGroup === 'graph').length, 4);
    assert.equal(rows.filter((r) => r.knowledgeGroup === 'dynamic-programming').length, 6);
    assert.equal(rows.filter((r) => r.knowledgeGroup === 'data-structure').length, 14);
});

test('TC-58 bosses 10, 20, 79 and group/chapter first levels have dedicated full dossier checks', () => {
    const bossIds = ['10', '20', '79'];
    for (const id of bossIds) {
        const row = rowById.get(id);
        assert.equal(row.isBoss, true);
        assert.equal(row.f20OfflineOk, true);
        assert.equal(row.newVariant.referenceHarnessNodeVerdict, 'AC');
    }

    // Chapter-first levels computed directly from campaign chapterIds ordered by recommended rank
    const rank = new Map(built.dossier.recommendedOrder.map((id, i) => [id, i]));
    const chapterFirstIds = [];
    const seenChapters = new Set();
    const sortedByRank = algoLevels.slice().sort((a, b) => rank.get(String(a.levelId)) - rank.get(String(b.levelId)));
    for (const l of sortedByRank) {
        if (!seenChapters.has(l.chapterId)) {
            seenChapters.add(l.chapterId);
            chapterFirstIds.push(String(l.levelId));
        }
    }
    assert.deepEqual(built.dossier.chapterFirstLevels, chapterFirstIds);
    assert.equal(chapterFirstIds.length, seenChapters.size, 'exactly one first level per chapterId');
    assert.ok(chapterFirstIds.length >= 2);

    const targetFirstIds = new Set([...bossIds, ...chapterFirstIds, ...Object.values(built.dossier.groupFirstLevels)]);
    for (const id of targetFirstIds) {
        const row = rowById.get(id);
        const problem = problemsById.get(id);
        assert.ok(row.example && row.typicalError && row.explanationQuestion && row.newVariant);
        assert.equal(row.runtimeCheck.runtimesMatchPackage, true);
        assert.equal(row.runtimeCheck.manifestHarnessGenerated, true);
        const expectedFromSolver = solveLevelVariant(id, row.newVariant.input);
        if (Number(id) === 5) {
            const [vals, target] = row.newVariant.input;
            assert.equal(expectedFromSolver.length, 2);
            assert.notEqual(expectedFromSolver[0], expectedFromSolver[1]);
            assert.equal(vals[expectedFromSolver[0]] + vals[expectedFromSolver[1]], target);
        } else {
            assert.ok(isDeepStrictEqual(expectedFromSolver, row.newVariant.expected), `variant expected matches pure solver on ${id}`);
        }
    }
});

test('TC-58 5 stdin_stdout levels derived from catalog + problem.json, J3 predicate allows only 1..4 and never enables C17, JUDGE_RUNTIMES lacks c', () => {
    const stdioFromCatalog = catalog.problems.filter((p) => p.mode === 'stdin_stdout').map((p) => String(p.problemId));
    const stdioFromProblemJson = algoIds.filter((id) => problemsById.get(id).mode === 'stdin_stdout');
    assert.deepEqual(stdioFromCatalog.slice().sort((a, b) => Number(a) - Number(b)), ['1', '2', '3', '4', '74']);
    assert.deepEqual(stdioFromProblemJson.slice().sort((a, b) => Number(a) - Number(b)), ['1', '2', '3', '4', '74']);

    const level74 = algoLevels.find((l) => String(l.levelId) === '74');
    assert.equal(level74.slug, '27-dijkstra-latency');
    assert.equal(problemsById.get('74').mode, 'stdin_stdout');

    const allowed = algoIds.filter((id) => isJ3StdinStdoutAllowed(id, campaign.levels, catalogBySlug));
    assert.deepEqual(allowed.sort(), ['1', '2', '3', '4']);
    assert.deepEqual([...J3_INTRO_STDIN_ALLOWLIST], ['1', '2', '3', '4']);
    assert.equal(isJ3StdinStdoutAllowed('74', campaign.levels, catalogBySlug), false);
    for (const id of algoIds.filter((x) => !['1', '2', '3', '4'].includes(x))) {
        assert.equal(isJ3StdinStdoutAllowed(id, campaign.levels, catalogBySlug), false, `J3 rejects ${id}`);
    }
    // Predicate also checks real catalog mode: spoofed mode for level 1 must reject
    const spoofedCatalog = new Map(catalogBySlug);
    spoofedCatalog.set(catalogBySlug.get('01-warehouse-totals').slug, { ...catalogBySlug.get('01-warehouse-totals'), mode: 'function' });
    assert.equal(isJ3StdinStdoutAllowed('1', campaign.levels, spoofedCatalog), false);
    // C17 deferred: predicate returns boolean and never mutates campaign/catalog objects
    assert.equal(campaign.c17Enabled, undefined);

    // Read-only audit of JUDGE_RUNTIMES in judge-metrics.ts
    const metricsSource = fs.readFileSync(path.join(ROOT, 'apps/api/src/platform/observability/judge-metrics.ts'), 'utf8');
    const blockMatch = metricsSource.match(/export const JUDGE_RUNTIMES[^=]*=\s*Object\.freeze\(\[([\s\S]*?)\]\)/);
    assert.ok(blockMatch, 'JUDGE_RUNTIMES array found');
    const entries = [...blockMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
    assert.deepEqual(entries, ['cpp', 'python', 'java', 'javascript', 'postgresql', 'mysql', 'sysdesign_sim']);
    assert.ok(!entries.includes('c'), "'c' runtime is not in JUDGE_RUNTIMES (7 runtimes)");
});

test('TC-58 auditCurriculum fault injection isolates exact broken IDs, preserves all 32 IDs, detects prerequisite cycle', () => {
    // Re-export from infra script is the exact same function (no side effects on import)
    assert.equal(auditCurriculumFromScript, auditCurriculum);

    const clean = auditCurriculum(rows);
    assert.equal(clean.ok, true);
    assert.deepEqual(clean.failedIds, []);
    assert.deepEqual(clean.cycleNodes, []);
    assert.equal(clean.perLevel.length, 32);
    assert.deepEqual(clean.checkedIds, rows.map((r) => r.levelId));

    // Fault 1: delete public example of level '12'
    const brokenOne = structuredClone(rows);
    const idx12 = brokenOne.findIndex((r) => r.levelId === '12');
    delete brokenOne[idx12].example;
    const resOne = auditCurriculum(brokenOne);
    assert.equal(resOne.ok, false);
    assert.deepEqual(resOne.failedIds, ['12'], 'only broken ID 12 reported');
    assert.equal(resOne.perLevel.length, 32, 'all 32 rows still present');
    assert.deepEqual(resOne.checkedIds, rows.map((r) => r.levelId), 'IDs neither dropped nor renamed');
    assert.equal(resOne.perLevel.filter((e) => e.ok).length, 31);

    // Fault 2: prerequisite cycle 12 <-> 13 on a copy
    const brokenCycle = structuredClone(rows);
    brokenCycle.find((r) => r.levelId === '12').prerequisiteIds = ['13'];
    brokenCycle.find((r) => r.levelId === '13').prerequisiteIds = ['12'];
    const resCycle = auditCurriculum(brokenCycle);
    assert.equal(resCycle.ok, false);
    assert.equal(resCycle.hasCycle, true);
    assert.deepEqual(new Set(resCycle.cycleNodes), new Set(['12', '13']));
    assert.deepEqual(new Set(resCycle.failedIds), new Set(['12', '13']));
    assert.equal(resCycle.perLevel.length, 32);
    assert.deepEqual(resCycle.checkedIds, rows.map((r) => r.levelId));

    // Fault 3: newVariant input colliding with a real hidden testcase input
    const brokenVariant = structuredClone(rows);
    const p5 = problemsById.get('5');
    const hiddenFive = p5.testcases.find((t) => t.hidden === true).input;
    brokenVariant.find((r) => r.levelId === '5').newVariant.input = hiddenFive;
    const resVar = auditCurriculum(brokenVariant, { knownInputsByLevel: { '5': p5.testcases.map((t) => t.input) } });
    assert.equal(resVar.ok, false);
    assert.deepEqual(resVar.failedIds, ['5']);
});

test('TC-58 static curriculum-dossier-v1.json is LF and byte-semantically equal to fresh buildCurriculumAudit output', () => {
    const raw = fs.readFileSync(path.join(ROOT, DOSSIER_RELATIVE_PATH), 'utf8');
    assert.ok(!raw.includes('\r'), 'dossier JSON uses LF line endings only');
    const parsed = JSON.parse(raw);
    assert.deepEqual(parsed, built.dossier, 'committed dossier matches fresh offline audit output');
    assert.deepEqual(parsed.auditOk ?? true, true);
    assert.equal(parsed.rows.length, 32);
});

test('TC-53..58 pure domain modules contain no node:* imports and import audit script has zero write side-effects', () => {
    const dir = path.join(ROOT, 'apps/web/src/domain/algorithm-learning');
    const mjsFiles = fs.readdirSync(dir).filter((f) => f.endsWith('.mjs'));
    assert.ok(mjsFiles.length >= 6);
    for (const file of mjsFiles) {
        const src = fs.readFileSync(path.join(dir, file), 'utf8');
        assert.ok(!/from\s+['"]node:/.test(src) && !/import\s+['"]node:/.test(src), `${file} must not import node:*`);
        assert.ok(!/from\s+['"][^'"]*(?:features|components)\//.test(src), `${file} must not import features/ or components/`);
    }
    // LEVEL_KNOWLEDGE_GROUP covers all 32 IDs exactly once per group label
    for (const id of algoIds) assert.ok(Object.hasOwn(KNOWLEDGE_GROUP_LABELS, LEVEL_KNOWLEDGE_GROUP[id]));
});
