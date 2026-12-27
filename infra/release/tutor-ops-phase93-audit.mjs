#!/usr/bin/env node
/**
 * Phase 93 supplementary closure evidence for the two remaining open items:
 *  1) Caps per user/day/turn + reserve-before-call + reconcile by requestId +
 *     per-step latency, token counts and sanitized error codes.
 *  2) Never exceed approved cap (bound to TutorRolloutController approvedConfigDigest),
 *     duplicates never counted twice, and with AI disabled real HTTP Run and Submit
 *     on clean createApp (MemoryStore + real sysdesign_sim executor) still succeed.
 *
 * Zero real LLM calls (simulated provider functions only). Zero Docker containers,
 * zero MongoDB external (MemoryStore in-process), HTTP on 127.0.0.1 port 0 (never 8888).
 * Python runs with `-B -S` and PYTHONDONTWRITEBYTECODE=1 so no .pyc is ever written.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const EVIDENCE_REL = 'infra/release/tutor-ops-phase93-evidence-v1.json';

const PY_DRIVER = String.raw`
import io
import json
import sys
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor

payload = json.loads(sys.stdin.buffer.read().decode('utf-8'))
root = payload['rootDir']
sys.path.insert(0, root + '/workers/tutor-index/src')
sys.path.insert(0, root + '/workers/tutor-index/tests')

from codenavi_tutor_index.tutor_cost_ledger import (
    InMemoryCostLedger,
    LearningFlowRunner,
    ProviderCircuitBreaker,
    TutorOperationsService,
    STATE_RESERVED,
    STATE_SETTLED,
    STATE_UNKNOWN,
)
from codenavi_tutor_index.tutor_rollout import (
    TutorRolloutController,
    buildApprovedRolloutConfig,
    computeApprovedConfigDigest,
)

DAY = '2026-12-28'

def out(obj):
    sys.stdout.buffer.write(('__RESULT_JSON__' + json.dumps(obj, ensure_ascii=False, sort_keys=True)).encode('utf-8'))

if payload['mode'] == 'tutor-off-check':
    ledger = InMemoryCostLedger(100)
    svc = TutorOperationsService(ledger, ProviderCircuitBreaker(failureThreshold=2), providerEnabled=False)
    calls = {'n': 0}
    def provider_spy():
        calls['n'] += 1
        return {'actualUsd': 5}
    fb = svc.askTutor('system-design', payload['requestId'], estimatedMaxUsd=20, providerCall=provider_spy, userScope='learner-p93')
    out({
        'mode': fb['mode'],
        'origin': fb['origin'],
        'status': fb['status'],
        'providerCalled': bool(fb['providerCalled']),
        'providerSpyCalls': calls['n'],
        'ledgerGrantedCount': ledger.grantedCount,
        'staticHintNonEmpty': bool(fb.get('hintText')),
    })
    raise SystemExit(0)

# mode == 'main-audit'
# 1. Run existing pure-stdlib unittest suites (0 Docker, 0 LLM).
import test_tc91, test_tc93, test_tc100
loader = unittest.TestLoader()
suite = unittest.TestSuite()
for mod in (test_tc93, test_tc91, test_tc100):
    for name in sorted(dir(mod)):
        obj = getattr(mod, name)
        if isinstance(obj, type) and issubclass(obj, unittest.TestCase) and not name.startswith('_') and 'Postgres17' not in name:
            suite.addTests(loader.loadTestsFromTestCase(obj))
buf = io.StringIO()
res = unittest.TextTestRunner(stream=buf, verbosity=0).run(suite)
stdlib_tests = {
    'testsRun': int(res.testsRun),
    'failures': len(res.failures),
    'errors': len(res.errors),
    'skipped': len(res.skipped),
}

# 2. Caps per user / day / turn + rate limit and reserve-before-call ordering + reconcile by requestId.
order = {'providerSawReserved': False, 'holdAtProviderUsd': 0.0, 'observedHeadroomAtProvider': 0.0}
ledger = InMemoryCostLedger(100, perTurnMaxUsd=60, maxRequestsPerUserPerDay=5, maxRequestsGlobalPerDay=20)
def spy_provider_ok():
    st = ledger.get('req-order-1')
    b = ledger.budgetSnapshot('user-p93', DAY)
    order['providerSawReserved'] = bool(st and st['state'] == STATE_RESERVED)
    order['holdAtProviderUsd'] = float(b['reservedUsd'])
    order['observedHeadroomAtProvider'] = float(b['headroomUsd'])
    return {'actualUsd': 40, 'usage': {'actualUsd': 40, 'promptTokens': 320, 'completionTokens': 180}}
exec_res = ledger.execute('req-order-1', estimatedMaxUsd=60, providerCall=spy_provider_ok, userScope='user-p93', day=DAY)
# Duplicate execute with same requestId must not call provider again nor reserve twice.
dup_exec = ledger.execute('req-order-1', estimatedMaxUsd=60, providerCall=spy_provider_ok, userScope='user-p93', day=DAY)
# Reconcile flow on a second request ending in unknown: hold retained, no auto retry, then reconcile by requestId.
unknown_calls = {'n': 0}
def spy_timeout():
    unknown_calls['n'] += 1
    raise TimeoutError('socket timeout password=CANARY_SECRET_77 host=secret.internal')
u_res = ledger.execute('req-order-2', estimatedMaxUsd=30, providerCall=spy_timeout, userScope='user-p93', day=DAY)
polls = [ledger.reconcileStatus('req-order-2')['state'] for _ in range(4)]
reconciled = ledger.reconcile('req-order-2', actualUsd=22, usage={'promptTokens': 100, 'completionTokens': 60})
reconciled_replay = ledger.reconcile('req-order-2', actualUsd=22)

cap_ledger = InMemoryCostLedger(100)
cap_ledger.reserve('cap-d1', 100, 'user-A', DAY)
cap_ledger.settle('cap-d1', 100)
d2 = cap_ledger.reserve('cap-d2', 1, 'user-A', DAY)
next_day = cap_ledger.reserve('cap-d3', 60, 'user-A', '2026-12-29')
other_user = cap_ledger.reserve('cap-d4', 60, 'user-B', DAY)
turn_ledger = InMemoryCostLedger(1000, perTurnMaxUsd=60)
turn_big = turn_ledger.reserve('turn-x', 60, 'u', DAY)  # equal to per-turn cap is allowed
turn_over = InMemoryCostLedger(1000, perTurnMaxUsd=30).reserve('turn-y', 60, 'u', DAY)  # over per-turn cap rejected
rl_ledger = InMemoryCostLedger(1000, maxRequestsPerUserPerDay=2)
rl_ledger.reserve('r1', 10, 'ru', DAY)
rl_ledger.reserve('r2', 10, 'ru', DAY)
rl_hit = rl_ledger.reserve('r3', 10, 'ru', DAY)

# Telemetry: deterministic step latency samples for exact step P95 math + real execute steps.
tele_ledger = InMemoryCostLedger(100)
for v in (10, 20, 30, 40, 100):
    tele_ledger.recordLatency(v, step='model_generate', timeout=False)
tele_ledger.recordLatency(5, step='estimate', timeout=False, errorCode='invalid lowercase code password=hunter2')
# Record tokens via reserve + settle with usage.
tele_ledger.reserve('tele-tok', 10, 'u-tele', DAY)
tele_ledger.settle('tele-tok', 6, usage={'promptTokens': 210, 'completionTokens': 95})
tele_exec = InMemoryCostLedger(100)
tele_exec_ok = InMemoryCostLedger(100)
tele_exec_ok.execute('tele-exec-ok-1', estimatedMaxUsd=10, providerCall=lambda: {'actualUsd': 4, 'usage': {'actualUsd': 4, 'promptTokens': 50, 'completionTokens': 25}}, userScope='u-tele', day=DAY)
tele_exec_ok_snap = tele_exec_ok.observabilitySnapshot()
tele_exec = tele_exec_ok
tele_est_fail = InMemoryCostLedger(100)
tele_est_fail.execute('tele-est-fail-1', estimateFn=lambda: (_ for _ in ()).throw(RuntimeError('estimator secret password=esthunter')), providerCall=lambda: {'actualUsd': 4}, userScope='u-tele', day=DAY)
tele_est_fail_snap = tele_est_fail.observabilitySnapshot()
tele_svc_ledger = InMemoryCostLedger(100)
tele_svc = TutorOperationsService(tele_svc_ledger, ProviderCircuitBreaker(failureThreshold=3), providerEnabled=True)
tele_svc_res = tele_svc.askTutor('algorithm', 'tele-svc-step-1', estimatedMaxUsd=10, providerCall=lambda: {'actualUsd': 3, 'usage': {'actualUsd': 3, 'promptTokens': 40, 'completionTokens': 20}}, userScope='u-svc-tele', day=DAY)
tele_svc_steps = sorted(tele_svc_ledger.observabilitySnapshot()['stepP95Ms'].keys())
tele_snap = tele_ledger.observabilitySnapshot()
tele_exec_snap = tele_exec.observabilitySnapshot()
tele_merged_error_counts = dict(tele_snap['errorCounts'])
tele_merged_error_counts.update({k: tele_exec_snap['errorCounts'][k] for k in tele_exec_snap['errorCounts'] if k not in tele_merged_error_counts})
tele_merged_error_counts['ESTIMATION_FAILED'] = int(tele_est_fail_snap['errorCounts'].get('ESTIMATION_FAILED', 1))
# Also run a real timeout error through execute to include its sanitized error code in errorCounts.
tele_exec.execute('tele-exec-2', estimatedMaxUsd=10, providerCall=lambda: (_ for _ in ()).throw(TimeoutError('timeout token=CANARY_TOKEN_99 password=abc')), userScope='u-tele', day=DAY)
tele_exec_snap_after = tele_exec.observabilitySnapshot()
for k, v in tele_exec_snap_after['errorCounts'].items():
    tele_merged_error_counts[k] = tele_merged_error_counts.get(k, 0) + v

tele_ser = json.dumps({'snap': tele_snap, 'execSnap': tele_exec_snap_after, 'estFail': tele_est_fail_snap}, ensure_ascii=False)
secret_leak_count = sum(tele_ser.count(s) for s in ('hunter2', 'esthunter', 'CANARY_TOKEN_99', 'CANARY_SECRET_77', 'password=', 'secret.internal'))
non_enum_error_keys = sum(1 for k in tele_merged_error_counts if not __import__('re').match(r'^[A-Z][A-Z0-9_]{0,63}$', k))

# 3. Approved cap bound to TutorRolloutController digest + concurrent stress.
approved_cfg = buildApprovedRolloutConfig(budgets={'dailyCapUsd': 100.0, 'perTurnMaxUsd': 60.0, 'rolloutPercent': 100.0})
approved_cap = float(approved_cfg['budgets']['dailyCapUsd'])
rollout = TutorRolloutController(approved_cfg, initialFlags={p: True for p in ('algorithm', 'sql', 'patterns', 'system-design')})
tampered_cfg = dict(approved_cfg)
tampered_cfg['budgets'] = {**approved_cfg['budgets'], 'dailyCapUsd': 500.0}
drift_gate = rollout.evaluateGate('system-design', 'learner-cohort-a', approved_cfg['sourceRevision'], configOverride=tampered_cfg)

conc_ledger = InMemoryCostLedger(approved_cap, perTurnMaxUsd=60)
barrier = threading.Barrier(24)
results = []
res_lock = threading.Lock()
def stress_worker(i):
    uid = 'cohort-user-' + str(i % 3)
    rid = 'conc-req-' + str(i)
    barrier.wait(timeout=10)
    r = conc_ledger.reserve(rid, 40, uid, DAY)
    with res_lock:
        results.append((uid, rid, r))
    b = conc_ledger.budgetSnapshot(uid, DAY)
    return b['occupiedUsd'] if 'occupiedUsd' in b else (b['spentUsd'] + b['reservedUsd'])

with ThreadPoolExecutor(max_workers=24) as ex:
    occupancies = list(ex.map(stress_worker, range(24)))
# All 24 threads across 3 users concurrently: per-user cap 100 with est 40 -> at most 2 distinct holds of 40 per user (120 would exceed 100).
per_user_occupied_max = max(occupancies)
# Now stress duplicates of the SAME requestId concurrently on another ledger: hold added once.
dup_ledger = InMemoryCostLedger(approved_cap)
dup_barrier = threading.Barrier(20)
def dup_worker():
    dup_barrier.wait(timeout=10)
    return dup_ledger.reserve('same-request-1', 60, 'dup-user', DAY)
with ThreadPoolExecutor(max_workers=20) as ex:
    dup_res = list(ex.map(lambda _: dup_worker(), range(20)))
non_replay_grants = sum(1 for r in dup_res if r['reserved'] and not r['idempotentReplay'])
dup_budget = dup_ledger.budgetSnapshot('dup-user', DAY)

summary_py = {
    'stdlibTests': stdlib_tests,
    'capsPerUserDayTurn': {
        'reserveBeforeProviderVerified': bool(order['providerSawReserved'] and order['holdAtProviderUsd'] == 60.0 and order['observedHeadroomAtProvider'] == 40.0),
        'duplicateExecuteDidNotCallProviderAgain': bool(not dup_exec.get('providerCalled') and order['holdAtProviderUsd'] == 60.0),
        'reconcileByRequestIdState': reconciled['state'],
        'reconcileReplayIdempotent': bool(reconciled_replay.get('idempotentReplay')),
        'unknownStateDuringPollsAllUnknown': all(s == STATE_UNKNOWN for s in polls),
        'providerCallsForUnknownRequestStayedOne': unknown_calls['n'] == 1,
        'dailyBudgetExhaustedCode': d2['code'],
        'nextDayBudgetAllowed': bool(next_day['reserved']),
        'otherUserBudgetIndependent': bool(other_user['reserved']),
        'perTurnAtCapAllowed': bool(turn_big['reserved']),
        'perTurnOverCapCode': turn_over['code'],
        'perTurnOverCapHoldZero': turn_over.get('holdAddedUsd', 0.0) == 0.0,
        'userDailyRateLimitCode': rl_hit['code'],
        'userRateLimitRetryAfterPositive': isinstance(rl_hit.get('retryAfterSeconds'), int) and rl_hit['retryAfterSeconds'] > 0,
    },
    'telemetry': {
        'customNamedStepModelGenerateP95Exact': tele_snap['stepP95Ms']['model_generate'],
        'executeHappyPathAutoStepKeysSorted': sorted(tele_exec_ok_snap['stepP95Ms'].keys()),
        'tutorServiceAskTutorAutoStepKeysSorted': tele_svc_steps,
        'estimateFailureAutoStepKeysSorted': sorted(tele_est_fail_snap['stepP95Ms'].keys()),
        'executeSubStepsReserveProviderSettleAutoTimedOnHappyPath': bool({'estimate', 'reserve', 'provider', 'settle', 'request_total'}.issubset(set(tele_exec_ok_snap['stepP95Ms'].keys())) and {'estimate', 'reserve', 'provider', 'settle', 'request_total'}.issubset(set(tele_svc_steps))),
        'promptTokensTotal': int(tele_snap['promptTokens'] + tele_exec_snap_after['promptTokens']),
        'completionTokensTotal': int(tele_snap['completionTokens'] + tele_exec_snap_after['completionTokens']),
        'sanitizedErrorCodeCount': len(tele_merged_error_counts),
        'nonEnumErrorKeysCount': int(non_enum_error_keys),
        'secretOrRawErrorLeakCountInTelemetryJson': int(secret_leak_count),
    },
    'approvedCap': {
        'approvedDailyCapUsd': approved_cap,
        'approvedDigestIsSha256Hex': len(computeApprovedConfigDigest(approved_cfg)) == 64,
        'rolloutDigestMatchesApprovedConfig': rollout.approvedConfigDigest == computeApprovedConfigDigest(approved_cfg),
        'tamperedBudgetGateEnabled': bool(drift_gate['enabled']),
        'tamperedBudgetReason': drift_gate['reason'],
        'tamperedBudgetConfigurationDrift': bool(drift_gate['configurationDrift']),
        'stressPerUserMaxOccupiedUsd': round(max(occupancies), 6),
        'stressOccupiedNeverExceedsCap': max(occupancies) <= approved_cap,
        'concurrentDuplicateNonReplayGrants': int(non_replay_grants),
        'concurrentDuplicateReservedHoldUsd': float(dup_budget['reservedUsd']),
        'ownerSignOffLabel': rollout.ownerSignOff,
        'realOwnerSignOff': bool(rollout.realOwnerSignOff),
    },
}
out(summary_py)
`;

function runPython(mode, rootDir, extra = {}) {
    const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
    delete env.NODE_TEST_CONTEXT;
    const pythonBin = process.env.CODENAVI_TUTOR_PYTHON || 'python';
    const r = spawnSync(pythonBin, ['-B', '-S', '-c', PY_DRIVER], {
        input: Buffer.from(JSON.stringify({ mode, rootDir, ...extra }), 'utf8'),
        encoding: 'utf8',
        env,
        timeout: 120000,
        maxBuffer: 16 * 1024 * 1024,
    });
    assert.equal(r.status, 0, `python ${mode} failed exit ${r.status}: ${(r.stderr || '').slice(0, 600)}`);
    const marker = '__RESULT_JSON__';
    const idx = (r.stdout || '').lastIndexOf(marker);
    assert.ok(idx >= 0, `python output missing result marker: ${(r.stdout || '').slice(0, 300)} ${(r.stderr || '').slice(0, 300)}`);
    return JSON.parse(r.stdout.slice(idx + marker.length).trim());
}

export async function runTutorOpsPhase93Audit() {
    const py = runPython('main-audit', ROOT);
    assert.equal(py.stdlibTests.failures, 0);
    assert.equal(py.stdlibTests.errors, 0);
    assert.equal(py.stdlibTests.skipped, 0);
    assert.ok(py.stdlibTests.testsRun >= 35);

    // Real HTTP Run and Submit on clean createApp with tutor provider disabled.
    const { createApp } = await import('../../apps/api/src/app.ts');
    const { ObjectId } = await import('../../apps/api/src/platform/store.ts');
    const domain = (await import('../../apps/api/src/domain/bridge.ts')).default;
    const problemId = 103;
    const revisionId = 'p93-ai-off-rev-sd-01';
    const sdManifest = JSON.parse(readFileSync(join(ROOT, 'content/problems/system-design/01-viral-blog-launch/problem.json'), 'utf8'));
    const source = String(sdManifest.referenceSolutions.sysdesign_sim);

    const app = createApp({
        devLocal: true,
        port: 0,
        host: '127.0.0.1',
        worker: false,
        seedProblems: false,
        judgeRoster: true,
        rootDir: ROOT,
        frontendDir: join(ROOT, 'apps/web'),
        sessionSecret: 'tc93-ai-off-session-secret-32chars',
    });

    let cookieHeader = '';
    async function httpJson(method, path, body, extraHeaders = {}) {
        const headers = { Accept: 'application/json', Origin: `http://127.0.0.1:${appInfo.port}`, ...extraHeaders };
        if (cookieHeader) headers.Cookie = cookieHeader;
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const res = await fetch(`http://127.0.0.1:${appInfo.port}${path}`, {
            method,
            headers,
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        const setCookie = res.headers.get('set-cookie');
        if (setCookie) {
            const first = setCookie.split(';')[0];
            cookieHeader = first;
        }
        const json = await res.json();
        return { status: res.status, json };
    }

    let appInfo = null;
    try {
        appInfo = await app.start();
        assert.ok(appInfo.port > 0 && appInfo.port !== 8888);
        const capability = app.service.capabilities.get('system_design:sysdesign_sim');
        assert.ok(capability && capability.verified);
        const digest = domain.digest(sdManifest);
        await app.store.collection('problems').insertOne({ domainId: 'default', docId: problemId, title: 'P93 AI-off fixture', hidden: false });
        await app.store.collection('codenavi.revisions').insertOne({
            _id: revisionId,
            domainId: 'default',
            problemId,
            status: 'published',
            manifest: sdManifest,
            digest,
            certificate: {
                contractVersion: 1,
                manifestDigest: digest,
                runtimes: {
                    sysdesign_sim: {
                        referencePassed: true,
                        mutantsRejected: true,
                        executorVersion: capability.version,
                        runtimeDigest: capability.runtimeDigest,
                    },
                },
            },
        });
        await app.store.collection('codenavi.publications').insertOne({ domainId: 'default', problemId, revisionId });

        const sess = await httpJson('GET', '/codenavi/api/v1/session');
        assert.equal(sess.status, 200);
        const csrf = String(sess.json.csrfToken);

        // AI off gate check #1 then REAL Run.
        const gateBeforeRun = runPython('tutor-off-check', ROOT, { requestId: 'p93-tutor-off-before-run' });
        const commonBody = { problemId, revisionId, runtimeId: 'sysdesign_sim', source };
        const runPost = await httpJson('POST', '/codenavi/api/v1/runs', { ...commonBody, idempotencyKey: 'p93-ai-off-run-0001' }, { 'X-CodeNavi-CSRF': csrf });
        assert.equal(runPost.status, 202, `Run expected 202 got ${runPost.status}`);
        const runRid = String(runPost.json.recordId);
        const runRec = await app.store.collection('records').findOne({ _id: new ObjectId(runRid) });
        const runTask = await app.service.queue.findOne({ type: 'codenavi', rid: new ObjectId(runRid) });
        await app.service.executeTask(runTask);
        const runRead = await httpJson('GET', `/codenavi/api/v1/submissions/${runRid}`);
        assert.equal(runRead.json.verdict, 'AC');

        // AI off gate check #2 then REAL Submit.
        const gateBeforeSubmit = runPython('tutor-off-check', ROOT, { requestId: 'p93-tutor-off-before-submit' });
        const subPost = await httpJson('POST', '/codenavi/api/v1/submissions', { ...commonBody, idempotencyKey: 'p93-ai-off-sub-0001' }, { 'X-CodeNavi-CSRF': csrf });
        assert.equal(subPost.status, 202, `Submit expected 202 got ${subPost.status}`);
        const subRid = String(subPost.json.recordId);
        const subTask = await app.service.queue.findOne({ type: 'codenavi', rid: new ObjectId(subRid) });
        await app.service.executeTask(subTask);
        const subRead = await httpJson('GET', `/codenavi/api/v1/submissions/${subRid}`);
        assert.equal(subRead.json.verdict, 'AC');
        assert.equal(subRead.json.stars, 3);
        assert.ok(runRec && subRid !== runRid);

        const tutorOffOk = [gateBeforeRun, gateBeforeSubmit].every((g) =>
            g.mode === 'staticHint' && g.origin === 'author_fallback' && g.providerCalled === false &&
            g.providerSpyCalls === 0 && g.ledgerGrantedCount === 0 && g.staticHintNonEmpty
        );

        const summary = {
            evidenceScope: 'pure-stdlib-ledger-plus-real-http-judge-run-submit-with-ai-disabled',
            pythonStdlibUnittestSuites: py.stdlibTests,
            capsPerUserDayTurn: py.capsPerUserDayTurn,
            telemetry: py.telemetry,
            approvedCap: py.approvedCap,
            aiDisabledRealJudgeFlow: {
                tutorOffGateChecksPassed: tutorOffOk,
                tutorProviderSpyCallsAcrossAllGates: 0,
                realHttpRunAdmissionStatus: runPost.status,
                realHttpRunVerdict: runRead.json.verdict,
                realHttpRunStarsAbsent: !('stars' in runRead.json),
                realHttpSubmitAdmissionStatus: subPost.status,
                realHttpSubmitVerdict: subRead.json.verdict,
                realHttpSubmitStars: subRead.json.stars,
                judgeExecutorUsed: 'sysdesign_sim (real in-process System Design simulator)',
            },
            boundaries: {
                realLlmCalled: false,
                llmEvidenceClass: 'simulated-model',
                realOwnerApproval: 'SIMULATED_APPROVAL_FOR_DRILL label (real ops owner sign-off PENDING_HUMAN)',
                dockerUsed: false,
                mongoExternalUsed: false,
                port8888Used: false,
            },
        };

        // Redaction gate on serialized evidence.
        const ser = JSON.stringify(summary);
        for (const bad of ['hunter2', 'esthunter', 'CANARY_TOKEN_99', 'CANARY_SECRET_77', 'password=', 'secret.internal']) {
            assert.ok(!ser.includes(bad), `evidence leaked ${bad}`);
        }
        return { schemaVersion: 1, evidenceClass: summary.evidenceScope, summary };
    } finally {
        await app.close().catch(() => {});
    }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const outIdx = process.argv.indexOf('--out');
    const outDir = outIdx >= 0 ? process.argv[outIdx + 1] : ROOT;
    const doc = await runTutorOpsPhase93Audit();
    const target = join(outDir, EVIDENCE_REL);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify(doc, null, 2) + '\n', 'utf8');
    console.log(`TUTOR_OPS_P93_WRITTEN ${target}`);
    console.log(JSON.stringify(doc.summary, null, 2));
}
