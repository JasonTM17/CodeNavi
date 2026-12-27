#!/usr/bin/env node
/**
 * Phase 07 O1/O4 — deterministic performance-budget and capacity/cost model.
 *
 * Three jobs, no dependencies, no clock, no environment read:
 *   1. measure the web payload in explicit scopes (the built AntD chunk, the `index.html` module
 *      entry, and the local stylesheets `index.html` declares), then compare two snapshots
 *      against the plan's ">10% needs an explanation" rule;
 *   2. score the O1 budgets (`plan.md:1450-1458`) from supplied measurements, so an
 *      unmeasured metric can never be reported as PASS;
 *   3. turn workload assumptions into a resource model (Little's law, workers, CPU-seconds,
 *      RAM, storage, retries, 1x/2x 30/90-day projections). Money is emitted only when every
 *      unit price is supplied; otherwise `monthlyCostUsd` stays null instead of being guessed.
 *
 * Nothing here measures a live system. `bench:queue` uses a trusted no-op executor, so the
 * numbers it feeds are queue/dispatch coordination only, never runtime or sandbox cost.
 *
 * Usage:
 *   node infra/scripts/ops/capacity-budget.mjs --input <file.json> [--bundles <distDir>] [--format json|text]
 *       Exit 0 = report emitted, 2 = usage/validation error (the offending field is named), and
 *       2 also when a bundle scope reference (`index.html` module script or stylesheet) does not
 *       resolve: partial totals are never printed as if complete.
 *       JSON is the default format. The input's `measurements` object is optional; metrics it
 *       omits are reported NOT_RUN with the missing input named. Unknown top-level keys are
 *       ignored and never echoed, so a fixture cannot leak a secret through this report.
 *
 * Determinism: no clock read, no environment read, fixed key order and POSIX-sorted asset
 * paths, so two runs over the same inputs print identical bytes.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

export const CONTRACT_VERSION = 1;
export const SECONDS_PER_DAY = 86_400;
export const DAYS_PER_MONTH = 30;
/** 730 h/month = 365/12 days × 24 h, the billing convention used for always-on workers. */
export const HOURS_PER_MONTH = 730;
/** Storage is priced in decimal GB (1 GB = 1e9 bytes), the unit cloud storage bills in. */
export const BYTES_PER_GB = 1_000_000_000;
export const MB_PER_GB = 1024;
export const STORAGE_HORIZONS_DAYS = Object.freeze([30, 90]);
export const BUNDLE_EXPLANATION_THRESHOLD_PERCENT = 10;
export const BUNDLE_EXTENSIONS = Object.freeze(['.js', '.css']);

/**
 * O1 thresholds from `plan.md:1454-1457`.
 * `null` means the plan defers the number to J4: the metric is reported from a sample but
 * cannot be PASS/FAIL until an owner approves the threshold.
 */
export const PERFORMANCE_BUDGETS = Object.freeze({
    lcpMs: { threshold: 2500, unit: 'ms', source: 'plan.md:1454 Core Web Vitals p75' },
    inpMs: { threshold: 200, unit: 'ms', source: 'plan.md:1454 Core Web Vitals p75' },
    cls: { threshold: 0.1, unit: 'unitless', source: 'plan.md:1454 Core Web Vitals p75' },
    apiReadP95Ms: { threshold: 400, unit: 'ms', source: 'plan.md:1456 proposal at target load' },
    submitConfirmP95Ms: { threshold: 750, unit: 'ms', source: 'plan.md:1456 proposal at target load' },
    // Proposals derived from the plan's load window (`plan.md:1460`): a 10-minute target-load
    // run and a 10-minute recovery run. Nothing may outlive one full window, and the queue
    // must be back at its baseline within one recovery window.
    queueOldestTaskAgeSeconds: { threshold: 600, unit: 's', source: 'plan.md:1457+1460 proposal, 10-minute window' },
    queueRecoveryMinutes: { threshold: 10, unit: 'min', source: 'plan.md:1457+1460 proposal, 10-minute recovery run' },
    // The plan measures these two separately per J4 but approves no numeric limit yet.
    queueWaitP95Ms: { threshold: null, unit: 'ms', source: 'plan.md:1457, threshold deferred to J4' },
    queueEndToEndP95Ms: { threshold: null, unit: 'ms', source: 'plan.md:1457+1462, threshold deferred to J4' },
    queueUnderDoubleLoadP95Ms: { threshold: null, unit: 'ms', source: 'plan.md:1457+1460 2x load, threshold deferred to J4' },
});

export const BUDGET_METRICS = Object.freeze(Object.keys(PERFORMANCE_BUDGETS));

/** O4 cache triggers the audit must answer for; see the report's coverage table. */
export const CACHE_INVALIDATION_TRIGGERS = Object.freeze([
    'mutation',
    'session-account',
    'permission',
    'language',
    'revision',
    'contest-state',
]);

const USAGE =
    'Usage: node infra/scripts/ops/capacity-budget.mjs --input <file.json> [--bundles <distDir>] [--format json|text]';

const NOTES = [
    'No clock is read and no environment variable is read; reruns are byte-identical.',
    'bench:queue runs a trusted no-op executor: its numbers are queue/dispatch coordination only, not runtime or sandbox cost.',
    'Money fields stay null unless every unit price is supplied; no price is estimated here.',
    'O1 web-vitals and API p95 need a real load run; a local lab sample is not that evidence.',
];

class UsageError extends Error {
    constructor(message) {
        super(message);
        this.code = 'USAGE';
    }
}

// --- rounding helpers --------------------------------------------------------

function roundTo(value, digits) {
    const factor = 10 ** digits;
    return Math.round(value * factor) / factor;
}

const roundScalar = (value) => roundTo(value, 3);
const roundPercent = (value) => roundTo(value, 2);
const roundBytes = (value) => Math.round(value);
const roundUsd = (value) => roundTo(value, 2);

// --- bundle measurement ------------------------------------------------------
//
// Scope is explicit: the built dist directory holds ONE split AntD chunk
// (`apps/web/build.mjs:8-12`), while the page first load is `index.html` -> `src/main.mjs`
// plus the local stylesheets declared in `index.html`. These are measured separately:
//   antdChunk    built `*.js`/`*.css` inside the dist directory
//   entryModule  `src/main.mjs` declared by `index.html` (a module entry, not the whole graph)
//   cssAssets    each local stylesheet `href` declared by `index.html`
// No ES-module import graph is resolved: the full first-load graph and any route-level
// payload are reported NOT_RUN with the missing input named, never estimated.

export const BUNDLE_NOT_MEASURED = Object.freeze([
    { metric: 'fullFirstLoadGraph', missingInput: 'es-import-graph-not-resolved' },
    { metric: 'routeLevelPayload', missingInput: 'route-level-payload-not-measured' },
    { metric: 'themeBootScript', missingInput: 'src/theme-boot.js-not-in-scope' },
]);

function extensionOf(name) {
    const index = name.lastIndexOf('.');
    return index <= 0 ? '' : name.slice(index).toLowerCase();
}

function listFiles(root, prefix = '') {
    const out = [];
    const entries = readdirSync(join(root, prefix), { withFileTypes: true });
    for (const entry of entries) {
        const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) out.push(...listFiles(root, relativePath));
        else if (entry.isFile()) out.push(relativePath);
    }
    return out;
}

function readFileOrNull(absolutePath) {
    try {
        const info = statSync(absolutePath);
        if (!info.isFile()) return null;
        return readFileSync(absolutePath);
    } catch {
        return null;
    }
}

function measuredAsset(scope, path, buffer) {
    return { scope, path, rawBytes: buffer.length, gzipBytes: gzipSync(buffer, { level: 9 }).length };
}

function assetTotals(assets) {
    return assets.reduce(
        (sum, asset) => ({ rawBytes: sum.rawBytes + asset.rawBytes, gzipBytes: sum.gzipBytes + asset.gzipBytes }),
        { rawBytes: 0, gzipBytes: 0 },
    );
}

function largestOf(assets) {
    let largest = null;
    for (const asset of assets) {
        if (!largest || asset.rawBytes > largest.rawBytes) largest = asset;
    }
    return largest ? { ...largest } : null;
}

function isExternalHref(href) {
    return /^(?:https?:)?\/\//i.test(href) || href.startsWith('data:');
}

/** The `src` of the first `<script type="module" src="...">` in index.html, or null. */
function moduleEntryHref(html) {
    for (const tag of html.match(/<script\b[^>]*>/gi) ?? []) {
        const typeMatch = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
        const type = (typeMatch?.[1] ?? typeMatch?.[2] ?? '').trim().toLowerCase();
        if (type !== 'module') continue;
        const srcMatch = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
        const src = (srcMatch?.[1] ?? srcMatch?.[2] ?? '').trim();
        if (src) return src;
    }
    return null;
}

function entryModuleRecord(declaredSrc, resolved, missingInput) {
    return {
        scope: 'entryModule',
        basis: 'module script declared by index.html (script[type=module][src])',
        declaredSrc: declaredSrc ?? null,
        path: resolved ? `entryModule/${resolved.relativePath}` : 'entryModule',
        present: resolved !== null,
        rawBytes: resolved ? resolved.buffer.length : null,
        gzipBytes: resolved ? gzipSync(resolved.buffer, { level: 9 }).length : null,
        missingInput: resolved ? null : missingInput,
    };
}

/** Local stylesheet `href` values from `index.html` plus a count of external ones. */
function stylesheetHrefs(html) {
    const local = [];
    let externalCount = 0;
    for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
        const relMatch = /\brel\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
        if (!relMatch) continue;
        const rel = (relMatch[1] ?? relMatch[2] ?? '').toLowerCase();
        if (!rel.split(/\s+/).includes('stylesheet')) continue;
        const hrefMatch = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
        const href = hrefMatch?.[1] ?? hrefMatch?.[2] ?? '';
        if (!href) continue;
        if (isExternalHref(href)) {
            externalCount += 1;
            continue;
        }
        local.push(href);
    }
    return { local, externalCount };
}

/**
 * Resolve a `href` under the web root without resolving routes: `/codenavi/src/styles/tokens.css`
 * is tried as each of its trailing path suffixes, and the first existing file wins.
 */
function resolveUnderWebRoot(webRoot, href) {
    const clean = href.split(/[?#]/)[0].replaceAll('\\', '/');
    const parts = clean.split('/').filter(Boolean);
    for (let start = 0; start < parts.length; start += 1) {
        const relativePath = parts.slice(start).join('/');
        const buffer = readFileOrNull(join(webRoot, relativePath));
        if (buffer) return { relativePath, buffer };
    }
    return null;
}

/**
 * Measure the scoped web payload: the built AntD chunk, the `index.html` module entry, and the
 * local stylesheets `index.html` declares. Returns one flat `assets` list (paths tagged by scope)
 * so `compareBundles` keeps its per-asset >10% rule across scopes.
 *
 * @param {string} distDir directory holding the built bundles (e.g. `apps/web/dist`)
 * @param {object} [options]
 * @param {string} [options.webRoot] web application root; defaults to the dist directory's parent
 */
export function measureBundles(distDir, options = {}) {
    if (typeof distDir !== 'string' || !distDir.trim()) throw new TypeError('bundles directory is required');
    let info;
    try {
        info = statSync(resolve(distDir));
    } catch {
        throw new TypeError('bundles directory is not readable');
    }
    if (!info.isDirectory()) throw new TypeError('bundles path must be a directory');
    const distRoot = resolve(distDir);
    const webRoot = options.webRoot ? resolve(options.webRoot) : dirname(distRoot);

    const antdAssets = listFiles(distRoot)
        .filter((file) => BUNDLE_EXTENSIONS.includes(extensionOf(file)))
        .sort()
        .map((file) => measuredAsset('antdChunk', `antdChunk/${file}`, readFileSync(join(distRoot, file))));

    const indexHtml = readFileOrNull(join(webRoot, 'index.html'));
    const htmlText = indexHtml ? indexHtml.toString('utf8') : null;
    let entryModule;
    let entryAsset = null;
    if (htmlText === null) {
        entryModule = entryModuleRecord(null, null, 'index.html');
    } else {
        const declaredSrc = moduleEntryHref(htmlText);
        if (declaredSrc === null) {
            entryModule = entryModuleRecord(null, null, 'index.html:script[type=module][src]');
        } else if (isExternalHref(declaredSrc)) {
            entryModule = entryModuleRecord(null, null, 'index.html:external-module-src');
        } else {
            const resolvedEntry = resolveUnderWebRoot(webRoot, declaredSrc);
            if (!resolvedEntry) {
                entryModule = entryModuleRecord(declaredSrc, null, declaredSrc);
            } else {
                entryModule = entryModuleRecord(declaredSrc, resolvedEntry, null);
                entryAsset = measuredAsset('entryModule', entryModule.path, resolvedEntry.buffer);
            }
        }
    }

    const cssAssetList = [];
    const missingReferences = [];
    let externalStylesheetCount = 0;
    if (htmlText !== null) {
        const parsed = stylesheetHrefs(htmlText);
        externalStylesheetCount = parsed.externalCount;
        for (const href of parsed.local) {
            const resolved = resolveUnderWebRoot(webRoot, href);
            if (!resolved) {
                missingReferences.push(href);
                continue;
            }
            cssAssetList.push(
                measuredAsset('cssAssets', `cssAssets/${resolved.relativePath}`, resolved.buffer),
            );
        }
    }
    const cssAssets = {
        scope: 'cssAssets',
        basis: 'local stylesheet href values in index.html',
        assetCount: cssAssetList.length,
        assets: cssAssetList.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0)),
        totals: assetTotals(cssAssetList),
        externalStylesheetCount,
        missingReferences,
        missingInput: htmlText === null ? 'index.html' : null,
    };

    const assets = [...antdAssets, ...(entryAsset ? [entryAsset] : []), ...cssAssetList];
    const totals = assetTotals(assets);
    return {
        scopes: {
            antdChunk: {
                scope: 'antdChunk',
                basis: 'built *.js/*.css inside the dist directory (one split chunk today)',
                assetCount: antdAssets.length,
                assets: antdAssets,
                totals: assetTotals(antdAssets),
                largestAsset: largestOf(antdAssets),
            },
            entryModule,
            cssAssets,
        },
        assetCount: assets.length,
        assets,
        totals,
        largestAsset: largestOf(assets),
        notMeasured: BUNDLE_NOT_MEASURED.map((item) => ({ ...item })),
    };
}

/** `current` is over budget when it grew by more than 10.0%; exactly 10.0% is allowed. */
function overExplanationThreshold(previous, current) {
    if (!Number.isFinite(previous) || !Number.isFinite(current) || previous < 0 || current < 0) return false;
    // Integer-exact form of `(current - previous) / previous > 10 / 100`: no float drift at the boundary.
    return current * 100 > previous * 110;
}

function increasePercentOf(previous, current) {
    if (!Number.isFinite(previous) || !Number.isFinite(current) || previous < 0 || current < 0) return null;
    if (previous === 0) return current === 0 ? 0 : null;
    return roundPercent(((current - previous) / previous) * 100);
}

function bundleReference(report) {
    if (!report || typeof report !== 'object' || !Array.isArray(report.assets)) {
        throw new TypeError('a bundle report must carry an assets array');
    }
    const byPath = new Map();
    for (const asset of report.assets) byPath.set(String(asset.path), asset);
    return byPath;
}

/**
 * Compare two `measureBundles` reports, per asset and in total, against the >10% rule.
 * A bundle counts as needing an explanation when either its raw or its gzip growth exceeds
 * 10.0%: the stricter reading of "compare the compressed bundle" in `plan.md:1455`.
 *
 * @param {object} previous earlier `measureBundles` report
 * @param {object} current  later `measureBundles` report
 */
export function compareBundles(previous, current) {
    const before = bundleReference(previous);
    const after = bundleReference(current);
    const paths = [...new Set([...before.keys(), ...after.keys()])].sort();
    const assets = [];
    for (const assetPath of paths) {
        const old = before.get(assetPath);
        const now = after.get(assetPath);
        if (!old) {
            assets.push({
                path: assetPath,
                status: 'added',
                previousRawBytes: null,
                currentRawBytes: now.rawBytes,
                rawIncreasePercent: null,
                previousGzipBytes: null,
                currentGzipBytes: now.gzipBytes,
                gzipIncreasePercent: null,
                needsExplanation: false,
            });
            continue;
        }
        if (!now) {
            assets.push({
                path: assetPath,
                status: 'removed',
                previousRawBytes: old.rawBytes,
                currentRawBytes: null,
                rawIncreasePercent: null,
                previousGzipBytes: old.gzipBytes,
                currentGzipBytes: null,
                gzipIncreasePercent: null,
                needsExplanation: false,
            });
            continue;
        }
        assets.push({
            path: assetPath,
            status: 'compared',
            previousRawBytes: old.rawBytes,
            currentRawBytes: now.rawBytes,
            rawIncreasePercent: increasePercentOf(old.rawBytes, now.rawBytes),
            previousGzipBytes: old.gzipBytes,
            currentGzipBytes: now.gzipBytes,
            gzipIncreasePercent: increasePercentOf(old.gzipBytes, now.gzipBytes),
            needsExplanation:
                overExplanationThreshold(old.rawBytes, now.rawBytes) || overExplanationThreshold(old.gzipBytes, now.gzipBytes),
        });
    }
    const previousRawBytes = Number(previous?.totals?.rawBytes);
    const currentRawBytes = Number(current?.totals?.rawBytes);
    const previousGzipBytes = Number(previous?.totals?.gzipBytes);
    const currentGzipBytes = Number(current?.totals?.gzipBytes);
    const totals = {
        previousRawBytes,
        currentRawBytes,
        rawIncreasePercent: increasePercentOf(previousRawBytes, currentRawBytes),
        previousGzipBytes,
        currentGzipBytes,
        gzipIncreasePercent: increasePercentOf(previousGzipBytes, currentGzipBytes),
        needsExplanation:
            overExplanationThreshold(previousRawBytes, currentRawBytes) ||
            overExplanationThreshold(previousGzipBytes, currentGzipBytes),
    };
    return {
        thresholdPercent: BUNDLE_EXPLANATION_THRESHOLD_PERCENT,
        needsExplanation: totals.needsExplanation || assets.some((asset) => asset.needsExplanation),
        totals,
        assets,
    };
}

// --- O1 budgets ---------------------------------------------------------------

function budgetEntry(metric, measurements) {
    const definition = PERFORMANCE_BUDGETS[metric];
    const supplied = measurements && Object.hasOwn(measurements, metric) ? measurements[metric] : undefined;
    if (supplied === undefined || supplied === null) {
        return {
            metric,
            measured: null,
            threshold: definition.threshold,
            unit: definition.unit,
            status: 'NOT_RUN',
            reason: `missing-input:${metric}`,
            source: definition.source,
        };
    }
    const value = typeof supplied === 'number' ? supplied : Number.NaN;
    if (!Number.isFinite(value) || value < 0) {
        return {
            metric,
            measured: Number.isFinite(value) ? value : null,
            threshold: definition.threshold,
            unit: definition.unit,
            status: 'NOT_RUN',
            reason: `invalid-sample:${metric}`,
            source: definition.source,
        };
    }
    if (definition.threshold === null) {
        return {
            metric,
            measured: value,
            threshold: null,
            unit: definition.unit,
            status: 'NOT_RUN',
            reason: `threshold-not-approved:${metric}`,
            source: definition.source,
        };
    }
    const status = value <= definition.threshold ? 'PASS' : 'FAIL';
    return {
        metric,
        measured: value,
        threshold: definition.threshold,
        unit: definition.unit,
        status,
        reason: status === 'PASS' ? `within-budget:${metric}` : `over-budget:${metric}`,
        source: definition.source,
    };
}

/**
 * Score the O1 budgets. A metric without a finite, non-negative sample is NOT_RUN, so PASS
 * is impossible for an unmeasured metric; a metric with no approved threshold is NOT_RUN
 * even when a sample exists.
 *
 * @param {object} [measurements] values keyed by `BUDGET_METRICS`
 */
export function evaluateBudgets(measurements = {}) {
    if (measurements === null || typeof measurements !== 'object' || Array.isArray(measurements)) {
        throw new TypeError('measurements must be an object');
    }
    for (const key of Object.keys(measurements)) {
        if (!Object.hasOwn(PERFORMANCE_BUDGETS, key)) {
            // Never echo the key: it may be a fixture canary.
            throw new TypeError('measurements contains an unknown metric name');
        }
    }
    const metrics = BUDGET_METRICS.map((metric) => budgetEntry(metric, measurements));
    const counts = { PASS: 0, FAIL: 0, NOT_RUN: 0 };
    for (const entry of metrics) counts[entry.status] += 1;
    const overall = counts.FAIL > 0 ? 'FAIL' : counts.NOT_RUN > 0 ? 'NOT_RUN' : 'PASS';
    return { overall, counts, metrics };
}

// --- capacity / cost model ----------------------------------------------------

const CAPACITY_RULES = [
    ['workload.arrivalRatePerSecond', { exclusiveMin: 0 }],
    ['workload.serviceSeconds', { exclusiveMin: 0 }],
    ['workload.submitShare', { min: 0, max: 1 }],
    ['workload.errorsPerDay', { min: 0, integer: true }],
    ['workload.retriesPerError', { min: 0, integer: true }],
    ['cpu.submitCpuSeconds', { min: 0 }],
    ['cpu.runCpuSeconds', { min: 0 }],
    ['workers.slotsPerWorker', { min: 1, integer: true }],
    ['workers.workerRamMb', { exclusiveMin: 0 }],
    ['workers.baseRamMb', { min: 0 }],
    ['storage.avgSourceBytes', { min: 0, integer: true }],
    ['storage.revisionsPerDay', { min: 0 }],
    ['storage.avgRevisionBytes', { min: 0, integer: true }],
    ['storage.backupMultiplier', { min: 1 }],
];

const PRICE_FIELDS = [
    'cpuSecondUsd',
    'workerHourUsd',
    'ramGbMonthUsd',
    'storageGbMonthUsd',
    'monitoringMonthlyUsd',
    'fixedMonthlyUsd',
];

function readPath(object, path) {
    const parts = path.split('.');
    let cursor = object;
    for (const part of parts) {
        if (cursor === null || typeof cursor !== 'object') return undefined;
        cursor = cursor[part];
    }
    return cursor;
}

function requiredNumberOf(input, path, rule) {
    const value = readPath(input, path);
    if (value === undefined || value === null) throw new TypeError(`${path} is required`);
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError(`${path} must be a finite number`);
    if (rule.integer && !Number.isInteger(value)) throw new TypeError(`${path} must be an integer`);
    if (rule.exclusiveMin !== undefined && !(value > rule.exclusiveMin)) {
        throw new TypeError(`${path} must be greater than ${rule.exclusiveMin}`);
    }
    if (rule.min !== undefined && value < rule.min) throw new TypeError(`${path} must be >= ${rule.min}`);
    if (rule.max !== undefined && value > rule.max) throw new TypeError(`${path} must be <= ${rule.max}`);
    return value;
}

function readCapacityInput(input) {
    if (input === null || typeof input !== 'object' || Array.isArray(input)) {
        throw new TypeError('input must be a JSON object');
    }
    if (input.contractVersion !== undefined && input.contractVersion !== CONTRACT_VERSION) {
        throw new TypeError(`contractVersion must be ${CONTRACT_VERSION}`);
    }
    const values = {};
    for (const [path, rule] of CAPACITY_RULES) values[path] = requiredNumberOf(input, path, rule);
    if (input.cost !== undefined && (input.cost === null || typeof input.cost !== 'object' || Array.isArray(input.cost))) {
        throw new TypeError('cost must be an object of unit prices');
    }
    for (const field of PRICE_FIELDS) {
        const raw = readPath(input, `cost.${field}`);
        if (raw === undefined || raw === null) continue;
        values[`cost.${field}`] = requiredNumberOf(input, `cost.${field}`, { min: 0, allowZero: true });
    }
    const cost = {};
    for (const field of PRICE_FIELDS) {
        if (Object.hasOwn(values, `cost.${field}`)) cost[field] = values[`cost.${field}`];
    }
    return {
        workload: {
            arrivalRatePerSecond: values['workload.arrivalRatePerSecond'],
            serviceSeconds: values['workload.serviceSeconds'],
            submitShare: values['workload.submitShare'],
            errorsPerDay: values['workload.errorsPerDay'],
            retriesPerError: values['workload.retriesPerError'],
        },
        cpu: {
            submitCpuSeconds: values['cpu.submitCpuSeconds'],
            runCpuSeconds: values['cpu.runCpuSeconds'],
        },
        workers: {
            slotsPerWorker: values['workers.slotsPerWorker'],
            workerRamMb: values['workers.workerRamMb'],
            baseRamMb: values['workers.baseRamMb'],
        },
        storage: {
            avgSourceBytes: values['storage.avgSourceBytes'],
            revisionsPerDay: values['storage.revisionsPerDay'],
            avgRevisionBytes: values['storage.avgRevisionBytes'],
            backupMultiplier: values['storage.backupMultiplier'],
        },
        cost,
    };
}

function costOf(resources, cost) {
    const supplied = PRICE_FIELDS.filter((field) => Object.hasOwn(cost, field));
    const missingPriceFields = PRICE_FIELDS.filter((field) => !Object.hasOwn(cost, field));
    if (missingPriceFields.length) {
        return {
            status: 'NOT_PRICED',
            reason: 'unit-prices-not-supplied',
            missingPriceFields,
            monthlyCostUsd: null,
            usdPerCompletedRun: null,
            subtotalsUsdPerMonth: null,
        };
    }
    const subtotalsUsdPerMonth = {
        cpu: roundUsd(resources.totalCpuSecondsPerDay * DAYS_PER_MONTH * cost.cpuSecondUsd),
        workers: roundUsd(resources.workersRequired * HOURS_PER_MONTH * cost.workerHourUsd),
        ram: roundUsd((resources.totalRamMb / MB_PER_GB) * cost.ramGbMonthUsd),
        storage: roundUsd(
            (resources.totalBytesPerDay * DAYS_PER_MONTH) / BYTES_PER_GB * cost.storageGbMonthUsd,
        ),
        monitoring: roundUsd(cost.monitoringMonthlyUsd),
        fixed: roundUsd(cost.fixedMonthlyUsd),
    };
    const rawTotal =
        resources.totalCpuSecondsPerDay * DAYS_PER_MONTH * cost.cpuSecondUsd +
        resources.workersRequired * HOURS_PER_MONTH * cost.workerHourUsd +
        (resources.totalRamMb / MB_PER_GB) * cost.ramGbMonthUsd +
        ((resources.totalBytesPerDay * DAYS_PER_MONTH) / BYTES_PER_GB) * cost.storageGbMonthUsd +
        cost.monitoringMonthlyUsd +
        cost.fixedMonthlyUsd;
    return {
        status: 'PRICED',
        reason: null,
        suppliedPriceFields: supplied,
        missingPriceFields: [],
        monthlyCostUsd: roundUsd(rawTotal),
        usdPerCompletedRun: roundTo(rawTotal / (resources.operationsPerDay * DAYS_PER_MONTH), 6),
        subtotalsUsdPerMonth,
    };
}

function capacityAt(input, scale) {
    const arrivalRatePerSecond = input.workload.arrivalRatePerSecond * scale;
    const operationsPerDay = roundScalar(arrivalRatePerSecond * SECONDS_PER_DAY);
    const peakConcurrentRuns = roundScalar(arrivalRatePerSecond * input.workload.serviceSeconds);
    const workersRequired = Math.ceil(peakConcurrentRuns / input.workers.slotsPerWorker);
    const submitOperationsPerDay = roundScalar(operationsPerDay * input.workload.submitShare);
    const runOperationsPerDay = roundScalar(operationsPerDay - submitOperationsPerDay);
    const submitCpuSecondsPerDay = roundScalar(submitOperationsPerDay * input.cpu.submitCpuSeconds);
    const runCpuSecondsPerDay = roundScalar(runOperationsPerDay * input.cpu.runCpuSeconds);
    const errorsPerDay = input.workload.errorsPerDay * scale;
    const retryExtraRunsPerDay = errorsPerDay * input.workload.retriesPerError;
    const averageCpuSecondsPerOperation = roundScalar(
        input.workload.submitShare * input.cpu.submitCpuSeconds +
            (1 - input.workload.submitShare) * input.cpu.runCpuSeconds,
    );
    const retryCpuSecondsPerDay = roundScalar(retryExtraRunsPerDay * averageCpuSecondsPerOperation);
    const totalCpuSecondsPerDay = roundScalar(submitCpuSecondsPerDay + runCpuSecondsPerDay + retryCpuSecondsPerDay);
    const cpuSecondsPerCompletedRun = roundScalar(totalCpuSecondsPerDay / operationsPerDay);
    const workerRamMbTotal = workersRequired * input.workers.workerRamMb;
    const totalRamMb = workerRamMbTotal + input.workers.baseRamMb;
    const recordBytesPerDay = roundBytes(operationsPerDay * input.storage.avgSourceBytes);
    const revisionBytesPerDay = roundBytes(
        input.storage.revisionsPerDay * scale * input.storage.avgRevisionBytes,
    );
    const primaryBytesPerDay = roundBytes(recordBytesPerDay + revisionBytesPerDay);
    const backupBytesPerDay = roundBytes(primaryBytesPerDay * (input.storage.backupMultiplier - 1));
    const totalBytesPerDay = roundBytes(primaryBytesPerDay * input.storage.backupMultiplier);
    const cumulative = {};
    for (const days of STORAGE_HORIZONS_DAYS) cumulative[`cumulative${days}dBytes`] = roundBytes(totalBytesPerDay * days);
    return {
        scale,
        arrivalRatePerSecond: roundScalar(arrivalRatePerSecond),
        serviceSeconds: input.workload.serviceSeconds,
        operationsPerDay,
        submitOperationsPerDay,
        runOperationsPerDay,
        peakConcurrentRuns,
        slotsPerWorker: input.workers.slotsPerWorker,
        workersRequired,
        submitCpuSecondsPerDay,
        runCpuSecondsPerDay,
        retryExtraRunsPerDay,
        retryCpuSecondsPerDay,
        totalCpuSecondsPerDay,
        cpuSecondsPerCompletedRun,
        sourceBytesPerCompletedRun: roundBytes(input.storage.avgSourceBytes),
        workerRamMbTotal,
        baseRamMb: input.workers.baseRamMb,
        totalRamMb,
        recordBytesPerDay,
        revisionBytesPerDay,
        primaryBytesPerDay,
        backupMultiplier: input.storage.backupMultiplier,
        backupBytesPerDay,
        totalBytesPerDay,
        ...cumulative,
    };
}

/**
 * Build the O4 resource model for 1x and 2x load from measured/assumed inputs.
 *
 * Little's law: `peakConcurrentRuns = arrivalRatePerSecond × serviceSeconds`.
 * `workersRequired = ceil(peakConcurrentRuns / slotsPerWorker)`.
 * Retry overhead: `errorsPerDay × retriesPerError` extra runs at the weighted mean CPU per
 * operation. Storage: `recordsPerDay × avgSourceBytes + revisionsPerDay × avgRevisionBytes`,
 * then multiplied by `backupMultiplier` for the stored total.
 *
 * @param {object} input validated workload/workers/cpu/storage/cost assumptions
 */
export function capacityModel(input) {
    const parsed = readCapacityInput(input);
    const base = capacityAt(parsed, 1);
    const double = capacityAt(parsed, 2);
    return {
        contractVersion: CONTRACT_VERSION,
        units: {
            concurrency: 'runs (Little\'s law)',
            duration: 'seconds',
            cpu: 'cpu-seconds',
            memory: 'MiB',
            storage: 'bytes (decimal: 1 GB = 1e9 bytes)',
            money: 'USD',
            month: `${DAYS_PER_MONTH} days`,
        },
        assumptions: {
            arrivalRatePerSecond: parsed.workload.arrivalRatePerSecond,
            serviceSeconds: parsed.workload.serviceSeconds,
            submitShare: parsed.workload.submitShare,
            submitCpuSecondsPerRun: parsed.cpu.submitCpuSeconds,
            runCpuSecondsPerRun: parsed.cpu.runCpuSeconds,
            slotsPerWorker: parsed.workers.slotsPerWorker,
            workerRamMb: parsed.workers.workerRamMb,
            baseRamMb: parsed.workers.baseRamMb,
            avgSourceBytes: parsed.storage.avgSourceBytes,
            revisionsPerDay: parsed.storage.revisionsPerDay,
            avgRevisionBytes: parsed.storage.avgRevisionBytes,
            backupMultiplier: parsed.storage.backupMultiplier,
            errorsPerDay: parsed.workload.errorsPerDay,
            retriesPerError: parsed.workload.retriesPerError,
        },
        base,
        double,
        cost: { base: costOf(base, parsed.cost), double: costOf(double, parsed.cost) },
    };
}

// --- CLI ---------------------------------------------------------------------

function usage(message) {
    if (message) console.error(`capacity-budget: ${message}`);
    console.error(USAGE);
    return 2;
}

function parseArgs(args) {
    const parsed = { input: null, bundles: null, format: 'json' };
    const allowed = new Set(['--input', '--bundles', '--format']);
    let index = 0;
    while (index < args.length) {
        const arg = args[index];
        if (!arg.startsWith('--')) throw new UsageError('unknown argument');
        const equals = arg.indexOf('=');
        const name = equals === -1 ? arg : arg.slice(0, equals);
        if (!allowed.has(name)) throw new UsageError('unknown argument');
        let value = equals === -1 ? null : arg.slice(equals + 1);
        if (value === null) {
            const next = args[index + 1];
            if (next === undefined || next.startsWith('--')) throw new UsageError(`${name} needs exactly one value`);
            value = next;
            index += 2;
        } else {
            if (!value) throw new UsageError(`${name} needs exactly one value`);
            index += 1;
        }
        if (name === '--input') {
            if (parsed.input !== null) throw new UsageError('--input given twice');
            parsed.input = value;
            continue;
        }
        if (name === '--bundles') {
            if (parsed.bundles !== null) throw new UsageError('--bundles given twice');
            parsed.bundles = value;
            continue;
        }
        if (value !== 'json' && value !== 'text') throw new UsageError('--format must be json or text');
        parsed.format = value;
    }
    if (parsed.input === null) throw new UsageError('--input is required');
    return parsed;
}

function readInputFile(file) {
    const path = resolve(file);
    if (/^\.env(?:$|\.)/i.test(basename(path))) throw new UsageError('refusing to read environment files');
    let info;
    try {
        info = statSync(path);
    } catch {
        throw new UsageError('input file is not readable');
    }
    if (!info.isFile()) throw new UsageError('input path must be a regular file');
    let text;
    try {
        text = readFileSync(path, 'utf8');
    } catch {
        throw new UsageError('input file is not readable');
    }
    try {
        return JSON.parse(text);
    } catch {
        throw new UsageError('input file is not valid JSON');
    }
}

function textReport(report) {
    const lines = ['capacity-budget: resource and budget report', 'O1 budgets:'];
    for (const entry of report.budgets.metrics) {
        const measured = entry.measured === null ? '-' : String(entry.measured);
        const threshold = entry.threshold === null ? 'no approved threshold' : String(entry.threshold);
        lines.push(`  ${entry.metric}: measured ${measured} ${entry.unit} / ${threshold} -> ${entry.status} (${entry.reason})`);
    }
    lines.push(`  overall: ${report.budgets.overall}`);
    lines.push('Capacity (1x / 2x):');
    for (const key of ['peakConcurrentRuns', 'workersRequired', 'operationsPerDay', 'totalCpuSecondsPerDay', 'totalRamMb', 'totalBytesPerDay', 'cumulative30dBytes', 'cumulative90dBytes', 'cpuSecondsPerCompletedRun']) {
        lines.push(`  ${key}: ${report.capacity.base[key]} / ${report.capacity.double[key]}`);
    }
    lines.push(
        `  monthlyCostUsd: ${report.capacity.cost.base.monthlyCostUsd === null ? 'null (unit prices not supplied)' : report.capacity.cost.base.monthlyCostUsd} / ` +
            `${report.capacity.cost.double.monthlyCostUsd === null ? 'null (unit prices not supplied)' : report.capacity.cost.double.monthlyCostUsd}`,
    );
    lines.push(
        report.bundles
            ? `Bundles (antdChunk): ${report.bundles.measured.scopes.antdChunk.assetCount} asset(s), ${report.bundles.measured.scopes.antdChunk.totals.rawBytes} raw / ${report.bundles.measured.scopes.antdChunk.totals.gzipBytes} gzip bytes; ` +
                  `entryModule: ${report.bundles.measured.scopes.entryModule.rawBytes === null ? 'missing' : `${report.bundles.measured.scopes.entryModule.rawBytes} raw / ${report.bundles.measured.scopes.entryModule.gzipBytes} gzip bytes`}; ` +
                  `cssAssets: ${report.bundles.measured.scopes.cssAssets.assetCount} file(s), ${report.bundles.measured.scopes.cssAssets.totals.rawBytes} raw / ${report.bundles.measured.scopes.cssAssets.totals.gzipBytes} gzip bytes`
            : 'Bundles: not measured',
    );
    return `${lines.join('\n')}\n`;
}

function unresolvedBundleScopes(measured) {
    const problems = [];
    const { entryModule, cssAssets } = measured.scopes;
    if (!entryModule.present) problems.push(`module entry missing: ${entryModule.missingInput}`);
    if (cssAssets.missingInput) problems.push(`stylesheet manifest missing: ${cssAssets.missingInput}`);
    for (const href of cssAssets.missingReferences) problems.push(`stylesheet missing: ${href}`);
    return problems;
}

function run(parsed) {
    const input = readInputFile(parsed.input);
    const capacity = capacityModel(input);
    const budgets = evaluateBudgets(input.measurements ?? {});
    const bundles = parsed.bundles ? { measured: measureBundles(parsed.bundles), previous: null, comparison: null } : null;
    if (bundles) {
        // A partial scope (unresolved stylesheet or module entry) would print smaller totals that
        // look complete, so the CLI refuses instead of reporting a silently undercounted payload.
        const problems = unresolvedBundleScopes(bundles.measured);
        if (problems.length) return usage(problems.join('; '));
    }
    const report = {
        event: 'capacity-budget',
        contractVersion: CONTRACT_VERSION,
        notes: NOTES,
        budgets,
        capacity,
        bundles,
    };
    if (parsed.format === 'text') process.stdout.write(textReport(report));
    else process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return 0;
}

async function main(args) {
    if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
        console.log(USAGE);
        return 0;
    }
    let parsed;
    try {
        parsed = parseArgs(args);
    } catch (error) {
        if (error instanceof UsageError) return usage(error.message);
        throw error;
    }
    try {
        return run(parsed);
    } catch (error) {
        if (error instanceof UsageError) return usage(error.message);
        if (error instanceof TypeError) return usage(error.message);
        throw error;
    }
}

if (resolve(process.argv[1] ?? '') === resolve(import.meta.filename)) {
    process.exitCode = await main(process.argv.slice(2));
}
