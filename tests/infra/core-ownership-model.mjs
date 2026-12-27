// Pure model and validation helpers for Phase 24 TC-24.
// This module intentionally registers ZERO node:test cases so it can be imported both by
// tests and by read-only inspection scripts without side effects.

import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { readContent, PILLARS } from '../../infra/release/candidate-dossier.mjs';

const require = createRequire(import.meta.url);
const contracts = require('../../packages/contracts/index.cjs');

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const ADR_DIR = resolve(REPO_ROOT, 'docs', 'adr');

export const EXPECTED_ADR_FILES = Object.freeze({
    '0015': '0015-spring-pure-postgresql-modular-monolith.md',
    '0016': '0016-go-runner-isolation-profiles-and-judge-protocol.md',
    '0017': '0017-android-native-auth-room-skin-scope.md',
    '0018': '0018-ai-tutor-rag-three-gate-boundary.md',
});

export const ALLOWED_OWNER_MODULES = Object.freeze(['spring', 'go-runner', 'python-sql', 'web', 'android']);
export const CORE_PROGRAMS = Object.freeze(['D8', 'D9', 'J6', 'O6']);
export const EXPECTED_REQUIRED_CORE = Object.freeze([
    'admission',
    'queue-scheduling',
    'judge-algorithm',
    'judge-sql',
    'judge-patterns',
    'judge-sysdesign',
    'scoreboard-stars',
    'identity-session',
    'android-client',
    'web-client',
]);

// Independent oracle taken from plan.md (lines 294, 295, 298, 2351-2352), NOT from the manifest being tested.
// D8 5-8 and D9 5-8 (plan.md:294). J6 original 9-15 (plan.md:295) minus completed J6.0 1-2 (plan.md:818) = 8-13 target slice.
// O6 3-5 (plan.md:298). Milestone/owner placement per ownership-transition table plan.md:2351-2354.
export const PLAN_PROGRAM_ORACLE = Object.freeze({
    D8: Object.freeze({ adr: '0015', milestone: '10', owner: 'Kiến trúc + Backend lead', minDays: 5, maxDays: 8 }),
    D9: Object.freeze({ adr: '0015', milestone: '15', owner: 'Kiến trúc + Backend lead', minDays: 5, maxDays: 8 }),
    J6: Object.freeze({ adr: '0016', milestone: '16', owner: 'Judge + Infra lead', minDays: 8, maxDays: 13 }),
    O6: Object.freeze({ adr: '0015', milestone: '07', owner: 'QA + Vận hành', minDays: 3, maxDays: 5 }),
});

export const C17_PLAN_ORACLE = Object.freeze({ adr: '0016', milestone: '04', minDays: 4, maxDays: 6 });
export const RAG_PLAN_ORACLE = Object.freeze({ minDays: 46, maxDays: 77 });
export const SKIN_PLAN_ORACLE = Object.freeze({ adr: '0017', milestone: '11', minDays: 4, maxDays: 7 });

const EPSILON = 1e-9;

export function sumDays(items) {
    const min = items.reduce((acc, item) => acc + item.minDays, 0);
    const max = items.reduce((acc, item) => acc + item.maxDays, 0);
    return { minDays: Math.round(min * 1000) / 1000, maxDays: Math.round(max * 1000) / 1000 };
}

export function equalRange(a, b) {
    return Boolean(a && b) && Math.abs(a.minDays - b.minDays) < EPSILON && Math.abs(a.maxDays - b.maxDays) < EPSILON;
}

export function extractFencedJsonBlocks(markdown) {
    const blocks = [];
    const re = /^```json[ \t]*\r?\n([\s\S]*?)^```[ \t]*$/gm;
    let match;
    while ((match = re.exec(markdown)) !== null) {
        blocks.push(JSON.parse(match[1]));
    }
    return blocks;
}

export function loadManifest(repoRoot = REPO_ROOT) {
    const readmePath = resolve(repoRoot, 'docs', 'adr', 'README.md');
    const blocks = extractFencedJsonBlocks(readFileSync(readmePath, 'utf8'));
    const matches = blocks.filter((b) => b && b.kind === 'core-capability-ownership');
    if (matches.length !== 1) {
        throw new Error(`Expected exactly 1 core-capability-ownership manifest in docs/adr/README.md, found ${matches.length}`);
    }
    return structuredClone(matches[0]);
}

export function loadLedgers(repoRoot = REPO_ROOT) {
    const result = [];
    for (const [adr, filename] of Object.entries(EXPECTED_ADR_FILES)) {
        const filePath = resolve(repoRoot, 'docs', 'adr', filename);
        const markdown = readFileSync(filePath, 'utf8');
        const ledgers = extractFencedJsonBlocks(markdown).filter((b) => b && b.ledgerVersion === 1 && Array.isArray(b.effortItems));
        if (ledgers.length !== 1) {
            throw new Error(`Expected exactly 1 ledger JSON block in ${filename}, found ${ledgers.length}`);
        }
        result.push(structuredClone(ledgers[0]));
    }
    return result;
}

export function collectAllItems(ledgers) {
    const out = [];
    for (const ledger of ledgers) {
        for (const item of ledger.effortItems || []) {
            out.push({ ...item, adr: item.adr ?? ledger.adr });
        }
    }
    return out;
}

/**
 * Pure structural and budget validator for the 4 ADR effort ledgers + programOwnership manifest.
 * Returns { ok, failures, programSummary, ... } and NEVER throws for validation-policy failures,
 * so negative self-check tests can assert both ok===false and specific failure reasons.
 */
export function validateEffortLedgers(ledgers, manifest) {
    const failures = [];
    if (!Array.isArray(ledgers) || ledgers.length !== 4) {
        failures.push(`Expected 4 ADR ledgers, got ${Array.isArray(ledgers) ? ledgers.length : typeof ledgers}`);
    }
    const seenLedgerAdrs = new Set();
    const allItems = [];
    const allRollups = [];

    for (const ledger of ledgers || []) {
        if (!ledger || typeof ledger !== 'object') {
            failures.push('Ledger entry is not an object');
            continue;
        }
        if (typeof ledger.adr !== 'string' || !ledger.adr.trim()) failures.push('Ledger missing non-empty adr');
        if (seenLedgerAdrs.has(ledger.adr)) failures.push(`Duplicate ledger for ADR ${ledger.adr}`);
        seenLedgerAdrs.add(ledger.adr);
        if (ledger.ledgerVersion !== 1) failures.push(`Ledger ${ledger.adr} ledgerVersion must be 1`);
        if (typeof ledger.owner !== 'string' || !ledger.owner.trim()) failures.push(`Ledger ${ledger.adr} missing non-empty owner`);
        if (typeof ledger.milestone !== 'string' || !ledger.milestone.trim()) failures.push(`Ledger ${ledger.adr} missing non-empty milestone`);
        if (!Array.isArray(ledger.effortItems)) {
            failures.push(`Ledger ${ledger.adr} effortItems must be an array`);
            continue;
        }

        for (const item of ledger.effortItems) {
            allItems.push({ ...item, adr: ledger.adr });
            const tag = item?.id ?? '<no-id>';
            if (!item || typeof item.id !== 'string' || !item.id.trim()) failures.push(`Item in ${ledger.adr} missing id`);
            if (typeof item.scopeTag !== 'string' || !item.scopeTag.trim()) failures.push(`Item ${tag} missing non-empty scopeTag`);
            if (typeof item.minDays !== 'number' || !Number.isFinite(item.minDays) || item.minDays <= 0) {
                failures.push(`Item ${tag} minDays must be a positive number (got ${item.minDays})`);
            }
            if (typeof item.maxDays !== 'number' || !Number.isFinite(item.maxDays) || item.maxDays <= 0) {
                failures.push(`Item ${tag} maxDays must be a positive number (got ${item.maxDays})`);
            }
            if (typeof item.minDays === 'number' && typeof item.maxDays === 'number' && item.minDays > item.maxDays) {
                failures.push(`Item ${tag} violates minDays <= maxDays (${item.minDays} > ${item.maxDays})`);
            }
            if (typeof item.owner !== 'string' || !item.owner.trim()) failures.push(`Item ${tag} missing non-empty item owner`);
            if (typeof item.milestone !== 'string' || !item.milestone.trim()) failures.push(`Item ${tag} missing non-empty milestone`);
            if (typeof item.scopeTag === 'string' && typeof item.sourcePlanRef !== 'string') failures.push(`Item ${tag} missing sourcePlanRef`);
        }

        const sums = sumDays(ledger.effortItems.filter((i) => typeof i?.minDays === 'number' && typeof i?.maxDays === 'number'));
        if (typeof ledger.sumMin !== 'number' || typeof ledger.sumMax !== 'number'
            || Math.abs(ledger.sumMin - sums.minDays) >= EPSILON || Math.abs(ledger.sumMax - sums.maxDays) >= EPSILON) {
            failures.push(`Ledger ${ledger.adr} sumMin/sumMax (${ledger.sumMin}/${ledger.sumMax}) != recomputed effortItems sum (${sums.minDays}/${sums.maxDays})`);
        }

        for (const rollup of ledger.rollupReferences || []) {
            allRollups.push({ ...rollup, adr: ledger.adr });
            if (rollup.rollupOnly !== true) failures.push(`Rollup ${rollup.id} in ${ledger.adr} missing rollupOnly: true`);
            if (typeof rollup.minDays !== 'number' || typeof rollup.maxDays !== 'number' || rollup.minDays <= 0 || rollup.minDays > rollup.maxDays) {
                failures.push(`Rollup ${rollup.id} has invalid positive minDays/maxDays range`);
            }
        }
    }

    const uniqueCheck = (values, label) => {
        const seen = new Set();
        for (const v of values) {
            if (seen.has(v)) failures.push(`Duplicate ${label}: ${v}`);
            seen.add(v);
        }
    };
    uniqueCheck(allItems.map((i) => i.id), 'effort item id');
    uniqueCheck(allItems.map((i) => i.scopeTag), 'effort item scopeTag');
    uniqueCheck(allRollups.map((r) => r.id), 'rollup id');
    const itemIds = new Set(allItems.map((i) => i.id));
    for (const r of allRollups) {
        if (itemIds.has(r.id)) failures.push(`Rollup id ${r.id} collides with an effortItem id`);
    }

    const programSummary = {};
    for (const program of CORE_PROGRAMS) {
        const items = allItems.filter((i) => i.program === program);
        const oracle = PLAN_PROGRAM_ORACLE[program];
        if (items.length === 0) {
            failures.push(`Program ${program} has zero effortItems — must map to exactly one ADR/milestone/owner`);
            continue;
        }
        const adrs = [...new Set(items.map((i) => i.adr))];
        const milestones = [...new Set(items.map((i) => i.milestone))];
        const owners = [...new Set(items.map((i) => i.owner))];
        if (adrs.length !== 1) failures.push(`Program ${program} spans multiple ADRs (${adrs.join(', ')}) — must belong to 1 ADR only`);
        if (milestones.length !== 1) failures.push(`Program ${program} spans multiple milestones (${milestones.join(', ')}) — double-budget risk`);
        if (owners.length !== 1) failures.push(`Program ${program} spans multiple owners (${owners.join(', ')})`);

        const sums = sumDays(items);
        programSummary[program] = { adrs, milestones, owners, sumMin: sums.minDays, sumMax: sums.maxDays, itemCount: items.length };

        if (oracle) {
            if (adrs.length === 1 && adrs[0] !== oracle.adr) failures.push(`Program ${program} assigned to ADR ${adrs[0]}, expected plan oracle ADR ${oracle.adr}`);
            if (milestones.length === 1 && milestones[0] !== oracle.milestone) failures.push(`Program ${program} assigned to milestone ${milestones[0]}, expected ${oracle.milestone}`);
            if (owners.length === 1 && owners[0] !== oracle.owner) failures.push(`Program ${program} assigned to owner "${owners[0]}", expected "${oracle.owner}"`);
            if (!equalRange(sums, { minDays: oracle.minDays, maxDays: oracle.maxDays })) {
                failures.push(`Program ${program} summed budget ${sums.minDays}-${sums.maxDays}d != independent plan oracle ${oracle.minDays}-${oracle.maxDays}d (double-count or omission)`);
            }
        }

        if (manifest && manifest.programOwnership && manifest.programOwnership[program]) {
            const mp = manifest.programOwnership[program];
            if (adrs.length === 1 && mp.adr !== adrs[0]) failures.push(`Manifest programOwnership.${program}.adr (${mp.adr}) disagrees with ledger ADR (${adrs[0]})`);
            if (milestones.length === 1 && mp.milestone !== milestones[0]) failures.push(`Manifest programOwnership.${program}.milestone disagrees with ledger milestone`);
            if (owners.length === 1 && mp.owner !== owners[0]) failures.push(`Manifest programOwnership.${program}.owner disagrees with ledger owner`);
            if (mp.minDays !== sums.minDays || mp.maxDays !== sums.maxDays) failures.push(`Manifest programOwnership.${program} days disagree with recomputed ledger sum`);
        } else {
            failures.push(`Manifest missing programOwnership.${program}`);
        }
    }

    // C17 optional J3 budget: at most one item, milestone 04 (J3), 4-6 days, never doubled into 16.
    const c17Items = allItems.filter((i) => i.program === 'C17' || i.scopeTag === 'j3.c17-pilot-four-problem-runtime-once');
    if (c17Items.length > 1) {
        failures.push(`C17 budget counted more than once: found ${c17Items.length} C17 items (must be at most 1)`);
    }
    for (const item of c17Items) {
        if (item.milestone !== C17_PLAN_ORACLE.milestone) failures.push(`C17 item ${item.id} budgeted at milestone ${item.milestone}, must be milestone ${C17_PLAN_ORACLE.milestone} (J3, not doubled into 16)`);
        if (item.optional !== true) failures.push(`C17 item ${item.id} must be marked optional: true`);
        if (!equalRange(item, { minDays: C17_PLAN_ORACLE.minDays, maxDays: C17_PLAN_ORACLE.maxDays })) failures.push(`C17 item ${item.id} range ${item.minDays}-${item.maxDays} != plan oracle 4-6d`);
    }

    // Soft/Sketch Compose delta: at most one item, under Android milestone 11 only (never 05/13).
    const skinItems = allItems.filter((i) => i.program === 'ANDROID-SKIN-SOFT-SKETCH' || /soft-sketch|soft\/sketch/i.test(String(i.scopeTag)));
    if (skinItems.length > 1) failures.push(`Soft/Sketch Compose delta budgeted more than once: ${skinItems.length} items found`);
    for (const item of skinItems) {
        if (item.milestone !== SKIN_PLAN_ORACLE.milestone || item.milestone === '05' || item.milestone === '13') {
            failures.push(`Soft/Sketch Compose delta item ${item.id} at milestone ${item.milestone}; must be Android milestone 11 only`);
        }
        if (item.adr !== SKIN_PLAN_ORACLE.adr) failures.push(`Soft/Sketch Compose delta item must live in ADR ${SKIN_PLAN_ORACLE.adr}`);
        if (item.optional !== true || item.activeByDefault !== false) failures.push(`Soft/Sketch Compose delta item ${item.id} must be optional and activeByDefault=false until owner signs`);
    }

    // RAG standalone 46-77 budget: exactly one rollupOnly reference, ZERO items.
    const ragRollups = allRollups.filter((r) => r.budgetKind === 'rag-total');
    if (ragRollups.length !== 1) failures.push(`Expected exactly 1 rag-total rollup reference, found ${ragRollups.length} (RAG budget counted 0 or multiple times)`);
    for (const r of ragRollups) {
        if (!equalRange(r, RAG_PLAN_ORACLE)) failures.push(`RAG total rollup range ${r.minDays}-${r.maxDays} != 46-77d`);
    }
    for (const item of allItems) {
        if (equalRange(item, RAG_PLAN_ORACLE) || /rag-total|STANDALONE-AI-RAG/i.test(String(item.program)) || item.budgetKind === 'rag-total') {
            failures.push(`Standalone RAG 46-77 budget leaked into effortItems (${item.id}) — would double-count against rollupReferences`);
        }
    }

    return {
        ok: failures.length === 0,
        failures,
        allItems,
        allRollups,
        ragRollups,
        c17Items,
        skinItems,
        programSummary,
    };
}

export function getLiveJudgeRuntimes(repoRoot = REPO_ROOT) {
    const metricsSource = readFileSync(resolve(repoRoot, 'apps/api/src/platform/observability/judge-metrics.ts'), 'utf8');
    const match = metricsSource.match(/JUDGE_RUNTIMES[^=]*=\s*Object\.freeze\(\[([\s\S]*?)\]\)/);
    if (!match) throw new Error('Could not locate JUDGE_RUNTIMES array literal in judge-metrics.ts');
    const nodeJudgeRuntimes = [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);

    const jobSchema = JSON.parse(readFileSync(resolve(repoRoot, 'packages/contracts/judging/job-v1.schema.json'), 'utf8'));
    return {
        nodeJudgeRuntimes,
        contractRuntimes: [...contracts.RUNTIMES],
        jobV1RuntimeEnum: [...jobSchema.$defs.runtime.enum],
        jobV1PriorityEnum: [...jobSchema.$defs.priority.enum],
        jobV1VerdictEnum: [...jobSchema.$defs.verdict.enum],
        jobV1RequiredResultFields: [...jobSchema.$defs.ResultEnvelopeV1.required],
        jobV1ResultAllOf: jobSchema.$defs.ResultEnvelopeV1.allOf,
    };
}

export function computeContentPairFacts(repoRoot = REPO_ROOT) {
    const liveSummary = readContent(repoRoot); // exact production helper from infra/release/candidate-dossier.mjs
    const pairList = [];
    for (const pillar of PILLARS) {
        const catalogPath = resolve(repoRoot, pillar.catalog);
        const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
        const pillarRoot = resolve(repoRoot, dirname(pillar.catalog));
        for (const entry of catalog.problems) {
            const manifestPath = resolve(pillarRoot, pillar.manifestPath(entry));
            const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
            for (const runtime of manifest.runtimes) {
                pairList.push({ pillar: pillar.key, problemId: entry.problemId, mode: manifest.mode, runtime });
            }
        }
    }
    const algorithmPairs = pairList.filter((p) => p.pillar === 'algorithms');
    const crossPillarPairCount = pairList.length;

    // In-memory pure projection of J3 pilot scope (problemIds 1-4 = folders 01..04) — never writes to disk.
    const pilotIds = new Set([1, 2, 3, 4]);
    const pilotPairsExisting = algorithmPairs.filter((p) => pilotIds.has(p.problemId));
    const pilotModes = new Set(pilotPairsExisting.map((p) => p.mode));
    const existingC = pairList.filter((p) => p.runtime === 'c').length;

    const hypotheticalC17Pairs = [
        ...pairList,
        ...[1, 2, 3, 4].map((problemId) => ({ pillar: 'algorithms', problemId, mode: 'stdin_stdout', runtime: 'c' })),
    ];
    const hypotheticalAlgorithmPairs = new Set(
        hypotheticalC17Pairs.filter((p) => p.pillar === 'algorithms').map((p) => `${p.problemId}|${p.runtime}`),
    ).size;

    return {
        liveVersion: liveSummary.version,
        liveProblems: liveSummary.problems,
        liveAlgorithmPairs: liveSummary.algorithmPairs,
        livePillars: liveSummary.pillars,
        liveCrossPillarPairs: crossPillarPairCount,
        livePairList: pairList,
        liveCRuntimePairs: existingC,
        pilotProblemIds: [1, 2, 3, 4],
        pilotModesValid: pilotModes.size === 1 && pilotModes.has('stdin_stdout') && pilotPairsExisting.length === 16,
        hypotheticalC17AlgorithmPairs: hypotheticalAlgorithmPairs,
        hypotheticalC17CrossPillarPairs: hypotheticalC17Pairs.length,
    };
}

function topologicalSortAndClosures(activeCaps, allCaps) {
    const failures = [];
    const activeMap = new Map(activeCaps.map((c) => [c.id, c]));
    const indegree = new Map(activeCaps.map((c) => [c.id, 0]));
    const children = new Map(activeCaps.map((c) => [c.id, []]));

    for (const cap of activeCaps) {
        for (const dep of cap.dependsOn || []) {
            if (!activeMap.has(dep)) {
                failures.push(`Capability ${cap.id} has dangling dependsOn -> ${dep} (missing or removed dependency)`);
                continue;
            }
            indegree.set(cap.id, indegree.get(cap.id) + 1);
            children.get(dep).push(cap.id);
        }
    }
    const queue = [...indegree.entries()].filter(([, d]) => d === 0).map(([id]) => id).sort();
    const topologicalOrder = [];
    while (queue.length) {
        const current = queue.shift();
        topologicalOrder.push(current);
        for (const child of children.get(current) || []) {
            indegree.set(child, indegree.get(child) - 1);
            if (indegree.get(child) === 0) queue.push(child);
        }
    }
    if (topologicalOrder.length !== activeCaps.length) {
        failures.push('Capability dependency graph contains a cycle (topological sort incomplete)');
    }

    // Reverse transitive reachability: which capabilities depend directly or transitively on targetId?
    const dependentsOf = (targetId) => {
        const seen = new Set();
        const stack = [targetId];
        while (stack.length) {
            const cur = stack.pop();
            for (const cap of allCaps) {
                if (Array.isArray(cap.dependsOn) && cap.dependsOn.includes(cur) && !seen.has(cap.id)) {
                    seen.add(cap.id);
                    stack.push(cap.id);
                }
            }
        }
        return [...seen].sort();
    };

    return { topologicalOrder, dependentsOf };
}

/**
 * TC-24 pure model: evaluate core capability ownership and budget accounting under removals.
 * @param {{withoutRust?: boolean, withoutC17?: boolean, withoutStandaloneAi?: boolean}} flags
 * @param {{manifest?: object, ledgers?: object[], repoRoot?: string}} [injected] optional in-memory overrides for negative self-checks
 */
export function evaluateCoreOwnership(
    { withoutRust = false, withoutC17 = false, withoutStandaloneAi = false } = {},
    injected = {},
) {
    const repoRoot = injected.repoRoot || REPO_ROOT;
    const manifest = injected.manifest || loadManifest(repoRoot);
    const ledgers = injected.ledgers || loadLedgers(repoRoot);
    const failures = [];

    const ledgerCheck = validateEffortLedgers(ledgers, manifest);
    failures.push(...ledgerCheck.failures);

    const allowedOwners = ALLOWED_OWNER_MODULES;
    const rawCaps = Array.isArray(manifest.capabilities) ? manifest.capabilities : [];
    const capIds = new Set();
    for (const cap of rawCaps) {
        if (!cap || typeof cap.id !== 'string' || !cap.id) {
            failures.push('Capability entry missing string id');
            continue;
        }
        if (capIds.has(cap.id)) failures.push(`Duplicate capability id in manifest: ${cap.id}`);
        capIds.add(cap.id);
        if (typeof cap.ownerModule !== 'string' || !allowedOwners.includes(cap.ownerModule)) {
            failures.push(`Capability ${cap.id} has invalid/non-single ownerModule "${cap.ownerModule}" (must be one of ${allowedOwners.join(', ')})`);
        }
        if ('owners' in cap) {
            if (!Array.isArray(cap.owners) || cap.owners.length !== 1 || cap.owners[0] !== cap.ownerModule) {
                failures.push(`Capability ${cap.id} has ambiguous multi-owner declaration (owners field)`);
            }
        }
        if (!Array.isArray(cap.dependsOn) || cap.dependsOn.some((d) => typeof d !== 'string')) {
            failures.push(`Capability ${cap.id} dependsOn must be an array of strings`);
        } else if (new Set(cap.dependsOn).size !== cap.dependsOn.length) {
            failures.push(`Capability ${cap.id} has duplicate entries in dependsOn`);
        }
        if (!Array.isArray(cap.tags)) failures.push(`Capability ${cap.id} missing tags array`);
        if (typeof cap.optional !== 'boolean') failures.push(`Capability ${cap.id} must declare boolean optional`);
    }

    for (const requiredId of EXPECTED_REQUIRED_CORE) {
        const cap = rawCaps.find((c) => c.id === requiredId);
        if (!cap) {
            failures.push(`Required core capability missing from manifest: ${requiredId}`);
        } else if (cap.optional !== false) {
            failures.push(`Required core capability ${requiredId} must not be marked optional`);
        }
    }
    const ragCap = rawCaps.find((c) => c.id === 'tutor-rag-optional');
    if (!ragCap) failures.push('Optional capability tutor-rag-optional must be declared in manifest');
    else if (ragCap.optional !== true) failures.push('tutor-rag-optional must have optional: true');

    // Build active capability list by applying standalone-AI removal.
    const removedCapabilityIds = [];
    const activeCaps = rawCaps.filter((cap) => {
        const isStandaloneAi = cap.id === 'tutor-rag-optional' || (Array.isArray(cap.tags) && cap.tags.includes('ai-tutor'));
        if (withoutStandaloneAi && isStandaloneAi) {
            removedCapabilityIds.push(cap.id);
            return false;
        }
        return true;
    });
    for (const req of EXPECTED_REQUIRED_CORE) {
        if (!activeCaps.some((c) => c.id === req)) failures.push(`Core capability ${req} was removed or missing — core must remain complete`);
    }

    const { topologicalOrder, dependentsOf } = topologicalSortAndClosures(activeCaps, rawCaps);
    const ragTransitiveDependents = ragCap ? dependentsOf('tutor-rag-optional') : [];
    const coreDependentsOfRag = ragTransitiveDependents.filter((id) => EXPECTED_REQUIRED_CORE.includes(id));
    if (coreDependentsOfRag.length > 0) {
        failures.push(`Core capabilities transitively depend on tutor-rag-optional (forbidden): ${coreDependentsOfRag.join(', ')}`);
    }
    if (withoutStandaloneAi && ragCap) {
        const stillRemainingRagDependents = ragTransitiveDependents.filter((id) => activeCaps.some((c) => c.id === id));
        if (stillRemainingRagDependents.length > 0) {
            failures.push(`After removing tutor-rag-optional, remaining capabilities still depend on it: ${stillRemainingRagDependents.join(', ')}`);
        }
        for (const cap of activeCaps) {
            if (Array.isArray(cap.dependsOn) && cap.dependsOn.includes('tutor-rag-optional')) {
                failures.push(`Capability ${cap.id} directly dependsOn removed tutor-rag-optional`);
            }
        }
    }

    const activeCoreOwners = {};
    for (const req of EXPECTED_REQUIRED_CORE) {
        const cap = activeCaps.find((c) => c.id === req);
        if (cap && typeof cap.ownerModule === 'string' && allowedOwners.includes(cap.ownerModule)) {
            activeCoreOwners[req] = cap.ownerModule;
        }
    }

    // Rust removal and rustRuntimeCount (from runtime extension registry + capability owners/tags).
    const registry = Array.isArray(manifest.runtimeExtensionRegistry) ? manifest.runtimeExtensionRegistry : [];
    const activeRustExtensions = registry.filter((e) => e.language === 'rust' && !withoutRust && e.enabledByDefault === true);
    const rustOwners = activeCaps.filter((c) => c.ownerModule === 'rust').length;
    const rustRuntimeCount = activeRustExtensions.length + rustOwners;
    if (rustRuntimeCount !== 0) {
        failures.push(`rustRuntimeCount must be 0 (Rust deferred per Phase 50/ADR 0016), got ${rustRuntimeCount}`);
    }

    // Certified runtimes: compare against real JUDGE_RUNTIMES / contracts.RUNTIMES / job-v1 enum.
    const liveRt = getLiveJudgeRuntimes(repoRoot);
    const sortedEq = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
    if (!sortedEq(liveRt.nodeJudgeRuntimes, liveRt.contractRuntimes) || !sortedEq(liveRt.nodeJudgeRuntimes, liveRt.jobV1RuntimeEnum)) {
        failures.push(`Live runtime sets disagree: JUDGE_RUNTIMES=${JSON.stringify(liveRt.nodeJudgeRuntimes)}, contracts.RUNTIMES=${JSON.stringify(liveRt.contractRuntimes)}, job-v1 enum=${JSON.stringify(liveRt.jobV1RuntimeEnum)}`);
    }
    if (liveRt.nodeJudgeRuntimes.includes('c') || liveRt.contractRuntimes.includes('c') || liveRt.jobV1RuntimeEnum.includes('c')) {
        failures.push('Live runtime contract unexpectedly contains c before J3 owner sign-off');
    }
    if (liveRt.nodeJudgeRuntimes.includes('rust') || liveRt.contractRuntimes.includes('rust')) {
        failures.push('Live runtime contract unexpectedly contains rust');
    }
    if (!sortedEq(liveRt.jobV1PriorityEnum, ['1', '5', '10', '50'].map(Number))) failures.push(`job-v1 priority enum must be [1,5,10,50], got ${JSON.stringify(liveRt.jobV1PriorityEnum)}`);
    if (!sortedEq(liveRt.jobV1VerdictEnum, ['AC', 'WA', 'CE', 'RE', 'TLE', 'MLE', 'OLE', 'SE'])) failures.push(`job-v1 verdict enum mismatch: ${JSON.stringify(liveRt.jobV1VerdictEnum)}`);
    if (!liveRt.jobV1RequiredResultFields.includes('infraErrorCode')) failures.push('job-v1 ResultEnvelopeV1 must require infraErrorCode key');
    const forcesSe = Array.isArray(liveRt.jobV1ResultAllOf) && liveRt.jobV1ResultAllOf.some((rule) => rule?.then?.properties?.verdict?.enum?.length === 1 && rule.then.properties.verdict.enum[0] === 'SE');
    if (!forcesSe) failures.push('job-v1 ResultEnvelopeV1 must force verdict SE when infraErrorCode is non-null string');

    let certifiedRuntimes = [...liveRt.nodeJudgeRuntimes];
    if (withoutC17) certifiedRuntimes = certifiedRuntimes.filter((r) => r !== 'c');
    if (withoutRust) certifiedRuntimes = certifiedRuntimes.filter((r) => r !== 'rust');
    if (withoutC17 && certifiedRuntimes.includes('c')) failures.push('withoutC17=true did not remove c from certified runtimes');

    // Content pairs via readContent and pair list.
    const content = computeContentPairFacts(repoRoot);
    if (content.liveAlgorithmPairs !== 128 || content.liveProblems !== 99 || content.liveCrossPillarPairs !== 272 || content.liveCRuntimePairs !== 0) {
        failures.push(`Unexpected live content pair baseline: ${content.liveProblems} problems, ${content.liveAlgorithmPairs} algo pairs, ${content.liveCrossPillarPairs} total pairs`);
    }
    if (!content.pilotModesValid) failures.push('C17 pilot problems 01-04 (problemIds 1-4) must exist as stdin_stdout 4-runtime pairs today');
    if (content.hypotheticalC17AlgorithmPairs !== 132 || content.hypotheticalC17CrossPillarPairs !== 276) {
        failures.push(`C17 hypothetical projection must be 132 algorithm / 276 total pairs, got ${content.hypotheticalC17AlgorithmPairs}/${content.hypotheticalC17CrossPillarPairs}`);
    }
    const certifiedSet = new Set(certifiedRuntimes);
    const activePairList = content.livePairList.filter((p) => certifiedSet.has(p.runtime) && (withoutC17 ? p.runtime !== 'c' : true));
    if (withoutC17 && activePairList.some((p) => p.runtime === 'c')) failures.push('withoutC17=true left c runtime pairs in active certified pairs');

    // Budgets: core non-optional disjoint sum vs optional C17 and standalone RAG rollup.
    const activeCoreItems = ledgerCheck.allItems.filter((i) => i.optional !== true);
    const activeCoreDisjointSumDays = sumDays(activeCoreItems);
    const activeC17Items = withoutC17 ? [] : ledgerCheck.c17Items;
    const activeC17BudgetDays = sumDays(activeC17Items);
    const c17BudgetOnce = sumDays(ledgerCheck.c17Items);
    const activeDisjointAllProgramSumDays = sumDays([...activeCoreItems, ...activeC17Items]);
    const activeOptionalSkinBudgetDays = sumDays(ledgerCheck.skinItems); // deferred, activeByDefault=false until signed
    const activeStandaloneRagBudgetDays = withoutStandaloneAi ? { minDays: 0, maxDays: 0 } : sumDays(ledgerCheck.ragRollups);

    return {
        ok: failures.length === 0,
        failures,
        flags: { withoutRust, withoutC17, withoutStandaloneAi },
        rustRuntimeCount,
        certifiedRuntimes,
        liveJudgeRuntimes: liveRt.nodeJudgeRuntimes,
        contractRuntimes: liveRt.contractRuntimes,
        jobV1RuntimeEnum: liveRt.jobV1RuntimeEnum,
        removedCapabilityIds,
        activeCapabilityIds: activeCaps.map((c) => c.id),
        activeCoreOwners,
        activeCoreCount: Object.keys(activeCoreOwners).length,
        topologicalOrder,
        ragTransitiveDependents,
        coreDependentsOfRag,
        content: {
            liveVersion: content.liveVersion,
            liveProblems: content.liveProblems,
            liveAlgorithmPairs: content.liveAlgorithmPairs,
            liveCrossPillarPairs: content.liveCrossPillarPairs,
            livePillars: content.livePillars,
            hypotheticalC17AlgorithmPairs: content.hypotheticalC17AlgorithmPairs,
            hypotheticalC17CrossPillarPairs: content.hypotheticalC17CrossPillarPairs,
            activeCertifiedCrossPillarPairs: activePairList.length,
            activeCertifiedAlgorithmPairs: activePairList.filter((p) => p.pillar === 'algorithms').length,
        },
        budgets: {
            activeCoreDisjointSumDays,
            activeDisjointAllProgramSumDays,
            activeC17BudgetDays,
            c17BudgetOnce,
            c17ItemCount: ledgerCheck.c17Items.length,
            activeOptionalSkinBudgetDays,
            activeStandaloneRagBudgetDays,
            ragRollupCount: ledgerCheck.ragRollups.length,
        },
        programSummary: ledgerCheck.programSummary,
    };
}
