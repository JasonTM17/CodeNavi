/**
 * Phase 47 / TC-47 + Phase 51 / TC-51 audit verification (offline default).
 * Runs child `go test -count=1 -race -json` via infra/release/go-scheduler-audit.mjs
 * into a temporary --out directory so the repository tree is never dirtied, and
 * validates committed canonical JSON evidence and SVG slot timeline chart.
 * Never reads roadmap plan files or VCS metadata; 0 skipped tests by default.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
    DEFAULT_REPO_ROOT,
    EVIDENCE_FILENAME,
    SVG_FILENAME,
    SCHEMA_VERSION,
    PHASE47_MODEL_LABEL,
    PHASE51_SCOPE_LABEL,
    NOT_RUN,
    NOT_RUN_SANDBOX,
    canonicalJson,
    buildSlotTimelineSvg,
    parseSvgPolylines,
    parseSvgLimitLines,
    evaluateEvidenceInvariants,
    runGoSchedulerAudit,
} from '../../infra/release/go-scheduler-audit.mjs';

const repoRoot = DEFAULT_REPO_ROOT;
const releaseDir = path.join(repoRoot, 'infra', 'release');
const evidencePath = path.join(releaseDir, EVIDENCE_FILENAME);
const svgPath = path.join(releaseDir, SVG_FILENAME);

function verifySvgGeometryAgainstSeries(evidence, svgText) {
    const series = evidence.phase47.series;
    const workers = evidence.phase47.workers;
    const polys = parseSvgPolylines(svgText);
    const limits = parseSvgLimitLines(svgText);
    assert.equal(polys.length, workers.length, 'expected exactly one busy polyline per worker');
    assert.equal(limits.length, workers.length, 'expected exactly one horizontal limit line per worker');

    // Independently derive linear pixel->slot mapping from two distinct limit lines.
    const sortedLines = [...limits].sort((a, b) => b.limit - a.limit);
    assert.ok(sortedLines[0].limit > sortedLines[sortedLines.length - 1].limit, 'need distinct worker limits to calibrate axis');
    const hi = sortedLines[0];
    const lo = sortedLines[sortedLines.length - 1];
    const pxPerSlot = (lo.y - hi.y) / (hi.limit - lo.limit);
    assert.ok(pxPerSlot > 10, 'limit lines separated by positive pixel distance');
    const yAtZero = hi.y + hi.limit * pxPerSlot;

    for (const w of workers) {
        const poly = polys.find((p) => p.attrs['data-worker'] === w.workerId);
        assert.ok(poly, `polyline for ${w.workerId} exists`);
        assert.equal(Number(poly.attrs['data-point-count']), series.length, `${w.workerId} data-point-count attr`);
        assert.equal(poly.points.length, series.length, `${w.workerId} plotted point count == series length`);
        const limitLine = limits.find((l) => l.worker === w.workerId);
        assert.ok(limitLine, `limit line for ${w.workerId}`);
        assert.equal(limitLine.limit, w.slotLimit, 'limit line value matches worker slotLimit');
        // Plotted max busy never goes above horizontal limit line (smaller y = higher slot count).
        const minPlottedY = Math.min(...poly.points.map((pt) => pt.y));
        assert.ok(minPlottedY >= limitLine.y - 1e-6, `${w.workerId}: plotted busy crossed above limit line (minY=${minPlottedY} limitY=${limitLine.y})`);
        // Reconstruct busy values from SVG geometry and compare to measured JSON series.
        for (let i = 0; i < series.length; i++) {
            const busyFromPixel = (yAtZero - poly.points[i].y) / pxPerSlot;
            assert.ok(Math.abs(busyFromPixel - series[i].busyByWorker[w.workerId]) < 0.01, `point ${i} for ${w.workerId} reconstructs to measured series busy count`);
            assert.ok(series[i].busyByWorker[w.workerId] <= w.slotLimit);
        }
    }
}

test('audit module and test sources stay pure on import and free of forbidden references', () => {
    const auditSrc = fs.readFileSync(path.join(releaseDir, 'go-scheduler-audit.mjs'), 'utf8');
    const testSrc = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8');
    for (const src of [auditSrc, testSrc]) {
        assert.equal(src.includes('plans' + '/'), false, 'must not reference plans directory');
        assert.equal(src.includes('.' + 'git'), false, 'must not reference VCS metadata directory');
    }
});

test('committed canonical JSON evidence and SVG slot timeline are consistent and pass all invariants', () => {
    assert.ok(fs.existsSync(evidencePath), `committed evidence missing: ${evidencePath}`);
    assert.ok(fs.existsSync(svgPath), `committed SVG missing: ${svgPath}`);
    const rawJson = fs.readFileSync(evidencePath, 'utf8');
    const svgText = fs.readFileSync(svgPath, 'utf8').replace(/\r\n/g, '\n');
    assert.equal(rawJson.includes('\r'), false, 'canonical JSON must use LF only');
    assert.ok(rawJson.endsWith('\n'), 'canonical JSON must have trailing newline');

    const evidence = JSON.parse(rawJson);
    assert.equal(rawJson, canonicalJson(evidence), 'committed evidence JSON must be canonical (sorted keys, 2-space indent, LF, trailing newline)');
    assert.equal(evidence.schemaVersion, SCHEMA_VERSION);
    assert.equal(evidence.invariantsOK, true);
    assert.equal(evidence.phase47.model, PHASE47_MODEL_LABEL);
    assert.equal(evidence.phase51.scope, PHASE51_SCOPE_LABEL);
    assert.equal(evidence.labels.linuxGoJudgeSandbox, NOT_RUN_SANDBOX);
    assert.equal(evidence.labels.springProductionCluster, NOT_RUN);
    assert.equal(evidence.labels.springLiveQueueAndHeartbeat, NOT_RUN);
    assert.equal(evidence.goTest.race, true, 'committed evidence generated with go test -race');
    assert.equal(evidence.goTest.exitCode, 0);
    assert.equal(evidence.goTest.failEvents, 0);
    assert.equal(evidence.goTest.skipEvents, 0);

    const evalRes = evaluateEvidenceInvariants(evidence);
    assert.equal(evalRes.ok, true, `committed evidence invariant errors: ${evalRes.errors.join('; ')}`);

    assert.ok(svgText.length > 5000, 'SVG chart must be non-empty substantive content');
    assert.ok(svgText.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
    assert.match(svgText, /<title id="chart-title">[^<]+<\/title>/);
    assert.match(svgText, /<desc id="chart-desc">[^<]+<\/desc>/);
    assert.ok(svgText.includes(PHASE47_MODEL_LABEL), 'SVG desc labels simulation scope');
    assert.equal(svgText.includes('<script'), false, 'SVG must not require scripts');
    assert.equal(svgText, buildSlotTimelineSvg(evidence.phase47), 'committed SVG must equal deterministic chart built from committed measured series');
    verifySvgGeometryAgainstSeries(evidence, svgText);

    // Per-language table: learner verdicts separated from SE, missing counts explicit.
    for (const lang of ['cpp', 'python', 'java']) {
        const row = evidence.phase51.byLanguage.find((r) => r.language === lang);
        assert.ok(row, `byLanguage row for ${lang}`);
        assert.ok(row.assignedKillJobs >= 30);
        assert.equal(row.missingSamples, 0);
        assert.equal(row.learnerVerdictTotal + row.infraErrorsSE, row.assignedKillJobs);
        assert.ok(row.killedFirstAttempts > 0, 'killed first-attempt samples explicitly counted, never silently dropped');
    }
});

test('pure invariant evaluator and SVG parser reject corrupted evidence and out-of-limit polylines', () => {
    const good = JSON.parse(fs.readFileSync(evidencePath, 'utf8'));
    const mutations = [
        (e) => { e.phase51.lostJobs = 1; },
        (e) => { e.phase51.duplicateSettles = 1; },
        (e) => { e.phase51.killProfiles[0].lostCount = 1; },
        (e) => { e.phase51.killProfiles[1].missingSamples = 1; },
        (e) => { e.phase51.byLanguage[0].learnerVerdictTotal -= 1; },
        (e) => { e.phase51.processAccounting.leftoverProcesses = 1; },
        (e) => { e.phase51.processAccounting.stillRunningAtEnd = 1; },
        (e) => { e.phase51.killProfiles[4].slotsQuarantined = 0; },
        (e) => { e.phase51.linuxGoJudgeSandbox = 'PASS'; },
        (e) => { e.phase51.springProductionCluster = 'PASS'; },
        (e) => {
            const w = e.phase47.workers[0].workerId;
            const limit = e.phase47.workers[0].slotLimit;
            e.phase47.series[10].busyByWorker[w] = limit + 1;
        },
        (e) => { e.phase47.invariants.drainStopsNewClaims = false; },
    ];
    for (let i = 0; i < mutations.length; i++) {
        const m = structuredClone(good);
        mutations[i](m);
        const res = evaluateEvidenceInvariants(m);
        assert.equal(res.ok, false, `mutation ${i} must be rejected by invariant evaluator`);
        assert.ok(res.errors.length > 0);
    }

    // Tamper SVG polyline so a point sits above the limit line (smaller y pixel).
    const svg = fs.readFileSync(svgPath, 'utf8');
    const firstPolyMatch = svg.match(/<polyline\b[^>]*data-kind="busy"[^>]*\/>/);
    assert.ok(firstPolyMatch);
    const tamperedPts = firstPolyMatch[0].replace(/points="([^"]+)"/, (_, pts) => {
        const arr = pts.trim().split(/\s+/);
        const [x] = arr[0].split(',');
        arr[0] = `${x},10.00`; // way above any limit line
        return `points="${arr.join(' ')}"`;
    });
    const tamperedSvg = svg.replace(firstPolyMatch[0], tamperedPts);
    assert.throws(() => verifySvgGeometryAgainstSeries(good, tamperedSvg), /crossed above limit line|reconstructs/);
});

test('live go test -count=1 -race regeneration into --out temp dir matches schema/fields and leaves tree clean with 0 leftover processes', { timeout: 115_000 }, (t) => {
    const beforeEvidenceBytes = fs.readFileSync(evidencePath);
    const beforeSvgBytes = fs.readFileSync(svgPath);
    const committed = JSON.parse(beforeEvidenceBytes.toString('utf8'));

    const outTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-tc47-51-regen-'));
    try {
        const started = Date.now();
        const regen = runGoSchedulerAudit({ repoRoot, outDir: outTmp, race: true, timeoutMs: 105_000 });
        const elapsedMs = Date.now() - started;
        t.diagnostic(`live go test -race audit completed in ${elapsedMs}ms`);

        assert.equal(regen.goTest.race, true);
        assert.equal(regen.goTest.exitCode, 0);
        assert.equal(regen.goTest.packagePassAction, true);
        assert.equal(regen.goTest.failEvents, 0);
        assert.equal(regen.goTest.skipEvents, 0);
        assert.ok(elapsedMs < 110_000, `audit must stay within timeout budget, took ${elapsedMs}ms`);

        assert.ok(fs.existsSync(regen.evidencePath));
        assert.ok(fs.existsSync(regen.svgPath));
        const regenEvidenceRaw = fs.readFileSync(regen.evidencePath, 'utf8');
        assert.equal(regenEvidenceRaw, canonicalJson(regen.evidence));
        const evalRegen = evaluateEvidenceInvariants(regen.evidence);
        assert.equal(evalRegen.ok, true, `regenerated evidence invariant errors: ${evalRegen.errors.join('; ')}`);

        // Schema / field consistency with committed evidence (wall-clock numbers and
        // non-deterministic sample timings naturally vary run-to-run; contract shape is fixed).
        assert.deepEqual(Object.keys(regen.evidence).sort(), Object.keys(committed).sort());
        assert.equal(regen.evidence.schemaVersion, committed.schemaVersion);
        assert.deepEqual(regen.evidence.labels, committed.labels);
        assert.deepEqual(
            regen.evidence.phase47.workers.map((w) => ({ id: w.workerId, limit: w.slotLimit, profile: w.profile })),
            committed.phase47.workers.map((w) => ({ id: w.workerId, limit: w.slotLimit, profile: w.profile })),
        );
        assert.deepEqual(
            regen.evidence.phase51.killProfiles.map((k) => ({ profile: k.profile, repetitions: k.repetitions })),
            committed.phase51.killProfiles.map((k) => ({ profile: k.profile, repetitions: k.repetitions })),
        );
        assert.deepEqual(
            regen.evidence.phase51.byLanguage.map((r) => r.language),
            committed.phase51.byLanguage.map((r) => r.language),
        );
        assert.deepEqual(
            regen.evidence.phase51.faultInjection.map((f) => f.name).sort(),
            committed.phase51.faultInjection.map((f) => f.name).sort(),
        );
        assert.deepEqual(Object.keys(regen.evidence.phase47.invariants).sort(), Object.keys(committed.phase47.invariants).sort());
        for (const kp of regen.evidence.phase51.killProfiles) {
            assert.ok(kp.latencyMs.p95 > 0 && kp.requeueMeasuredCount >= 0);
        }

        // Regenerated SVG must match regenerated series geometry and point count.
        const regenSvgText = fs.readFileSync(regen.svgPath, 'utf8');
        assert.equal(regenSvgText, buildSlotTimelineSvg(regen.evidence.phase47));
        verifySvgGeometryAgainstSeries(regen.evidence, regenSvgText);

        // Out-dir mode never overwrote committed files in working tree.
        assert.equal(Buffer.compare(fs.readFileSync(evidencePath), beforeEvidenceBytes), 0, 'committed evidence untouched by --out run');
        assert.equal(Buffer.compare(fs.readFileSync(svgPath), beforeSvgBytes), 0, 'committed SVG untouched by --out run');

        // Process hygiene: Go-side accounting plus real Windows process table check.
        assert.equal(regen.evidence.phase51.processAccounting.leftoverProcesses, 0);
        assert.equal(regen.evidence.phase51.processAccounting.stillRunningAtEnd, 0);
        assert.equal(regen.evidence.phase51.processAccounting.spawned, regen.evidence.phase51.processAccounting.exitedAndReaped);
        if (process.platform === 'win32') {
            let out = '';
            try {
                out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq sched-worker.exe', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
            } catch (err) {
                out = String(err.stdout || '');
            }
            assert.equal(out.toLowerCase().includes('sched-worker.exe'), false, '0 sched-worker.exe helper processes remain in OS process table');
        }
    } finally {
        fs.rmSync(outTmp, { recursive: true, force: true });
    }
});
