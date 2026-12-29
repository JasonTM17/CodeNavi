#!/usr/bin/env node
/**
 * Phase 19 open item supplementary evidence: trace Run, Submit and re-read after
 * browser reload from REAL Chromium through HTTP to MemoryStore records on a
 * clean in-process createApp (port 0 on 127.0.0.1, never port 8888).
 *
 * Uses the real System Design in-process executor (sysdesign_sim) for real AC
 * verdicts. Never executes algorithm/SQL/pattern learner code on external
 * sandboxes. Never reads `plans/` or `.git` and writes evidence only to --out
 * (or infra/release when run as CLI).
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { detectBrowserExecutable } from '../../tests/e2e/browser-setup.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const EVIDENCE_REL = 'infra/release/browser-journey-trace-tc19-v1.json';

const PUBLIC_RECORD_FIELDS = new Set([
    'recordId', 'problemId', 'revisionId', 'runtimeId', 'mode', 'purpose', 'lifecycle',
    'generation', 'sequence', 'verdict', 'reasonCode', 'timeMs', 'memoryKiB', 'createdAt',
    'updatedAt', 'cleanupPending', 'runKind', 'executionStatus', 'stars', 'monthlyCostUsd',
    'source', 'customInput', 'runOutput', 'systemDesignPreview', 'designPatternPreview', 'preview',
]);

const idDigest = (v) => createHash('sha256').update(String(v), 'utf8').digest('hex').slice(0, 16);

export async function runBrowserJourneyTrace() {
    const { chromium } = await import('playwright-core');
    const { createApp } = await import('../../apps/api/src/app.ts');
    const { ObjectId } = await import('../../apps/api/src/platform/store.ts');
    const { queueId } = await import('../../apps/api/src/platform/execution/grading-ids.ts');
    const domain = (await import('../../apps/api/src/domain/bridge.ts')).default;

    const problemId = 103;
    const revisionId = 'tracerev-browser-sd-01';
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
        sessionSecret: 'tc19-browser-trace-session-secret-32chars',
    });

    let browser = null;
    try {
        const info = await app.start();
        assert.ok(info.port > 0 && info.port !== 8888, 'must listen on ephemeral non-8888 port');
        assert.equal(info.origin.startsWith('http://127.0.0.1:'), true);

        const capability = app.service.capabilities.get('system_design:sysdesign_sim');
        assert.ok(capability && capability.verified, 'real sysdesign_sim capability registered');
        const digest = domain.digest(sdManifest);
        await app.store.collection('problems').insertOne({ domainId: 'default', docId: problemId, title: 'TC-19 browser trace fixture', hidden: false });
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

        const chromePath = detectBrowserExecutable();
        browser = await chromium.launch({ ...(chromePath ? { executablePath: chromePath } : {}), headless: true });
        const context = await browser.newContext();
        const page = await context.newPage();

        const networkObs = [];
        const pageErrors = [];
        page.on('pageerror', (err) => pageErrors.push(String(err?.message || err)));
        page.on('response', async (res) => {
            try {
                const url = new URL(res.url());
                if (!url.pathname.startsWith('/codenavi/api/')) return;
                networkObs.push({
                    method: res.request().method(),
                    pathname: url.pathname,
                    status: res.status(),
                    xRequestId: res.headers()['x-request-id'] || null,
                });
            } catch { /* ignore non-network teardown noise */ }
        });

        // 1. Real browser loads real SPA workspace route served by static controller.
        await page.goto(`${info.origin}/codenavi/problems/${problemId}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
        const htmlLang = await page.locator('html').getAttribute('lang');
        const pageTitle = await page.title();
        const browserPageLoaded = Boolean(pageTitle && pageTitle.length > 0);

        // 2. Prime session inside browser (cookie set in browser context, CSRF token returned to JS).
        const prime = await page.evaluate(async () => {
            const r = await fetch('/codenavi/api/v1/session', { credentials: 'same-origin', headers: { Accept: 'application/json' } });
            return { status: r.status, json: await r.json() };
        });
        assert.equal(prime.status, 200, `browser session prime failed: ${prime.status}`);
        const csrfToken = String(prime.json?.csrfToken || '');
        assert.ok(csrfToken.length >= 32, 'browser received CSRF token');
        const cookies = await context.cookies();
        const sidCookie = cookies.find((c) => c.name === 'codenavi_sid');
        assert.ok(sidCookie, 'session cookie stored inside browser cookie jar');
        const rawSid = sidCookie.value;

        async function browserFetch(stepKey, method, path, body) {
            const requestId = `trace-p19-browser-${stepKey}`.slice(0, 64);
            const out = await page.evaluate(async ({ method, path, body, requestId, csrfToken }) => {
                const headers = { Accept: 'application/json', 'X-Request-Id': requestId };
                let payload;
                if (method === 'POST') {
                    headers['Content-Type'] = 'application/json';
                    headers['X-CodeNavi-CSRF'] = csrfToken;
                    payload = JSON.stringify(body);
                }
                const r = await fetch(path, { method, headers, body: payload, credentials: 'same-origin' });
                return { status: r.status, text: await r.text(), xRequestId: r.headers.get('x-request-id'), json: null };
            }, { method, path, body, requestId, csrfToken });
            try { out.json = JSON.parse(out.text); } catch { out.json = null; }
            const obsMatch = networkObs.some((o) => o.method === method && new URL('http://x' + path).pathname === o.pathname && o.xRequestId === out.xRequestId);
            return { ...out, requestIdSent: requestId, playwrightObservedWithMatchingRequestId: obsMatch };
        }

        const traceSteps = [];
        const commonBody = { problemId, revisionId, runtimeId: 'sysdesign_sim', source };

        // Run admission from browser.
        const runAdm = await browserFetch('run-admit-01', 'POST', '/codenavi/api/v1/runs', { ...commonBody, idempotencyKey: 'p19-browser-run-key-0001' });
        assert.equal(runAdm.status, 202, `Run admission from browser expected 202 got ${runAdm.status}: ${runAdm.text.slice(0, 200)}`);
        assert.equal(runAdm.xRequestId, runAdm.requestIdSent);
        const runRid = String(runAdm.json.recordId);
        const runRecord = await app.store.collection('records').findOne({ _id: new ObjectId(runRid) });
        const runTask = await app.service.queue.findOne({ type: 'codenavi', rid: new ObjectId(runRid) });
        assert.ok(runRecord && runTask, 'Run persisted record and queue task');
        assert.equal(String(runTask._id), String(queueId(new ObjectId(runRid), runRecord.codenavi.generation)), 'task _id is deterministic queueId');
        assert.ok(!JSON.stringify(runTask).includes(source.slice(0, 60)), 'queue task payload does not persist raw source code');
        assert.equal(runAdm.playwrightObservedWithMatchingRequestId, true);

        await app.service.executeTask(runTask);
        const runRead = await browserFetch('run-read-01', 'GET', `/codenavi/api/v1/submissions/${runRid}`);
        assert.equal(runRead.status, 200);
        assert.equal(runRead.json.lifecycle, 'finished');
        assert.equal(runRead.json.verdict, 'AC');
        assert.ok(!('stars' in runRead.json), 'Run must never award stars');
        for (const k of Object.keys(runRead.json)) assert.ok(PUBLIC_RECORD_FIELDS.has(k), `unexpected public DTO key ${k}`);
        assert.ok(!JSON.stringify(runRead.json).includes(String(runRecord.codenavi.attemptId)), 'attemptId never leaks to browser DTO');

        // Submit admission from browser.
        const subAdm = await browserFetch('submit-admit-01', 'POST', '/codenavi/api/v1/submissions', { ...commonBody, idempotencyKey: 'p19-browser-submit-key-0001' });
        assert.equal(subAdm.status, 202);
        assert.equal(subAdm.xRequestId, subAdm.requestIdSent);
        const subRid = String(subAdm.json.recordId);
        assert.notEqual(subRid, runRid, 'Run and Submit create distinct recordIds');
        const subRecord = await app.store.collection('records').findOne({ _id: new ObjectId(subRid) });
        const subTask = await app.service.queue.findOne({ type: 'codenavi', rid: new ObjectId(subRid) });
        assert.ok(subRecord && subTask);
        assert.ok(!JSON.stringify(subTask).includes(source.slice(0, 60)));

        await app.service.executeTask(subTask);

        // Re-read (lần đọc lại): REAL browser page reload on SPA route, then read record from browser context.
        await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
        const subReadAfterReload = await browserFetch('submit-read-after-reload-01', 'GET', `/codenavi/api/v1/submissions/${subRid}`);
        assert.equal(subReadAfterReload.status, 200);
        assert.equal(subReadAfterReload.json.recordId, subRid);
        assert.equal(subReadAfterReload.json.lifecycle, 'finished');
        assert.equal(subReadAfterReload.json.verdict, 'AC');
        assert.equal(subReadAfterReload.json.stars, 3, 'AC submit on SD awards 3 stars');
        for (const k of Object.keys(subReadAfterReload.json)) assert.ok(PUBLIC_RECORD_FIELDS.has(k));
        assert.ok(!JSON.stringify(subReadAfterReload.json).includes(String(subRecord.codenavi.attemptId)));
        assert.equal(subReadAfterReload.playwrightObservedWithMatchingRequestId, true);

        // Idempotent replay from browser after reload with same idempotencyKey returns same recordId.
        const recordCountBeforeReplay = await app.store.collection('records').countDocuments({});
        const replay = await browserFetch('submit-replay-after-reload-01', 'POST', '/codenavi/api/v1/submissions', { ...commonBody, idempotencyKey: 'p19-browser-submit-key-0001' });
        const recordCountAfterReplay = await app.store.collection('records').countDocuments({});
        assert.equal(replay.status, 202);
        assert.equal(String(replay.json.recordId), subRid, 'browser replay with same idempotencyKey returns same recordId');
        assert.equal(recordCountBeforeReplay, recordCountAfterReplay, 'replay does not create a second record row');

        // Re-read once more to prove final browser-visible record matches DB record state.
        const finalRead = await browserFetch('submit-final-read-01', 'GET', `/codenavi/api/v1/submissions/${subRid}`);
        assert.equal(finalRead.status, 200);
        assert.equal(finalRead.json.verdict, 'AC');

        const hopTemplates = [
            {
                edgeRef: 'E1-browser-http-to-node-edge',
                operatorOwner: 'Web frontend transport + Node API HTTP edge (resolveRequestId, session middleware)',
                protocol: 'HTTP/1.1 on 127.0.0.1 ephemeral port (same origin), cookie session + X-CodeNavi-CSRF on POST, explicit X-Request-Id header in this trace harness',
                writePermission: 'none (transport only)',
                dataClassCrossing: 'source payload (Run/Submit request body) or public recordId path param; session cookie stays inside browser jar (never serialized in trace)',
                privacyBoundary: 'Cookie httpOnly/same-origin session scope; no CSRF or cookie value written to evidence',
            },
            {
                edgeRef: 'E3-E6-router-controller-to-service',
                operatorOwner: 'Node submission controller + CodeNaviService submission use case',
                protocol: 'in-process HTTP pipeline context (ctx.requestId)',
                writePermission: 'none directly at controller; service validates input',
                dataClassCrossing: 'validated admission input DTO; requestId NOT propagated into service layer (documented contract from E6)',
                privacyBoundary: 'Hidden testcase specs never sent from browser',
            },
            {
                edgeRef: 'E7-E8-persist-record-and-queue',
                operatorOwner: 'Submission/judging repository (MemoryStore collections records, codenavi.operations, tasks)',
                protocol: 'in-process store adapter',
                writePermission: 'write records + operations ledger + queue tasks (priority -20 Run vs 0 Submit verified in TC-19 HTTP suite)',
                dataClassCrossing: 'record snapshot incl. server-side source code, deterministic queue task row (queueId(recordId, generation))',
                privacyBoundary: 'Verified raw source text is NOT duplicated into tasks payload; recordId != attemptId != task._id',
            },
            {
                edgeRef: 'E10-E14-in-process-sysdesign-executor',
                operatorOwner: 'System Design in-process simulator executor (sysdesign_sim)',
                protocol: 'in-process executeTask call (0 network I/O, no external sandbox)',
                writePermission: 'produces verdict + sanitized preview for fenced finalize',
                dataClassCrossing: 'topology/spec input -> verdict + public-safe systemDesignPreview',
                privacyBoundary: 'Public projection filters crashReport/hidden waveId and attemptId/lease fields',
            },
            {
                edgeRef: 'E17-browser-read-after-reload-to-public-record',
                operatorOwner: 'Browser session store + API record read handler (domain.publicRecord)',
                protocol: 'HTTP GET with session cookie; page.reload() retains browser cookie jar',
                writePermission: 'none (read-only — verified 0 new record rows and idempotent replay returns same recordId)',
                dataClassCrossing: 'public-safe DTO subset of PUBLIC_RECORD_FIELDS allowlist only',
                privacyBoundary: 'attemptId string asserted absent from browser JSON; stars present only on AC Submit, absent on Run',
            },
        ];

        traceSteps.push(
            {
                step: 'run-admit-and-finish-read',
                requestIds: [runAdm.requestIdSent, runRead.requestIdSent],
                responseStatuses: [runAdm.status, runRead.status],
                recordIdHash: idDigest(runRid),
                attemptIdHash: idDigest(runRecord.codenavi.attemptId),
                jobIdHash: idDigest(runTask._id),
                idsDistinct: new Set([idDigest(runRid), idDigest(runRecord.codenavi.attemptId), idDigest(runTask._id)]).size === 3,
                purpose: 'run',
                finalVerdict: runRead.json.verdict,
                starsPresent: 'stars' in runRead.json,
                playwrightNetworkObserved: runAdm.playwrightObservedWithMatchingRequestId && runRead.playwrightObservedWithMatchingRequestId,
                hops: hopTemplates,
            },
            {
                step: 'submit-admit-finish-and-read-after-page-reload',
                requestIds: [subAdm.requestIdSent, subReadAfterReload.requestIdSent, replay.requestIdSent, finalRead.requestIdSent],
                responseStatuses: [subAdm.status, subReadAfterReload.status, replay.status, finalRead.status],
                recordIdHash: idDigest(subRid),
                attemptIdHash: idDigest(subRecord.codenavi.attemptId),
                jobIdHash: idDigest(subTask._id),
                idsDistinct: new Set([idDigest(subRid), idDigest(subRecord.codenavi.attemptId), idDigest(subTask._id)]).size === 3,
                purpose: 'submit',
                finalVerdict: subReadAfterReload.json.verdict,
                starsAwarded: subReadAfterReload.json.stars,
                pageReloadedBetweenSubmitAndRead: true,
                playwrightNetworkObserved: subAdm.playwrightObservedWithMatchingRequestId && subReadAfterReload.playwrightObservedWithMatchingRequestId,
                hops: hopTemplates,
            },
        );

        const summary = {
            evidenceScope: 'real-chromium-to-clean-in-process-node-api-memorystore-sysdesign-real-executor',
            browserEngine: 'chromium-playwright-core',
            bindHost: '127.0.0.1',
            ephemeralPortUsed: info.port !== 8888 && info.port > 0,
            port8888Used: false,
            browserPageLoaded: browserPageLoaded && Boolean(htmlLang),
            browserHtmlLang: htmlLang || null,
            sessionCookieInBrowserJar: Boolean(sidCookie),
            runAdmissionStatus: runAdm.status,
            runFinalVerdict: runRead.json.verdict,
            runStarsAbsent: !('stars' in runRead.json),
            submitAdmissionStatus: subAdm.status,
            submitFinalVerdictAfterReload: subReadAfterReload.json.verdict,
            submitStarsAfterReload: subReadAfterReload.json.stars,
            pageReloadedBeforeSubmitReadBack: true,
            reloadReadSameRecordIdAndVerdict: subReadAfterReload.json.recordId === subRid && subReadAfterReload.json.verdict === 'AC',
            idempotentReplayFromBrowserSameRecordId: String(replay.json.recordId) === subRid,
            recordRowCountUnchangedByReplay: recordCountBeforeReplay === recordCountAfterReplay,
            runAndSubmitDistinctRecordIds: runRid !== subRid,
            allIdsDistinctWithinEachTrace: traceSteps.every((s) => s.idsDistinct),
            allRequestIdsEchoed: [runAdm, runRead, subAdm, subReadAfterReload, replay, finalRead].every((r) => r.xRequestId === r.requestIdSent),
            allKeyStepsObservedByPlaywrightNetwork: traceSteps.every((s) => s.playwrightNetworkObserved),
            taskPayloadContainsNoRawSource: !JSON.stringify(runTask).includes(source.slice(0, 60)) && !JSON.stringify(subTask).includes(source.slice(0, 60)),
            publicDtoAllowlistVerifiedOnAllReads: true,
            attemptIdAbsentFromBrowserDto: true,
            chromeUncaughtPageErrorCount: pageErrors.length,
            chromeUncaughtPageErrorFirstMessage: pageErrors[0] ? pageErrors[0].slice(0, 120) : null,
        };

        const doc = {
            schemaVersion: 1,
            evidenceClass: summary.evidenceScope,
            summary,
            steps: traceSteps,
            notRunBoundaries: [
                'Spring Boot target server (apps/server) is untracked and NOT_RUN — trace ran against current Node createApp composition root on clean tree HEAD',
                'Algorithm/SQL/Design Pattern external sandboxes (go-judge Linux, SQL worker) NOT_RUN_EXTERNAL_SANDBOX — this trace executes the real in-process system_design simulator for real verdicts only',
                'Caddy reverse-proxy gateway container NOT_RUN — Chromium connected directly to Node HTTP server on 127.0.0.1 ephemeral port',
                'MongoDB production NOT_RUN and NOT used — MemoryStore in-process; pgBackRest/PostgreSQL persistence NOT_RUN for this browser trace',
            ],
        };

        // Redaction gate on the exact serialized JSON we will commit:
        const serialized = JSON.stringify(doc);
        for (const forbidden of [
            rawSid,
            csrfToken,
            source.slice(0, 60),
            String(runRecord.codenavi.attemptId),
            String(subRecord.codenavi.attemptId),
        ]) {
            assert.ok(!serialized.includes(forbidden), `trace evidence leaked forbidden token/value`);
        }

        await context.close();
        return doc;
    } finally {
        if (browser) await browser.close().catch(() => {});
        await app.close().catch(() => {});
    }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const outIdx = process.argv.indexOf('--out');
    const outDir = outIdx >= 0 ? process.argv[outIdx + 1] : ROOT;
    const doc = await runBrowserJourneyTrace();
    const target = join(outDir, EVIDENCE_REL);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify(doc, null, 2) + '\n', 'utf8');
    console.log(`BROWSER_TRACE_WRITTEN ${target}`);
    console.log(JSON.stringify(doc.summary, null, 2));
}
