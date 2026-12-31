/**
 * Phase 72 / Phase 73 simulation labs verification:
 * - Pure domain math, privacy guard (`HIDDEN_DATA_FORBIDDEN`), conservation gate, zero-baseline,
 *   A/B input/revision/executor locks, CE chart hiding, p95 percentile policy.
 * - Canonical deterministic audit JSON regeneration byte parity in an isolated temp dir.
 * - Real engine config-key proof for P73-2 (contract.ts allowedKeys + simulator.ts reads +
 *   measured output change on PUBLIC waves).
 * - Real Chrome (Playwright Chromium/Chrome) DOM keyboard checks on virtual origin via
 *   Playwright context route interception — zero listening sockets, zero external calls,
 *   browser/context always closed in `finally` (after hook).
 *
 * Never reads `plans/` or `.git`. Default 0 skipped. Wall budget < 120 s.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, describe, before, after } from 'node:test';
import { detectBrowserExecutable } from '../e2e/browser-setup.mjs';

import {
    HIDDEN_DATA_FORBIDDEN,
    HYPOTHESIS_SCENARIOS,
    assertPublicPreview,
    buildLoadQueueChartModel,
    buildTickTableModel,
    evaluateConservationAnswer,
    validateHypothesisSubmission,
} from '../../apps/web/src/domain/sysdesign/simulation-labs.mjs';
import {
    checkQueueConservationStep,
    combineWavePercentiles,
    compareSimulationAB,
    percentChange,
    summarizeLatencyDistribution,
} from '../../apps/web/src/domain/sysdesign/simulation-ledger.mjs';
import { simulateArchitecture, validateTopologySource } from '../../packages/judge-sysdesign/src/index.ts';
import {
    AUDIT_RELATIVE_PATH,
    buildAuditFilePayload,
    executePublicScenario,
    serializeCanonicalAudit,
    writeAuditFile,
} from '../../infra/release/sysdesign-labs-audit.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);
const WALL_START_MS = Date.now();

const readText = (rel) => readFileSync(resolve(ROOT, rel), 'utf8');
const readJson = (rel) => JSON.parse(readText(rel).replace(/\r\n/g, '\n'));

const audit = JSON.parse(readFileSync(resolve(ROOT, AUDIT_RELATIVE_PATH), 'utf8').replace(/\r\n/g, '\n'));

const P72_SLUG = '06-order-outbox-reliability';
const USED_SLUGS = [
    P72_SLUG,
    '03-cache-stampede-midnight',
    '05-connection-pool-apocalypse',
    '04-flash-sale-tsunami',
    '07-friday-primary-failover',
    '17-rolling-deploy-zero-downtime',
    '08-hot-tenant-sharding',
];

const hiddenIdsForSlug = (slug) => {
    const spec = readJson(`content/problems/system-design/${slug}/problem.json`).systemDesign;
    return (spec.hiddenWaves || []).map((w) => String(w.id ?? w.waveId ?? '')).filter(Boolean);
};
const ALL_HIDDEN_IDS = [...new Set(USED_SLUGS.flatMap(hiddenIdsForSlug))];

function parseTopo(raw) {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : structuredClone(raw);
    return parsed && parsed.topology ? structuredClone(parsed.topology) : parsed;
}

function publicSpec(spec) {
    return { ...structuredClone(spec), hiddenWaves: [], hiddenFaultSchedules: [], publicWaves: structuredClone(spec.publicWaves) };
}

function freshP72Run() {
    const problem = readJson(`content/problems/system-design/${P72_SLUG}/problem.json`);
    const spec = publicSpec(problem.systemDesign);
    const topo = parseTopo(problem.referenceSolutions.sysdesign_sim);
    topo.nodes.find((n) => n.type === 'message_queue').config.queueMaxDepth = 1000;
    topo.nodes.find((n) => n.type === 'worker_pool').replicas = 1;
    return { spec, topo, run: simulateArchitecture(spec, topo, { purpose: 'run' }) };
}

function resolvePlaywrightChromium() {
    for (const name of ['playwright-core', 'playwright']) {
        try {
            return require(name).chromium;
        } catch {}
    }
    throw new Error('playwright-core not resolvable from test root');
}

function detectChromeExecutable() {
    return detectBrowserExecutable();
}

async function blurActive(page) {
    await page.evaluate(() => {
        if (document.activeElement && typeof document.activeElement.blur === 'function') document.activeElement.blur();
    });
}

async function tabUntilMatches(page, selector, maxTabs = 150) {
    for (let i = 0; i <= maxTabs; i++) {
        const ok = await page.evaluate((sel) => Boolean(document.activeElement && document.activeElement.matches(sel)), selector);
        if (ok) return i;
        await page.keyboard.press('Tab');
    }
    throw new Error(`Keyboard Tab did not reach selector ${selector} within ${maxTabs} presses`);
}

async function chooseRadioViaKeyboard(page, sectionId, value) {
    await blurActive(page);
    await tabUntilMatches(page, `#hyp-section-${sectionId} .hypothesis-radio`);
    await page.keyboard.press('Space');
    for (let i = 0; i < 2; i++) {
        const cur = await page.evaluate(() => document.activeElement?.value);
        if (cur === value) return;
        await page.keyboard.press('ArrowRight');
    }
    throw new Error(`Keyboard radio choice failed for ${sectionId} -> ${value}`);
}

// ───────────────────────── Node pure-domain & engine tests ─────────────────────────

test('simulation-labs modules are browser-safe pure ESM (domain) and clean layered view', () => {
    const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const domainSrc = stripComments(readText('apps/web/src/domain/sysdesign/simulation-labs.mjs'));
    assert.doesNotMatch(domainSrc, /from\s+['"]node:/);
    assert.doesNotMatch(domainSrc, /\brequire\s*\(/);
    assert.doesNotMatch(domainSrc, /apps\/api|packages\//);
    assert.doesNotMatch(domainSrc, /\bfetch\s*\(|XMLHttpRequest|\bdocument\.|\bwindow\.|Math\.random|Date\.now|localStorage/);

    const viewSrc = stripComments(readText('apps/web/src/components/system-design/simulation-labs-view.mjs'));
    assert.doesNotMatch(viewSrc, /from\s+['"]node:/);
    assert.doesNotMatch(viewSrc, /apps\/api|packages\/judge/);
    const importSpecs = [...viewSrc.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    assert.deepEqual(
        importSpecs,
        ['../../domain/sysdesign/simulation-labs.mjs', './simulation-labs-wiring.mjs'],
        'view imports only its pure domain module and the local wiring helper',
    );
    const wiringSrc = stripComments(readText('apps/web/src/components/system-design/simulation-labs-wiring.mjs'));
    assert.doesNotMatch(wiringSrc, /from\s+['"]node:/);
    assert.doesNotMatch(wiringSrc, /apps\/api|packages\/judge/);
    const wiringImports = [...wiringSrc.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    assert.deepEqual(wiringImports, ['../../domain/sysdesign/simulation-labs.mjs'], 'wiring helper imports only its pure domain module');

    assert.equal(typeof globalThis.document, 'undefined', 'Node import of browser modules did not touch DOM');
});

test('Canonical audit JSON is LF-only, deterministic and byte-identical when regenerated to an isolated temp dir', () => {
    const committedRaw = readFileSync(resolve(ROOT, AUDIT_RELATIVE_PATH), 'utf8');
    assert.ok(!committedRaw.includes('\r'), 'JSON uses LF only');
    assert.ok(committedRaw.endsWith('\n') && !committedRaw.endsWith('\n\n'), 'exactly one trailing newline');
    assert.doesNotMatch(committedRaw, /\u1eddI|\u1edfI/, 'no capital-I-after-horn-grave Vietnamese typos');

    const tmp = mkdtempSync(join(tmpdir(), 'codenavi-syslab72-'));
    try {
        assert.ok(!isAbsolute(tmp) || tmp.startsWith(tmpdir()), 'temp dir is isolated from repo');
        const written = writeAuditFile({ rootDir: ROOT, outDir: tmp });
        const regenRaw = readFileSync(written.target, 'utf8');
        assert.equal(regenRaw, committedRaw, 'regenerated audit file is byte-identical to committed JSON');
        const rebuilt = buildAuditFilePayload(ROOT);
        assert.equal(serializeCanonicalAudit(rebuilt), committedRaw, 'pure audit builder canonical string matches committed bytes');

        // Also verify CLI `--out <dir>` contract via child node process (Path untouched).
        const cliOutDir = join(tmp, 'cli-out');
        const childEnv = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
        delete childEnv.NODE_TEST_CONTEXT;
        const cli = spawnSync(
            process.execPath,
            [resolve(ROOT, 'infra/release/sysdesign-labs-audit.mjs'), '--out', cliOutDir],
            { cwd: tmp, env: childEnv, encoding: 'utf8', timeout: 60000 },
        );
        assert.equal(cli.status, 0, `CLI --out failed: ${cli.stderr}`);
        assert.equal(readFileSync(join(cliOutDir, 'sysdesign-labs-audit-v1.json'), 'utf8'), committedRaw, 'CLI --out produces byte-identical canonical JSON');
    } finally {
        rmSync(tmp, { recursive: true, force: true });
    }

    const auditStr = JSON.stringify(audit);
    assert.equal(audit.privacyAndDeterminism.onlyPublicPreviewUsed, true);
    assert.equal(audit.privacyAndDeterminism.rawCrashReportIncluded, false);
    assert.equal(audit.privacyAndDeterminism.peakUtilizationInTickRows, false);
    assert.ok(!auditStr.includes('"crashReport"'), 'audit JSON never carries raw crashReport');
    for (const id of ALL_HIDDEN_IDS) {
        assert.ok(!auditStr.includes(id), `audit JSON must not contain hidden waveId ${id}`);
    }
    assert.ok(audit.phase72.ceGuard.engineVerdict === 'CE' && audit.phase72.ceGuard.tickTableChartVisible === false);
    assert.equal(audit.phase72.ceGuard.tickTableRowCount, 0);
    assert.equal(audit.phase72.ceGuard.chartModel.visible, false);
    assert.equal(audit.phase72.ceGuard.chartModel.svg, null);
});

test('Domain edge cases: HIDDEN_DATA_FORBIDDEN guard, CE guards, conservation, error separation, zero baseline and p95 policy', () => {
    const { run, spec } = freshP72Run();
    assertPublicPreview(run.systemDesignPreview);
    assert.equal(run.systemDesignPreview.timeline.length, audit.phase72.tickModel.rows.length);

    for (let i = 0; i < run.systemDesignPreview.timeline.length; i++) {
        const t = run.systemDesignPreview.timeline[i];
        const row = audit.phase72.tickModel.rows[i];
        assert.equal(row.inflowRps, t.rps);
        assert.equal(row.deliveredRps, t.deliveredRps);
        assert.equal(row.queueEnd, t.queueDepth);
        assert.equal(row.droppedRps, t.droppedRps);
        assert.equal(row.errorRate, t.errorRate);
        assert.equal(row.p95LatencyMs, t.p95LatencyMs);
        assert.equal(row.monthlyCostUsd, run.monthlyCostUsd);
        assert.equal(row.meanLatencyMs, null, 'mean latency is explicitly null/unavailable, never substituted with p50/p95');
        assert.ok(!Object.hasOwn(row, 'peakUtilization'), 'wave peakUtilization never placed in a tick row');
    }

    const hiddenWaveId = ALL_HIDDEN_IDS[0];
    const poisonedVisibility = structuredClone(run.systemDesignPreview);
    poisonedVisibility.waves[0] = { ...poisonedVisibility.waves[0], visibility: 'hidden' };
    assert.throws(() => assertPublicPreview(poisonedVisibility), (err) => err.code === HIDDEN_DATA_FORBIDDEN);

    const poisonedReport = { ...structuredClone(run.systemDesignPreview), crashReport: { leaks: true } };
    assert.throws(() => assertPublicPreview(poisonedReport), (err) => err.code === HIDDEN_DATA_FORBIDDEN);

    const poisonedToken = structuredClone(run.systemDesignPreview);
    poisonedToken.timeline[0] = { ...poisonedToken.timeline[0], waveId: `pub-${hiddenWaveId}` };
    assert.throws(() => assertPublicPreview(poisonedToken, [hiddenWaveId]), (err) => err.code === HIDDEN_DATA_FORBIDDEN);

    // Conservation formula exact worked example and live queue steps.
    const worked = checkQueueConservationStep({ queueStart: 10, inflow: 100, served: 80, dropped: 5, queueEnd: 25 });
    assert.equal(worked.conserved, true);
    assert.equal(worked.expectedQueueEnd, 25);
    const wrong30 = checkQueueConservationStep({ queueStart: 10, inflow: 100, served: 80, dropped: 5, queueEnd: 30 });
    assert.equal(wrong30.conserved, false);
    assert.equal(wrong30.delta, 5);

    const gateStep = audit.phase72.tickModel.queueSteps[2];
    const bad = evaluateConservationAnswer(gateStep, gateStep.expectedQueueEnd + 7);
    assert.equal(bad.correct, false);
    assert.equal(bad.unlocked, false);
    assert.equal(bad.delta, 7);
    const nonNum = evaluateConservationAnswer(gateStep, 'không số');
    assert.equal(nonNum.correct, false);
    assert.equal(nonNum.delta, null);
    const good = evaluateConservationAnswer(gateStep, String(gateStep.expectedQueueEnd));
    assert.equal(good.correct, true);
    assert.equal(good.unlocked, true);
    assert.equal(good.delta, 0);

    // Error samples (including latencyMs = 0 error markers) excluded from success percentiles and mean.
    const p = audit.phase72.tickModel.percentilePanel;
    assert.equal(p.successCount, 20);
    assert.equal(p.errorCount, 5);
    assert.equal(p.successP95Ms, 45);
    assert.equal(p.successMeanMs, 30.9);
    assert.notEqual(p.successMeanMs, p.successP95Ms);
    assert.equal(p.errorSamplesExcludedFromSuccess, true);
    assert.equal(p.pooledWaveP95Status, 'unavailable_from_percentiles');
    assert.equal(p.pooledWaveP95Ms, null);
    const withZeroError = summarizeLatencyDistribution([
        ...Array.from({ length: 10 }, () => ({ latencyMs: 10, isError: false })),
        ...Array.from({ length: 5 }, () => ({ latencyMs: 0, isError: true })),
    ]);
    assert.equal(withZeroError.successCount, 10);
    assert.equal(withZeroError.errorCount, 5);
    assert.equal(withZeroError.successP95Ms, 10);

    // Zero baseline and never averaging p95s.
    assert.equal(percentChange(0, 50).percent, null);
    assert.equal(audit.phase72.percentChangeZeroBaseline.percent, null);
    const rawWaves = [
        { waveId: 'w1', p95LatencyMs: 50, samplesMs: [10, 20, 30, 40, 50] },
        { waveId: 'w2', p95LatencyMs: 200, samplesMs: [100, 120, 140, 160, 180, 200] },
    ];
    const combined = combineWavePercentiles(rawWaves);
    assert.equal(combined.status, 'computed_from_raw_samples');
    assert.equal(combined.combinedP95Ms, 200);
    assert.notEqual(combined.combinedP95Ms, combined.meanOfWaveP95MsForContrastOnly);
    const noRaw = combineWavePercentiles(rawWaves.map(({ waveId, p95LatencyMs }) => ({ waveId, p95LatencyMs })));
    assert.equal(noRaw.combinedP95Ms, null);
    assert.equal(noRaw.status, 'unavailable_from_percentiles');

    // A/B locks on revisionId, executorVersion, seed/input.
    const refTopo = parseTopo(readJson(`content/problems/system-design/${P72_SLUG}/problem.json`).referenceSolutions.sysdesign_sim);
    const runRef = simulateArchitecture(spec, refTopo, { purpose: 'run' });
    const meta = { revisionId: 'r1', executorVersion: 'codenavi-sysdesign/3', seed: 's1', publicWaves: spec.publicWaves };
    assert.equal(compareSimulationAB(runRef, run, { metaA: meta, metaB: meta, sla: spec.sla }).comparable, true);
    assert.equal(compareSimulationAB(runRef, run, { metaA: meta, metaB: { ...meta, revisionId: 'r2' }, sla: spec.sla }).reason, 'REVISION_MISMATCH');
    assert.equal(compareSimulationAB(runRef, run, { metaA: meta, metaB: { ...meta, executorVersion: 'v2' }, sla: spec.sla }).reason, 'EXECUTOR_VERSION_MISMATCH');
    assert.equal(compareSimulationAB(runRef, run, { metaA: meta, metaB: { ...meta, seed: 's2' }, sla: spec.sla }).reason, 'SEED_OR_INPUT_CHANGED');
    assert.equal(audit.phase72.abLocks.revisionMismatch.locked, true);
    assert.equal(audit.phase72.abLocks.executorMismatch.locked, true);
    assert.equal(audit.phase72.abLocks.seedMismatch.locked, true);

    // CE hides table and chart.
    const ce = simulateArchitecture(spec, { nodes: [], edges: [] }, { purpose: 'run' });
    assert.equal(ce.verdict, 'CE');
    const ceTable = buildTickTableModel(ce, spec);
    assert.equal(ceTable.chartVisible, false);
    assert.deepEqual(ceTable.rows, []);
    assert.equal(buildLoadQueueChartModel(ce).visible, false);
});

test('P73-1/2/3 engine probes, resilience levers and SVG model match real simulator on PUBLIC waves and non-dead keys', () => {
    const contractSrc = readText('packages/judge-sysdesign/src/contract.ts');
    const simSrc = [
        'simulator.ts',
        'simulation-graph.ts',
        'simulation-hazards.ts',
        'simulation-traffic.ts',
        'simulation-data.ts',
        'simulation-ai.ts',
        'simulation-tick.ts',
        'simulation-report.ts',
        'simulation-state.ts',
    ].map((file) => readText(`packages/judge-sysdesign/src/${file}`)).join('\n');
    const primSrc = readText('packages/judge-sysdesign/src/simulation-primitives.ts');
    const allowedBlock = contractSrc.slice(contractSrc.indexOf('const allowedKeys = new Set(['), contractSrc.indexOf('const out: NodeConfig = {}'));

    for (const e of audit.phase73.resilienceModel.experiments) {
        assert.equal(e.schemaValidated, true);
        assert.equal(e.behaviorChanged, true, `${e.id} must measurably change output`);
        assert.equal(e.singleFieldTopologyDiff, true, `${e.id} changes exactly one leaf path`);
        assert.equal(e.changedFieldCount, 1);
        assert.equal(e.publicWaveOnly, true);
        assert.notEqual(String(e.metricBefore), String(e.metricAfter));

        if (e.schemaContainer === 'NodeConfig') {
            assert.ok(allowedBlock.includes(`'${e.configKey}'`), `${e.configKey} declared in contract.ts normalizeNodeConfig allowedKeys`);
            const readRe = new RegExp(`config\\?\\.${e.configKey}\\b|config\\.${e.configKey}\\b`);
            assert.match(simSrc, readRe, `${e.configKey} actually read in simulator.ts physics`);
        } else if (e.configKey === 'kind') {
            assert.ok(contractSrc.includes(`'fallback'`), 'fallback in EDGE_KINDS');
            assert.ok(simSrc.includes(`edge.kind === 'fallback'`), 'fallback edge kind read in simulator.ts');
        }
    }
    assert.match(primSrc, /f\.startTick/, 'FaultInjection.startTick read in collectActiveFaults');
    assert.match(primSrc, /f\.endTick/, 'FaultInjection.endTick read in collectActiveFaults');

    const un = audit.phase73.resilienceModel.unknownKeyRejection;
    assert.equal(un.rejected, true);
    assert.equal(un.errorCode, 'INVALID_CONFIG');
    assert.equal(un.simulatorVerdictOnDeadKey, 'CE');

    for (const meta of audit.phase73.hypothesisScenarios) {
        const live = executePublicScenario(ROOT, meta.id);
        assert.notEqual(live.verdict, 'CE');
        assert.equal(live.verdict, meta.engineProbe.verdict);
        assert.equal(live.reasonCode, meta.engineProbe.reasonCode);
        assert.equal(live.monthlyCostUsd, meta.engineProbe.monthlyCostUsd);
        assert.equal(live.systemDesignPreview.summary.p95LatencyMs, meta.engineProbe.p95LatencyMs);
        assert.equal(live.systemDesignPreview.summary.errorRate, meta.engineProbe.errorRate);
        for (const w of live.systemDesignPreview.waves) assert.equal(w.visibility, 'public');
        assert.ok(!JSON.stringify(live).includes('"crashReport"'));
    }

    // Hypothesis validation rule unit checks.
    assert.equal(validateHypothesisSubmission({ statement: '', predictedOutcome: 'WA' }).ok, false);
    assert.equal(validateHypothesisSubmission({ statement: '   ', predictedOutcome: 'WA' }).code, 'HYPOTHESIS_EMPTY');
    assert.equal(validateHypothesisSubmission({ statement: 'quá ngắn', predictedOutcome: 'WA' }).code, 'HYPOTHESIS_TOO_SHORT');
    assert.equal(validateHypothesisSubmission({ statement: 'Đây là giả thuyết đủ dài để kiểm chứng trên simulator.', predictedOutcome: '' }).code, 'HYPOTHESIS_OUTCOME_REQUIRED');

    // Cross-check chart SVG point values and redundancy numbers against fresh real engine run.
    const p6 = readJson(`content/problems/system-design/${P72_SLUG}/problem.json`);
    const specF = publicSpec(p6.systemDesign);
    const fsInfo = audit.phase73.recoveryAndChart.faultScenario;
    specF.publicWaves = specF.publicWaves.map((w, i) => i === 0 ? { ...w, durationTicks: 12, faultSchedule: [fsInfo.fault] } : w);
    const topoF = parseTopo(p6.referenceSolutions.sysdesign_sim);
    topoF.nodes.find((n) => n.type === 'message_queue').config.queueMaxDepth = 5000;
    topoF.nodes.find((n) => n.type === 'worker_pool').replicas = 2;
    const freshFault = simulateArchitecture(specF, validateTopologySource(topoF, specF.allowedComponents), { purpose: 'run' });
    const chartModel = audit.phase73.recoveryAndChart.chartModel;
    assert.equal(chartModel.loadPoints.length, freshFault.systemDesignPreview.timeline.length);
    freshFault.systemDesignPreview.timeline.forEach((t, i) => {
        assert.equal(chartModel.loadPoints[i].value, t.rps);
        assert.equal(chartModel.queuePoints[i].value, t.queueDepth);
        assert.ok(chartModel.loadPoints[i].x > 0 && chartModel.loadPoints[i].y > 0);
    });
    const rc = audit.phase73.recoveryAndChart.redundancyCostModel;
    assert.ok(rc.rows[1].monthlyCostUsd > rc.rows[0].monthlyCostUsd);
    assert.equal(rc.rows[1].costDeltaUsd, rc.extraMonthlyCostUsd);
    assert.equal(percentChange(rc.rows[0].monthlyCostUsd, rc.rows[1].monthlyCostUsd).percent, rc.costChangePercent.percent);
});

// ───────────────────────── Real Chrome DOM + keyboard tests ─────────────────────────

describe('Real Chrome DOM keyboard verification on virtual origin (zero listening sockets)', () => {
    const ORIGIN = 'http://syslab72.test';
    const HARNESS_PATH = '/labs72-harness.html';
    const ENGINE_ENDPOINT = '/labs72' + '-engine';

    let browser = null;
    let context = null;
    let page = null;
    const pageErrors = [];
    const consoleErrors = [];
    const externalRequests = [];
    const unexpectedRequests = [];
    const engineCalls = {};

    const mimeFor = (pathname) => (pathname.endsWith('.mjs') ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8');

    before(async () => {
        const chromium = resolvePlaywrightChromium();
        const executablePath = detectChromeExecutable();
        const launchOptions = { headless: true };
        if (executablePath) launchOptions.executablePath = executablePath;
        browser = await chromium.launch(launchOptions);
        context = await browser.newContext({ viewport: { width: 1360, height: 1000 } });

        const publicScenarios = audit.phase73.hypothesisScenarios.map(({ engineProbe, ...pub }) => pub);
        const browserData = {
            tickModel: audit.phase72.tickModel,
            hypothesisScenarios: publicScenarios,
            hypothesisRule: audit.hypothesisRule,
            resilienceModel: {
                ...audit.phase73.resilienceModel,
                recoveryBaseline: audit.phase73.recoveryAndChart.recoveryBaseline,
                endTickSensitivity: audit.phase73.recoveryAndChart.endTickSensitivity,
            },
            chartModel: audit.phase73.recoveryAndChart.chartModel,
            redundancyModel: audit.phase73.recoveryAndChart.redundancyCostModel,
        };
        const safeDataJson = JSON.stringify(browserData).replaceAll('<', '\\u003c');

        await context.route('**/*', async (route) => {
            const request = route.request();
            const u = new URL(request.url());
            if (u.origin !== ORIGIN) {
                externalRequests.push(request.url());
                await route.abort('blockedbyclient');
                return;
            }
            if (u.pathname === HARNESS_PATH) {
                const html = `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>Phase 72-73 Simulation Labs</title>`
                    + `<style>body{font-family:system-ui,sans-serif;margin:16px;color:#0f172a;background:#fff}code{font-family:monospace}table{font-size:13px}#lever-detail{padding:8px;background:#f1f5f9;margin-top:8px}</style>`
                    + `</head><body><main id="root"></main>`
                    + `<script>window.__LABS_DATA__ = ${safeDataJson};`
                    + `window.__runScenario = async (scenarioId) => { const r = await fetch(${JSON.stringify(ENGINE_ENDPOINT)} + '?scenario=' + encodeURIComponent(scenarioId)); if (!r.ok) throw new Error('engine http ' + r.status); return r.json(); };</script>`
                    + `<script type="module">import { mountSimulationLabs } from '/apps/web/src/components/system-design/simulation-labs-view.mjs'; window.__labsHandle = mountSimulationLabs(document.getElementById('root'), { ...window.__LABS_DATA__, runScenario: window.__runScenario }); window.__labsMounted = true;</script>`
                    + `</body></html>`;
                await route.fulfill({ status: 200, contentType: mimeFor(u.pathname), body: html });
                return;
            }
            if (u.pathname === ENGINE_ENDPOINT) {
                const sid = u.searchParams.get('scenario') || '';
                engineCalls[sid] = (engineCalls[sid] || 0) + 1;
                try {
                    const payload = executePublicScenario(ROOT, sid);
                    await route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify(payload) });
                } catch (err) {
                    await route.fulfill({ status: 500, contentType: 'application/json; charset=utf-8', body: JSON.stringify({ error: String(err?.code || err?.message || err) }) });
                }
                return;
            }
            const srcPrefix = ['', 'apps', 'web', 'src', ''].join('/');
            if (u.pathname.startsWith(srcPrefix) && u.pathname.endsWith('.mjs')) {
                const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
                const abs = resolve(ROOT, rel);
                const allowedRoot = resolve(ROOT, 'apps', 'web', 'src');
                if (!abs.startsWith(allowedRoot)) {
                    await route.abort('blockedbyclient');
                    return;
                }
                await route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: readFileSync(abs, 'utf8') });
                return;
            }
            unexpectedRequests.push(u.pathname);
            await route.abort('blockedbyclient');
        });

        page = await context.newPage();
        page.on('pageerror', (err) => pageErrors.push(String(err?.stack || err)));
        page.on('console', (msg) => {
            if (msg.type() === 'error') consoleErrors.push(msg.text());
        });

        await page.goto(ORIGIN + HARNESS_PATH, { waitUntil: 'load' });
        try {
            await page.waitForFunction(() => window.__labsMounted === true, null, { timeout: 15000 });
        } catch (err) {
            throw new Error(`${err.message}\npageErrors=${JSON.stringify(pageErrors)}\nconsoleErrors=${JSON.stringify(consoleErrors)}\nunexpected=${JSON.stringify(unexpectedRequests)}\nexternal=${JSON.stringify(externalRequests)}`);
        }
    });

    after(async () => {
        try {
            if (context) await context.close();
        } finally {
            if (browser) await browser.close();
        }
    });

    test('P72-1: real <table> per tick has load, throughput, queue, errors/dropped separated, cost, p95 vs mean and 1★/2★/3★ criteria', async () => {
        const table = page.locator('#tick-table');
        assert.equal(await table.isVisible(), true);
        const colKeys = await table.locator('thead th').evaluateAll((ths) => ths.map((t) => t.dataset.col));
        for (const required of ['inflowRps', 'deliveredRps', 'queueEnd', 'errorRate', 'droppedRps', 'monthlyCostUsd', 'p95LatencyMs', 'meanLatencyMs']) {
            assert.ok(colKeys.includes(required), `missing tick column ${required}`);
        }
        assert.ok(!colKeys.includes('peakUtilization'));
        assert.ok(!(await table.innerText()).includes('peakUtilization'));

        const { run } = freshP72Run();
        const tl = run.systemDesignPreview.timeline;
        const trs = table.locator('tbody tr');
        assert.equal(await trs.count(), tl.length);
        for (let i = 0; i < tl.length; i++) {
            const cells = await trs.nth(i).locator('td').evaluateAll((tds) => {
                const out = {};
                for (const td of tds) out[td.dataset.field] = td.textContent;
                return out;
            });
            const t = tl[i];
            assert.equal(cells.inflowRps, String(t.rps), `tick ${t.tick} inflow`);
            assert.equal(cells.deliveredRps, String(t.deliveredRps), `tick ${t.tick} throughput`);
            assert.equal(cells.queueEnd, String(t.queueDepth), `tick ${t.tick} queueEnd`);
            assert.equal(cells.errorRate, String(t.errorRate), `tick ${t.tick} errorRate`);
            assert.equal(cells.droppedRps, String(t.droppedRps), `tick ${t.tick} dropped`);
            assert.equal(cells.monthlyCostUsd, String(run.monthlyCostUsd), `tick ${t.tick} monthly cost`);
            assert.equal(cells.p95LatencyMs, String(t.p95LatencyMs), `tick ${t.tick} p95`);
            assert.notEqual(cells.meanLatencyMs, cells.p95LatencyMs, 'mean cell never duplicates p95');
            assert.notEqual(cells.meanLatencyMs, String(run.systemDesignPreview.summary.p50LatencyMs), 'mean cell never substitutes p50');
        }
        const meanStatuses = await table.locator('td[data-field="meanLatencyMs"]').evaluateAll((els) => els.map((e) => e.dataset.status));
        assert.ok(meanStatuses.every((s) => s === 'unavailable_without_raw_samples'));

        // Star tiers from real problem SLA budgets (hard 400, silver 350, gold 310).
        assert.equal(await page.locator('[data-budget="hard"]').textContent(), '400');
        assert.equal(await page.locator('[data-budget="silver"]').textContent(), '350');
        assert.equal(await page.locator('[data-budget="gold"]').textContent(), '310');
        const st = audit.phase72.tickModel.starTiers;
        assert.equal(await page.locator('#star-tiers').getAttribute('data-engine-stars'), String(st.engineStars));
        for (const tier of st.tiers) {
            const card = page.locator(`[data-star-tier="${tier.star}"]`);
            assert.equal(await card.getAttribute('data-pass'), String(tier.thresholdMet));
            assert.equal(await card.getAttribute('data-achieved'), String(tier.achievedExactly));
            for (const c of tier.criteria) {
                const li = card.locator(`[data-criterion="${c.id}"]`);
                assert.equal(await li.getAttribute('data-met'), String(c.met));
                assert.equal(await li.locator('[data-field="currentValue"]').textContent(), String(c.currentValue));
                assert.equal(await li.locator('[data-field="thresholdValue"]').textContent(), String(c.thresholdValue));
            }
        }
        assert.ok(tierCriteriaIncludeCost(st, 400, 350, 310));
    });

    test('P72-2: keyboard Tab + Enter conservation gate rejects wrong/delta, unlocks percentile & cost in order, separates errors', async () => {
        const gate = page.locator('#conservation-gate');
        assert.equal(await gate.getAttribute('data-unlocked'), 'false');
        assert.equal(await page.locator('#percentile-panel').count(), 0, 'percentile panel not in DOM before verification');
        assert.equal(await page.locator('#cost-panel').count(), 0, 'cost panel not in DOM before verification');
        const unitText = await page.locator('#conservation-unit-note').innerText();
        assert.ok(unitText.includes('requests') && unitText.includes('RPS') && unitText.includes('tickDurationSec'));

        const selectedIdx = Number(await page.locator('#conservation-tick-select').inputValue());
        const step = audit.phase72.tickModel.queueSteps[selectedIdx];
        for (const [field, val] of [['queueStart', step.queueStart], ['inflow', step.inflow], ['served', step.served], ['dropped', step.dropped]]) {
            assert.equal(await gate.locator(`#conservation-terms [data-field="${field}"]`).textContent(), String(val));
        }

        // Wrong numeric answer typed + submitted via keyboard Enter.
        await blurActive(page);
        const tabsUsed = await tabUntilMatches(page, '#conservation-answer');
        assert.ok(tabsUsed >= 1, 'reached conservation input through real Tab presses');
        const wrongVal = step.expectedQueueEnd + 7;
        await page.keyboard.type(String(wrongVal));
        await page.keyboard.press('Enter');
        assert.equal(await gate.getAttribute('data-unlocked'), 'false');
        assert.equal(await page.locator('#percentile-panel').count(), 0);
        assert.equal(await page.locator('#cost-panel').count(), 0);
        assert.equal(await page.locator('#conservation-feedback').getAttribute('data-correct'), 'false');
        assert.equal(await page.locator('#conservation-delta').getAttribute('data-delta'), String(wrongVal - step.expectedQueueEnd));
        assert.equal(await page.locator('#conservation-delta').getAttribute('data-highlight'), 'mismatch');
        assert.ok((await page.locator('#conservation-delta').innerText()).includes(String(wrongVal - step.expectedQueueEnd)));

        // Non-numeric input rejected by keyboard.
        await page.keyboard.press('Control+A');
        await page.keyboard.type('abc');
        await page.keyboard.press('Enter');
        assert.equal(await page.locator('#conservation-delta').getAttribute('data-highlight'), 'invalid');
        assert.equal(await page.locator('#percentile-panel').count(), 0);
        assert.equal(await page.locator('#cost-panel').count(), 0);

        // Correct value typed via keyboard -> unlocks panels in DOM order after gate.
        await page.keyboard.press('Control+A');
        await page.keyboard.type(String(step.expectedQueueEnd));
        await page.keyboard.press('Enter');
        assert.equal(await gate.getAttribute('data-unlocked'), 'true');
        assert.equal(await page.locator('#percentile-panel').isVisible(), true);
        assert.equal(await page.locator('#cost-panel').isVisible(), true);
        const orderOk = await page.evaluate(() => {
            const g = document.getElementById('conservation-gate');
            const p = document.getElementById('percentile-panel');
            const c = document.getElementById('cost-panel');
            return Boolean(g.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING)
                && Boolean(p.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING);
        });
        assert.equal(orderOk, true, 'DOM order gate -> percentile -> cost');

        const ep = audit.phase72.tickModel.percentilePanel;
        for (const key of ['successCount', 'errorCount', 'successP95Ms', 'successMeanMs', 'errorP95Ms', 'pooledWaveP95Status', 'engineSummaryP95Ms', 'engineSummaryP50Ms']) {
            assert.equal(await page.locator(`#percentile-panel [data-field="${key}"]`).textContent(), String(ep[key]), `percentile field ${key}`);
        }
        assert.equal(await page.locator('#percentile-panel').getAttribute('data-error-samples-excluded'), 'true');
        assert.equal(await page.locator('#percentile-panel [data-field="pooledWaveP95Ms"]').textContent(), 'null');
        assert.notEqual(ep.successMeanMs, ep.successP95Ms);

        assert.equal(await page.locator('#cost-panel [data-field="monthlyCostUsd"]').textContent(), String(audit.phase72.tickModel.costPanel.monthlyCostUsd));
        assert.equal(await page.locator('#cost-panel [data-field="hardBudgetUsd"]').textContent(), String(audit.phase72.tickModel.costPanel.hardBudgetUsd));
    });

    test('P73-1: all 5 scenarios hide outcome until meaningful hypothesis + explicit choice via keyboard; simulator runs only after', async () => {
        const predictedByScenario = {
            cache_expiry: 'WA',
            conn_pool: 'AC', // deliberately wrong prediction to prove honest match=false comparison
            retry_storm: 'WA',
            primary_failure: 'WA',
            deploy_rollout: 'WA',
        };

        for (const meta of audit.phase73.hypothesisScenarios) {
            const secSel = `#hyp-section-${meta.id}`;
            const sec = page.locator(secSel);
            const outcome = sec.locator('.hypothesis-outcome');
            assert.equal(await outcome.count(), 0, `${meta.id}: outcome absent initially`);
            assert.equal(engineCalls[meta.id] || 0, 0, `${meta.id}: engine not called before hypothesis`);

            const statementSel = `${secSel} .hypothesis-statement`;
            const submitSel = `${secSel} .hypothesis-submit`;
            const feedback = sec.locator('.hypothesis-feedback');
            const predicted = predictedByScenario[meta.id];
            const validStatement = `Giả thuyết cho ${meta.labelVi}: tôi dự đoán kết quả ${predicted} trên public wave do cơ chế ${meta.mechanism} tác động lên hàng đợi và DB.`;

            // 1) Valid-length hypothesis but NO explicit outcome -> rejected before simulator.
            await blurActive(page);
            await tabUntilMatches(page, statementSel);
            await page.locator(statementSel).fill(validStatement);
            await blurActive(page);
            await tabUntilMatches(page, submitSel);
            await page.keyboard.press('Enter');
            assert.equal(await outcome.count(), 0);
            assert.equal(await feedback.getAttribute('data-error-code'), 'HYPOTHESIS_OUTCOME_REQUIRED');
            assert.equal(engineCalls[meta.id] || 0, 0);

            // 2) Explicit outcome chosen by keyboard, but whitespace-only statement -> rejected.
            await chooseRadioViaKeyboard(page, meta.id, predicted);
            await blurActive(page);
            await tabUntilMatches(page, statementSel);
            await page.keyboard.press('Control+A');
            await page.keyboard.type('    ');
            await blurActive(page);
            await tabUntilMatches(page, submitSel);
            await page.keyboard.press('Enter');
            assert.equal(await outcome.count(), 0);
            assert.equal(await feedback.getAttribute('data-error-code'), 'HYPOTHESIS_EMPTY');
            assert.equal(engineCalls[meta.id] || 0, 0);

            // 3) Too-short statement -> rejected.
            await blurActive(page);
            await tabUntilMatches(page, statementSel);
            await page.keyboard.press('Control+A');
            await page.keyboard.type('ngắn');
            await blurActive(page);
            await tabUntilMatches(page, submitSel);
            await page.keyboard.press('Enter');
            assert.equal(await outcome.count(), 0);
            assert.equal(await feedback.getAttribute('data-error-code'), 'HYPOTHESIS_TOO_SHORT');
            assert.equal(engineCalls[meta.id] || 0, 0);

            // 4) Valid statement + keyboard-selected outcome + Enter -> simulator runs and reveals side-by-side result.
            await blurActive(page);
            await tabUntilMatches(page, statementSel);
            await page.locator(statementSel).fill(validStatement);
            await chooseRadioViaKeyboard(page, meta.id, predicted);
            await blurActive(page);
            await tabUntilMatches(page, submitSel);
            await page.keyboard.press('Enter');
            await outcome.waitFor({ state: 'visible', timeout: 10000 });

            assert.equal(engineCalls[meta.id], 1, `${meta.id}: engine ran exactly once after valid hypothesis`);
            assert.equal(await outcome.getAttribute('data-predicted'), predicted);
            assert.equal(await outcome.getAttribute('data-observed-verdict'), meta.engineProbe.verdict);
            assert.equal(await outcome.getAttribute('data-match'), String(predicted === meta.engineProbe.verdict));
            assert.equal(await outcome.locator('.outcome-col-observed [data-field="verdict"]').textContent(), meta.engineProbe.verdict);
            assert.equal(await outcome.locator('.outcome-col-observed [data-field="reasonCode"]').textContent(), meta.engineProbe.reasonCode);
            assert.equal(await outcome.locator('.outcome-col-observed [data-field="p95LatencyMs"]').textContent(), String(meta.engineProbe.p95LatencyMs));
            assert.equal(await outcome.locator('.outcome-col-observed [data-field="errorRate"]').textContent(), String(meta.engineProbe.errorRate));
            assert.equal(await outcome.locator('.outcome-col-observed [data-field="monthlyCostUsd"]').textContent(), String(meta.engineProbe.monthlyCostUsd));
            assert.ok((await outcome.locator('.hypothesis-echo').innerText()).includes(validStatement.slice(0, 30)));

            const predBox = await outcome.locator('.outcome-col-predicted').boundingBox();
            const obsBox = await outcome.locator('.outcome-col-observed').boundingBox();
            assert.ok(predBox && obsBox && predBox.x < obsBox.x, 'hypothesis and observed columns laid out side by side');
            assert.ok(Math.min(predBox.y + predBox.height, obsBox.y + obsBox.height) > Math.max(predBox.y, obsBox.y), 'columns overlap vertically');
        }

        // Deliberate wrong hypothesis in conn_pool produced visible WA outcome with match=false.
        assert.equal(await page.locator('#hyp-section-conn_pool .hypothesis-outcome').getAttribute('data-match'), 'false');
    });

    test('P73-2: lever table in Chrome matches real key experiments, dead key rejected, keyboard detail and recovery numbers', async () => {
        const table = page.locator('#resilience-levers-table');
        assert.equal(await table.isVisible(), true);
        for (const e of audit.phase73.resilienceModel.experiments) {
            const row = table.locator(`[data-lever-row="${e.id}"]`);
            assert.equal(await row.getAttribute('data-config-key'), e.configKey);
            assert.equal(await row.getAttribute('data-validated'), 'true');
            assert.equal(await row.getAttribute('data-changed'), 'true');
            const cells = await row.locator('td').evaluateAll((tds) => {
                const out = {};
                for (const td of tds) if (td.dataset.field) out[td.dataset.field] = td.textContent;
                return out;
            });
            assert.equal(cells.configPath, e.configPath);
            assert.equal(cells.beforeValue, String(e.beforeValue));
            assert.equal(cells.afterValue, String(e.afterValue));
            assert.equal(cells.metricBefore, String(e.metricBefore));
            assert.equal(cells.metricAfter, String(e.metricAfter));
            assert.notEqual(cells.metricBefore, cells.metricAfter);
        }
        assert.equal(await page.locator('#dead-key-guard').getAttribute('data-rejected'), 'true');
        assert.equal(await page.locator('#dead-key-guard').getAttribute('data-error-code'), 'INVALID_CONFIG');
        assert.ok((await page.locator('#dead-key-guard').innerText()).includes('INVALID_CONFIG'));

        // Keyboard focus + Enter on a lever detail button.
        await blurActive(page);
        await tabUntilMatches(page, '.lever-inspect[data-lever-key="queue"]');
        await page.keyboard.press('Enter');
        assert.equal(await page.locator('#lever-detail').getAttribute('data-active-lever'), 'queue');
        const detailText = await page.locator('#lever-detail').innerText();
        assert.ok(detailText.includes('queueMaxDepth') && detailText.includes('500') && detailText.includes('1500'));

        const recB = audit.phase73.recoveryAndChart.recoveryBaseline;
        const recEl = page.locator('#recovery-timeline');
        assert.equal(await recEl.getAttribute('data-detection-tick'), String(recB.detectionTick));
        assert.equal(await recEl.getAttribute('data-fault-end-tick'), String(recB.faultEndTick));
        assert.equal(await recEl.getAttribute('data-queue-cleared-tick'), String(recB.queueClearedTick));
        assert.equal(await recEl.getAttribute('data-drain-ticks-after-fault-end'), String(recB.drainTicksAfterFaultEnd));
        assert.equal(await recEl.getAttribute('data-rto-objective-ticks'), String(recB.rtoObjectiveTicks));
        assert.equal(await page.locator('#recovery-summary-text').innerText(), recB.summaryVi);
        const sens = audit.phase73.recoveryAndChart.endTickSensitivity;
        const sensText = await page.locator('#recovery-end-tick-sensitivity').innerText();
        assert.ok(sensText.includes(String(sens.shortWindow.peakQueueDepth)) && sensText.includes(String(sens.longWindow.peakQueueDepth)));
        assert.equal(sens.behaviorChanged, true);
    });

    test('P73-3: inline SVG load/queue chart (axes, legend, title/desc, points), text summary and cost/RTO table match engine + JSON', async () => {
        const cm = audit.phase73.recoveryAndChart.chartModel;
        const svg = page.locator('svg#load-queue-chart');
        assert.equal(await svg.count(), 1);
        assert.equal(await svg.isVisible(), true);
        assert.ok((await svg.locator('title').textContent()).length > 10);
        const desc = await svg.locator('desc').textContent();
        assert.ok(desc.includes(String(cm.peakLoadRps)) && desc.includes(String(cm.peakQueueDepth)) && desc.includes(String(cm.recoveryDrainTicksAfterFaultEnd)));

        const expectedPoly = (pts) => pts.map((p) => `${p.x},${p.y}`).join(' ');
        assert.equal(await svg.locator('polyline[data-series="load"]').getAttribute('points'), expectedPoly(cm.loadPoints));
        assert.equal(await svg.locator('polyline[data-series="queue"]').getAttribute('points'), expectedPoly(cm.queuePoints));
        assert.equal(await svg.locator('.axis-x').count(), 1);
        assert.ok((await svg.locator('.axis-y').count()) >= 2, 'dual y-axes for load vs queue');
        assert.ok((await svg.locator('[data-legend-series="load"]').textContent()).includes('RPS'));
        assert.ok((await svg.locator('[data-legend-series="queue"]').textContent()).length > 5);

        // Cross-check against fresh real engine run, not only the model.
        const p6 = readJson(`content/problems/system-design/${P72_SLUG}/problem.json`);
        const specF = publicSpec(p6.systemDesign);
        const fsInfo = audit.phase73.recoveryAndChart.faultScenario;
        specF.publicWaves = specF.publicWaves.map((w, i) => i === 0 ? { ...w, durationTicks: 12, faultSchedule: [fsInfo.fault] } : w);
        const topoF = parseTopo(p6.referenceSolutions.sysdesign_sim);
        topoF.nodes.find((n) => n.type === 'message_queue').config.queueMaxDepth = 5000;
        topoF.nodes.find((n) => n.type === 'worker_pool').replicas = 2;
        const engineRun = simulateArchitecture(specF, topoF, { purpose: 'run' });
        const tl = engineRun.systemDesignPreview.timeline;

        const loadCircles = await svg.locator('circle[data-series="load"]').evaluateAll((els) => els.map((e) => ({
            value: Number(e.getAttribute('data-value')),
            cx: Number(e.getAttribute('cx')),
            cy: Number(e.getAttribute('cy')),
        })));
        const queueCircles = await svg.locator('circle[data-series="queue"]').evaluateAll((els) => els.map((e) => ({
            value: Number(e.getAttribute('data-value')),
            cx: Number(e.getAttribute('cx')),
            cy: Number(e.getAttribute('cy')),
        })));
        assert.equal(loadCircles.length, tl.length);
        assert.equal(queueCircles.length, tl.length);
        tl.forEach((t, i) => {
            assert.equal(loadCircles[i].value, t.rps);
            assert.equal(queueCircles[i].value, t.queueDepth);
            assert.ok(loadCircles[i].cx > 0 && loadCircles[i].cy > 0);
            assert.ok(queueCircles[i].cx > 0 && queueCircles[i].cy > 0);
        });
        assert.ok(loadCircles.filter((p) => p.value > 0).length > 0, 'non-zero plotted load points');
        assert.ok(queueCircles.filter((p) => p.value > 0).length >= 4, 'non-zero plotted queue points');

        const summary = page.locator('#load-queue-text-summary');
        assert.equal(await summary.isVisible(), true);
        const summaryText = await summary.innerText();
        assert.ok(summaryText.includes(String(cm.peakLoadRps)) && summaryText.includes(String(cm.peakQueueDepth)));
        tl.forEach((t) => {
            assert.ok(summaryText.includes(`T${t.tick}: tải ${t.rps} RPS, tồn ${t.queueDepth}`), `text summary contains tick ${t.tick} numbers`);
        });

        const rcm = audit.phase73.recoveryAndChart.redundancyCostModel;
        for (const r of rcm.rows) {
            const row = page.locator(`#redundancy-cost-table [data-config-row="${r.id}"]`);
            assert.equal(await row.getAttribute('data-status'), r.status);
            for (const [f, v] of [['monthlyCostUsd', r.monthlyCostUsd], ['costDeltaUsd', r.costDeltaUsd], ['rtoMeasuredDrainTicks', r.rtoMeasuredDrainTicks], ['rtoObjectiveDrainTicks', r.rtoObjectiveDrainTicks], ['status', r.status]]) {
                assert.equal(await row.locator(`td[data-field="${f}"]`).textContent(), String(v), `${r.id}.${f}`);
            }
        }
        assert.equal(await page.locator('#redundancy-cost-table [data-config-row="baseline"]').getAttribute('data-status'), 'gap');
        assert.equal(await page.locator('#redundancy-cost-table [data-config-row="ha_redundant"]').getAttribute('data-status'), 'pass');
        assert.ok((await page.locator('#redundancy-tradeoff-note').innerText()).includes('25 USD/tháng'));

        // CE model renders no SVG and no fabricated table rows in real Chrome DOM.
        const ceOk = await page.evaluate(async () => {
            const mod = await import('/apps/web/src/components/system-design/simulation-labs-view.mjs');
            const a = document.createElement('div');
            a.innerHTML = mod.renderLoadQueueChartHtml({ visible: false, reason: 'SIMULATOR_VERDICT_CE' });
            const b = document.createElement('div');
            b.innerHTML = mod.renderTickTableHtml({ chartVisible: false });
            document.body.appendChild(a);
            document.body.appendChild(b);
            const ok = a.querySelector('svg') === null && a.querySelector('#load-queue-chart-hidden') !== null && b.querySelector('table') === null;
            a.remove();
            b.remove();
            return ok;
        });
        assert.equal(ceOk, true);
    });

    test('Privacy, hygiene and zero-socket boundary: 0 hidden waveIds, 0 page errors, 0 external calls, <120s wall', async () => {
        assert.deepEqual(pageErrors, [], `uncaught page errors: ${pageErrors.join('\n')}`);
        assert.deepEqual(consoleErrors, [], `browser console errors: ${consoleErrors.join('\n')}`);
        assert.deepEqual(externalRequests, [], 'no requests to external origins');
        assert.deepEqual(unexpectedRequests, [], 'no unexpected virtual routes requested');

        const pageHtml = await page.content();
        for (const id of ALL_HIDDEN_IDS) {
            assert.ok(!pageHtml.includes(id), `hidden waveId ${id} must not appear anywhere in browser page HTML`);
        }
        const labsDataStr = await page.evaluate(() => JSON.stringify(window.__LABS_DATA__));
        assert.ok(!labsDataStr.includes('engineProbe'), 'browser never received precomputed hypothesis answers');
        assert.ok(!labsDataStr.includes('"crashReport"'), 'browser never received crashReport');

        const wallMs = Date.now() - WALL_START_MS;
        assert.ok(wallMs < 120_000, `suite wall ${wallMs} ms must be < 120000 ms`);
    });
});

function tierCriteriaIncludeCost(starTiers, hard, silver, gold) {
    return starTiers.tiers[0].thresholdCostUsd === hard
        && starTiers.tiers[1].thresholdCostUsd === silver
        && starTiers.tiers[2].thresholdCostUsd === gold;
}
