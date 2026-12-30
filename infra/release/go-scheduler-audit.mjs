#!/usr/bin/env node
/**
 * Phase 47 / Phase 51 Go scheduler + real OS-process recovery audit driver.
 *
 * Runs `go test` (child process, Node stdlib only) against
 * workers/go-runner/internal/schedaudit and writes canonical JSON evidence plus
 * a pure-XML SVG slot timeline chart. Pure on import; never touches plan files,
 * version-control metadata, external ports or containers.
 *
 * Usage:
 *   node infra/release/go-scheduler-audit.mjs [--out <dir>] [--no-race]
 * Default output dir is infra/release next to this script's parent. Default uses
 * `-race` (measured ~32s on Windows, well inside the 120s test budget).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = path.resolve(MODULE_DIR, '..', '..');
export const EVIDENCE_FILENAME = 'go-scheduler-evidence-v1.json';
export const SVG_FILENAME = 'go-scheduler-slot-timeline-v1.svg';
export const SCHEMA_VERSION = 'go-scheduler-evidence-v1';
export const PHASE47_MODEL_LABEL = 'go-scheduler-simulation';
export const PHASE51_SCOPE_LABEL = 'local-os-process-kill-drill';
export const NOT_RUN_SANDBOX = 'NOT_RUN_EXTERNAL_SANDBOX';
export const NOT_RUN = 'NOT_RUN';
export const GO_TEST_PACKAGE = './internal/schedaudit';

const REQUIRED_KILL_PROFILES = [
    'kill_running_after_claim',
    'kill_before_result_send',
    'kill_during_result_send',
    'kill_after_result_sent_before_cleanup_ack',
    'cleanup_hang_quarantine',
];
const KILL_BEFORE_SETTLE_PROFILES = [
    'kill_running_after_claim',
    'kill_before_result_send',
    'kill_during_result_send',
];
const REQUIRED_LANGUAGES = ['cpp', 'python', 'java'];

export function canonicalValue(v) {
    if (Array.isArray(v)) return v.map(canonicalValue);
    if (v !== null && typeof v === 'object') {
        const out = {};
        for (const k of Object.keys(v).sort()) {
            if (v[k] !== undefined) out[k] = canonicalValue(v[k]);
        }
        return out;
    }
    return v;
}

export function canonicalJson(obj) {
    return `${JSON.stringify(canonicalValue(obj), null, 2)}\n`;
}

export function normalizeWindowsEnv(envIn = process.env) {
    const out = {};
    for (const [k, v] of Object.entries(envIn)) {
        if (v === undefined) continue;
        const existingKey = Object.keys(out).find((ek) => ek.toLowerCase() === k.toLowerCase());
        if (existingKey && existingKey !== k) delete out[existingKey];
        out[k] = v;
    }
    // On Windows Node's process.env key is `Path`; collapse to a single platform-appropriate key.
    const pathKeys = Object.keys(out).filter((k) => k.toLowerCase() === 'path');
    if (pathKeys.length > 1) {
        const preferred = pathKeys.includes('Path') ? out.Path : (pathKeys.includes('PATH') ? out.PATH : out[pathKeys[0]]);
        for (const k of pathKeys) delete out[k];
        out[process.platform === 'win32' ? 'Path' : 'PATH'] = preferred;
    }
    delete out.NODE_TEST_CONTEXT;
    return out;
}

function xmlEscape(s) {
    return String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

const WORKER_COLORS = ['#2563eb', '#059669', '#d97706', '#7c3aed', '#dc2626'];

/**
 * Build pure-XML SVG slot timeline from measured Phase 47 time series.
 * Contains <title>/<desc> text alternative, one busy-slot polyline per worker
 * (points count == series.length) and dashed horizontal limit lines per worker.
 */
export function buildSlotTimelineSvg(phase47) {
    const series = Array.isArray(phase47.series) ? phase47.series : [];
    const workers = Array.isArray(phase47.workers) ? phase47.workers : [];
    const W = 1180;
    const H = 620;
    const padL = 72;
    const padR = 320;
    const padT = 92;
    const padB = 76;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const maxT = Math.max(1, ...series.map((p) => Number(p.tMs) || 0));
    const maxLimit = Math.max(1, ...workers.map((w) => Number(w.slotLimit) || 1));
    const yMax = maxLimit + 2;
    const xScale = (t) => padL + (Number(t) / maxT) * plotW;
    const yScale = (b) => padT + plotH - (Number(b) / yMax) * plotH;
    const fx = (n) => (Math.round(n * 100) / 100).toFixed(2);

    const out = [];
    out.push('<?xml version="1.0" encoding="UTF-8"?>');
    out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="chart-title chart-desc">`);
    out.push(`  <title id="chart-title">Phase 47 Go scheduler busy slots over time versus per-worker slot limits</title>`);
    const peaks = workers.map((w) => `${w.workerId} peak ${w.slotLimit ? (phase47.perWorker || []).find((p) => p.workerId === w.workerId)?.maxSampleBusy ?? 'n/a' : 'n/a'}/${w.slotLimit}`).join('; ');
    out.push(`  <desc id="chart-desc">${xmlEscape(`Model: ${phase47.model}. Real Go runner.Scheduler executing simulated jobs, contest burst, slow worker, cancels and drains. Busy slots never exceed per-worker limits (${peaks}). Series samples: ${series.length}; queue wait p95: ${phase47.queueWaitMs?.p95 ?? 'n/a'} ms; job age p95: ${phase47.jobAgeMs?.p95 ?? 'n/a'} ms. Simulation only, not Spring live queue.`)}</desc>`);
    out.push('  <rect width="100%" height="100%" fill="#ffffff"/>');
    out.push(`  <text x="${padL}" y="36" font-family="sans-serif" font-size="19" font-weight="bold" fill="#111827">Phase 47 — Busy slots by worker vs per-worker limits (go-scheduler-simulation)</text>`);
    out.push(`  <text x="${padL}" y="58" font-family="sans-serif" font-size="12.5" fill="#374151">${xmlEscape(`Real runner.Scheduler code; simulated job durations/load. Samples=${series.length}, duration=${phase47.durationMs}ms, queue wait p50/p95/p99=${phase47.queueWaitMs?.p50}/${phase47.queueWaitMs?.p95}/${phase47.queueWaitMs?.p99}ms, cancels=${phase47.cancelCounts?.totalAll}. Solid = busy slots, dashed = slot limit.`)}</text>`);

    // Plot background + Y gridlines (integer slot counts).
    out.push(`  <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="#f9fafb" stroke="#d1d5db"/>`);
    for (let b = 0; b <= yMax; b++) {
        const y = yScale(b);
        out.push(`  <line x1="${padL}" y1="${fx(y)}" x2="${padL + plotW}" y2="${fx(y)}" stroke="${b % 2 === 0 ? '#e5e7eb' : '#f3f4f6'}" stroke-width="1"/>`);
        out.push(`  <text x="${padL - 10}" y="${fx(y + 4)}" text-anchor="end" font-family="sans-serif" font-size="12" fill="#374151">${b}</text>`);
    }
    out.push(`  <text x="22" y="${padT + plotH / 2}" text-anchor="middle" font-family="sans-serif" font-size="13" fill="#1f2937" transform="rotate(-90 22 ${padT + plotH / 2})">Busy slots (in use)</text>`);

    // X gridlines and ticks.
    const tickCount = 6;
    for (let i = 0; i <= tickCount; i++) {
        const t = (maxT * i) / tickCount;
        const x = xScale(t);
        out.push(`  <line x1="${fx(x)}" y1="${padT}" x2="${fx(x)}" y2="${padT + plotH}" stroke="#e5e7eb" stroke-width="1"/>`);
        out.push(`  <text x="${fx(x)}" y="${padT + plotH + 20}" text-anchor="middle" font-family="sans-serif" font-size="12" fill="#374151">${Math.round(t)}</text>`);
    }
    out.push(`  <text x="${padL + plotW / 2}" y="${H - 22}" text-anchor="middle" font-family="sans-serif" font-size="13" fill="#1f2937">Elapsed time (ms from simulation start)</text>`);

    // Horizontal per-worker limit lines (dashed) — never crossed by busy polylines.
    workers.forEach((w, i) => {
        const color = WORKER_COLORS[i % WORKER_COLORS.length];
        const y = yScale(w.slotLimit);
        out.push(`  <line data-kind="limit" data-worker="${xmlEscape(w.workerId)}" data-limit="${w.slotLimit}" x1="${padL}" y1="${fx(y)}" x2="${padL + plotW}" y2="${fx(y)}" stroke="${color}" stroke-width="1.8" stroke-dasharray="7 5" opacity="0.85"/>`);
    });

    // Busy-slot polylines per worker.
    workers.forEach((w, i) => {
        const color = WORKER_COLORS[i % WORKER_COLORS.length];
        const pts = series.map((p) => `${fx(xScale(p.tMs))},${fx(yScale(p.busyByWorker[w.workerId] ?? 0))}`).join(' ');
        out.push(`  <polyline data-kind="busy" data-worker="${xmlEscape(w.workerId)}" data-slot-limit="${w.slotLimit}" data-point-count="${series.length}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linejoin="round" points="${pts}"/>`);
    });

    // Right-hand legend and claim-vs-limit reconciliation table.
    const lx = padL + plotW + 26;
    out.push(`  <text x="${lx}" y="${padT + 6}" font-family="sans-serif" font-size="14" font-weight="bold" fill="#111827">Worker claim vs limit</text>`);
    workers.forEach((w, i) => {
        const color = WORKER_COLORS[i % WORKER_COLORS.length];
        const pw = (phase47.perWorker || []).find((p) => p.workerId === w.workerId) || {};
        const y = padT + 34 + i * 74;
        out.push(`  <rect x="${lx}" y="${y - 14}" width="22" height="4" fill="${color}"/>`);
        out.push(`  <text x="${lx + 28}" y="${y - 8}" font-family="sans-serif" font-size="13" font-weight="bold" fill="#111827">${xmlEscape(`${w.workerId} (${w.profile})`)}</text>`);
        out.push(`  <text x="${lx + 28}" y="${y + 10}" font-family="sans-serif" font-size="12" fill="#374151">${xmlEscape(`limit=${w.slotLimit} peakInUse=${pw.peakInUse} maxSampleBusy=${pw.maxSampleBusy}`)}</text>`);
        out.push(`  <text x="${lx + 28}" y="${y + 27}" font-family="sans-serif" font-size="12" fill="#059669">${xmlEscape(`limit respected: ${pw.neverExceededLimit ? 'yes' : 'NO'}`)}</text>`);
    });
    const infoY = padT + 34 + workers.length * 74 + 12;
    const infoLines = [
        `Cancel while queued: ${phase47.cancelCounts?.whileQueued ?? 0}`,
        `Cancel while running: ${phase47.cancelCounts?.whileRunning ?? 0}`,
        `Drain pending canceled: ${phase47.cancelCounts?.drainPending ?? 0}`,
        `Drain timeout canceled: ${phase47.cancelCounts?.drainTimeout ?? 0}`,
        `Job age p50/p95: ${phase47.jobAgeMs?.p50}/${phase47.jobAgeMs?.p95}ms`,
        `Scope: local Go simulation only`,
        `Spring live queue: ${NOT_RUN}`,
    ];
    infoLines.forEach((line, idx) => {
        out.push(`  <text x="${lx}" y="${infoY + idx * 22}" font-family="sans-serif" font-size="12" fill="#1f2937">${xmlEscape(line)}</text>`);
    });

    out.push('</svg>');
    return `${out.join('\n')}\n`;
}

export function parseSvgPolylines(svgText) {
    const polys = [];
    const re = /<polyline\b([^>]*)\/>/g;
    for (const m of svgText.matchAll(re)) {
        const attrs = {};
        for (const a of m[1].matchAll(/([a-zA-Z0-9_-]+)="([^"]*)"/g)) attrs[a[1]] = a[2];
        const points = (attrs.points || '').trim().split(/\s+/).filter(Boolean).map((pair) => {
            const [x, y] = pair.split(',').map(Number);
            return { x, y };
        });
        polys.push({ attrs, points });
    }
    return polys;
}

export function parseSvgLimitLines(svgText) {
    const lines = [];
    for (const m of svgText.matchAll(/<line\b([^>]*)\/>/g)) {
        const attrs = {};
        for (const a of m[1].matchAll(/([a-zA-Z0-9_-]+)="([^"]*)"/g)) attrs[a[1]] = a[2];
        if (attrs['data-kind'] === 'limit') {
            lines.push({ worker: attrs['data-worker'], limit: Number(attrs['data-limit']), y: Number(attrs.y1) });
        }
    }
    return lines;
}

export function evaluateEvidenceInvariants(evidence) {
    const errors = [];
    const fail = (msg) => errors.push(msg);
    if (!evidence || typeof evidence !== 'object') return { ok: false, errors: ['evidence missing'] };
    if (evidence.schemaVersion !== SCHEMA_VERSION) fail('schemaVersion mismatch');
    if (evidence.invariantsOK !== true) fail('invariantsOK is not true');

    const p47 = evidence.phase47;
    if (!p47 || p47.model !== PHASE47_MODEL_LABEL) fail('phase47 model label mismatch');
    if (p47) {
        const workers = Array.isArray(p47.workers) ? p47.workers : [];
        const series = Array.isArray(p47.series) ? p47.series : [];
        if (series.length < 50) fail(`phase47 series too short (${series.length})`);
        for (let i = 1; i < series.length; i++) {
            if (!(series[i].tMs >= series[i - 1].tMs)) fail(`series tMs not monotonic at index ${i}`);
        }
        const limits = Object.fromEntries(workers.map((w) => [w.workerId, w.slotLimit]));
        for (const pt of series) {
            for (const w of workers) {
                const b = pt.busyByWorker?.[w.workerId] ?? -1;
                const q = pt.quarantinedByWorker?.[w.workerId] ?? 0;
                if (b < 0 || b > limits[w.workerId] || b + q > limits[w.workerId]) {
                    fail(`series sample t=${pt.tMs} exceeds slot limit for ${w.workerId}: busy=${b} q=${q} limit=${limits[w.workerId]}`);
                    break;
                }
            }
        }
        for (const pw of p47.perWorker || []) {
            if (!pw.neverExceededLimit || pw.peakInUse > pw.slotLimit || pw.maxSampleBusy > pw.slotLimit) {
                fail(`per-worker peak exceeded limit: ${pw.workerId}`);
            }
            if (pw.inUseAtEnd !== 0) fail(`inUseAtEnd != 0 for ${pw.workerId}`);
        }
        for (const [k, v] of Object.entries(p47.invariants || {})) {
            if (v !== true) fail(`phase47 invariant false: ${k}`);
        }
        if (!p47.invariants || Object.keys(p47.invariants).length < 8) fail('phase47 invariants map incomplete');
        if (p47.limitViolations !== 0) fail('phase47 limitViolations != 0');
        if (p47.terminalCount !== p47.submitted) fail('phase47 terminalCount != submitted');
        if (!(p47.cancelCounts?.whileQueued >= 1 && p47.cancelCounts?.whileRunning >= 1 && p47.cancelCounts?.drainTimeout >= 1)) {
            fail('phase47 expected nonzero queued, running and drain-timeout cancels');
        }
        if (!(p47.queueWaitMs?.p95 > 0 && p47.jobAgeMs?.p95 > 0)) fail('phase47 queue wait / job age p95 must be positive');
        if (p47.submitted < 80) fail('phase47 mixed workload too small (<80 jobs)');
    }

    const p51 = evidence.phase51;
    if (!p51 || p51.scope !== PHASE51_SCOPE_LABEL) fail('phase51 scope label mismatch');
    if (p51) {
        if (p51.springProductionCluster !== NOT_RUN) fail('springProductionCluster must be NOT_RUN');
        if (p51.linuxGoJudgeSandbox !== NOT_RUN_SANDBOX) fail('linuxGoJudgeSandbox must be NOT_RUN_EXTERNAL_SANDBOX');
        if (p51.realMultiLanguageSandboxes !== NOT_RUN) fail('realMultiLanguageSandboxes must be NOT_RUN');
        if (p51.languagesAreWorkloadProfiles !== true) fail('languagesAreWorkloadProfiles must be true');
        if (p51.httpPort === 8888 || !(p51.httpPort > 0)) fail('httpPort invalid or forbidden port');

        const kps = Array.isArray(p51.killProfiles) ? p51.killProfiles : [];
        if (kps.length !== REQUIRED_KILL_PROFILES.length) fail('killProfiles length != 5');
        for (const name of REQUIRED_KILL_PROFILES) {
            const kp = kps.find((k) => k.profile === name);
            if (!kp) {
                fail(`missing kill profile ${name}`);
                continue;
            }
            if (!(kp.repetitions >= 30 && kp.measuredJobs >= 30)) fail(`${name}: fewer than 30 measured jobs`);
            if (kp.lostCount !== 0 || kp.doubleFinalizeCount !== 0 || kp.doubleScoreCount !== 0) fail(`${name}: lost/double settle/double score nonzero`);
            if (kp.missingSamples !== 0) fail(`${name}: missingSamples != 0`);
            if (!kp.slotsReturnedPlusQuarantinedOK || kp.slotsBusyAtEnd !== 0 || kp.slotsReturnedOrReclaimed + kp.slotsQuarantined !== kp.slotsAllocated) {
                fail(`${name}: slot conservation failed`);
            }
            if (kp.perJobSettleTransitionsOne !== true) fail(`${name}: SettleTransitions != 1 on some job`);
            if (!(kp.lateOldResultsReplayed >= 30 && kp.lateOldResultsRejected === kp.lateOldResultsReplayed)) {
                fail(`${name}: late old results not all rejected`);
            }
            if (!(kp.latencyMs?.p95 > 0 && kp.baselineLatencyMs?.p95 > 0)) fail(`${name}: latency percentiles must be positive`);
            if (KILL_BEFORE_SETTLE_PROFILES.includes(name)) {
                if (!(kp.p95ImpactMs > 0) || !(kp.requeueMs?.p95 > 0) || kp.requeueMeasuredCount < 1) {
                    fail(`${name}: expected positive p95 impact and positive requeue measurement`);
                }
            }
        }
        const cleanKh = kps.find((k) => k.profile === 'cleanup_hang_quarantine');
        if (cleanKh && !(cleanKh.slotsQuarantined > 0 && cleanKh.infraErrorsSE > 0 && cleanKh.decision !== 'keep')) {
            fail('cleanup_hang_quarantine must demonstrate quarantine, SE and non-keep decision');
        }

        if (p51.lostJobs !== 0 || p51.duplicateSettles !== 0 || p51.missingSamples !== 0) fail('aggregate lost/dup/missing nonzero');
        if (p51.allSlotsAccounted !== true || p51.slotsAllocated !== p51.slotsReturnedOrReclaimed + p51.slotsQuarantined) fail('aggregate slot accounting failed');
        const pa = p51.processAccounting || {};
        if (!(pa.leftoverProcesses === 0 && pa.stillRunningAtEnd === 0 && pa.spawned === pa.exitedAndReaped && pa.spawned > 50 && pa.hardKilledByOS >= 100)) {
            fail('process accounting failed or insufficient OS kills');
        }

        const faults = Array.isArray(p51.faultInjection) ? p51.faultInjection : [];
        if (faults.length < 5 || faults.some((f) => f.passed !== true)) fail('fault injection cases missing or failed');
        for (const reqFault of [
            'network_drop_before_commit_retry_same_attempt',
            'network_drop_ack_after_commit_retry_same_attempt',
            'clock_skew_minus30s_logical_offset',
            'clock_skew_plus30s_logical_offset',
            'replay_old_result_after_worker_b_settled',
        ]) {
            if (!faults.some((f) => f.name === reqFault && f.passed === true)) fail(`missing/failed fault case ${reqFault}`);
        }

        const rows = Array.isArray(p51.byLanguage) ? p51.byLanguage : [];
        for (const lang of REQUIRED_LANGUAGES) {
            const r = rows.find((x) => x.language === lang);
            if (!r) {
                fail(`missing byLanguage row ${lang}`);
                continue;
            }
            if (r.assignedKillJobs < 30 || r.missingSamples !== 0 || r.firstAttemptAccountingOK !== true) {
                fail(`byLanguage ${lang}: sample or accounting failure`);
            }
            if (r.learnerVerdictTotal + r.infraErrorsSE !== r.assignedKillJobs) {
                fail(`byLanguage ${lang}: verdict + SE != assignedKillJobs (implicit sample drop?)`);
            }
        }
        for (const [k, v] of Object.entries(p51.decisionSelfChecks || {})) {
            if (v !== true) fail(`decisionSelfCheck false: ${k}`);
        }
        if (!Array.isArray(p51.exceptions) || p51.exceptions.length < 5) fail('exceptions table too small');
        if (!Array.isArray(p51.profileDecisions) || !p51.profileDecisions.some((d) => d.decision !== 'keep' && d.triggeredByEvidence)) {
            fail('expected at least one evidence-triggered non-keep profile decision');
        }
    }

    return { ok: errors.length === 0, errors };
}

export function runGoSchedulerAudit(options = {}) {
    const repoRoot = path.resolve(options.repoRoot || DEFAULT_REPO_ROOT);
    const outDir = path.resolve(options.outDir || path.join(repoRoot, 'infra', 'release'));
    const race = options.race !== false;
    const timeoutMs = options.timeoutMs || 110_000;
    fs.mkdirSync(outDir, { recursive: true });

    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-go-sched-audit-'));
    const rawReportPath = path.join(tmpOut, 'raw-audit.json');
    try {
        const goRunnerDir = path.join(repoRoot, 'workers', 'go-runner');
        const env = normalizeWindowsEnv(process.env);
        env.CN_SCHEDAUDIT_RUN = '1';
        env.CN_SCHEDAUDIT_OUT = rawReportPath;
        env.CN_SCHEDAUDIT_MODULE_DIR = goRunnerDir;
        env.GOPROXY = 'off';
        if (race) env.CGO_ENABLED = '1';

        const args = ['test', '-tags=audit', '-count=1', '-json', '-run=^$'];
        if (race) args.push('-race');
        args.push(GO_TEST_PACKAGE);

        const started = Date.now();
        const res = spawnSync('go', args, {
            cwd: goRunnerDir,
            env,
            encoding: 'utf8',
            maxBuffer: 64 * 1024 * 1024,
            timeout: timeoutMs,
            windowsHide: true,
        });
        const durationMs = Date.now() - started;
        if (res.error) throw new Error(`go test spawn error: ${res.error.message}`);
        if (res.status !== 0) {
            throw new Error(`go test failed (exit ${res.status}, signal=${res.signal}):\n${res.stderr}\n${res.stdout.slice(-6000)}`);
        }

        const events = res.stdout.split(/\r?\n/).filter((l) => l.trim().startsWith('{')).map((l) => JSON.parse(l));
        const failEvents = events.filter((e) => e.Action === 'fail');
        const skipEvents = events.filter((e) => e.Action === 'skip');
        const packagePass = events.some((e) => e.Action === 'pass' && !e.Test);
        if (failEvents.length !== 0 || skipEvents.length !== 0 || !packagePass) {
            throw new Error(`unexpected go test -json actions: fail=${failEvents.length} skip=${skipEvents.length} packagePass=${packagePass}`);
        }
        if (!fs.existsSync(rawReportPath)) throw new Error('Go audit did not write raw report JSON');
        const rawReport = JSON.parse(fs.readFileSync(rawReportPath, 'utf8'));

        const goTestSummary = {
            command: `go test -tags=audit -count=1 -json -run=^$${race ? ' -race' : ''} ${GO_TEST_PACKAGE}`,
            race,
            exitCode: res.status,
            packagePassAction: packagePass,
            failEvents: failEvents.length,
            skipEvents: skipEvents.length,
        };
        const evidence = {
            ...rawReport,
            goTest: goTestSummary,
            svgFilename: SVG_FILENAME,
        };
        const evalRes = evaluateEvidenceInvariants(evidence);
        if (!evalRes.ok) throw new Error(`audit evidence invariants failed: ${evalRes.errors.join('; ')}`);

        const evidencePath = path.join(outDir, EVIDENCE_FILENAME);
        const svgPath = path.join(outDir, SVG_FILENAME);
        fs.writeFileSync(evidencePath, canonicalJson(evidence), 'utf8');
        fs.writeFileSync(svgPath, buildSlotTimelineSvg(evidence.phase47), 'utf8');
        return { evidence, evidencePath, svgPath, goTest: { ...goTestSummary, durationMs } };
    } finally {
        fs.rmSync(tmpOut, { recursive: true, force: true });
    }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
    const argv = process.argv.slice(2);
    let outDir;
    let race = true;
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--out') outDir = argv[++i];
        else if (argv[i] === '--no-race') race = false;
        else {
            console.error(`Unknown argument: ${argv[i]}`);
            process.exit(2);
        }
    }
    try {
        const r = runGoSchedulerAudit({ outDir, race });
        console.log(JSON.stringify({
            ok: true,
            evidencePath: r.evidencePath,
            svgPath: r.svgPath,
            race: r.goTest.race,
            durationMs: r.goTest.durationMs,
            phase47Samples: r.evidence.phase47.series.length,
            phase51HardKills: r.evidence.phase51.processAccounting.hardKilledByOS,
        }, null, 2));
    } catch (err) {
        console.error(err && err.stack ? err.stack : String(err));
        process.exit(1);
    }
}
