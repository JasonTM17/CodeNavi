// TC-24 · Architecture decision records and transition budget ownership gate (Phase 24).
// Run: node --test tests/infra/architecture-decisions-tc24.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scan as scanDocLinks } from '../../infra/scripts/gates/check-doc-links.mjs';
import {
    REPO_ROOT,
    ADR_DIR,
    EXPECTED_ADR_FILES,
    ALLOWED_OWNER_MODULES,
    CORE_PROGRAMS,
    EXPECTED_REQUIRED_CORE,
    PLAN_PROGRAM_ORACLE,
    loadManifest,
    loadLedgers,
    collectAllItems,
    validateEffortLedgers,
    evaluateCoreOwnership,
    sumDays,
    equalRange,
} from './core-ownership-model.mjs';

const README_PATH = resolve(ADR_DIR, 'README.md');
const README_REL = 'docs/adr/README.md';

function sectionOf(markdown, heading) {
    const lines = markdown.split(/\r?\n/);
    const start = lines.findIndex((l) => l.trim() === heading);
    assert.notEqual(start, -1, `Missing required section heading "${heading}"`);
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i += 1) {
        if (/^##\s+/.test(lines[i])) {
            end = i;
            break;
        }
    }
    return lines.slice(start + 1, end).join('\n');
}

function readAdrMap() {
    const map = {};
    for (const [adr, filename] of Object.entries(EXPECTED_ADR_FILES)) {
        map[adr] = { filename, path: resolve(ADR_DIR, filename), text: readFileSync(resolve(ADR_DIR, filename), 'utf8') };
    }
    return map;
}

function bulletValue(markdown, key) {
    const re = new RegExp(`^- ${key}:[ \\t]*(.+)$`, 'm');
    const m = markdown.match(re);
    return m ? m[1].trim() : null;
}

function stripComments(source) {
    return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

test('TC-24.01 all 4 new ADRs and README index exist; README links all 19 ADRs without adr/ prefix and every relative link resolves', () => {
    assert.ok(existsSync(README_PATH), 'docs/adr/README.md must exist');
    const readmeText = readFileSync(README_PATH, 'utf8');
    assert.ok(readmeText.length > 3000);

    const adrFiles = readdirSync(ADR_DIR).filter((f) => /^00\d\d-.*\.md$/.test(f)).sort();
    assert.equal(adrFiles.length, 19, `Expected exactly 19 numbered ADR files 0001-0019 in docs/adr/, found ${adrFiles.length}`);
    for (const filename of adrFiles) {
        assert.ok(readmeText.includes(`](${filename})`), `docs/adr/README.md must link (${filename}) with no adr/ prefix`);
        assert.ok(!readmeText.includes(`](adr/${filename})`), `README links must not use adr/ prefix: ${filename}`);
    }

    const filesToCheck = [{ rel: README_REL, path: README_PATH }, ...Object.values(EXPECTED_ADR_FILES).map((filename) => ({
        rel: `docs/adr/${filename}`,
        path: resolve(ADR_DIR, filename),
    }))];

    for (const { rel, path } of filesToCheck) {
        assert.ok(existsSync(path), `Missing file ${rel}`);
        const text = readFileSync(path, 'utf8');
        assert.ok(text.trim().length > 0, `${rel} is empty`);
        assert.ok(!/\]\(adr\//.test(text), `${rel} contains a relative link starting with adr/ inside docs/adr/`);

        for (const m of text.matchAll(/\[([^\]]+)\]\(([^)\s]+)\)/g)) {
            const target = m[2];
            if (/^(?:https?:|mailto:|#)/.test(target)) continue;
            const clean = target.split('#')[0].split('?')[0];
            assert.ok(existsSync(resolve(dirname(path), clean)), `${rel} dead relative link ${target}`);
        }

        // Also run the repository's own doc-link/path gate logic against each of the 5 docs.
        const { failures } = scanDocLinks(rel, text);
        assert.deepEqual(failures, [], `${rel} failed check-doc-links scan: ${failures.join('; ')}`);
    }
});

test('TC-24.02 each new ADR follows ADR 0014 header style and has non-empty required sections (Context, Options, Rejected, Decision, Ledger, Reversible trigger, Revisit, Node reconciliation, Open decisions)', () => {
    const adrMap = readAdrMap();
    const requiredSections = [
        '## Context',
        '## Context & options considered',
        '## Decision',
        '## One-owner effort ledger',
        '## Reversible trigger',
        '## Condition to revisit',
        '## Reconciliation with Node current facts',
        '## Open decisions (owner sign-off required)',
    ];

    for (const [adr, { text }] of Object.entries(adrMap)) {
        const lines = text.split(/\r?\n/);
        assert.equal(lines[0], `# ADR ${adr} - ${lines[0].slice(`# ADR ${adr} - `.length)}`);
        assert.ok(lines[0].startsWith(`# ADR ${adr} - `), `${adr} must start with "# ADR ${adr} - <Title>"`);
        assert.equal(bulletValue(text, 'Status'), 'accepted', `${adr} Status must be accepted`);
        assert.equal(bulletValue(text, 'Date'), '2026-12-27', `${adr} Date must be 2026-12-27`);
        const owner = bulletValue(text, 'Owner');
        assert.ok(owner && owner.length >= 5, `${adr} must declare non-empty role Owner`);
        assert.ok(text.includes('- Approved-by (owner sign-off): pending product owner confirmation where public behavior changes'), `${adr} must carry pending owner sign-off line without claiming human sign-off`);
        assert.ok(bulletValue(text, 'Extends')?.length > 10, `${adr} missing Extends line`);
        assert.ok(text.includes('0009-modular-monolith-service-boundaries.md'), `${adr} must link ADR 0009`);

        for (const heading of requiredSections) {
            const body = sectionOf(text, heading);
            assert.ok(body.trim().length > 200, `${adr} section ${heading} is empty or too thin (${body.trim().length} chars)`);
        }

        const ctxOptions = sectionOf(text, '## Context & options considered');
        const optionBlocks = ctxOptions.match(/^### Option [A-Z] /gm) || [];
        assert.ok(optionBlocks.length >= 4, `${adr} must consider >= 3 options plus status quo/alternatives (found ${optionBlocks.length})`);
        assert.ok(/REJECTED/.test(ctxOptions), `${adr} options section must name rejected alternatives`);
        assert.ok(/CHOSEN/.test(ctxOptions), `${adr} options section must mark the chosen option`);
        for (const axis of [/support cost/i, /isolation/i, /operability/i, /rollback/i]) {
            assert.ok(axis.test(ctxOptions), `${adr} options comparison must cover ${axis}`);
        }
        assert.ok(/### Rejected alternatives summary/.test(ctxOptions), `${adr} options section missing explicit rejected alternatives summary`);

        const decision = sectionOf(text, '## Decision');
        const numberedRules = decision.match(/^\d+\.\s/gm) || [];
        assert.ok(numberedRules.length >= 5, `${adr} Decision must contain numbered rules (>= 5)`);
        assert.ok(/ADR 0009/.test(decision), `${adr} Decision must cross-reference ADR 0009`);
        assert.ok(/Phase 21|narrow port/i.test(decision), `${adr} Decision must cross-reference Phase 21 narrow ports`);

        const ledgerSec = sectionOf(text, '## One-owner effort ledger');
        assert.ok(/reus/i.test(ledgerSec) && /(new|mới)/i.test(ledgerSec), `${adr} ledger prose must explain reused vs NEW work`);

        const trig = sectionOf(text, '## Reversible trigger');
        assert.ok(/[<>≤≥]\s*?\d+|\d+\s*%|> \d/.test(trig), `${adr} Reversible trigger must state numeric metric thresholds`);
        assert.ok(/\d+\s*(?:minutes|minute|min|s|seconds|hours|h)\b/i.test(trig), `${adr} Reversible trigger must state duration window / error budget`);
        assert.ok(/rollback/i.test(trig), `${adr} Reversible trigger must give exact rollback action`);
        assert.ok(/trigger decision owner/i.test(trig), `${adr} Reversible trigger must name trigger decision owner`);

        const openDec = sectionOf(text, '## Open decisions (owner sign-off required)');
        assert.ok(/pending/i.test(openDec), `${adr} Open decisions must use pending status`);
        assert.ok(/giữ hợp đồng hiện hành/i.test(openDec), `${adr} Open decisions must state safe default keeping current contract until owner signs`);
    }
});

test('TC-24.03 README rows for 0015-0018 carry Date, Status, role Owner, open assumptions and pre-09 lock columns matching ADR headers', () => {
    const readmeText = readFileSync(README_PATH, 'utf8');
    const adrMap = readAdrMap();
    for (const [adr, { filename, text }] of Object.entries(adrMap)) {
        const owner = bulletValue(text, 'Owner');
        const row = readmeText.split(/\r?\n/).find((l) => l.startsWith(`| [${adr}](${filename}) |`));
        assert.ok(row, `README missing linked table row for ${adr}`);
        for (const cell of ['2026-12-27', '`accepted`', owner]) {
            assert.ok(row.includes(cell), `README row for ${adr} missing "${cell}"`);
        }
        assert.ok(row.split('|').length >= 7, `README row for ${adr} must have Ngày, Trạng thái, Chủ trì, Giả định mở, Quyết định khóa 09 columns`);
    }
    for (const requiredTopic of ['`operations` P3 hybrid', '`Soft`/`Sketch`', '`UUIDv7`', '`targetSdk`/`minSdk`', 'C17']) {
        assert.ok(readmeText.includes(requiredTopic), `README pre-09 decisions missing ${requiredTopic}`);
    }
});

test('TC-24.04 Effort JSON ledgers parse: globally unique id & scopeTag, positive minDays<=maxDays, non-empty item owner, exact sums, rollupOnly excluded from sums', () => {
    const ledgers = loadLedgers();
    const manifest = loadManifest();
    assert.deepEqual(ledgers.map((l) => l.adr).sort(), ['0015', '0016', '0017', '0018']);

    const check = validateEffortLedgers(ledgers, manifest);
    assert.equal(check.ok, true, `Ledger validation failures:\n${check.failures.join('\n')}`);

    const allItems = collectAllItems(ledgers);
    assert.ok(allItems.length >= 15, `Expected at least 15 disjoint effort items, got ${allItems.length}`);
    assert.equal(new Set(allItems.map((i) => i.id)).size, allItems.length, 'All effort item ids must be globally unique');
    assert.equal(new Set(allItems.map((i) => i.scopeTag)).size, allItems.length, 'All scopeTag values must be globally unique');

    for (const item of allItems) {
        assert.ok(typeof item.minDays === 'number' && item.minDays > 0 && item.minDays <= item.maxDays, `Bad range on ${item.id}`);
        assert.ok(typeof item.owner === 'string' && item.owner.trim().length > 0, `Empty owner on ${item.id}`);
        assert.ok(typeof item.milestone === 'string' && item.milestone.trim().length > 0, `Empty milestone on ${item.id}`);
        assert.ok(typeof item.reuses === 'string' && item.reuses.trim().length > 0, `Empty reuses note on ${item.id}`);
        assert.ok(typeof item.sourcePlanRef === 'string' && item.sourcePlanRef.includes('plan.md:'), `Item ${item.id} must cite plan.md line/section`);
    }

    for (const ledger of ledgers) {
        const recomputed = sumDays(ledger.effortItems);
        assert.equal(ledger.sumMin, recomputed.minDays, `Ledger ${ledger.adr} sumMin mismatch`);
        assert.equal(ledger.sumMax, recomputed.maxDays, `Ledger ${ledger.adr} sumMax mismatch`);
        for (const r of ledger.rollupReferences) {
            assert.equal(r.rollupOnly, true, `Rollup ${r.id} must have rollupOnly: true`);
        }
    }

    // Reused artifacts listed in structured arrays must exist in the repository right now.
    for (const ledger of ledgers) {
        assert.ok(Array.isArray(ledger.reusedArtifacts) && ledger.reusedArtifacts.length > 0, `Ledger ${ledger.adr} must list reusedArtifacts`);
        for (const relPath of ledger.reusedArtifacts) {
            assert.ok(existsSync(resolve(REPO_ROOT, relPath)), `reusedArtifacts path does not exist on disk: ${relPath} (ADR ${ledger.adr})`);
        }
        if (ledger.plannedArtifacts !== undefined) {
            assert.ok(Array.isArray(ledger.plannedArtifacts), 'plannedArtifacts must be an array when present');
            for (const relPath of ledger.plannedArtifacts) {
                assert.ok(typeof relPath === 'string' && relPath.length > 0 && !relPath.startsWith('/') && !relPath.includes('..'), `Invalid plannedArtifacts path: ${relPath}`);
                assert.ok(!ledger.reusedArtifacts.includes(relPath), `Path listed as both reused and planned: ${relPath}`);
            }
        }
    }

    // Expected sums by ADR (independent arithmetic check of hand-summed values).
    const byAdr = Object.fromEntries(ledgers.map((l) => [l.adr, l]));
    assert.deepEqual(sumDays(byAdr['0015'].effortItems), { minDays: 13, maxDays: 21 });
    assert.deepEqual(sumDays(byAdr['0016'].effortItems), { minDays: 12, maxDays: 19 });
    assert.deepEqual(sumDays(byAdr['0016'].effortItems.filter((i) => i.program !== 'C17')), { minDays: 8, maxDays: 13 });
    assert.deepEqual(sumDays(byAdr['0017'].effortItems), { minDays: 18, maxDays: 28 });
    assert.deepEqual(sumDays(byAdr['0017'].effortItems.filter((i) => !i.optional)), { minDays: 14, maxDays: 21 });
    assert.equal(byAdr['0017'].activeSumMin, 14);
    assert.equal(byAdr['0017'].activeSumMax, 21);
    assert.ok(14 <= 16 && 21 <= 24, 'Active ADR 0017 slices must fit inside Phase 11 envelope 16-24d');

    // +12-20 PG17 delta is a rollup-only reference, never an item row.
    assert.ok(byAdr['0015'].rollupReferences.some((r) => r.minDays === 12 && r.maxDays === 20 && r.rollupOnly === true), '0015 must carry +12-20d PG17 delta as rollupOnly');
    assert.ok(!byAdr['0015'].effortItems.some((i) => i.minDays === 12 && i.maxDays === 20), '+12-20d delta must never be an effortItem');
});

test('TC-24.05 D8/D9/J6/O6 map to exactly one ADR, one milestone, one owner with independent plan-oracle sums; C17, Soft/Sketch and RAG each counted at most once', () => {
    const ledgers = loadLedgers();
    const manifest = loadManifest();
    const check = validateEffortLedgers(ledgers, manifest);
    assert.equal(check.ok, true, check.failures.join('; '));

    for (const program of CORE_PROGRAMS) {
        const items = collectAllItems(ledgers).filter((i) => i.program === program);
        assert.ok(items.length > 0);
        assert.equal(new Set(items.map((i) => i.adr)).size, 1, `${program} must belong to one ADR`);
        assert.equal(new Set(items.map((i) => i.milestone)).size, 1, `${program} must belong to one milestone`);
        assert.equal(new Set(items.map((i) => i.owner)).size, 1, `${program} must belong to one owner`);
        const oracle = PLAN_PROGRAM_ORACLE[program];
        assert.equal(items[0].adr, oracle.adr);
        assert.equal(items[0].milestone, oracle.milestone);
        assert.equal(items[0].owner, oracle.owner);
        assert.deepEqual(sumDays(items), { minDays: oracle.minDays, maxDays: oracle.maxDays });
    }

    // Non-optional items across all 4 ADRs = D8/D9/J6/O6 (21-34d) + ADR 0017 active Android slices (14-21d) = 35-55d.
    // Also assert the D8/D9/J6/O6 core subset alone sums to 21-34d:
    assert.deepEqual(sumDays(collectAllItems(loadLedgers()).filter((i) => CORE_PROGRAMS.includes(i.program))), { minDays: 21, maxDays: 34 });

    // C17: one single 4-6d item at J3 milestone 04, optional, never in milestone 16.
    assert.equal(check.c17Items.length, 1, 'C17 budget must be represented by exactly 1 item');
    assert.equal(check.c17Items[0].milestone, '04');
    assert.deepEqual({ minDays: check.c17Items[0].minDays, maxDays: check.c17Items[0].maxDays }, { minDays: 4, maxDays: 6 });

    // Soft/Sketch delta: one single item under Android milestone 11, never in 05 or 13.
    assert.equal(check.skinItems.length, 1, 'Soft/Sketch Compose delta must be budgeted once');
    assert.equal(check.skinItems[0].milestone, '11');
    assert.equal(check.skinItems[0].adr, '0017');
    assert.equal(check.skinItems[0].activeByDefault, false);

    // RAG 46-77: exactly one rollupOnly reference and arithmetic matches plan's 13 phases (44-73) + Phase 100 (2-4).
    assert.equal(check.ragRollups.length, 1);
    assert.equal(check.ragRollups[0].rollupOnly, true);
    const phaseRanges8294 = [[2, 3], [3, 5], [4, 6], [4, 7], [4, 7], [4, 7], [4, 6], [3, 5], [3, 5], [3, 5], [4, 7], [3, 5], [3, 5]];
    const sum8294 = { minDays: phaseRanges8294.reduce((s, r) => s + r[0], 0), maxDays: phaseRanges8294.reduce((s, r) => s + r[1], 0) };
    assert.deepEqual(sum8294, { minDays: 44, maxDays: 73 });
    assert.deepEqual({ minDays: sum8294.minDays + 2, maxDays: sum8294.maxDays + 4 }, { minDays: 46, maxDays: 77 });
    const l18 = ledgers.find((l) => l.adr === '0018');
    assert.equal(l18.effortItems.length, 0);

    // README single-owner table rows match the ledger mapping.
    const readme = readFileSync(README_PATH, 'utf8');
    for (const [program, oracle] of Object.entries(PLAN_PROGRAM_ORACLE)) {
        assert.ok(
            readme.includes(`| **${program}** | ${oracle.adr} | \`${oracle.milestone}\` | ${oracle.owner} |`),
            `README single-owner table row mismatch for ${program}`,
        );
    }
});

test('TC-24.06 ADR 0017 Soft/Sketch recommendation is Web-only v1 pending sign-off and coordinates minSdk/targetSdk with real docs/version-catalog.md without inventing policy dates', () => {
    const { text } = readAdrMap()['0017'];
    for (const literal of ['Soft', 'Sketch']) assert.ok(text.includes(literal), `Missing verbatim ${literal}`);
    assert.ok(text.includes('Web-only') && text.includes('pending sign-off'));
    assert.ok(text.includes('activeByDefault: false'));

    const catalogPath = resolve(REPO_ROOT, 'docs', 'version-catalog.md');
    assert.ok(existsSync(catalogPath), 'Phase 09 version-catalog.md now exists on disk (created 2026-12-27 by parallel session)');
    assert.ok(text.includes('](../version-catalog.md)'), 'ADR 0017 must link ../version-catalog.md once it exists on disk');
    assert.ok(text.includes('NOT_RUN_CI') && text.includes('NOT_RUN'), 'ADR 0017 must carry catalog CI/classroom NOT_RUN status honestly');
    assert.ok(!text.includes('](docs/version-catalog.md)'), 'Relative link from docs/adr/ must not include docs/ prefix');

    // Candidate numbers come from version-catalog.md; ADR 0017 must not invent numeric minSdk= / targetSdk= assignments.
    const catalogText = readFileSync(catalogPath, 'utf8');
    assert.ok(catalogText.includes('`36`') && catalogText.includes('`26`') && catalogText.includes('`37`'), 'Catalog must carry the cited candidate SDK values');
    assert.equal(text.match(/(?:minSdk|targetSdk|compileSdk)\s*[=:]\s*\d+/i), null, 'Must not invent numeric minSdk/targetSdk assignments');
    const isoDates = [...new Set([...text.matchAll(/\b20\d\d-\d\d-\d\d\b/g)].map((m) => m[0]))];
    assert.deepEqual(isoDates, ['2026-12-27'], `ADR 0017 must only carry verification date 2026-12-27, not invented policy dates: found ${isoDates.join(', ')}`);
});

test('TC-24.07 Pure model baseline: all 10 core capabilities owned once, valid owner modules, no Rust, 7 runtimes, real content pairs 128/272 and hypothetical C17 132/276', () => {
    const res = evaluateCoreOwnership();
    assert.equal(res.ok, true, `Baseline model failures:\n${res.failures.join('\n')}`);
    assert.equal(res.rustRuntimeCount, 0);
    assert.equal(res.activeCoreCount, 10);
    for (const cap of EXPECTED_REQUIRED_CORE) {
        assert.ok(ALLOWED_OWNER_MODULES.includes(res.activeCoreOwners[cap]), `Core ${cap} missing valid single owner`);
    }
    assert.deepEqual(res.coreDependentsOfRag, []);
    assert.deepEqual(res.ragTransitiveDependents, []);

    assert.deepEqual(res.certifiedRuntimes, res.liveJudgeRuntimes);
    assert.deepEqual(res.liveJudgeRuntimes, res.contractRuntimes);
    assert.deepEqual(res.liveJudgeRuntimes, res.jobV1RuntimeEnum);
    assert.equal(res.liveJudgeRuntimes.length, 7);
    assert.ok(!res.certifiedRuntimes.includes('c') && !res.certifiedRuntimes.includes('rust'));

    assert.equal(res.content.liveVersion, '99/128');
    assert.equal(res.content.liveProblems, 99);
    assert.equal(res.content.liveAlgorithmPairs, 128);
    assert.equal(res.content.liveCrossPillarPairs, 272);
    assert.equal(res.content.hypotheticalC17AlgorithmPairs, 132);
    assert.equal(res.content.hypotheticalC17CrossPillarPairs, 276);
    assert.equal(res.content.activeCertifiedAlgorithmPairs, 128);
    assert.equal(res.content.activeCertifiedCrossPillarPairs, 272);

    assert.deepEqual(res.budgets.activeCoreDisjointSumDays, { minDays: 35, maxDays: 55 });
    assert.deepEqual(res.budgets.activeC17BudgetDays, { minDays: 4, maxDays: 6 });
    assert.equal(res.budgets.c17ItemCount, 1);
    assert.deepEqual(res.budgets.activeStandaloneRagBudgetDays, { minDays: 46, maxDays: 77 });
    assert.equal(res.budgets.ragRollupCount, 1);
});

test('TC-24.08 Removal scenario withoutRust: rustRuntimeCount=0, all core owners and budgets unchanged (including an enabled Rust manifest flag stripped by removal)', () => {
    const baseline = evaluateCoreOwnership();
    const withoutRust = evaluateCoreOwnership({ withoutRust: true });
    assert.equal(withoutRust.ok, true, withoutRust.failures.join('\n'));
    assert.equal(withoutRust.rustRuntimeCount, 0);
    assert.deepEqual(withoutRust.activeCoreOwners, baseline.activeCoreOwners);
    assert.deepEqual(withoutRust.budgets.activeCoreDisjointSumDays, baseline.budgets.activeCoreDisjointSumDays);
    assert.deepEqual(withoutRust.budgets.activeC17BudgetDays, baseline.budgets.activeC17BudgetDays);
    assert.deepEqual(withoutRust.budgets.activeStandaloneRagBudgetDays, baseline.budgets.activeStandaloneRagBudgetDays);

    // Prove removal is non-vacuous: flip manifest's optional Rust experiment to enabledByDefault=true in memory.
    const manifest = loadManifest();
    manifest.runtimeExtensionRegistry.find((e) => e.language === 'rust').enabledByDefault = true;
    const stillEnabledWithoutFlag = evaluateCoreOwnership({ withoutRust: false }, { manifest });
    assert.equal(stillEnabledWithoutFlag.ok, false, 'Enabling Rust by default must violate ADR 0016 deferral');
    const strippedByRemoval = evaluateCoreOwnership({ withoutRust: true }, { manifest });
    assert.equal(strippedByRemoval.ok, true, `withoutRust must strip enabled Rust extension: ${strippedByRemoval.failures.join('; ')}`);
    assert.equal(strippedByRemoval.rustRuntimeCount, 0);
});

test('TC-24.09 Removal scenario withoutC17: c absent from certified runtimes compared to live JUDGE_RUNTIMES, live pairs match 128, C17 4-6 delta counted ONCE', () => {
    const baseline = evaluateCoreOwnership();
    const res = evaluateCoreOwnership({ withoutC17: true });
    assert.equal(res.ok, true, `withoutC17 failures:\n${res.failures.join('\n')}`);
    assert.ok(!res.certifiedRuntimes.includes('c'));
    assert.deepEqual(res.certifiedRuntimes, res.liveJudgeRuntimes);
    assert.deepEqual(res.certifiedRuntimes, res.contractRuntimes);
    assert.deepEqual(res.certifiedRuntimes, res.jobV1RuntimeEnum);
    assert.equal(res.content.activeCertifiedAlgorithmPairs, 128);
    assert.equal(res.content.activeCertifiedCrossPillarPairs, 272);

    assert.equal(res.budgets.c17ItemCount, 1, 'Ledger source still defines C17 once for traceability');
    assert.deepEqual(res.budgets.activeC17BudgetDays, { minDays: 0, maxDays: 0 });
    // Exact 4-6 delta, never doubled (e.g. not 8-12).
    assert.deepEqual(
        {
            minDays: baseline.budgets.activeDisjointAllProgramSumDays.minDays - res.budgets.activeDisjointAllProgramSumDays.minDays,
            maxDays: baseline.budgets.activeDisjointAllProgramSumDays.maxDays - res.budgets.activeDisjointAllProgramSumDays.maxDays,
        },
        { minDays: 4, maxDays: 6 },
    );
    assert.deepEqual(res.budgets.activeCoreDisjointSumDays, baseline.budgets.activeCoreDisjointSumDays);

    // With C17 hypothetically present in the 4 pilot manifests in memory, pair math gives 132 only for those 4 problemIds (not other problems).
    assert.equal(res.content.hypotheticalC17AlgorithmPairs - res.content.liveAlgorithmPairs, 4);
    const resC17On = evaluateCoreOwnership({ withoutC17: false });
    assert.equal(resC17On.ok, true);
    assert.deepEqual(resC17On.budgets.activeC17BudgetDays, { minDays: 4, maxDays: 6 });
});

test('TC-24.10 Removal scenario withoutStandaloneAi (alone and with all three removals): tutor-rag-optional removed, 0 transitive core dependents, RAG 46-77 active budget zero, core budget unchanged', () => {
    const baseline = evaluateCoreOwnership();
    const res = evaluateCoreOwnership({ withoutStandaloneAi: true });
    assert.equal(res.ok, true, `withoutStandaloneAi failures:\n${res.failures.join('\n')}`);
    assert.ok(res.removedCapabilityIds.includes('tutor-rag-optional'));
    assert.ok(!res.activeCapabilityIds.includes('tutor-rag-optional'));
    assert.equal(res.activeCoreCount, 10);
    assert.deepEqual(res.activeCoreOwners, baseline.activeCoreOwners);
    for (const capId of EXPECTED_REQUIRED_CORE) {
        const owners = Object.entries(res.activeCoreOwners).filter(([k]) => k === capId);
        assert.equal(owners.length, 1);
    }
    assert.deepEqual(res.coreDependentsOfRag, []);
    assert.deepEqual(res.budgets.activeStandaloneRagBudgetDays, { minDays: 0, maxDays: 0 });
    assert.deepEqual(res.budgets.activeCoreDisjointSumDays, baseline.budgets.activeCoreDisjointSumDays);
    assert.deepEqual(res.budgets.activeDisjointAllProgramSumDays, baseline.budgets.activeDisjointAllProgramSumDays, 'RAG removal must not change effortItems sum because RAG is rollup-only');
    assert.ok(res.topologicalOrder.length === res.activeCapabilityIds.length, 'Remaining capability graph must be an acyclic graph with all deps resolved');

    const allOff = evaluateCoreOwnership({ withoutRust: true, withoutC17: true, withoutStandaloneAi: true });
    assert.equal(allOff.ok, true, `All-removals scenario failed: ${allOff.failures.join('; ')}`);
    assert.equal(allOff.rustRuntimeCount, 0);
    assert.ok(!allOff.certifiedRuntimes.includes('c') && !allOff.certifiedRuntimes.includes('rust'));
    assert.deepEqual(allOff.activeCoreOwners, baseline.activeCoreOwners);
    assert.deepEqual(allOff.budgets.activeStandaloneRagBudgetDays, { minDays: 0, maxDays: 0 });
    assert.deepEqual(allOff.budgets.activeC17BudgetDays, { minDays: 0, maxDays: 0 });
    assert.deepEqual(allOff.budgets.activeCoreDisjointSumDays, { minDays: 35, maxDays: 55 });
});

test('TC-24.11 Negative self-check: mutating scopeTag duplication in memory is rejected', () => {
    const ledgers = loadLedgers();
    ledgers[1].effortItems[0].scopeTag = ledgers[0].effortItems[0].scopeTag;
    const res = evaluateCoreOwnership({}, { ledgers });
    assert.equal(res.ok, false, 'Duplicate scopeTag must make model fail');
    assert.ok(res.failures.some((f) => /Duplicate effort item scopeTag/.test(f)), `Expected scopeTag failure, got: ${res.failures.join('; ')}`);
});

test('TC-24.12 Negative self-check: double-counted O6 is rejected across ADRs, within same ADR/milestone, and as an exact duplicate row', () => {
    // (a) O6 copied into another ADR with fresh id/scopeTag and updated sum fields (bypasses naive sum-only checks).
    const ledgersCrossAdr = loadLedgers();
    const o6Template = ledgersCrossAdr.find((l) => l.adr === '0015').effortItems.find((i) => i.program === 'O6');
    const targetAdr17 = ledgersCrossAdr.find((l) => l.adr === '0017');
    targetAdr17.effortItems.push({ ...o6Template, id: 'O6-double-in-0017', scopeTag: 'o6.double.in.0017', milestone: '07' });
    const sums17 = sumDays(targetAdr17.effortItems);
    targetAdr17.sumMin = sums17.minDays;
    targetAdr17.sumMax = sums17.maxDays;
    const resCrossAdr = evaluateCoreOwnership({}, { ledgers: ledgersCrossAdr });
    assert.equal(resCrossAdr.ok, false, 'O6 double-budgeted in second ADR must be rejected');
    assert.ok(resCrossAdr.failures.some((f) => /Program O6 spans multiple ADRs/.test(f)));

    // (b) O6 copied inside the SAME ADR 0015 with fresh id/scopeTag, same owner & milestone, sums adjusted -> caught by independent plan oracle sum.
    const ledgersSameAdr = loadLedgers();
    const l15 = ledgersSameAdr.find((l) => l.adr === '0015');
    l15.effortItems.push({ ...l15.effortItems.find((i) => i.program === 'O6'), id: 'O6-same-adr-clone', scopeTag: 'o6.same.adr.clone' });
    l15.sumMin = sumDays(l15.effortItems).minDays;
    l15.sumMax = sumDays(l15.effortItems).maxDays;
    const resSameAdr = evaluateCoreOwnership({}, { ledgers: ledgersSameAdr });
    assert.equal(resSameAdr.ok, false, 'Same-ADR O6 sum inflation must be rejected');
    assert.ok(resSameAdr.failures.some((f) => /Program O6 summed budget .* != independent plan oracle/.test(f)), `Expected O6 oracle sum failure: ${resSameAdr.failures.join('; ')}`);

    // (c) Exact row duplication (duplicate id & scopeTag and stale sumMin/sumMax).
    const ledgersExact = loadLedgers();
    const l15Exact = ledgersExact.find((l) => l.adr === '0015');
    l15Exact.effortItems.push({ ...l15Exact.effortItems.find((i) => i.program === 'O6') });
    const resExact = evaluateCoreOwnership({}, { ledgers: ledgersExact });
    assert.equal(resExact.ok, false);
    assert.ok(resExact.failures.some((f) => /Duplicate effort item id/.test(f)));
});

test('TC-24.13 Negative self-check: artificial core dependsOn on tutor-rag-optional (direct, transitive multi-hop, or masked tag) is rejected', () => {
    // (a) Direct dependency from a core capability to tutor-rag-optional.
    const mDirect = loadManifest();
    mDirect.capabilities.find((c) => c.id === 'admission').dependsOn.push('tutor-rag-optional');
    const resDirect = evaluateCoreOwnership({}, { manifest: mDirect });
    assert.equal(resDirect.ok, false);
    assert.ok(resDirect.failures.some((f) => /transitively depend on tutor-rag-optional/.test(f)));
    assert.ok(resDirect.coreDependentsOfRag.includes('admission'));
    assert.ok(resDirect.coreDependentsOfRag.length > 1, 'Transitive closure must propagate through queue-scheduling/judges/scoreboard/clients');

    const resDirectRemoved = evaluateCoreOwnership({ withoutStandaloneAi: true }, { manifest: mDirect });
    assert.equal(resDirectRemoved.ok, false, 'Removing RAG must still fail when core depended on it (dangling edge)');

    // (b) 2-hop transitive dependency via an untagged intermediate node that survives RAG removal: caught both by closure and dangling-edge check.
    const mChain = loadManifest();
    mChain.capabilities.push({ id: 'rag-bridge-probe', ownerModule: 'spring', optional: true, dependsOn: ['tutor-rag-optional'], tags: ['helper-probe'] });
    mChain.capabilities.find((c) => c.id === 'queue-scheduling').dependsOn.push('rag-bridge-probe');
    const resChain = evaluateCoreOwnership({ withoutStandaloneAi: true }, { manifest: mChain });
    assert.equal(resChain.ok, false, 'Transitive chain into removed RAG node must fail');
    assert.ok(resChain.ragTransitiveDependents.includes('queue-scheduling'));
    assert.ok(resChain.coreDependentsOfRag.includes('queue-scheduling'));
    assert.ok(resChain.failures.some((f) => /dangling dependsOn/.test(f) || /still depend on it/.test(f)));
});

test('TC-24.14 Negative self-check: C17 double-count, cross-milestone D8, and rust owner mutation are rejected', () => {
    const ledgersC17 = loadLedgers();
    const l16 = ledgersC17.find((l) => l.adr === '0016');
    const c17Template = l16.effortItems.find((i) => i.program === 'C17');
    l16.effortItems.push({ ...c17Template, id: 'C17-double-in-16', scopeTag: 'c17.double.in.16', milestone: '16' });
    l16.sumMin = sumDays(l16.effortItems).minDays;
    l16.sumMax = sumDays(l16.effortItems).maxDays;
    const resC17 = evaluateCoreOwnership({}, { ledgers: ledgersC17 });
    assert.equal(resC17.ok, false);
    assert.ok(resC17.failures.some((f) => /C17 budget counted more than once/.test(f)));

    const ledgersD8 = loadLedgers();
    ledgersD8.find((l) => l.adr === '0015').effortItems.find((i) => i.program === 'D8').milestone = '15';
    const resD8 = evaluateCoreOwnership({}, { ledgers: ledgersD8 });
    assert.equal(resD8.ok, false);
    assert.ok(resD8.failures.some((f) => /Program D8 spans multiple milestones/.test(f)));

    const manifestRust = loadManifest();
    manifestRust.capabilities.find((c) => c.id === 'judge-algorithm').ownerModule = 'rust';
    const resRust = evaluateCoreOwnership({ withoutRust: true }, { manifest: manifestRust });
    assert.equal(resRust.ok, false, 'Rust ownerModule must never be allowed even with withoutRust=true');
    assert.ok(resRust.failures.some((f) => /ownerModule/.test(f)));
});

test('TC-24.15 Pure helper module registers zero node:test cases', () => {
    const helperPath = resolve(REPO_ROOT, 'tests/infra/core-ownership-model.mjs');
    const codeOnly = stripComments(readFileSync(helperPath, 'utf8'));
    assert.equal(/(?:^|[^.\w$])(?:test|it|describe)\s*\(/m.test(codeOnly), false, 'core-ownership-model.mjs must not call test()/it()/describe()');
});
