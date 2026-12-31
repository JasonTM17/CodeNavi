import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    DETERMINISM_TOLERANCE,
    EVIDENCE_LABEL,
    SLA_GROUPS,
    assertUnitBoundaries,
    runSystemCurriculumAudit,
    simulateWithUnitGuard,
} from '../../infra/release/system-curriculum-audit.mjs';
import {
    SysDesignValidationError,
    simulateArchitecture,
    validateSystemDesignSpec,
    validateTopologySource,
} from '../../packages/judge-sysdesign/src/index.ts';
import { runStartupAttestation } from '../../apps/api/src/executors/sysdesign/startup-attestation.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);
const domain = require('../../apps/api/src/domain/validation.cjs');

let cachedAudit = null;
const getAudit = () => {
    if (!cachedAudit) cachedAudit = runSystemCurriculumAudit({ rootDir: root });
    return cachedAudit;
};

const readProblem = (slug) => JSON.parse(readFileSync(join(root, 'content/problems/system-design', slug, 'problem.json'), 'utf8').replace(/\r\n/g, '\n'));

test('TC-75 module is import-safe and campaign.json maps 4 System Design worlds / 20 levels exactly', async () => {
    const audit = await getAudit();
    assert.equal(EVIDENCE_LABEL, 'measured-local-engine');
    assert.equal(audit.summary.ok, true, JSON.stringify(audit.summary));
    assert.equal(audit.summary.evidenceLabel, 'measured-local-engine');
    assert.equal(audit.campaign.mappingChecks.ok, true);
    assert.deepEqual(
        audit.campaign.worlds.map((w) => ({ id: w.id, maxStars: w.maxStars, levelIds: w.levelIds, bosses: w.bossLevelIds })),
        [
            { id: 'world-1-surge', maxStars: 15, levelIds: ['41', '42', '43', '92', '93'], bosses: ['93'] },
            { id: 'world-2-bottleneck', maxStars: 15, levelIds: ['44', '45', '46', '94', '95'], bosses: ['95'] },
            { id: 'world-3-chaos', maxStars: 15, levelIds: ['47', '48', '49', '96', '97'], bosses: ['97'] },
            { id: 'world-4-ai', maxStars: 15, levelIds: ['50', '51', '52', '98', '99'], bosses: ['99'] },
        ],
    );
    assert.equal(audit.problems.length, 20);
    assert.equal(new Set(audit.problems.map((p) => p.slug)).size, 20);
    assert.equal(new Set(audit.problems.map((p) => p.levelId)).size, 20);
    for (const p of audit.problems) {
        assert.equal(p.campaignConsistency.ok, true, `${p.slug} campaign/catalog/spec consistency`);
        assert.match(p.contentDigestLf, /^sha256:[0-9a-f]{64}$/);
        assert.equal(p.contractVersion, 1);
        assert.equal(p.revision, 1);
        // Raw problem.json thuc te khong co truong id/revision rieng; ID nam o catalog/campaign.
        assert.equal(p.campaignConsistency.rawHasIdField, false);
        assert.equal(p.campaignConsistency.rawHasRevisionField, false);
    }
});

test('TC-75 golden parity 20/20 on reference, starter and all 68 mutants; determinism tolerance = 0 across 2 runs', async () => {
    const audit = await getAudit();
    assert.equal(DETERMINISM_TOLERANCE, 0);
    assert.equal(audit.summary.goldenParityPassedCount, 20);
    assert.equal(audit.summary.determinismPassedCount, 20);
    assert.equal(audit.summary.goldenTopologyCasesTotal, 108);
    assert.equal(audit.summary.goldenSimulateRunsTotal, 216);

    const golden = JSON.parse(readFileSync(join(root, 'tests/sysdesign/golden-vectors.json'), 'utf8'));
    assert.equal(golden.vectors.length, 20);
    for (const p of audit.problems) {
        const raw = readProblem(p.slug);
        assert.equal(p.golden.parityOk, true, `${p.slug} golden parity`);
        assert.equal(p.golden.determinismOk, true, `${p.slug} determinism`);
        assert.equal(p.golden.topologyCasesChecked, 2 + raw.mutantSolutions.sysdesign_sim.length);
        assert.equal(p.golden.referenceVerdict, 'AC');
        assert.equal(p.golden.starterVerdict, 'WA');
        assert.equal(p.golden.allMutantsWa, true);
        assert.deepEqual(p.golden.mismatches, []);
        for (const c of p.golden.cases) {
            assert.equal(c.matchesGolden, true, `${p.slug}.${c.label}`);
            assert.equal(c.byteIdenticalAcross2Runs, true, `${p.slug}.${c.label} byte-identical`);
            assert.equal(c.freeze.purpose, 'submit');
        }
    }
});

test('TC-75 has 20 reference/near-miss pairs where near-miss violates exactly one SLA condition group', async () => {
    const audit = await getAudit();
    assert.equal(audit.summary.nearMissOneConditionPassedCount, 20);
    assert.equal(audit.summary.nearMissDerivedSelectedCount + audit.summary.nearMissManifestMutantSelectedCount, 20);

    for (const p of audit.problems) {
        const raw = readProblem(p.slug);
        const spec = validateSystemDesignSpec(raw.systemDesign);
        assert.equal(p.reference.verdict, 'AC', `${p.slug} reference AC`);
        const nm = p.nearMiss;
        assert.ok(nm, `${p.slug} near-miss exists`);
        assert.ok(nm.source === 'derived-minimal' || nm.source.startsWith('manifest-mutant'), `${p.slug} source ${nm.source}`);
        assert.equal(nm.verdict, 'WA', `${p.slug} near-miss WA`);
        assert.equal(nm.stars, 0, `${p.slug} near-miss 0 stars`);
        assert.equal(nm.probeInvariantOk, true, `${p.slug} probe physics invariance`);
        assert.ok(SLA_GROUPS.includes(nm.violatedGroups[0]), `${p.slug} valid SLA group`);
        assert.equal(nm.violatedGroups.length, 1, `${p.slug} exactly one violated SLA group`);
        assert.equal(nm.cleanSingleGroupReason, true, `${p.slug} reasonCode/crashes consistent with single group`);
        assert.equal(nm.changedFieldCount, nm.changes.length, `${p.slug} change list matches count`);
        if (nm.source === 'derived-minimal') assert.equal(nm.changedFieldCount, 1, `${p.slug} derived changes 1 field`);
        else assert.ok(nm.changedFieldCount <= 2 && nm.changedFieldCount >= 1, `${p.slug} manifest mutant minimal fields`);

        // Fresh engine validation + real simulation from evidence topology.
        const norm = validateTopologySource(nm.topology, spec.allowedComponents);
        const fresh = simulateArchitecture(spec, norm, { purpose: 'submit' });
        assert.equal(fresh.verdict, 'WA');
        assert.equal(fresh.reasonCode, nm.reasonCode);
        assert.equal(fresh.monthlyCostUsd, nm.monthlyCostUsd);
        assert.equal(fresh.stars, 0);
        assert.ok(p.nearMissDiagnostics.mutantTrials.length === raw.mutantSolutions.sysdesign_sim.length);
        assert.ok(p.nearMissDiagnostics.derivedCandidatesEvaluated > 0);
    }
});

test('TC-75 accepts alternative AC configurations distinct from reference on all 20 levels', async () => {
    const audit = await getAudit();
    assert.equal(audit.summary.alternativeAcLevelsCount, 20);
    for (const p of audit.problems) {
        const raw = readProblem(p.slug);
        const alt = p.alternatives.primary;
        assert.ok(alt && alt.verdict === 'AC', `${p.slug} alternative AC`);
        assert.ok(alt.diff.length >= 1, `${p.slug} alternative structurally differs`);
        assert.ok(p.alternatives.acceptedCount >= 1);
        assert.equal(p.alternatives.trials.length, p.alternatives.referenceDiffCountCheck);

        const norm = validateTopologySource(alt.topology, raw.systemDesign.allowedComponents);
        const fresh = simulateArchitecture(raw.systemDesign, norm, { purpose: 'submit' });
        assert.equal(fresh.verdict, 'AC', `${p.slug} fresh simulateArchitecture AC`);
        assert.equal(fresh.monthlyCostUsd, alt.monthlyCostUsd);
        assert.equal(fresh.stars, alt.stars);
    }
});

test('TC-75 star thresholds at gold/silver/hard boundaries obey engine rule on discrete and exact probes', async () => {
    const audit = await getAudit();
    assert.equal(audit.summary.starBoundaryExactPassedCount, 20);
    assert.equal(audit.summary.starRuleMismatchesTotal, 0);
    for (const p of audit.problems) {
        const { discrete, exactBoundary } = p.starBoundaries;
        assert.equal(exactBoundary.ok, true, `${p.slug} exact boundary ok`);
        assert.equal(exactBoundary.goldExact.verdict, 'AC');
        assert.equal(exactBoundary.goldExact.stars, 3);
        assert.equal(exactBoundary.goldExact.monthlyCostUsd, exactBoundary.goldExact.threshold);
        assert.equal(exactBoundary.goldJustBelowCost.verdict, 'AC');
        assert.equal(exactBoundary.goldJustBelowCost.stars, 2);
        assert.equal(exactBoundary.silverExact.verdict, 'AC');
        assert.equal(exactBoundary.silverExact.stars, 2);
        assert.equal(exactBoundary.silverJustBelowCost.verdict, 'AC');
        assert.equal(exactBoundary.silverJustBelowCost.stars, 1);
        assert.equal(exactBoundary.hardExact.verdict, 'AC');
        assert.equal(exactBoundary.hardJustBelowCost.verdict, 'WA');
        assert.equal(exactBoundary.hardJustBelowCost.stars, 0);
        assert.equal(starRuleOk(discrete), true);
    }
});

function starRuleOk(discrete) {
    return discrete.starRuleMismatches === 0;
}

test('TC-75 wrong unit values are rejected before stars by engine bounds and/or audit assertUnitBoundaries', async () => {
    const audit = await getAudit();
    assert.equal(audit.unitBoundaries.ok, true);
    assert.ok(Object.values(audit.unitBoundaries.checks).every(Boolean));

    // Independent live re-verification of engine vs audit layers (not just cached booleans).
    const raw = readProblem('01-viral-blog-launch');
    const spec = raw.systemDesign;
    const badTopo = structuredClone(validateTopologySource(raw.referenceSolutions.sysdesign_sim, spec.allowedComponents));
    const cacheNode = badTopo.nodes.find((n) => n.type === 'redis_cache');
    cacheNode.config = { ...(cacheNode.config || {}), cacheHitRatio: 75 };
    assert.throws(
        () => validateTopologySource(badTopo, spec.allowedComponents),
        (err) => err instanceof SysDesignValidationError && err.code === 'INVALID_CONFIG',
    );
    const ceRes = simulateArchitecture(spec, badTopo, { purpose: 'submit' });
    assert.equal(ceRes.verdict, 'CE');
    assert.equal(ceRes.stars, 0);
    assert.equal(ceRes.sloMet, false);

    const minAvailSpec = structuredClone(spec);
    minAvailSpec.sla.minAvailability = 99; // 99% viet nham than 99 thay vi 0.99 (fraction 0-1)
    assert.doesNotThrow(() => validateSystemDesignSpec(minAvailSpec));
    assert.throws(() => assertUnitBoundaries(minAvailSpec), SysDesignValidationError);
    let calls = 0;
    const cleanRefTopo = structuredClone(validateTopologySource(raw.referenceSolutions.sysdesign_sim, spec.allowedComponents));
    assert.throws(() => simulateWithUnitGuard(minAvailSpec, cleanRefTopo, { purpose: 'submit' }, (...args) => {
        calls++;
        return simulateArchitecture(...args);
    }), SysDesignValidationError);
    assert.equal(calls, 0, 'audit guard must block before simulateArchitecture runs');

    const goodSpec = assertUnitBoundaries(structuredClone(spec));
    const refTopo = structuredClone(validateTopologySource(raw.referenceSolutions.sysdesign_sim, spec.allowedComponents));
    let goodCalls = 0;
    const goodRes = simulateWithUnitGuard(goodSpec, refTopo, { purpose: 'submit' }, (...args) => {
        goodCalls++;
        return simulateArchitecture(...args);
    });
    assert.equal(goodCalls, 1);
    assert.equal(goodRes.verdict, 'AC');
});

test('TC-75 sealed oracle attestation passes 11/11 with a sha256 runtimeDigest', async () => {
    const att = runStartupAttestation();
    assert.equal(att.passed, true);
    const keys = Object.keys(att.checks);
    assert.equal(keys.length, 11);
    assert.equal(keys.filter((k) => att.checks[k] === true).length, 11);
    assert.match(att.runtimeDigest, /^sha256:[0-9a-f]{64}$/);
    const audit = await getAudit();
    assert.equal(audit.startupAttestation.ok, true);
    assert.equal(audit.startupAttestation.runtimeDigest, att.runtimeDigest);
    assert.equal(audit.summary.startupAttestationOk, true);
});

test('TC-75 zero hiddenWaves leaks in publicProblem, run/submit previews and executor outputs on 20/20 levels', async () => {
    const audit = await getAudit();
    assert.equal(audit.summary.privacyNoLeakPassedCount, 20);
    assert.equal(audit.summary.hiddenWaveIdsLeakedInPublicProblemOrPreview, 0);

    for (const p of audit.problems) {
        assert.equal(p.privacy.ok, true, `${p.slug} privacy checks`);
        for (const [name, ok] of Object.entries(p.privacy.checks)) {
            assert.equal(ok, true, `${p.slug}.${name}`);
        }
        // Direct domain re-check independent of audit flags.
        const raw = readProblem(p.slug);
        const manifest = domain.validateManifest(raw);
        const pub = domain.publicProblem({ _id: `rev-${p.slug}`, manifest }, { docId: p.problemId });
        assert.equal(Object.hasOwn(pub.systemDesign, 'hiddenWaves'), false);
        const pubJson = JSON.stringify(pub);
        for (const hw of raw.systemDesign.hiddenWaves) {
            assert.equal(pubJson.includes(hw.id), false, `${p.slug} leaked ${hw.id} in pub`);
        }
        for (const purpose of ['run', 'submit', 'validate']) {
            const res = simulateArchitecture(raw.systemDesign, raw.referenceSolutions.sysdesign_sim, { purpose });
            const previewJson = JSON.stringify(res.systemDesignPreview);
            assert.equal(previewJson.includes('hiddenWaves'), false, `${p.slug} ${purpose} hiddenWaves key`);
            assert.ok(res.systemDesignPreview.waves.every((w) => w.visibility === 'public'));
            for (const hw of raw.systemDesign.hiddenWaves) {
                assert.equal(previewJson.includes(hw.id), false, `${p.slug} ${purpose} leaked ${hw.id}`);
            }
        }
        assert.throws(() => simulateArchitecture(raw.systemDesign, raw.referenceSolutions.sysdesign_sim, { purpose: 'preview' }));
    }
});
