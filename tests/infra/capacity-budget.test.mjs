/**
 * Phase 07 O1/O4 evidence contract for `infra/scripts/ops/capacity-budget.mjs`.
 *
 * The suite pins one hand-computed workload (base and 2x) so the resource model cannot drift
 * silently, proves money is emitted only when every unit price is supplied, proves an
 * unmeasured O1 metric can never be PASS, pins the >10% bundle rule at its boundary, and pins
 * the real catalog cache's scope as an audit: the triggers O4 requires but the module does not
 * implement are recorded as NOT_COVERED findings here and in the report, not as desired
 * behaviour.
 *
 * All fixtures are synthesised. No price, workload or measurement here is a real quote, and no
 * `.env*` file is created, read or named as a target.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';import { gzipSync } from 'node:zlib';
import {
    BUDGET_METRICS,
    CACHE_INVALIDATION_TRIGGERS,
    CONTRACT_VERSION,
    PERFORMANCE_BUDGETS,
    compareBundles,
    evaluateBudgets,
    measureBundles,
    capacityModel,
} from '../../infra/scripts/ops/capacity-budget.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const SCRIPT = join(REPO_ROOT, 'infra/scripts/ops/capacity-budget.mjs');
const CACHE_MODULE = join(REPO_ROOT, 'apps/web/src/core/http/catalog-cache.mjs');
const REAL_DIST = join(REPO_ROOT, 'apps/web/dist');
const TEMP_ROOT = resolve(tmpdir(), 'opencode');
const CANARY = 'CAPACITY-CANARY-9f3c-not-a-secret';

// --- one hand-computed workload ---------------------------------------------
//
// 0.5 arrival/s × 8 s service time  -> Little's law: 4 concurrent runs
// 4 concurrent runs / 2 slots       -> 2 workers
// 0.5 × 86 400                      -> 43 200 operations/day
// 40% Submit × 2 s + 60% Run × 6 s  -> 34 560 + 155 520 CPU-seconds/day
// 100 errors × 2 retries × 4.4 s    -> 200 extra runs, 880 CPU-seconds/day
// 43 200 × 800 B + 10 × 24 576 B    -> 34 560 000 + 245 760 = 34 805 760 B/day primary
// × 2 backup multiplier             -> 69 611 520 B/day stored
function baseInput(overrides = {}) {
    return {
        contractVersion: CONTRACT_VERSION,
        workload: {
            arrivalRatePerSecond: 0.5,
            serviceSeconds: 8,
            submitShare: 0.4,
            errorsPerDay: 100,
            retriesPerError: 2,
        },
        workers: { slotsPerWorker: 2, workerRamMb: 512, baseRamMb: 2048 },
        cpu: { submitCpuSeconds: 2, runCpuSeconds: 6 },
        storage: {
            avgSourceBytes: 800,
            revisionsPerDay: 10,
            avgRevisionBytes: 24576,
            backupMultiplier: 2,
        },
        ...overrides,
    };
}

const PRICES = {
    cpuSecondUsd: 0.00005,
    workerHourUsd: 0.02,
    ramGbMonthUsd: 3,
    storageGbMonthUsd: 1,
    monitoringMonthlyUsd: 5,
    fixedMonthlyUsd: 10,
};

function pricedInput() {
    return baseInput({ cost: { ...PRICES } });
}

// --- capacity model ----------------------------------------------------------

test('base workload numbers match the hand computation field by field', () => {
    const model = capacityModel(baseInput({ cost: { ...PRICES } }));
    const base = model.base;
    assert.equal(model.contractVersion, CONTRACT_VERSION);
    assert.deepEqual(base, {
        scale: 1,
        arrivalRatePerSecond: 0.5,
        serviceSeconds: 8,
        operationsPerDay: 43200,
        submitOperationsPerDay: 17280,
        runOperationsPerDay: 25920,
        peakConcurrentRuns: 4,
        slotsPerWorker: 2,
        workersRequired: 2,
        submitCpuSecondsPerDay: 34560,
        runCpuSecondsPerDay: 155520,
        retryExtraRunsPerDay: 200,
        retryCpuSecondsPerDay: 880,
        totalCpuSecondsPerDay: 190960,
        cpuSecondsPerCompletedRun: 4.42,
        sourceBytesPerCompletedRun: 800,
        workerRamMbTotal: 1024,
        baseRamMb: 2048,
        totalRamMb: 3072,
        recordBytesPerDay: 34560000,
        revisionBytesPerDay: 245760,
        primaryBytesPerDay: 34805760,
        backupMultiplier: 2,
        backupBytesPerDay: 34805760,
        totalBytesPerDay: 69611520,
        cumulative30dBytes: 2088345600,
        cumulative90dBytes: 6265036800,
    });
});

test('2x load doubles arrivals, workers, RAM and storage but keeps the per-run CPU cost', () => {
    const model = capacityModel(pricedInput());
    const double = model.double;
    assert.deepEqual(double, {
        scale: 2,
        arrivalRatePerSecond: 1,
        serviceSeconds: 8,
        operationsPerDay: 86400,
        submitOperationsPerDay: 34560,
        runOperationsPerDay: 51840,
        peakConcurrentRuns: 8,
        slotsPerWorker: 2,
        workersRequired: 4,
        submitCpuSecondsPerDay: 69120,
        runCpuSecondsPerDay: 311040,
        retryExtraRunsPerDay: 400,
        retryCpuSecondsPerDay: 1760,
        totalCpuSecondsPerDay: 381920,
        cpuSecondsPerCompletedRun: 4.42,
        sourceBytesPerCompletedRun: 800,
        workerRamMbTotal: 2048,
        baseRamMb: 2048,
        totalRamMb: 4096,
        recordBytesPerDay: 69120000,
        revisionBytesPerDay: 491520,
        primaryBytesPerDay: 69611520,
        backupMultiplier: 2,
        backupBytesPerDay: 69611520,
        totalBytesPerDay: 139223040,
        cumulative30dBytes: 4176691200,
        cumulative90dBytes: 12530073600,
    });
    assert.equal(model.double.cumulative30dBytes, model.base.cumulative30dBytes * 2);
    assert.equal(model.double.cumulative90dBytes, model.base.cumulative90dBytes * 2);
    assert.equal(model.double.totalCpuSecondsPerDay - model.double.retryCpuSecondsPerDay, 380160);
});

test('retry overhead is errors × retries at the weighted mean CPU per operation', () => {
    const model = capacityModel(baseInput());
    // 0.4 × 2 s + 0.6 × 6 s = 4.4 s weighted mean.
    assert.equal(model.base.retryExtraRunsPerDay, 100 * 2);
    // 200 × 4.4 s = 880 s; the model rounds to 3 decimals, so 880.0000000000001 cannot leak.
    assert.equal(model.base.retryCpuSecondsPerDay, 880);
    assert.equal(model.base.totalCpuSecondsPerDay - model.base.retryCpuSecondsPerDay, 190080);
    assert.equal(model.base.cpuSecondsPerCompletedRun, 4.42);

    const noRetries = capacityModel(
        baseInput({ workload: { ...baseInput().workload, errorsPerDay: 0, retriesPerError: 0 } }),
    );
    assert.equal(noRetries.base.retryExtraRunsPerDay, 0);
    assert.equal(noRetries.base.totalCpuSecondsPerDay, 190080);
});

test('capacity model rejects missing, negative and zero-denominator inputs by field name', () => {
    const cases = [
        [{ workload: { arrivalRatePerSecond: 0 } }, 'workload.arrivalRatePerSecond'],
        [{ workload: { arrivalRatePerSecond: undefined } }, 'workload.arrivalRatePerSecond'],
        [{ workload: { serviceSeconds: 0 } }, 'workload.serviceSeconds'],
        [{ workload: { submitShare: 1.5 } }, 'workload.submitShare'],
        [{ workers: { slotsPerWorker: 1.5 } }, 'workers.slotsPerWorker'],
        [{ workers: { workerRamMb: -512 } }, 'workers.workerRamMb'],
        [{ storage: { backupMultiplier: 0.5 } }, 'storage.backupMultiplier'],
        [{ cost: { cpuSecondUsd: -0.1 } }, 'cost.cpuSecondUsd'],
        [{ cost: { fixedMonthlyUsd: Number.NaN } }, 'cost.fixedMonthlyUsd'],
    ];
    for (const [patch, field] of cases) {
        const section = Object.keys(patch)[0];
        const input = baseInput();
        if (section === 'workload' || section === 'workers' || section === 'storage' || section === 'cost') {
            input[section] = { ...input[section], ...patch[section] };
        }
        assert.throws(
            () => capacityModel(input),
            (error) => error instanceof TypeError && error.message.includes(field),
            `${field} must be rejected`,
        );
    }
    assert.throws(() => capacityModel(baseInput({ contractVersion: 99 })), /contractVersion must be 1/);
    assert.throws(() => capacityModel([]), /input must be a JSON object/);
});

// --- money gating ------------------------------------------------------------

test('without unit prices every money field is null and the reason is explicit', () => {
    const model = capacityModel(baseInput());
    assert.equal(model.cost.base.status, 'NOT_PRICED');
    assert.equal(model.cost.base.reason, 'unit-prices-not-supplied');
    assert.equal(model.cost.base.monthlyCostUsd, null);
    assert.equal(model.cost.base.usdPerCompletedRun, null);
    assert.equal(model.cost.base.subtotalsUsdPerMonth, null);
    assert.deepEqual(model.cost.base.missingPriceFields, [
        'cpuSecondUsd',
        'workerHourUsd',
        'ramGbMonthUsd',
        'storageGbMonthUsd',
        'monitoringMonthlyUsd',
        'fixedMonthlyUsd',
    ]);
    assert.equal(model.cost.double.monthlyCostUsd, null);
});

test('one missing price keeps the total null instead of zero-filling it', () => {
    const cost = { ...PRICES };
    delete cost.fixedMonthlyUsd;
    const model = capacityModel(baseInput({ cost }));
    assert.equal(model.cost.base.monthlyCostUsd, null);
    assert.equal(model.cost.base.reason, 'unit-prices-not-supplied');
    assert.deepEqual(model.cost.base.missingPriceFields, ['fixedMonthlyUsd']);
    // A supplied 0 price is real information, so it prices the model with a 0 subtotal.
    const zeroMonitoring = capacityModel(baseInput({ cost: { ...PRICES, monitoringMonthlyUsd: 0 } }));
    assert.equal(zeroMonitoring.cost.base.status, 'PRICED');
    assert.equal(zeroMonitoring.cost.base.subtotalsUsdPerMonth.monitoring, 0);
    assert.equal(zeroMonitoring.cost.base.monthlyCostUsd, 336.73);
});

test('all unit prices supplied produce the exact monthly and per-run cost', () => {
    const model = capacityModel(pricedInput());
    const base = model.cost.base;
    assert.equal(base.status, 'PRICED');
    assert.equal(base.reason, null);
    assert.deepEqual(base.missingPriceFields, []);
    assert.deepEqual(base.subtotalsUsdPerMonth, {
        // 190 960 s/day × 30 × 0.00005
        cpu: 286.44,
        // 2 workers × 730 h × 0.02
        workers: 29.2,
        // 3 072 MiB / 1024 × 3
        ram: 9,
        // 69 611 520 B/day × 30 / 1e9 × 1
        storage: 2.09,
        monitoring: 5,
        fixed: 10,
    });
    assert.equal(base.monthlyCostUsd, 341.73);
    // 341.7283456 / (43 200 × 30) = 0.000263... -> 6 decimal places
    assert.equal(base.usdPerCompletedRun, 0.000264);

    const double = model.cost.double;
    assert.deepEqual(double.subtotalsUsdPerMonth, {
        cpu: 572.88,
        workers: 58.4,
        ram: 12,
        storage: 4.18,
        monitoring: 5,
        fixed: 10,
    });
    assert.equal(double.monthlyCostUsd, 662.46);
    assert.equal(double.usdPerCompletedRun, 0.000256);
});

// --- O1 budgets --------------------------------------------------------------

test('one sample can PASS one budget while unmeasured metrics stay NOT_RUN', () => {
    const result = evaluateBudgets({ lcpMs: 2100 });
    const byMetric = Object.fromEntries(result.metrics.map((entry) => [entry.metric, entry]));
    assert.equal(byMetric.lcpMs.status, 'PASS');
    assert.equal(byMetric.lcpMs.reason, 'within-budget:lcpMs');
    assert.equal(byMetric.lcpMs.threshold, PERFORMANCE_BUDGETS.lcpMs.threshold);
    assert.equal(byMetric.inpMs.status, 'NOT_RUN');
    assert.equal(byMetric.inpMs.reason, 'missing-input:inpMs');
    assert.equal(result.counts.PASS, 1);
    assert.equal(result.counts.FAIL, 0);
    assert.equal(result.counts.NOT_RUN, BUDGET_METRICS.length - 1);
    assert.equal(result.overall, 'NOT_RUN');
});

test('a sample over the threshold FAILS and the exact threshold is still allowed', () => {
    const atLimit = evaluateBudgets({ submitConfirmP95Ms: 750 });
    const over = evaluateBudgets({ submitConfirmP95Ms: 750.01 });
    const lcpAtLimit = evaluateBudgets({ lcpMs: 2500 });
    const lcpOver = evaluateBudgets({ lcpMs: 2500.01 });
    const assertStatus = (result, metric, status) => {
        const entry = result.metrics.find((item) => item.metric === metric);
        assert.equal(entry.status, status, `${metric} measured ${entry.measured}`);
    };
    assertStatus(atLimit, 'submitConfirmP95Ms', 'PASS');
    assertStatus(over, 'submitConfirmP95Ms', 'FAIL');
    assertStatus(lcpAtLimit, 'lcpMs', 'PASS');
    assertStatus(lcpOver, 'lcpMs', 'FAIL');
    assert.equal(over.overall, 'FAIL');
    assert.equal(over.counts.FAIL, 1);
});

test('a missing, NaN, infinite or negative sample can never be PASS', () => {
    const empty = evaluateBudgets({});
    assert.equal(empty.overall, 'NOT_RUN');
    for (const entry of empty.metrics) {
        assert.equal(entry.status, 'NOT_RUN', entry.metric);
        assert.equal(entry.measured, null, entry.metric);
    }
    const bad = evaluateBudgets({ inpMs: Number.NaN, cls: Infinity, apiReadP95Ms: -1, lcpMs: 'fast' });
    for (const entry of bad.metrics) {
        assert.notEqual(entry.status, 'PASS', `${entry.metric} must not PASS without a finite sample`);
    }
    assert.equal(bad.counts.PASS, 0);
    for (const metric of ['inpMs', 'cls', 'apiReadP95Ms', 'lcpMs']) {
        const entry = bad.metrics.find((item) => item.metric === metric);
        assert.equal(entry.reason, `invalid-sample:${metric}`);
    }
    // Every PASS the model can ever emit carries a finite measurement.
    for (const entry of evaluateBudgets({ lcpMs: 100, inpMs: 100, cls: 0.01 }).metrics) {
        if (entry.status === 'PASS') assert.ok(Number.isFinite(entry.measured), entry.metric);
    }
});

test('a measured metric without an approved threshold is reported, never graded', () => {
    const result = evaluateBudgets({ queueEndToEndP95Ms: 1860.46 });
    const entry = result.metrics.find((item) => item.metric === 'queueEndToEndP95Ms');
    assert.equal(entry.measured, 1860.46);
    assert.equal(entry.threshold, null);
    assert.equal(entry.status, 'NOT_RUN');
    assert.equal(entry.reason, 'threshold-not-approved:queueEndToEndP95Ms');
    assert.equal(result.overall, 'NOT_RUN');
});

test('an unknown metric name is rejected without echoing the supplied key', () => {
    assert.throws(
        () => evaluateBudgets({ [CANARY]: 1 }),
        (error) => error instanceof TypeError && /unknown metric name/.test(error.message) && !error.message.includes(CANARY),
    );
    assert.throws(() => evaluateBudgets([]), /measurements must be an object/);
    assert.equal(new Set(BUDGET_METRICS).size, BUDGET_METRICS.length);
    for (const metric of BUDGET_METRICS) {
        assert.ok(PERFORMANCE_BUDGETS[metric], metric);
        assert.ok(PERFORMANCE_BUDGETS[metric].unit, metric);
    }
    assert.equal(PERFORMANCE_BUDGETS.queueOldestTaskAgeSeconds.threshold, 600);
    assert.equal(PERFORMANCE_BUDGETS.queueRecoveryMinutes.threshold, 10);
});

// --- bundles -----------------------------------------------------------------

async function tempDir(t) {
    await mkdir(TEMP_ROOT, { recursive: true });
    const dir = await mkdtemp(join(TEMP_ROOT, 'codenavi-capacity-'));
    t.after(async () => {
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });
    return dir;
}

async function writeFileExclusive(file, content) {
    await writeFile(file, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    return file;
}

test('measureBundles reports antdChunk, entryModule and cssAssets as separate scopes', async (t) => {
    const dir = await tempDir(t);
    const dist = join(dir, 'dist');
    await mkdir(join(dist, 'nested'), { recursive: true });
    await mkdir(join(dir, 'src', 'styles'), { recursive: true });
    await mkdir(join(dir, 'src', 'app'), { recursive: true });
    const repeat = 'a'.repeat(1024);
    const oneCss = ':root{--a:1;}\n';
    const twoCss = '.a{color:red;}\n'.repeat(8);
    const entryText = 'import "./x.mjs";\n'.repeat(32);
    await writeFileExclusive(join(dist, 'a.js'), repeat);
    await writeFileExclusive(join(dist, 'b.css'), 'hello world '.repeat(64));
    await writeFileExclusive(join(dist, 'nested', 'c.js'), 'x');
    await writeFileExclusive(join(dist, 'notes.txt'), 'ignored');
    await writeFileExclusive(join(dist, 'a.js.map'), '{"ignored":true}');
    // Deliberately NOT src/main.mjs: the entry must come from index.html's module script, not a
    // hardcoded path. The old name is absent, so a hardcoded implementation would fail here.
    await writeFileExclusive(join(dir, 'src', 'app', 'shell.mjs'), entryText);
    await writeFileExclusive(join(dir, 'src', 'styles', 'one.css'), oneCss);
    await writeFileExclusive(join(dir, 'src', 'styles', 'two.css'), twoCss);
    await writeFileExclusive(
        join(dir, 'index.html'),
        [
            '<!doctype html>',
            '<link rel="stylesheet" href="https://fonts.example.invalid/css2">',
            '<link rel="icon" href="data:image/svg+xml,x">',
            '<link rel="stylesheet" href="/codenavi/src/styles/one.css">',
            '<link rel="stylesheet" href="src/styles/two.css">',
            '<script type="module" src="/codenavi/src/app/shell.mjs"></script>',
        ].join('\n') + '\n',
    );

    const first = measureBundles(dist);
    const second = measureBundles(dist);
    assert.deepEqual(first, second, 'measuring the same directory twice is deterministic');

    const antd = first.scopes.antdChunk;
    assert.equal(antd.assetCount, 3);
    assert.deepEqual(
        antd.assets.map((asset) => asset.path),
        ['antdChunk/a.js', 'antdChunk/b.css', 'antdChunk/nested/c.js'],
    );
    const a = antd.assets.find((asset) => asset.path === 'antdChunk/a.js');
    assert.equal(a.rawBytes, 1024);
    // Known in-test buffer: Node 24 zlib level 9 on 1 024 identical ASCII bytes.
    assert.equal(a.gzipBytes, gzipSync(Buffer.from(repeat), { level: 9 }).length);
    assert.equal(a.gzipBytes, 29);
    const b = antd.assets.find((asset) => asset.path === 'antdChunk/b.css');
    assert.equal(b.rawBytes, 768);
    assert.equal(b.gzipBytes, gzipSync(Buffer.from('hello world '.repeat(64), 'utf8'), { level: 9 }).length);
    assert.ok(b.gzipBytes < b.rawBytes, 'a compressible bundle must shrink');
    assert.deepEqual(antd.totals, {
        rawBytes: 1024 + 768 + 1,
        gzipBytes: antd.assets.reduce((sum, asset) => sum + asset.gzipBytes, 0),
    });
    assert.deepEqual(antd.largestAsset, a);

    const entry = first.scopes.entryModule;
    assert.equal(entry.present, true);
    assert.equal(entry.missingInput, null);
    assert.equal(entry.declaredSrc, '/codenavi/src/app/shell.mjs', 'the entry is parsed from index.html');
    assert.equal(entry.path, 'entryModule/src/app/shell.mjs');
    assert.equal(entry.rawBytes, Buffer.byteLength(entryText));
    assert.equal(entry.gzipBytes, gzipSync(Buffer.from(entryText, 'utf8'), { level: 9 }).length);

    const css = first.scopes.cssAssets;
    assert.equal(css.assetCount, 2);
    assert.deepEqual(
        css.assets.map((asset) => asset.path),
        ['cssAssets/src/styles/one.css', 'cssAssets/src/styles/two.css'],
    );
    assert.equal(css.totals.rawBytes, Buffer.byteLength(oneCss) + Buffer.byteLength(twoCss));
    assert.equal(css.externalStylesheetCount, 1, 'the Google Fonts href is external, not a local asset');
    assert.deepEqual(css.missingReferences, []);
    assert.equal(css.missingInput, null);

    assert.equal(first.assetCount, antd.assetCount + 1 + css.assetCount);
    assert.deepEqual(first.totals, {
        rawBytes: antd.totals.rawBytes + entry.rawBytes + css.totals.rawBytes,
        gzipBytes: antd.totals.gzipBytes + entry.gzipBytes + css.totals.gzipBytes,
    });
    // The import graph is never resolved: the real CSS payload of the facade files and the
    // route-level payload stay NOT_RUN with the missing input named.
    assert.deepEqual(
        first.notMeasured.map((item) => item.metric),
        ['fullFirstLoadGraph', 'routeLevelPayload', 'themeBootScript'],
    );
    assert.equal(first.notMeasured[0].missingInput, 'es-import-graph-not-resolved');
    assert.equal(first.notMeasured[1].missingInput, 'route-level-payload-not-measured');

    assert.throws(() => measureBundles(join(dir, 'missing')), /not readable/);
    assert.throws(() => measureBundles(join(dist, 'a.js')), /must be a directory/);
});

test('a dist without index.html or an entry reports NOT_RUN instead of guessing', async (t) => {
    const dir = await tempDir(t);
    const dist = join(dir, 'dist');
    await mkdir(dist, { recursive: true });
    await writeFileExclusive(join(dist, 'only.js'), 'y'.repeat(32));
    const measured = measureBundles(dist);
    assert.equal(measured.scopes.antdChunk.assetCount, 1);
    assert.equal(measured.scopes.entryModule.present, false);
    assert.equal(measured.scopes.entryModule.rawBytes, null);
    assert.equal(measured.scopes.entryModule.gzipBytes, null);
    assert.equal(measured.scopes.entryModule.missingInput, 'index.html');
    assert.equal(measured.scopes.cssAssets.assetCount, 0);
    assert.equal(measured.scopes.cssAssets.missingInput, 'index.html');
    assert.deepEqual(measured.scopes.cssAssets.totals, { rawBytes: 0, gzipBytes: 0 });
    for (const item of measured.notMeasured) assert.ok(item.missingInput, `${item.metric} must name its missing input`);

    await writeFileExclusive(
        join(dir, 'index.html'),
        '<link rel="stylesheet" href="/codenavi/src/styles/ghost.css">\n',
    );
    const withHtml = measureBundles(dist);
    assert.equal(withHtml.scopes.cssAssets.missingInput, null);
    assert.equal(withHtml.scopes.cssAssets.assetCount, 0);
    assert.deepEqual(withHtml.scopes.cssAssets.missingReferences, ['/codenavi/src/styles/ghost.css']);
    assert.equal(withHtml.scopes.entryModule.present, false);
    assert.equal(withHtml.scopes.entryModule.missingInput, 'index.html:script[type=module][src]');

    await writeFile(
        join(dir, 'index.html'),
        '<link rel="stylesheet" href="/codenavi/src/styles/ghost.css">\n<script type="module" src="/codenavi/src/app/shell.mjs"></script>\n',
        { encoding: 'utf8', mode: 0o600 },
    );
    const withEntryHref = measureBundles(dist);
    assert.equal(withEntryHref.scopes.entryModule.present, false);
    assert.equal(withEntryHref.scopes.entryModule.missingInput, '/codenavi/src/app/shell.mjs');
    assert.equal(withEntryHref.scopes.entryModule.declaredSrc, '/codenavi/src/app/shell.mjs');
});

test('the 10% bundle rule holds exactly at its boundary', () => {
    const makeReport = (rawBytes, gzipBytes) => ({
        assetCount: 1,
        assets: [{ scope: 'antdChunk', path: 'antdChunk/main.js', rawBytes, gzipBytes }],
        totals: { rawBytes, gzipBytes },
        largestAsset: { scope: 'antdChunk', path: 'antdChunk/main.js', rawBytes, gzipBytes },
    });
    const exactlyTen = compareBundles(makeReport(10000, 5000), makeReport(11000, 5500));
    assert.equal(exactlyTen.needsExplanation, false, 'exactly +10.0% is allowed');
    assert.equal(exactlyTen.totals.rawIncreasePercent, 10);
    assert.equal(exactlyTen.totals.gzipIncreasePercent, 10);
    assert.equal(exactlyTen.assets[0].needsExplanation, false);

    const tenOhOne = compareBundles(makeReport(10000, 5000), makeReport(11001, 5050));
    assert.equal(tenOhOne.totals.rawIncreasePercent, 10.01);
    assert.equal(tenOhOne.totals.needsExplanation, true, '+10.01% needs an explanation');
    assert.equal(tenOhOne.assets[0].needsExplanation, true);

    const gzipOnly = compareBundles(makeReport(10000, 5000), makeReport(10000, 5550));
    assert.equal(gzipOnly.totals.rawIncreasePercent, 0);
    assert.equal(gzipOnly.totals.gzipIncreasePercent, 11);
    assert.equal(gzipOnly.needsExplanation, true, 'gzip growth above 10% counts even when raw is flat');

    const shrink = compareBundles(makeReport(10000, 5000), makeReport(9000, 4000));
    assert.equal(shrink.needsExplanation, false);
    assert.equal(shrink.totals.rawIncreasePercent, -10);
});

test('added and removed assets never fake a percentage, and an empty baseline is flagged', () => {
    const before = {
        assetCount: 1,
        assets: [{ scope: 'antdChunk', path: 'antdChunk/old.js', rawBytes: 100, gzipBytes: 50 }],
        totals: { rawBytes: 100, gzipBytes: 50 },
        largestAsset: { scope: 'antdChunk', path: 'antdChunk/old.js', rawBytes: 100, gzipBytes: 50 },
    };
    const after = {
        assetCount: 1,
        assets: [{ scope: 'antdChunk', path: 'antdChunk/new.js', rawBytes: 300, gzipBytes: 150 }],
        totals: { rawBytes: 300, gzipBytes: 150 },
        largestAsset: { scope: 'antdChunk', path: 'antdChunk/new.js', rawBytes: 300, gzipBytes: 150 },
    };
    const comparison = compareBundles(before, after);
    assert.deepEqual(
        comparison.assets.map((asset) => `${asset.path}:${asset.status}`),
        ['antdChunk/new.js:added', 'antdChunk/old.js:removed'],
    );
    for (const asset of comparison.assets) {
        assert.equal(asset.rawIncreasePercent, null, `${asset.path} has no comparable baseline`);
        assert.equal(asset.gzipIncreasePercent, null);
        assert.equal(asset.needsExplanation, false);
    }
    assert.equal(comparison.totals.rawIncreasePercent, 200);
    assert.equal(comparison.needsExplanation, true);

    const emptyBefore = { assetCount: 0, assets: [], totals: { rawBytes: 0, gzipBytes: 0 }, largestAsset: null };
    const fromNothing = compareBundles(emptyBefore, after);
    assert.equal(fromNothing.totals.rawIncreasePercent, null, '0 -> n has no finite percentage');
    assert.equal(fromNothing.needsExplanation, true, 'growing from an empty baseline still needs an explanation');
    assert.throws(() => compareBundles({}, after), /assets array/);
});

test('the real web build reports all three scopes when the build output is present', (t) => {
    if (!existsSync(REAL_DIST)) {
        t.diagnostic('apps/web/dist is absent; run `npm run build:web` to obtain real bundle numbers');
        return;
    }
    const measured = measureBundles(REAL_DIST);
    const antd = measured.scopes.antdChunk;
    assert.ok(antd.assetCount >= 1, 'the built dist must contain at least one .js asset');
    assert.ok(antd.totals.rawBytes > 0);
    assert.ok(antd.totals.gzipBytes > 0 && antd.totals.gzipBytes < antd.totals.rawBytes);
    assert.equal(measured.scopes.entryModule.present, true, 'apps/web/src/main.mjs must be measurable');
    assert.ok(measured.scopes.entryModule.rawBytes > 0);
    assert.match(
        measured.scopes.entryModule.declaredSrc,
        /^\/codenavi\/src\/main\.mjs$/,
        'the entry is parsed from index.html, not hardcoded',
    );
    assert.ok(measured.scopes.cssAssets.assetCount >= 1, 'index.html must declare at least one local stylesheet');
    assert.deepEqual(measured.scopes.cssAssets.missingReferences, []);
    assert.equal(
        measured.assetCount,
        antd.assetCount + 1 + measured.scopes.cssAssets.assetCount,
        'the flat list is the union of the three scopes',
    );
});

// --- catalog cache audit (O4 item 2) -----------------------------------------

test('cache scope: domain:user key, 30 s/15 s TTLs, LRU 24 and mutation invalidation are covered', async () => {
    globalThis.location = {
        pathname: '/codenavi/',
        href: 'http://localhost/codenavi/',
        origin: 'http://localhost',
    };
    const { setSession } = await import('../../apps/web/src/core/state/state.mjs');
    const cache = await import('../../apps/web/src/core/http/catalog-cache.mjs');

    assert.equal(cache.CATALOG_TTL_MS, 30_000);
    assert.equal(cache.PROBLEM_TTL_MS, 15_000);
    for (const exported of ['invalidateCatalog', 'invalidateProblem', 'updateCatalogItem', 'getCatalogVersion', 'fetchAllProblems', 'fetchProblemCached', 'prefetchProblem']) {
        assert.equal(typeof cache[exported], 'function', `${exported} must stay callable`);
    }

    let calls = 0;
    globalThis.fetch = async () => {
        calls += 1;
        return new Response(JSON.stringify({ items: [{ problemId: 1 }], total: 1, page: 1, pageSize: 100 }), {
            status: 200,
            headers: { 'content-type': 'application/json; charset=utf-8' },
        });
    };

    setSession({ domainId: 'd1', user: { id: 7 } });
    cache.invalidateCatalog();
    await cache.fetchAllProblems();
    assert.equal(calls, 1, 'one bounded page for the whole catalog');

    const versionBefore = cache.getCatalogVersion();
    await cache.fetchAllProblems();
    assert.equal(calls, 1, 'a second read inside the TTL is a cache hit');
    assert.equal(cache.getCatalogVersion(), versionBefore, 'a cache hit does not bump the version');

    setSession({ domainId: 'd1', user: { id: 8 } });
    await cache.fetchAllProblems();
    assert.equal(calls, 2, 'another account in the same domain never reuses the previous catalog');

    setSession({ domainId: 'd2', user: { id: 8 } });
    await cache.fetchAllProblems();
    assert.equal(calls, 3, 'another domain never reuses the previous catalog');

    cache.invalidateCatalog();
    assert.ok(cache.getCatalogVersion() > versionBefore, 'mutation invalidation bumps the version');
    await cache.fetchAllProblems();
    assert.equal(calls, 4, 'mutation invalidation forces a refetch');

    const source = readFileSync(CACHE_MODULE, 'utf8');
    assert.ok(source.includes('return `${domainId}:${userId}`;'), 'the shared key is domain:user');
    assert.ok(source.includes('return \'anonymous\';'), 'an unauthenticated client gets its own scoped key');
    assert.ok(source.includes('const PROBLEM_CACHE_MAX = 24;'), 'the problem-detail LRU cap is 24');
    assert.ok(source.includes('trimCache(problemCache, PROBLEM_CACHE_MAX)'), 'the LRU evicts above the cap');
    assert.ok(source.includes('Date.now() - cachedAt >= CATALOG_TTL_MS'), 'catalog expiry uses the exported TTL');
    assert.ok(source.includes('Date.now() - existing.at < PROBLEM_TTL_MS'), 'problem expiry uses the exported TTL');
    assert.ok(source.includes('const sessionChanged = cachedCatalogKey !== null && cachedCatalogKey !== key;'));
    assert.match(source, /if \(sessionChanged\)[\s\S]*?problemCache\.clear\(\);/, 'a session change clears problem details');
    assert.ok(source.includes('function invalidateCatalog()'), 'mutations can drop the shared catalog');
    assert.ok(source.includes('for (const key of problemCache.keys())'), 'invalidateProblem targets one entry');

    // O4 also requires invalidation on permission, language, revision and contest state. The
    // module implements none of them today: that is a recorded NOT_COVERED gap in
    // plans/261226-1624-codenavi-judge-roadmap/reports/performance-capacity.md, never a
    // desired behaviour. When the wiring lands, update the report and this assertion.
    const lower = source.toLowerCase();
    for (const trigger of CACHE_INVALIDATION_TRIGGERS.filter((name) => name !== 'mutation' && name !== 'session-account')) {
        const needle = trigger === 'revision' ? 'revisionid' : trigger === 'contest-state' ? 'contest' : trigger;
        assert.equal(lower.includes(needle), false, `${trigger} invalidation is still NOT_COVERED; update the report when it lands`);
    }
});

// --- CLI ---------------------------------------------------------------------

function runCli(args, env = process.env) {
    return spawnSync(process.execPath, [SCRIPT, ...args], {
        encoding: 'utf8',
        timeout: 60000,
        env: { ...env, CODENAVI_CAPACITY_CANARY: CANARY },
    });
}

function pricedFixture(extra = {}) {
    return {
        ...pricedInput(),
        measurements: { lcpMs: 2400, cls: 0.05 },
        ...extra,
    };
}

test('CLI: a valid input prints deterministic JSON with report, budgets and capacity', async (t) => {
    const dir = await tempDir(t);
    const file = await writeFileExclusive(join(dir, 'input-priced.json'), `${JSON.stringify(pricedFixture(), null, 2)}\n`);
    const first = runCli(['--input', file]);
    assert.equal(first.status, 0, first.stderr);
    const report = JSON.parse(first.stdout);
    assert.equal(report.event, 'capacity-budget');
    assert.equal(report.contractVersion, CONTRACT_VERSION);
    assert.equal(report.bundles, null, 'no --bundles means no bundle section');
    assert.equal(report.capacity.base.peakConcurrentRuns, 4);
    assert.equal(report.capacity.double.workersRequired, 4);
    assert.equal(report.capacity.cost.base.monthlyCostUsd, 341.73);
    assert.equal(report.budgets.counts.PASS, 2);
    assert.equal(report.budgets.metrics.find((item) => item.metric === 'inpMs').status, 'NOT_RUN');

    const second = runCli(['--input', file]);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(second.stdout, first.stdout, 'two runs over the same input must print identical bytes');

    const text = runCli(['--input', file, '--format', 'text']);
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout, /overall: NOT_RUN/);
    assert.match(text.stdout, /workersRequired: 2 \/ 4/);
});

test('CLI: --bundles measures a real directory and an unreadable one is a usage error', async (t) => {
    const dir = await tempDir(t);
    const file = await writeFileExclusive(join(dir, 'input.json'), `${JSON.stringify(pricedFixture())}\n`);
    const dist = join(dir, 'dist');
    await mkdir(join(dist, 'nested'), { recursive: true });
    await mkdir(join(dir, 'src', 'styles'), { recursive: true });
    await writeFileExclusive(join(dist, 'main.js'), 'console.log(1);\n'.repeat(64));
    await writeFileExclusive(join(dir, 'src', 'main.mjs'), 'import "./app.mjs";\n');
    await writeFileExclusive(join(dir, 'src', 'styles', 'one.css'), '.a{color:red;}\n');
    await writeFileExclusive(
        join(dir, 'index.html'),
        '<link rel="stylesheet" href="/codenavi/src/styles/one.css">\n<script type="module" src="/codenavi/src/main.mjs"></script>\n',
    );

    const measured = runCli(['--input', file, '--bundles', dist]);
    assert.equal(measured.status, 0, measured.stderr);
    const report = JSON.parse(measured.stdout);
    assert.equal(report.bundles.measured.scopes.antdChunk.assetCount, 1);
    assert.deepEqual(
        report.bundles.measured.scopes.antdChunk.assets.map((asset) => asset.path),
        ['antdChunk/main.js'],
    );
    assert.ok(report.bundles.measured.scopes.antdChunk.totals.gzipBytes < report.bundles.measured.scopes.antdChunk.totals.rawBytes);
    assert.equal(report.bundles.measured.scopes.entryModule.present, true);
    assert.ok(report.bundles.measured.scopes.entryModule.rawBytes > 0);
    assert.deepEqual(
        report.bundles.measured.scopes.cssAssets.assets.map((asset) => asset.path),
        ['cssAssets/src/styles/one.css'],
    );
    assert.equal(report.bundles.measured.notMeasured.length, 3);
    assert.equal(report.bundles.previous, null);
    assert.equal(report.bundles.comparison, null);

    const missing = runCli(['--input', file, '--bundles', join(dir, 'no-dist')]);
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /bundles/);
    assert.equal(missing.stdout, '');
});

test('CLI: an unresolved stylesheet or module entry exits 2 instead of printing partial totals', async (t) => {
    const dir = await tempDir(t);
    const file = await writeFileExclusive(join(dir, 'input.json'), `${JSON.stringify(pricedFixture())}\n`);
    const dist = join(dir, 'dist');
    await mkdir(dist, { recursive: true });
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFileExclusive(join(dist, 'main.js'), 'console.log(1);\n'.repeat(64));
    await writeFileExclusive(join(dir, 'src', 'entry.mjs'), 'import "./app.mjs";\n');
    await writeFileExclusive(join(dir, 'src', 'ok.css'), '.b{color:blue;}\n');
    const writeIndex = (markup) => writeFile(join(dir, 'index.html'), markup, { encoding: 'utf8', mode: 0o600 });

    // Complete root: the only shape allowed to exit 0.
    await writeIndex(
        '<link rel="stylesheet" href="/codenavi/src/ok.css">\n<script type="module" src="/codenavi/src/entry.mjs"></script>\n',
    );
    const completeRun = runCli(['--input', file, '--bundles', dist]);
    assert.equal(completeRun.status, 0, completeRun.stderr);
    assert.equal(JSON.parse(completeRun.stdout).bundles.measured.scopes.cssAssets.assetCount, 1);

    // A local stylesheet that does not resolve must stop the run and name the href.
    await writeIndex(
        '<link rel="stylesheet" href="/codenavi/src/ghost.css">\n<script type="module" src="/codenavi/src/entry.mjs"></script>\n',
    );
    const missingCss = runCli(['--input', file, '--bundles', dist]);
    assert.equal(missingCss.status, 2);
    assert.equal(missingCss.stdout, '', 'no partial totals are printed as if complete');
    assert.match(missingCss.stderr, /stylesheet missing: \/codenavi\/src\/ghost\.css/);

    // No module script at all.
    await writeIndex('<link rel="stylesheet" href="/codenavi/src/ok.css">\n');
    const noModule = runCli(['--input', file, '--bundles', dist]);
    assert.equal(noModule.status, 2);
    assert.match(noModule.stderr, /index\.html:script\[type=module\]\[src\]/);
    assert.equal(noModule.stdout, '');

    // Module script declared but the file is absent.
    await writeIndex(
        '<link rel="stylesheet" href="/codenavi/src/ok.css">\n<script type="module" src="/codenavi/src/absent.mjs"></script>\n',
    );
    const absentEntry = runCli(['--input', file, '--bundles', dist]);
    assert.equal(absentEntry.status, 2);
    assert.match(absentEntry.stderr, /module entry missing: \/codenavi\/src\/absent\.mjs/);
    assert.equal(absentEntry.stdout, '');
});

test('CLI: invalid input exits 2 and names the offending field', async (t) => {
    const dir = await tempDir(t);
    const valid = pricedFixture();
    const cases = [
        ['missing-service', { ...valid, workload: { ...valid.workload, serviceSeconds: undefined } }, 'workload.serviceSeconds'],
        ['zero-arrival', { ...valid, workload: { ...valid.workload, arrivalRatePerSecond: 0 } }, 'workload.arrivalRatePerSecond'],
        ['negative-ram', { ...valid, workers: { ...valid.workers, workerRamMb: -1 } }, 'workers.workerRamMb'],
        ['fraction-slots', { ...valid, workers: { ...valid.workers, slotsPerWorker: 1.5 } }, 'workers.slotsPerWorker'],
        ['bad-multiplier', { ...valid, storage: { ...valid.storage, backupMultiplier: 0 } }, 'storage.backupMultiplier'],
        ['negative-price', { ...valid, cost: { ...valid.cost, cpuSecondUsd: -1 } }, 'cost.cpuSecondUsd'],
        ['bad-version', { ...valid, contractVersion: 7 }, 'contractVersion'],
    ];
    for (const [name, payload, field] of cases) {
        const file = await writeFileExclusive(join(dir, `${name}.json`), `${JSON.stringify(payload)}\n`);
        const run = runCli(['--input', file]);
        assert.equal(run.status, 2, `${name}: ${run.stderr}`);
        assert.ok(run.stderr.includes(field), `${name} must name ${field}: ${run.stderr}`);
        assert.equal(run.stdout, '');
        assert.equal(run.stderr.includes(CANARY), false);
    }

    const broken = await writeFileExclusive(join(dir, 'broken.json'), '{"workload": ');
    assert.equal(runCli(['--input', broken]).status, 2);
    assert.equal(runCli(['--input', join(dir, 'absent.json')]).status, 2);
    assert.equal(runCli([]).status, 2);
    assert.equal(runCli(['--input']).status, 2);
    assert.equal(runCli(['--format', 'json']).status, 2);
    assert.equal(runCli(['--input', join(dir, 'x.json'), '--format', 'yaml']).status, 2);
    assert.equal(runCli(['--nope', join(dir, 'x.json')]).status, 2);
});

test('CLI: refuses environment files before any read and never echoes a fixture canary', async (t) => {
    const dir = await tempDir(t);
    // A path named like an environment file is refused on the name alone, so the guard runs
    // before stat/read; no `.env*` file is created by this suite.
    const refused = runCli(['--input', join(dir, '.env.staging')]);
    assert.equal(refused.status, 2, refused.stderr);
    assert.match(refused.stderr, /refusing to read environment files/);
    assert.equal(refused.stderr.includes('not readable'), false, 'the guard must run before any read attempt');
    assert.equal(refused.stdout, '');

    const canaryFixture = {
        ...pricedFixture(),
        note: CANARY,
        evidenceUrl: CANARY,
        cost: { ...pricedFixture().cost, apiKey: CANARY },
    };
    const file = await writeFileExclusive(join(dir, 'canary.json'), `${JSON.stringify(canaryFixture)}\n`);
    const run = runCli(['--input', file]);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(JSON.parse(run.stdout).capacity.cost.base.monthlyCostUsd, 341.73);
    assert.equal(run.stdout.includes(CANARY), false, 'unknown fields are ignored, never echoed');
    assert.equal(run.stderr.includes(CANARY), false);
    assert.equal(run.stdout.includes(dir), false, 'no host path is echoed');

    // The script itself proves the privacy claim: builtin-only imports, no env read, and a
    // refusal for any `.env*` input name.
    const source = readFileSync(SCRIPT, 'utf8');
    assert.equal(source.includes('process.env'), false, 'the model must not read environment variables');
    const imports = [...source.matchAll(/^import\s+.*?from\s+'([^']+)';$/gm)].map((match) => match[1]);
    assert.ok(imports.length >= 3);
    for (const specifier of imports) assert.match(specifier, /^node:/, `unexpected dependency: ${specifier}`);
    assert.match(source, /\^\\\.env\(\?:\$\|\\\.\)/i, 'the .env name guard must stay wired');
    assert.equal(source.includes('Date.now()'), false, 'the model reads no clock, so reruns cannot drift');
});
