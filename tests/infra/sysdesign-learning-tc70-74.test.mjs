import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

import {
    extractLoadGoals,
    computeOriginLoad,
    computeWaveOriginPrediction,
    summarizeCdnEffect,
    measureOriginLoadFromPreview,
    LOAD_ASSUMPTIONS_NO_RETRY_NO_EXTRA_CACHE,
} from '../spec-models/domain/sysdesign/learning-load.mjs';
import {
    createGraphDocument,
    addNode,
    connectSelected,
    selectEndpoint,
    deleteNode,
    undo,
    redo,
    setZoom,
    panBy,
    rotateTablet,
    setSelection,
    canonicalTopologyJson,
    serializeGraphDocument,
    parseGraphDocument,
    buildSubmitPayload,
    buildSubmitPayloadJson,
    normalizeGraphInput,
    checkFlowRoute,
    formatGraphIssuesForUi,
    locateIssueTarget,
    importLegacyTopology,
} from '../../apps/web/src/domain/sysdesign/graph-document.mjs';
import {
    checkQueueConservationStep,
    reconcileTimelineConservation,
    summarizeLatencyDistribution,
    combineWavePercentiles,
    percentChange,
    compareSimulationAB,
    buildTickTable,
    safeBuildTickView,
    verifySingleVariableFix,
    diffTopologyFieldPaths,
} from '../../apps/web/src/domain/sysdesign/simulation-ledger.mjs';
import {
    replicaOutageMath,
    analyzeIncidentTimeline,
    explainReplicaTradeoffs,
    classifyRecoveryImpact,
    FAILURE_LAB_SCOPE,
} from '../spec-models/domain/sysdesign/failure-lab.mjs';
import {
    RAG_SIMULATOR_SCOPE_NOTICE,
    computeRagTokenLoad,
    computeEngineAlignedRagTokenLoad,
    compareWebRagWithEngine,
    classifyRagBottleneck,
} from '../spec-models/domain/sysdesign/rag-lab.mjs';
import { estimateRagReadiness, recommendRagActions, RAG_SEMANTIC_CACHE_HIT_RATIO, RAG_TIERED_TOKEN_FACTOR } from '../../apps/web/src/domain/sysdesign/rag.mjs';
import {
    simulateArchitecture,
    validateTopologySource,
    validateSystemDesignSpec,
    MAX_TOPOLOGY_NODES,
    MAX_TOPOLOGY_EDGES,
    MAX_REPLICA_LAG_MS,
    SysDesignValidationError,
} from '../../packages/judge-sysdesign/src/index.ts';

const require = createRequire(import.meta.url);
const contracts = require('../../packages/contracts/index.cjs');
const cryptoNode = require('node:crypto');

const readJson = (rel) => JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n'));
const readText = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const topologyDigestOf = (semanticTopology) => cryptoNode.createHash('sha256').update(canonicalTopologyJson(semanticTopology).replace(/\r\n/g, '\n'), 'utf8').digest('hex');
const stableStringify = (v) => {
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
    const keys = Object.keys(v).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`).join(',')}}`;
};
const sha256Lf = (text) => crypto.createHash('sha256').update(String(text).replace(/\r\n/g, '\n'), 'utf8').digest('hex');

const campaign = readJson('../../content/game/campaign.json');
const slugForLevel = (levelId) => {
    const entry = campaign.levels.find((l) => String(l.levelId) === String(levelId) && l.pillar === 'system_design')
        || campaign.levels.find((l) => String(l.levelId) === String(levelId));
    assert.ok(entry, `levelId ${levelId} must exist in campaign.json`);
    return entry.slug;
};
const problemByLevel = (levelId) => {
    const slug = slugForLevel(levelId);
    return { slug, problem: readJson(`../../content/problems/system-design/${slug}/problem.json`) };
};
const problemBySlug = (slug) => readJson(`../../content/problems/system-design/${slug}/problem.json`);
const parseTopo = (raw) => {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : structuredClone(raw);
    return parsed && parsed.topology && Array.isArray(parsed.topology.nodes) ? parsed.topology : parsed;
};
const assertPreviewNoHiddenWaveIds = (preview, spec) => {
    const text = JSON.stringify(preview);
    for (const hw of spec.hiddenWaves || []) {
        const id = String(hw.id ?? hw.waveId ?? '');
        if (id) assert.ok(!text.includes(`"${id}"`), `hidden waveId ${id} must not appear in public preview`);
    }
};

const p41 = problemByLevel('41');
const spec41 = p41.problem.systemDesign;
const ref41 = parseTopo(p41.problem.referenceSolutions.sysdesign_sim);
const st41 = parseTopo(p41.problem.starterCode.sysdesign_sim);
const evidence = readJson('../../infra/release/sysdesign-learning-evidence-v1.json');

// ───────────────────────── Module hygiene ─────────────────────────

test('New domain modules are browser-safe pure ESM (no node:*, apps/api or forbidden imports)', () => {
    const modules = [
        '../../apps/web/src/domain/sysdesign/graph-traversal.mjs',
        '../../tests/spec-models/domain/sysdesign/learning-load.mjs',
        '../../apps/web/src/domain/sysdesign/graph-document.mjs',
        '../../apps/web/src/domain/sysdesign/simulation-ledger.mjs',
        '../../tests/spec-models/domain/sysdesign/failure-lab.mjs',
        '../../tests/spec-models/domain/sysdesign/rag-lab.mjs',
    ];
    for (const rel of modules) {
        const src = readText(rel);
        const name = rel.split('/').pop().replace(/\.mjs$/, '');
        assert.doesNotMatch(src, /from\s+['"]node:/, `${name} must not import node:*`);
        assert.doesNotMatch(src, /require\s*\(/, `${name} must not use require()`);
        assert.doesNotMatch(src, /apps\/api|packages\//, `${name} must not import server/engine internals directly`);
        assert.doesNotMatch(src, /Math\.random|Date\.now|fetch\s*\(/, `${name} must be deterministic and offline`);
    }
    // Dependency direction: graph-traversal is a leaf (no imports at all).
    const gtSrc = readText('../../apps/web/src/domain/sysdesign/graph-traversal.mjs');
    assert.doesNotMatch(gtSrc, /^\s*import\s/m);
    // rag-lab imports rag.mjs one-way; rag.mjs never imports rag-lab.mjs.
    const ragSrc = readText('../../apps/web/src/domain/sysdesign/rag.mjs');
    assert.doesNotMatch(ragSrc, /rag-lab\.mjs/);
});

// ───────────────────────── TC-70 ─────────────────────────

test('TC-70 extractLoadGoals carries units, assumptions and readRatio/staticRatio non-disjoint warning', () => {
    const goals = extractLoadGoals(spec41, p41.problem);
    assert.equal(goals.readRatioAndStaticRatioDisjoint, false);
    assert.ok(goals.warnings.some((w) => w.code === 'READ_AND_STATIC_NOT_DISJOINT'));
    assert.equal(goals.tickDurationSec.value, null, 'tickDurationSec is undeclared in manifest and simulator');
    assert.equal(goals.tickDurationSec.unit, 's/tick');
    assert.ok(goals.assumptions.includes('no_retry') && goals.assumptions.some((a) => String(a).includes('cache_layer')));
    const waveGoal = goals.publicWaves[0];
    const serialized = JSON.stringify(waveGoal);
    for (const unit of ['RPS', 'tick']) {
        assert.ok(serialized.includes(unit), `unit ${unit} must be documented on wave goals`);
    }
    const slaSerialized = JSON.stringify(goals.sla);
    for (const unit of ['ms', 'USD']) {
        assert.ok(slaSerialized.includes(unit), `unit ${unit} must be documented on SLA goals`);
    }
    assert.equal(waveGoal.rps.value, 1800);
    assert.equal(waveGoal.rps.unit, 'RPS');
    assert.equal(waveGoal.durationTicks.value, 8);
    assert.equal(waveGoal.durationTicks.unit, 'tick');
    // Verify durationTicks x rps conversion does NOT confuse 8 ticks with 8 seconds without explicit assumption.
    const text = JSON.stringify(goals);
    assert.ok(text.includes('tickDurationSec'), 'request-total conversion explicitly references tickDurationSec assumption');

    // Must never compute read load as rps*readRatio + rps*staticRatio.
    assert.equal(waveGoal.readLoadRps.value, 1656);
    assert.equal(waveGoal.staticLoadRps.value, 720);
    assert.notEqual(waveGoal.readLoadRps.value, 1656 + 720);
});

test('TC-70 computeOriginLoad 720 static, 0.75 hit, 100 dynamic = 280 origin RPS (< 820 ingress), with assumptions', () => {
    const r = computeOriginLoad({ staticRps: 720, cacheHitRatio: 0.75, dynamicOriginRps: 100 });
    assert.equal(r.originStaticMissRps, 180);
    assert.equal(r.cacheOffloadedStaticRps, 540);
    assert.equal(r.originRps, 280);
    assert.equal(r.totalIngressRps, 820);
    assert.ok(r.originRps < r.totalIngressRps);
    assert.equal(r.notAllIngressThroughOriginOrApp, true);
    assert.ok(r.assumptions.includes('no_retry'));
    assert.ok(r.assumptions.includes('no_additional_cache_layer'));
    assert.deepEqual([...LOAD_ASSUMPTIONS_NO_RETRY_NO_EXTRA_CACHE].sort(), ['no_additional_cache_layer', 'no_retry']);
});

test('TC-70 levels 41 and 42 hand prediction vs real simulator measurement explained and matched in evidence', () => {
    for (const levelId of ['41', '42']) {
        const { slug, problem } = problemByLevel(levelId);
        const spec = problem.systemDesign;
        const refTopo = parseTopo(problem.referenceSolutions.sysdesign_sim);
        const run = simulateArchitecture(spec, refTopo, { purpose: 'run' });
        assertPreviewNoHiddenWaveIds(run.systemDesignPreview, spec);
        const evLevel = evidence.tc70.predictionVsSimulatorLevels41And42.find((x) => x.levelId === levelId);
        assert.ok(evLevel, `evidence entry for level ${levelId}`);
        assert.equal(evLevel.slug, slug);

        const wave = spec.publicWaves[0];
        const assumed75 = computeWaveOriginPrediction(wave, { staticCacheHitRatio: 0.75 });
        assert.equal(evLevel.assumedPredictionHit75.originRps, assumed75.originRps);
        const appLoad = run.systemDesignPreview.nodeLoad.find((n) => n.type === 'app_server');
        assert.equal(evLevel.simulatorMeasured.appServerPeakRpsNodeLoad, appLoad.peakRps);
        assert.equal(evLevel.simulatorMeasured.verdict, run.verdict);
        assert.ok(Math.abs(appLoad.peakRps - evLevel.engineFormulaAppRpsRecomputed) <= 1e-6);
        assert.ok(evLevel.differenceReasonVi.length > 30, 'explains delta between assumed formula and measured simulator');
    }
    // Level 42 difference reason is specifically object_storage offload path (or config offload difference documented).
    const l42Ev = evidence.tc70.predictionVsSimulatorLevels41And42.find((x) => x.levelId === '42');
    assert.ok(l42Ev.objectStorageReachableFromCdn || l42Ev.configuredCdnOffloadRatio !== 0.75);
});

test('TC-70 adding dns_cdn with unchanged public waves reduces app peakRps differently from edge static drop', () => {
    const baseNoCdn = {
        nodes: ref41.nodes.filter((n) => n.type !== 'dns_cdn').map((n) => structuredClone(n)),
        edges: ref41.edges.filter((e) => e.from !== 'cdn' && e.to !== 'cdn').map((e) => structuredClone(e)),
    };
    if (!baseNoCdn.edges.some((e) => e.from === 'ingress' && e.to === 'lb')) {
        baseNoCdn.edges.push({ from: 'ingress', to: 'lb', kind: 'sync' });
    }
    const withCdn = structuredClone(baseNoCdn);
    withCdn.nodes.push({ id: 'cdn_new', type: 'dns_cdn', tier: 't1_starter', config: { staticOffloadRatio: 0.75 } });
    withCdn.edges = withCdn.edges.filter((e) => !(e.from === 'ingress' && e.to === 'lb'));
    withCdn.edges.push({ from: 'ingress', to: 'cdn_new', kind: 'static' }, { from: 'cdn_new', to: 'lb', kind: 'sync' });

    validateTopologySource(baseNoCdn, spec41.allowedComponents);
    validateTopologySource(withCdn, spec41.allowedComponents);
    const wavesSnapshot = JSON.stringify(spec41.publicWaves);
    const before = simulateArchitecture(spec41, baseNoCdn, { purpose: 'run' });
    const after = simulateArchitecture(spec41, withCdn, { purpose: 'run' });
    assert.equal(JSON.stringify(spec41.publicWaves), wavesSnapshot, 'publicWaves unchanged (same seed/wave params)');
    assertPreviewNoHiddenWaveIds(before.systemDesignPreview, spec41);
    assertPreviewNoHiddenWaveIds(after.systemDesignPreview, spec41);

    const eff = summarizeCdnEffect({ beforePreview: before.systemDesignPreview, afterPreview: after.systemDesignPreview });
    assert.equal(eff.appPeakRpsBefore, 1800);
    assert.equal(eff.appPeakRpsAfter, 1260);
    assert.equal(eff.appRpsDrop, 540);
    assert.notEqual(eff.staticRpsDropAtEdge, eff.appRpsDrop, 'static edge requests (720) differ from app RPS drop (540) due to 180 RPS miss');
    assert.equal(eff.monthlyCostBeforeUsd, 233);
    assert.equal(eff.monthlyCostAfterUsd, 253);
    assert.equal(evidence.tc70.cdnSeedPreservedExperimentLevel41.appRpsDrop, eff.appRpsDrop);
    assert.equal(evidence.tc70.cdnSeedPreservedExperimentLevel41.publicWavesUnchanged, true);
});

test('TC-70 missing edge route to app reports unmeasured (chưa đo), never interpolated', () => {
    const brokenTopo = { nodes: [{ id: 'cdn_new', type: 'dns_cdn' }, { id: 'app', type: 'app_server' }], edges: [] };
    const run = simulateArchitecture(spec41, ref41, { purpose: 'run' });
    const res = measureOriginLoadFromPreview({ topology: brokenTopo, previewOrResult: run.systemDesignPreview, fromNodeId: 'cdn_new', targetNodeId: 'app' });
    assert.deepEqual(
        { status: res.status, displayLabel: res.displayLabel, interpolated: res.interpolated, value: res.value },
        { status: 'unmeasured', displayLabel: 'chưa đo', interpolated: false, value: null },
    );
});

// ───────────────────────── TC-71 ─────────────────────────

test('TC-71 chain A→B→C, delete B leaves 0 orphan edges, undo restores exact 2 edges, redo re-deletes', () => {
    let doc = createGraphDocument({ nodes: [], edges: [] });
    for (const [id, type] of [['A', 'client_ingress'], ['B', 'load_balancer'], ['C', 'app_server']]) {
        doc = addNode(doc, { id, type });
    }
    // Two endpoint selections then one connectSelected -> exactly 1 edge, like a single drag.
    doc = selectEndpoint(doc, 'A');
    doc = selectEndpoint(doc, 'B');
    const afterOneConnect = connectSelected(doc);
    assert.equal(afterOneConnect.semantic.edges.length, 1, 'connectSelected creates exactly one edge');
    assert.equal(afterOneConnect.semantic.edges[0].from, 'A');
    assert.equal(afterOneConnect.semantic.edges[0].to, 'B');
    // Repeating without changing selection is rejected as duplicate (no half-edges, no reverse duplicate).
    const repeat = connectSelected(afterOneConnect);
    assert.equal(repeat.semantic.edges.length, 1);
    assert.equal(repeat.lastResult.ok, false);

    doc = selectEndpoint(afterOneConnect, 'B');
    doc = selectEndpoint(doc, 'C');
    doc = connectSelected(doc);
    assert.equal(doc.semantic.nodes.length, 3);
    assert.equal(doc.semantic.edges.length, 2);

    const deleted = deleteNode(doc, 'B');
    const ids = new Set(deleted.semantic.nodes.map((n) => String(n.id)));
    assert.ok(!ids.has('B'));
    assert.equal(deleted.semantic.edges.filter((e) => e.from === 'B' || e.to === 'B').length, 0);
    assert.ok(deleted.semantic.edges.every((e) => ids.has(String(e.from)) && ids.has(String(e.to))), 'no orphan edges');
    assert.equal(deleted.semantic.edges.length, 0);

    const undone = undo(deleted);
    assert.ok(undone.semantic.nodes.some((n) => n.id === 'B'));
    assert.equal(undone.semantic.edges.length, 2);
    assert.deepEqual(undone.semantic.edges, doc.semantic.edges, 'exact from/to/kind restored');
    assert.ok(Object.isFrozen(undone.past[0]) || undone.past.length === 0 || Object.isFrozen(doc.past.at(-1)));

    const redone = redo(undone);
    assert.deepEqual(redone.semantic, deleted.semantic);
});

test('TC-71 zoom/pan/rotate/selection leave canonicalTopologyJson, digest and submit payload unchanged and budget spy flat', () => {
    let doc = createGraphDocument({
        nodes: [{ id: 'ing', type: 'client_ingress' }, { id: 'app', type: 'app_server' }],
        edges: [{ from: 'ing', to: 'app', kind: 'sync' }],
    });
    doc = addNode(doc, { id: 'db', type: 'primary_db' });
    const canonicalBefore = canonicalTopologyJson(doc.semantic);
    const digestBefore = topologyDigestOf(doc.semantic);
    let budgetCount = 0;
    const consumeBudgetSpy = { get count() { return budgetCount; } };
    const tracked = (next) => {
        if (canonicalTopologyJson(next.semantic) !== canonicalTopologyJson(doc.semantic)) budgetCount += 1;
        doc = next;
    };
    tracked(addNode(doc, { id: 'cache', type: 'redis_cache' }));
    assert.equal(consumeBudgetSpy.count, 1);
    const semanticSnapshotBeforeViewOps = canonicalTopologyJson(doc.semantic);
    const countBeforeView = consumeBudgetSpy.count;

    const digestBeforeViewOps = topologyDigestOf(doc.semantic);
    tracked(setZoom(doc, 2.5));
    tracked(panBy(doc, 100, -50));
    tracked(rotateTablet(doc, 90));
    tracked(setSelection(doc, ['app', 'db']));
    tracked(setZoom(doc, 1.25));
    tracked(panBy(doc, -20, 10));
    tracked(rotateTablet(doc, 90));
    tracked(setSelection(doc, []));
    tracked(panBy(doc, 5, 5));
    tracked(setZoom(doc, 1));

    assert.equal(consumeBudgetSpy.count, countBeforeView, 'budget spy unchanged over 10 view-only ops');
    assert.equal(canonicalTopologyJson(doc.semantic), semanticSnapshotBeforeViewOps);
    assert.equal(topologyDigestOf(doc.semantic), digestBeforeViewOps);
    // Also verify against fresh baseline canonical captured right after semantic creation:
    const fresh = createGraphDocument(doc.semantic);
    assert.equal(canonicalTopologyJson(fresh.semantic), semanticSnapshotBeforeViewOps);

    const payload = buildSubmitPayload(doc);
    assert.deepEqual(Object.keys(payload).sort(), ['edges', 'nodes']);
    const payloadStr = JSON.stringify(payload);
    assert.doesNotMatch(payloadStr, /camera|zoom|panX|panY|selectedIds/);
    assert.equal(canonicalTopologyJson(JSON.parse(buildSubmitPayloadJson(doc))), semanticSnapshotBeforeViewOps);
    assert.equal(doc.view.camera.zoom, 1);
    assert.ok(canonicalBefore.length > 0);
});

test('TC-71 normalization rejects duplicate node IDs, lists missing endpoints, dedupes edges, checks flow routes', () => {
    const norm = normalizeGraphInput({
        nodes: [{ id: 1, type: 'app_server' }, { id: '1', type: 'primary_db' }],
        edges: [],
    });
    assert.equal(norm.ok, false);
    assert.deepEqual(norm.duplicateNodeIds, ['1']);

    const badEdges = normalizeGraphInput({
        nodes: [{ id: 'a', type: 'client_ingress' }, { id: 'b', type: 'app_server' }],
        edges: [
            { from: 'ghost', to: 'b', kind: 'sync' },
            { from: 'a', to: 'ghost2', kind: 'sync' },
            { from: 'a', to: 'b', kind: 'sync' },
            { from: 'a', to: 'b', kind: 'sync' },
        ],
    });
    assert.equal(badEdges.ok, false);
    assert.equal(badEdges.invalidEdges.length, 2);
    assert.equal(badEdges.dedupedEdgeCount, 1);

    const syncGraph = {
        nodes: [{ id: 'ing', type: 'client_ingress' }, { id: 'lb', type: 'load_balancer' }, { id: 'app', type: 'app_server' }],
        edges: [{ from: 'ing', to: 'lb', kind: 'sync' }, { from: 'lb', to: 'app', kind: 'sync' }],
    };
    const asyncOnlyGraph = {
        nodes: [...syncGraph.nodes, { id: 'wk', type: 'worker_pool' }],
        edges: [{ from: 'ing', to: 'lb', kind: 'async' }, { from: 'lb', to: 'app', kind: 'async' }, { from: 'lb', to: 'wk', kind: 'async' }],
    };
    assert.equal(checkFlowRoute(syncGraph, { flow: 'sync' }).ok, true);
    const badRoute = checkFlowRoute(asyncOnlyGraph, { flow: 'sync', targetTypes: ['app_server'] });
    assert.equal(badRoute.ok, false);
    assert.equal(checkFlowRoute(asyncOnlyGraph, { flow: 'async', targetTypes: ['worker_pool'] }).ok, true);
});

test('TC-71 UI issues carry nodeId + vi/en text and locate via keyboard Enter and touch tap', () => {
    let doc = createGraphDocument({ nodes: [{ id: 'ing', type: 'client_ingress' }, { id: 'app', type: 'app_server' }], edges: [{ from: 'ing', to: 'app', kind: 'sync' }] });
    doc = addNode(doc, { id: 'lonely_db', type: 'primary_db' });
    const viIssues = formatGraphIssuesForUi(doc, { locale: 'vi' });
    const enIssues = formatGraphIssuesForUi(doc, { locale: 'en' });
    const issue = viIssues.find((i) => i.nodeId === 'lonely_db');
    assert.ok(issue && typeof issue.text === 'string' && issue.text.length > 5);
    const enTwin = enIssues.find((i) => i.id === issue.id && i.nodeId === 'lonely_db');
    assert.ok(enTwin && enTwin.text !== issue.text, 'English and Vietnamese text provided');

    const kb = locateIssueTarget(doc, issue, 'keyboard', { key: 'Enter' });
    assert.equal(kb.focusNodeId, 'lonely_db');
    assert.equal(kb.activated, true);
    const touch = locateIssueTarget(doc, issue, 'touch', { targetNodeId: 'lonely_db' });
    assert.equal(touch.focusNodeId, 'lonely_db');
});

test('TC-71 legacy import errors preserve original draft (never overwrite with empty graph); valid import round-trips canonical', () => {
    let draft = createGraphDocument({
        nodes: [{ id: 'ing', type: 'client_ingress' }, { id: 'app', type: 'app_server' }],
        edges: [{ from: 'ing', to: 'app', kind: 'sync' }],
    });
    draft = addNode(draft, { id: 'keep_me', type: 'redis_cache' });
    const originalCanonical = canonicalTopologyJson(draft.semantic);
    const badInputs = [
        '{ broken json',
        JSON.stringify({ nodes: 'not-an-array', edges: [] }),
        JSON.stringify({ nodes: [{ type: 'app_server' }], edges: [] }),
        JSON.stringify({ nodes: [{ id: 'x' }], edges: [] }),
        JSON.stringify({ nodes: [{ id: 'x', type: 'app_server' }, { id: 'x', type: 'app_server' }], edges: [] }),
    ];
    for (const raw of badInputs) {
        const res = importLegacyTopology(draft, raw);
        assert.equal(res.ok, false);
        assert.ok(res.code && typeof res.code === 'string');
        assert.equal(canonicalTopologyJson(res.preservedDraft.semantic), originalCanonical);
        assert.equal(canonicalTopologyJson(res.replacedDraft.semantic), originalCanonical);
        assert.ok(res.replacedDraft.semantic.nodes.length > 0);
    }

    const goodRaw = JSON.stringify({ nodes: [{ id: 'ing', type: 'client_ingress' }, { id: 'lb', type: 'load_balancer' }], edges: [{ from: 'ing', to: 'lb', kind: 'sync' }] });
    const imported = importLegacyTopology(draft, goodRaw);
    assert.equal(imported.ok, true);
    const reparsed = parseGraphDocument(serializeGraphDocument(imported.replacedDraft));
    assert.equal(canonicalTopologyJson(reparsed.semantic), canonicalTopologyJson(imported.replacedDraft.semantic));
});

// ───────────────────────── TC-72 ─────────────────────────

test('TC-72 queue conservation exact 10+100-80-5=25 (default epsilon 0), mismatch gives delta 5, float epsilon explicit', () => {
    const ok = checkQueueConservationStep({ queueStart: 10, inflow: 100, served: 80, dropped: 5, queueEnd: 25 });
    assert.equal(ok.conserved, true);
    assert.equal(ok.expectedQueueEnd, 25);
    assert.equal(ok.delta, 0);
    const bad = checkQueueConservationStep({ queueStart: 10, inflow: 100, served: 80, dropped: 5, queueEnd: 30 });
    assert.equal(bad.conserved, false);
    assert.equal(bad.delta, 5);

    const floatStrict = checkQueueConservationStep({ queueStart: 0, inflow: 0.1 + 0.2, served: 0, dropped: 0, queueEnd: 0.3 });
    assert.equal(floatStrict.conserved, false, 'default exact check rejects float rounding drift');
    const floatWithEpsilon = checkQueueConservationStep({ queueStart: 0, inflow: 0.1 + 0.2, served: 0, dropped: 0, queueEnd: 0.3 }, 1e-9);
    assert.equal(floatWithEpsilon.conserved, true, 'epsilon only works when caller passes explicitly');
});

test('TC-72 reconcileTimelineConservation on real engine timeline (L41 ref + overloaded L15 queue mutant)', () => {
    const run41 = simulateArchitecture(spec41, ref41, { purpose: 'run' });
    const r41 = reconcileTimelineConservation(run41.systemDesignPreview.timeline, { tickDurationSec: 1, queueInflowRps: 0, servedQueueRps: 0 });
    assert.equal(r41.allEvaluatedConserved, true);
    assert.equal(r41.evaluatedTicks, 8);

    const p15 = problemBySlug('15-notification-fanout-burst');
    const m0 = parseTopo(p15.mutantSolutions.sysdesign_sim[0]);
    const run15 = simulateArchitecture(p15.systemDesign, m0, { purpose: 'run' });
    const wave = p15.systemDesign.publicWaves[0];
    const inflowRps = wave.rps * (1 - (wave.staticRatio || 0)) * (1 - (wave.readRatio ?? 0.85));
    const rec = reconcileTimelineConservation(run15.systemDesignPreview.timeline, { tickDurationSec: 1, queueInflowRps: inflowRps, servedQueueRps: 0 });
    assert.ok(rec.evaluatedTicks >= 1);
    assert.equal(rec.allEvaluatedConserved, true);
    assert.ok(rec.ticks.every((t) => t.expectedQueueEnd === t.observedQueueEnd && t.delta === 0));

    const capped = structuredClone(m0);
    capped.nodes.find((n) => n.type === 'message_queue').config = { queueMaxDepth: 1000 };
    const runCap = simulateArchitecture(p15.systemDesign, capped, { purpose: 'run' });
    const recCap = reconcileTimelineConservation(runCap.systemDesignPreview.timeline, { tickDurationSec: 1, queueInflowRps: inflowRps, servedQueueRps: 0, maxQueueDepth: 1000 });
    assert.equal(recCap.allEvaluatedConserved, true, 'overflow drop accounted in queue conservation');
});

test('TC-72 latency summary separates error samples (10×10ms + 5×999ms => successP95=10ms, errorCount=5)', () => {
    const samples = [
        ...Array.from({ length: 10 }, () => ({ latencyMs: 10, isError: false })),
        ...Array.from({ length: 5 }, () => ({ latencyMs: 999, isError: true })),
    ];
    const s = summarizeLatencyDistribution(samples);
    assert.equal(s.successCount, 10);
    assert.equal(s.errorCount, 5);
    assert.equal(s.overallSampleCount, 15);
    assert.equal(s.successP95Ms, 10, 'nearest-rank p95 of 10 success samples is 10ms, unpolluted by 999ms errors');
});

test('TC-72 combineWavePercentiles never averages p95s as result (raw samples vs unavailable)', () => {
    const fromSamples = combineWavePercentiles([
        { waveId: 'w1', p95LatencyMs: 50, samplesMs: [10, 20, 30, 40, 50] },
        { waveId: 'w2', p95LatencyMs: 200, samplesMs: [100, 120, 140, 160, 180, 200] },
    ]);
    assert.equal(fromSamples.meanOfP95sForbidden, true);
    assert.equal(fromSamples.usedMeanOfP95s, false);
    assert.equal(fromSamples.combinedP95Ms, 200);
    assert.notEqual(fromSamples.combinedP95Ms, fromSamples.meanOfWaveP95MsForContrastOnly);

    const onlyP95 = combineWavePercentiles([{ waveId: 'w1', p95LatencyMs: 50 }, { waveId: 'w2', p95LatencyMs: 200 }]);
    assert.equal(onlyP95.combinedP95Ms, null);
    assert.equal(onlyP95.status, 'unavailable_from_percentiles');
});

test('TC-72 determinism, A/B locks, tick table units (no peakUtilization) and ZERO_BASELINE percentChange', () => {
    const a1 = simulateArchitecture(spec41, ref41, { purpose: 'run' });
    const a2 = simulateArchitecture(spec41, ref41, { purpose: 'run' });
    assert.deepEqual(a1.systemDesignPreview.timeline, a2.systemDesignPreview.timeline);
    assertPreviewNoHiddenWaveIds(a1.systemDesignPreview, spec41);

    const b = simulateArchitecture(spec41, st41, { purpose: 'run' });
    const meta = { revisionId: 'rev-test', executorVersion: 'codenavi-sysdesign/3', publicWaves: spec41.publicWaves, seed: 'public-waves-fixed' };
    const ab = compareSimulationAB(a1, b, { metaA: meta, metaB: meta, sla: spec41.sla });
    assert.equal(ab.comparable, true);
    assert.equal(ab.locked, false);
    assert.equal(ab.firstViolatingTickA, null);
    assert.equal(ab.firstViolatingTickB, 0);
    assert.equal(ab.costUnit, 'USD/month (cấu hình chạy)');
    assert.ok(ab.rows.length === a1.systemDesignPreview.timeline.length);
    assert.ok(ab.rows.every((r) => !Object.hasOwn(r, 'peakUtilization')));

    assert.deepEqual(
        (({ comparable, locked, reason, rows }) => ({ comparable, locked, reason, rowsLength: rows.length }))(compareSimulationAB(a1, b, { metaA: meta, metaB: { ...meta, revisionId: 'other' }, sla: spec41.sla })),
        { comparable: false, locked: true, reason: 'REVISION_MISMATCH', rowsLength: 0 },
    );
    assert.equal(compareSimulationAB(a1, b, { metaA: meta, metaB: { ...meta, executorVersion: 'v2' }, sla: spec41.sla }).reason, 'EXECUTOR_VERSION_MISMATCH');
    const changedWaves = structuredClone(spec41.publicWaves);
    changedWaves[0].rps += 500;
    assert.equal(compareSimulationAB(a1, b, { metaA: meta, metaB: { ...meta, publicWaves: changedWaves }, sla: spec41.sla }).reason, 'SEED_OR_INPUT_CHANGED');

    const tickTable = buildTickTable(a1, { sla: spec41.sla });
    assert.equal(tickTable.costUnit, 'USD/month (cấu hình chạy)');
    assert.ok(tickTable.rows.every((r) => !Object.hasOwn(r, 'peakUtilization')));

    const zero = percentChange(0, 50);
    assert.equal(zero.percent, null);
    assert.equal(zero.value, null);
    assert.equal(zero.reason, 'ZERO_BASELINE');
    assert.notEqual(zero.percent, Infinity);
});

test('TC-72 single-variable fix (dbPoolSize 500→20 = 1 field) turns WA CONN_POOL_EXHAUSTED into AC', () => {
    const topoBad = structuredClone(ref41);
    topoBad.nodes.find((n) => n.id === 'app').config.dbPoolSize = 500;
    const topoFixed = structuredClone(topoBad);
    topoFixed.nodes.find((n) => n.id === 'app').config.dbPoolSize = 20;

    const diff = diffTopologyFieldPaths(topoBad, topoFixed);
    assert.equal(diff.changedFieldCount, 1);
    const res = verifySingleVariableFix(topoBad, topoFixed, { simulateFn: simulateArchitecture, spec: spec41, sla: spec41.sla, purpose: 'run' });
    assert.equal(res.changedFieldCount, 1);
    assert.equal(res.singleVariable, true);
    assert.equal(res.before.verdict, 'WA');
    assert.equal(res.before.reasonCode, 'CONN_POOL_EXHAUSTED');
    assert.equal(res.after.verdict, 'AC');
    assert.equal(res.improved, true);
    assert.ok(!Object.hasOwn(res, 'crashReport'));

    const ce = simulateArchitecture(spec41, { nodes: [], edges: [] }, { purpose: 'run' });
    assert.equal(ce.verdict, 'CE');
    const view = safeBuildTickView(ce);
    assert.equal(view.chartVisible, false);
    assert.deepEqual(view.rows, []);
});

// ───────────────────────── TC-73 ─────────────────────────

test('TC-73 replicaOutageMath exact 300 requests backlog and 10s drain, plus cannot-drain boundary', () => {
    const main = replicaOutageMath({ totalReplicas: 2, capacityPerReplicaRps: 60, loadRps: 90, outageSeconds: 10 });
    assert.equal(main.backlogAdded, 300);
    assert.equal(main.drainSeconds, 10);
    assert.equal(main.unit, 'requests');

    const lowLoad = replicaOutageMath({ totalReplicas: 2, capacityPerReplicaRps: 60, loadRps: 50, outageSeconds: 10 });
    assert.equal(lowLoad.backlogAdded, 0);
    assert.equal(lowLoad.drainSeconds, 0);

    const cannot = replicaOutageMath({ totalReplicas: 2, capacityPerReplicaRps: 60, loadRps: 90, outageSeconds: 10, postRecoveryCapacityRps: 80 });
    assert.equal(cannot.drainSeconds, null);
    assert.equal(cannot.cannotDrainWithoutScaling, true);
});

test('TC-73 analyzeIncidentTimeline computes detection, degradation window and backlog drain with narrative', () => {
    const points = [
        { tSec: 0, capacityRps: 120, loadRps: 90, throughputRps: 90, backlog: 0 },
        { tSec: 10, capacityRps: 60, loadRps: 90, throughputRps: 60, backlog: 300, overload: true },
        { tSec: 20, capacityRps: 60, loadRps: 90, throughputRps: 60, backlog: 600, overload: true },
        { tSec: 30, capacityRps: 120, loadRps: 90, throughputRps: 90, backlog: 300 },
        { tSec: 40, capacityRps: 120, loadRps: 90, throughputRps: 90, backlog: 0 },
    ];
    const a = analyzeIncidentTimeline(points, { faultStartSec: 10 });
    assert.equal(a.detectionTimeSec, 10);
    assert.equal(a.degradationWindowSec, 20);
    assert.equal(a.backlogDrainTimeSec, 10);
    assert.ok(a.descriptionVi.includes('10') && a.chartNarrative.fullVi.length > 40);
});

test('TC-73 real fault scenarios node_unhealthy & deploy_rollout run without CE; multi-replica control absorbs them', () => {
    const { slug, problem } = problemByLevel('96');
    assert.equal(slug, '17-rolling-deploy-zero-downtime');
    const specBase = { ...structuredClone(problem.systemDesign), hiddenWaves: [], hiddenFaultSchedules: [], faultSchedules: [] };
    const ref = parseTopo(problem.referenceSolutions.sysdesign_sim);
    const single = structuredClone(ref);
    single.nodes = single.nodes.map((n) => (n.type === 'app_server' ? { ...n, replicas: 1 } : n));

    for (const kind of ['node_unhealthy', 'deploy_rollout']) {
        const faultSpec = {
            ...structuredClone(specBase),
            publicWaves: specBase.publicWaves.map((w, idx) => (idx === 0 ? { ...w, faultSchedule: [{ kind, targetType: 'app_server', startTick: 2, endTick: 4 }] } : w)),
        };
        const rFaultSingle = simulateArchitecture(faultSpec, single, { purpose: 'run' });
        const rFaultRef = simulateArchitecture(faultSpec, ref, { purpose: 'run' });
        assert.notEqual(rFaultSingle.verdict, 'CE');
        assert.notEqual(rFaultSingle.reasonCode, 'INVALID_CONFIG');
        assert.equal(rFaultSingle.verdict, 'WA');
        assert.equal(rFaultSingle.reasonCode, kind === 'node_unhealthy' ? 'NODE_UNHEALTHY_OUTAGE' : 'DEPLOY_ROLLOUT_DOWNTIME');
        assert.equal(rFaultRef.verdict, 'AC', 'multi-replica reference absorbs fault on public wave');

        const evFault = evidence.tc73.realFaultScenarios.find((f) => f.faultKind === kind);
        assert.equal(evFault.faultOnSingleReplicaApp.reasonCode, rFaultSingle.reasonCode);
        assert.equal(evFault.faultOnMultiReplicaReference.verdict, 'AC');
    }
});

test('TC-73 capability envelope v2: replicaLagMs bounds + measured impact, fallback edge label, 7 collapse codes', () => {
    const p42 = problemBySlug('02-media-feed-bandwidth');
    const ref42 = parseTopo(p42.referenceSolutions.sysdesign_sim);
    const spec42 = { ...structuredClone(p42.systemDesign), hiddenWaves: [] };
    const runWithLag = (lag) => {
        const t = structuredClone(ref42);
        const rr = t.nodes.find((n) => n.type === 'read_replica');
        rr.config = { ...rr.config, replicaLagMs: lag };
        validateTopologySource(t, spec42.allowedComponents);
        return simulateArchitecture(spec42, t, { purpose: 'run' });
    };
    const lowLag = runWithLag(50);
    const highLag = runWithLag(5000);
    const rrLow = lowLag.systemDesignPreview.nodeLoad.find((n) => n.type === 'read_replica').peakRps;
    const rrHigh = highLag.systemDesignPreview.nodeLoad.find((n) => n.type === 'read_replica').peakRps;
    assert.notEqual(rrLow, rrHigh, 'replicaLagMs measurably changes simulator behavior');

    const over = structuredClone(ref42);
    over.nodes.find((n) => n.type === 'read_replica').config.replicaLagMs = MAX_REPLICA_LAG_MS + 1;
    assert.throws(() => validateTopologySource(over, spec42.allowedComponents), (err) => {
        assert.ok(err instanceof SysDesignValidationError);
        assert.equal(err.code, 'INVALID_CONFIG');
        return true;
    });

    // Fallback edge label exact match and real failover benefit on public-only spec.
    const p47 = problemBySlug('07-friday-primary-failover');
    const spec47 = {
        ...structuredClone(p47.systemDesign),
        hiddenWaves: [],
        publicWaves: [{ ...structuredClone(p47.systemDesign.publicWaves[0]), rps: 500, fault: { kind: 'primary_failover', startTick: 0, endTick: 7 }, visibility: 'public' }],
    };
    const makeDbTopo = (kind) => ({
        nodes: [
            { id: 'ing', type: 'client_ingress' },
            { id: 'app1', type: 'app_server', tier: 't3_scale', replicas: 2 },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
            { id: 'db-standby', type: 'primary_db', tier: 't1_starter', replicas: 1 },
        ],
        edges: [
            { from: 'ing', to: 'app1' },
            { from: 'app1', to: 'db' },
            { from: 'app1', to: 'db-standby', kind },
        ],
    });
    const rSync = simulateArchitecture(spec47, validateTopologySource(makeDbTopo('sync'), spec47.allowedComponents, spec47), { purpose: 'run' });
    const rFallback = simulateArchitecture(spec47, validateTopologySource(makeDbTopo('fallback'), spec47.allowedComponents, spec47), { purpose: 'run' });
    assert.equal(rSync.reasonCode, 'SPOF_DURING_FAILOVER');
    assert.equal(rFallback.verdict, 'AC');

    // 7 core collapse codes: assert real REPRODUCED entries from live runs (or aggregate evidence cross-checked on a fresh subset).
    const seven = evidence.tc73.capabilityEnvelopeV2.sevenCoreCollapseScenarios;
    assert.equal(seven.reproducedCount, 7);
    assert.equal(seven.table.length, 7);
    for (const row of seven.table) {
        assert.equal(row.status, 'REPRODUCED');
        assert.equal(row.code, row.engineReasonCode);
        assert.ok(row.reproductionCount >= 1 && row.examples.length >= 1);
        const ex = row.examples[0];
        const p = problemBySlug(ex.slug);
        const raw = ex.source === 'reference'
            ? p.referenceSolutions.sysdesign_sim
            : ex.source === 'starter'
                ? p.starterCode.sysdesign_sim
                : p.mutantSolutions.sysdesign_sim[Number(ex.source.match(/\[(\d+)\]/)[1])];
        const sim = simulateArchitecture(p.systemDesign, parseTopo(raw), { purpose: 'submit' });
        assert.equal(sim.reasonCode, row.engineReasonCode, `live reproduction of ${row.code} from ${ex.slug} ${ex.source}`);
    }

    // Pre-simulator guards block before simulateArchitecture.
    const nodeLimitTopo = {
        nodes: [{ id: 'ing', type: 'client_ingress' }, ...Array.from({ length: MAX_TOPOLOGY_NODES }, (_, i) => ({ id: `n${i}`, type: 'redis_cache' }))],
        edges: [{ from: 'ing', to: 'n0' }],
    };
    assert.throws(() => validateTopologySource(nodeLimitTopo, spec41.allowedComponents));
});

test('TC-73 single-variable experiments (queue, retry backoff, replicas), redundancy cost, tradeoffs, recovery impact & scope', () => {
    const p44 = problemBySlug('04-flash-sale-tsunami');
    const st44 = parseTopo(p44.starterCode.sysdesign_sim);
    const imm = structuredClone(st44);
    imm.nodes.find((n) => n.type === 'app_server').config.retryPolicy = 'immediate';
    const backoff = structuredClone(imm);
    backoff.nodes.find((n) => n.type === 'app_server').config.retryPolicy = 'exponential_backoff';
    const dRetry = diffTopologyFieldPaths(imm, backoff);
    assert.equal(dRetry.changedFieldCount, 1);
    const rImm = simulateArchitecture(p44.systemDesign, imm, { purpose: 'run' });
    const rBackoff = simulateArchitecture(p44.systemDesign, backoff, { purpose: 'run' });
    assert.ok(rBackoff.systemDesignPreview.summary.errorRate < rImm.systemDesignPreview.summary.errorRate, 'backoff improves real error metric');
    assert.equal(rBackoff.monthlyCostUsd, rImm.monthlyCostUsd);

    const rep4 = structuredClone(backoff);
    rep4.nodes.find((n) => n.type === 'app_server').replicas = 4;
    assert.equal(diffTopologyFieldPaths(backoff, rep4).changedFieldCount, 1);
    const rRep4 = simulateArchitecture(p44.systemDesign, rep4, { purpose: 'run' });
    assert.ok(rRep4.monthlyCostUsd > rBackoff.monthlyCostUsd, 'more replicas costs more USD/month');

    // Queue logical option was recorded honestly in evidence with raw topology diff count documented.
    const qExp = evidence.tc73.singleVariableExperiments.find((e) => e.option === 'queue');
    assert.ok(qExp && typeof qExp.improvesRealMetric === 'boolean');
    const qFieldExp = evidence.tc73.singleVariableExperiments.find((e) => e.option === 'queue_queueMaxDepth_field');
    assert.equal(qFieldExp.changedFieldCount, 1);

    const red = evidence.tc73.redundancyCostComparison;
    assert.ok(red.extraMonthlyCostUsdForRedundancy > 0);
    assert.equal(red.redundantHaConfig.meetsMinAvailabilityTarget, true);
    assert.equal(red.minimalSingleReplicaConfig.meetsMinAvailabilityTarget, false);

    const trade = explainReplicaTradeoffs({ replicas: 3, replicaLagMs: 500, hasIdempotencyKey: false });
    assert.equal(trade.costIncreases, true);
    assert.equal(trade.replicationLagIncreases, true);
    assert.equal(trade.duplicateRiskWithoutIdempotency, true);
    assert.ok(trade.pointsVi.length === 3);
    assert.equal(explainReplicaTradeoffs({ replicas: 3, replicaLagMs: 500, hasIdempotencyKey: true }).duplicateRiskWithoutIdempotency, false);

    assert.equal(classifyRecoveryImpact({ backlogRemaining: 450, recovered: false, ackedDataLossEvidence: false }).classification, 'slow_recovery_backlog');
    assert.equal(classifyRecoveryImpact({ backlogRemaining: 0, recovered: true, ackedDataLossEvidence: true }).classification, 'data_loss');
    assert.deepEqual(FAILURE_LAB_SCOPE, { scope: 'simulator_only', externalInfraTouched: false });
});

// ───────────────────────── TC-74 ─────────────────────────

test('TC-74 computeRagTokenLoad exact 15 calls/s, 3000 tokens/s, before vs after retrieval, providerSpy 0 calls, scope notice', () => {
    const providerSpy = { calls: 0, call() { this.calls += 1; throw new Error('real LLM call forbidden'); } };
    const before = computeRagTokenLoad({ requestRps: 20, cacheDirectHitRatio: 0.25, tokensPerMissedRequest: 200, cachePosition: 'before_retrieval', provider: providerSpy });
    const after = computeRagTokenLoad({ requestRps: 20, cacheDirectHitRatio: 0.25, tokensPerMissedRequest: 200, cachePosition: 'after_retrieval', providerSpy: providerSpy });
    for (const r of [before, after]) {
        assert.equal(r.modelCallsPerSecond, 15);
        assert.equal(r.tokensPerSecond, 3000);
        assert.equal(r.cacheHitsPerSecond, 5);
        assert.equal(r.providerRealCallCount, 0);
        assert.equal(r.scopeNotice, RAG_SIMULATOR_SCOPE_NOTICE);
        assert.equal(r.isRealQuote, false);
    }
    assert.equal(before.retrievalCallsPerSecond, 15);
    assert.equal(after.retrievalCallsPerSecond, 20);
    assert.equal(providerSpy.calls, 0);
});

test('TC-74 levels 50, 98, 99 hand calculation, simulator measurements and web parity match documented evidence', () => {
    for (const levelId of ['50', '98', '99']) {
        const { slug, problem } = problemByLevel(levelId);
        const spec = problem.systemDesign;
        const ref = parseTopo(problem.referenceSolutions.sysdesign_sim);
        const run = simulateArchitecture(spec, ref, { purpose: 'submit' });
        assertPreviewNoHiddenWaveIds(run.systemDesignPreview, spec);
        const readiness = estimateRagReadiness({ topology: ref, waves: spec.publicWaves, allowedComponents: spec.allowedComponents });
        const ev = evidence.tc74.threeAiLevels50_98_99.find((x) => x.levelId === levelId);
        assert.ok(ev, `evidence for level ${levelId}`);
        assert.equal(ev.slug, slug);
        assert.equal(ev.simulatorMeasured.submitVerdict, run.verdict);
        assert.equal(ev.simulatorMeasured.monthlyCostUsd, run.monthlyCostUsd);
        assert.equal(ev.simulatorMeasured.inferenceCostUsd, run.inferenceCostUsd);
        assert.equal(ev.webEstimateRagReadinessMetrics.tokenDemandPerSec, readiness.metrics.tokenDemandPerSec);
        assert.equal(ev.simulationSeedOrWaveId.value, run.systemDesignPreview.waves.find((w) => w.waveId === ev.handCalculation.waveId)?.waveId);
        assert.equal(ev.inferenceLimits.isRealQuote, false);
        assert.equal(ev.inferenceLimits.measuresAnswerQuality, false);
        assert.equal(ev.inferenceLimits.measuresGrounding, false);
        assert.ok(ev.inferenceLimits.textVi.includes('82'));
        assert.equal(ev.providerRealCallCount, 0);

        // Cross-check aligned engine model against measured llm_router peakRps.
        const llmMeasured = run.systemDesignPreview.nodeLoad.find((n) => n.type === 'llm_router')?.peakRps ?? null;
        if (ev.handCalculation.crossCheckAlignedModelVsSimulatorLlmRps.withinRound3Tolerance) {
            assert.ok(Math.abs(ev.handCalculation.crossCheckAlignedModelVsSimulatorLlmRps.alignedLlmDemandRps - llmMeasured) <= 0.001);
        }
        // webVsSimulatorParity flag must be honest.
        if (ev.webVsSimulatorParity.match) {
            assert.ok(ev.webVsSimulatorParity.webVsEngineTokenDemandPerSec.absDiff <= 1);
        } else {
            assert.ok(ev.webVsSimulatorParity.webVsEngineTokenDemandPerSec.absDiff > 1);
            assert.ok(ev.webVsSimulatorParity.rootCauseVi.length > 20);
        }
    }
});

test('TC-74 web vs simulator parity can produce match:true and match:false with documented causes (never edits rag.mjs constants)', () => {
    const p50 = problemBySlug('10-rag-support-copilot');
    const ref50 = parseTopo(p50.referenceSolutions.sysdesign_sim);
    const rMatch = compareWebRagWithEngine({
        topology: ref50,
        waves: p50.systemDesign.publicWaves,
        allowedComponents: p50.systemDesign.allowedComponents,
        engineTokenDemandPerSec: estimateRagReadiness({ topology: ref50, waves: p50.systemDesign.publicWaves, allowedComponents: p50.systemDesign.allowedComponents }).metrics.tokenDemandPerSec,
        engineTokenCapacityPerSec: 250000,
    });
    assert.equal(rMatch.match, true);

    const divList = evidence.tc74.webVsSimulatorParity.divergenceCasesMatchFalse;
    assert.ok(divList.length >= 2);
    for (const d of divList) {
        assert.equal(d.parity.match, false);
    }
    assert.equal(divList[0].webTokenThroughputCheckWouldPass, true, 'web thought token capacity was OK while simulator saturated');
    assert.equal(divList[0].simulatorCrashMetric, 342720);
    assert.equal(divList[0].simulatorCrashThreshold, 250000);
});

test('TC-74 token saturation relieved by single-field tieredRouting toggle on real engine', () => {
    const p50 = problemBySlug('10-rag-support-copilot');
    const ref50 = parseTopo(p50.referenceSolutions.sysdesign_sim);
    const make = (tiered) => {
        const t = structuredClone(ref50);
        const llm = t.nodes.find((n) => n.type === 'llm_router');
        llm.config = { ...llm.config, tieredRouting: tiered };
        delete llm.config.maxTokensPerReq;
        return t;
    };
    const t0 = make(false);
    const t1 = make(true);
    assert.equal(diffTopologyFieldPaths(t0, t1).changedFieldCount, 1);
    const spec = { ...structuredClone(p50.systemDesign), hiddenWaves: [], publicWaves: [{ ...structuredClone(p50.systemDesign.publicWaves[0]), rps: 350, avgTokensPerReq: 2000 }] };
    const r0 = simulateArchitecture(spec, validateTopologySource(t0, spec.allowedComponents), { purpose: 'run' });
    const r1 = simulateArchitecture(spec, validateTopologySource(t1, spec.allowedComponents), { purpose: 'run' });
    assert.equal(r0.reasonCode, 'TOKEN_CAPACITY_SATURATED');
    assert.ok(r0.crashReport.crashes.some((c) => c.reasonCode === 'TOKEN_CAPACITY_SATURATED' && c.metric > c.threshold));
    assert.ok(!r1.crashReport.crashes.some((c) => c.reasonCode === 'TOKEN_CAPACITY_SATURATED'));
    assert.equal(r1.systemDesignPreview.waves[0].reasonCode, 'SLO_MET');
    assert.ok(r1.systemDesignPreview.summary.errorRate < r0.systemDesignPreview.summary.errorRate);
});

test('TC-74 stepwise changes recompute estimateRagReadiness, computeRagTokenLoad, simulator and recommendRagActions', () => {
    const p50 = problemBySlug('10-rag-support-copilot');
    const ref50 = parseTopo(p50.referenceSolutions.sysdesign_sim);
    const waves = [{ ...structuredClone(p50.systemDesign.publicWaves[0]), rps: 350, avgTokensPerReq: 2000 }];

    const runVariant = ({ semCache, tiered }) => {
        const t = structuredClone(ref50);
        for (const n of t.nodes) {
            if (n.type === 'redis_cache') n.config = { ...n.config, semanticCache: semCache };
            if (n.type === 'llm_router') {
                n.config = { ...n.config, tieredRouting: tiered };
                delete n.config.maxTokensPerReq;
            }
        }
        const readiness = estimateRagReadiness({ topology: t, waves, allowedComponents: p50.systemDesign.allowedComponents });
        const load = computeRagTokenLoad({
            requestRps: waves[0].rps * waves[0].aiRatio,
            cacheDirectHitRatio: semCache ? RAG_SEMANTIC_CACHE_HIT_RATIO : 0,
            tokensPerMissedRequest: waves[0].avgTokensPerReq * (tiered ? RAG_TIERED_TOKEN_FACTOR : 1),
            cachePosition: 'after_retrieval',
        });
        const sim = simulateArchitecture({ ...structuredClone(p50.systemDesign), hiddenWaves: [], publicWaves: waves }, validateTopologySource(t, p50.systemDesign.allowedComponents), { purpose: 'run' });
        const actions = recommendRagActions({ record: { verdict: sim.verdict, reasonCode: sim.reasonCode, purpose: 'run' }, preview: sim.systemDesignPreview, topology: t, waves, allowedComponents: p50.systemDesign.allowedComponents, sla: p50.systemDesign.allowedComponents ? p50.systemDesign.sla : {} });
        return { readiness, load, sim, actions, t };
    };

    const cacheOff = runVariant({ semCache: false, tiered: false });
    const cacheOn = runVariant({ semCache: true, tiered: false });
    const bothOn = runVariant({ semCache: true, tiered: true });
    assert.ok(cacheOn.readiness.metrics.tokenDemandPerSec < cacheOff.readiness.metrics.tokenDemandPerSec, 'semanticCache reduces web tokenDemandPerSec');
    assert.ok(bothOn.load.tokensPerSecond < cacheOn.load.tokensPerSecond, 'tiered routing reduces tokens/s per request');
    const overActions = cacheOff.actions.map((a) => a.key || a.action?.key).filter(Boolean);
    assert.ok(overActions.some((k) => /cache|llm|tier/i.test(k)), 'recommendRagActions suggests related mitigations when over threshold');

    assert.equal(evidence.tc74.stepwiseRagChangesLevel50.length, 4);
});

test('TC-74 classifyRagBottleneck distinguishes generation_token, retrieval and none', () => {
    assert.equal(classifyRagBottleneck({ tokenDemandPerSec: 285600, tokenCapacityPerSec: 250000, retrievalDemandRps: 142, retrievalCapacityRps: 1000, p95LatencyMs: 15000 }).bottleneck, 'generation_token');
    assert.equal(classifyRagBottleneck({ tokenDemandPerSec: 50000, tokenCapacityPerSec: 250000, retrievalDemandRps: 450, retrievalCapacityRps: 300, p95LatencyMs: 320 }).bottleneck, 'retrieval');
    assert.equal(classifyRagBottleneck({ tokenDemandPerSec: 60000, tokenCapacityPerSec: 250000, retrievalDemandRps: 120, retrievalCapacityRps: 1000, p95LatencyMs: 120 }).bottleneck, 'none');
    assert.equal(evidence.tc74.providerSpyCallsAfterAllComputations, 0);
});

test('Evidence file has no crashReport payload, no hidden waveIds and valid LF-normalized sha256 hash', () => {
    const goldenRaw = readText('../../tests/sysdesign/golden-vectors.json');
    assert.equal(sha256Lf(goldenRaw), evidence.goldenVectors.lfSha256);
    assert.equal(sha256Lf(goldenRaw), sha256Lf(readFileSync(new URL('../../tests/sysdesign/golden-vectors.json', import.meta.url), 'utf8')));

    const rawText = JSON.stringify(evidence);
    assert.ok(!rawText.includes('"crashReport"'), 'evidence JSON must never serialize crashReport objects');
    assert.equal(evidence.tc73.scope.scope, 'simulator_only');
    assert.equal(evidence.tc73.scope.externalInfraTouched, false);

    const { payloadSha256, ...rest } = evidence;
    assert.equal(sha256Lf(stableStringify(rest)), payloadSha256);
    assert.ok(contracts.sha256 !== undefined, 'contracts sha256 helper loads');

    // Hidden wave IDs across all 20 manifests never appear as waveId values in evidence.
    const catalog = readJson('../../content/problems/system-design/catalog.json');
    const hiddenIds = new Set();
    for (const item of catalog.problems) {
        const p = problemBySlug(item.slug);
        for (const w of p.systemDesign.hiddenWaves || []) {
            if (w.id) hiddenIds.add(String(w.id));
            if (w.waveId) hiddenIds.add(String(w.waveId));
        }
    }
    for (const id of hiddenIds) {
        assert.ok(!rawText.includes(`"waveId":"${id}"`) && !rawText.includes(`"waveId": "${id}"`), `hidden waveId ${id} must not appear as waveId in evidence`);
    }
});

// Keep unused import referenced cleanly for static linters without adding deps.
void validateSystemDesignSpec;
