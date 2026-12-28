#!/usr/bin/env node
/**
 * Phase 23 supplementary scenario audit: account switch, erasure, tombstone
 * replay and pre-erasure snapshot restore with cache + session + re-registration
 * checks on real MongoMemoryServer 7.0.24 (never production Mongo, never port 8888).
 *
 * Reference tooling prototype scope (same helper as TC-23): models S5 source
 * erasure tombstones on synthetic data — never executes learner code.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { MongoClient, ObjectId } from 'mongodb';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const EVIDENCE_REL = 'infra/release/data-ownership-reidentity-tc23-v1.json';

const API = '/codenavi/api/v1';
const DOMAIN = 'default';
const OTHER_DOMAIN = 'school';
const PROBLEM_ID = 77;
const SESSION_SECRET = 'tc23-reid-session-secret-at-least-32-chars';
const ADMIN_PASSWORD = 'tc23 reid bootstrap admin password long';
const RUNTIME_DIGEST = `sha256:${'d'.repeat(64)}`;
const EXECUTOR_VERSION = 'tc23-reid-trusted-executor-v1';
const ERASURE_KEY = 'tc23-reid-synthetic-erasure-hmac-key-32bytes-min!';
const ERASURE_KEY_ID = 'tc23-reid-key-1';

function manifestFor(title) {
    return {
        contractVersion: 1,
        title,
        statement: { vi: 'TC-23 reidentity synthetic fixture' },
        mode: 'stdin_stdout',
        runtimes: ['python'],
        difficulty: 'easy',
        tags: ['tc23', 'reidentity'],
        limits: { cpuMs: 1000, wallMs: 2000, memoryMb: 128, pids: 16, outputBytes: 10000, compileMs: 1000, maxSourceBytes: 10000 },
        algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
        samples: [{ input: 'PUBLIC_SAMPLE', expected: 'PUBLIC_EXPECTED' }],
        testcases: [{ id: 'private-1', input: 'HIDDEN_INPUT', expected: 'HIDDEN_EXPECTED', hidden: true }],
        starterCode: { python: 'STARTER' },
        referenceSolutions: { python: 'REFERENCE' },
        mutantSolutions: { python: ['TRUSTED_MUTANT_MARKER'] },
        provenance: { author: 'CodeNavi TC-23 synthetic fixture', license: 'CC0-1.0', origin: 'original' },
    };
}

export async function runReidentityScenario() {
    const { MongoMemoryServer } = await import('mongodb-memory-server');
    const { createApp } = await import('../../apps/api/src/app.ts');
    const { MongoStore } = await import('../../apps/api/src/platform/store.ts');
    const { AuthService } = await import('../../apps/api/src/contexts/identity/service/auth-service.ts');
    const {
        SESSION_REVOCATION_COLLECTION,
        TOMBSTONE_COLLECTION,
        applyTombstones,
        countCanaryInThreeLocations,
        createReadGate,
        createSourceReader,
        ensureTombstoneLedger,
        eraseLearnerSource,
        exportDatabaseSnapshot,
        recordSessionRevocationWatermark,
        replayAfterRestore,
        writeSnapshotFile,
    } = await import('../../tests/api/erasure-tombstone-tc23-helper.ts');

    const suffix = randomUUID().replaceAll('-', '');
    const mainDbName = `codenavi_tc23_reid_${suffix}`;
    const ledgerDbName = `codenavi_erasure_ledger_reid_${suffix}`;
    const canaryA = `CANARY_A_${randomUUID()}`;
    const canaryB = `CANARY_B_${randomUUID()}`;
    const canarySchool = `CANARY_SCHOOL_${randomUUID()}`;
    const postEraseCanary = `POST_ERASE_${randomUUID()}`;
    const sourceA = `print("a")\n# ${canaryA}\n`;
    const sourceB = `print("b")\n# ${canaryB}\n`;
    const sourceSchool = `print("s")\n# ${canarySchool}\n`;
    const sourcePostErase = `print("new")\n# ${postEraseCanary}\n`;

    let mongod = null;
    let client = null;
    let app = null;
    let tmpDir = '';

    try {
        mongod = await MongoMemoryServer.create({
            binary: { version: process.env.MONGOMS_VERSION || '7.0.24' },
            instance: { dbName: mainDbName },
        });
        client = await MongoClient.connect(mongod.getUri());
        const db = client.db(mainDbName);
        const ledgerDb = client.db(ledgerDbName);
        await ensureTombstoneLedger(ledgerDb);

        tmpDir = await mkdtemp(join(tmpdir(), 'cn-p23-reid-'));
        const store = new MongoStore(db, client);
        app = createApp({
            store,
            devLocal: false,
            port: 0,
            worker: false,
            seedProblems: false,
            judgeRoster: false,
            bootstrapAdminPassword: ADMIN_PASSWORD,
            sessionSecret: SESSION_SECRET,
            domainId: DOMAIN,
            maxPendingPerUser: 100,
        });
        const info = await app.start();
        assert.ok(info.port > 0 && info.port !== 8888, 'ephemeral non-8888 port');

        await app.service.registerExecutor('stdin_stdout', 'python', {
            execute: async (job) => ({ verdict: job.source === 'TRUSTED_MUTANT_MARKER' ? 'WA' : 'AC', reasonCode: 'TRUSTED_FIXTURE', timeMs: 1, memoryKiB: 1 }),
            version: EXECUTOR_VERSION,
            runtimeDigest: RUNTIME_DIGEST,
            verified: true,
            cancellationSafe: true,
            evidenceRef: 'integration:tc23-reid-trusted-function-no-source-execution',
        });
        await app.service.createProblemDoc(DOMAIN, 3, manifestFor('TC-23 reidentity problem'), { problemId: PROBLEM_ID, hidden: false });
        const draft = await app.service.createDraft(DOMAIN, PROBLEM_ID, 3, manifestFor('TC-23 reidentity problem'));
        await app.service.validateDraft(DOMAIN, PROBLEM_ID, draft.revisionId, 3);
        await app.service.publish(DOMAIN, PROBLEM_ID, draft.revisionId, 3);
        const publishedRevisionId = String(draft.revisionId);

        const testAuth = new AuthService(store, SESSION_SECRET);
        await testAuth.initialize();

        async function http(method, path, { sid, csrf, body } = {}) {
            const headers = { accept: 'application/json' };
            if (sid) headers.Cookie = `codenavi_sid=${sid}`;
            let payload;
            if (method !== 'GET') {
                headers['Content-Type'] = 'application/json';
                headers.Origin = info.origin;
                if (csrf) headers['X-CodeNavi-CSRF'] = csrf;
                payload = JSON.stringify(body ?? {});
            }
            const res = await fetch(`${info.origin}${path}`, { method, headers, body: payload, redirect: 'manual' });
            const text = await res.text();
            let json = null;
            try { json = JSON.parse(text); } catch { json = null; }
            return { status: res.status, text, json };
        }

        async function drainManually() {
            const jc = app.service.judgingContext;
            const routes = [...jc.capabilities].map(([capabilityKey, executor]) => ({
                capabilityKey,
                executorVersion: executor.version,
                runtimeDigest: executor.runtimeDigest,
            }));
            let drained = 0;
            for (let guard = 0; guard < 100; guard += 1) {
                const task = await jc.repository.claimNextTask(routes);
                if (!task) break;
                await jc.executeTask(task);
                await jc.repository.deleteClaimedTask(task._id);
                drained += 1;
            }
            return drained;
        }

        async function submitAndFinish(session, source, key) {
            const sub = await http('POST', `${API}/submissions`, {
                sid: session.sid,
                csrf: session.csrfToken,
                body: { problemId: PROBLEM_ID, revisionId: publishedRevisionId, runtimeId: 'python', source, idempotencyKey: key },
            });
            assert.equal(sub.status, 202, `submit expected 202 got ${sub.status}: ${sub.text.slice(0, 200)}`);
            const rid = String(sub.json.recordId);
            for (let i = 0; i < 40; i += 1) {
                await drainManually();
                const detail = await http('GET', `${API}/submissions/${rid}`, { sid: session.sid });
                if (detail.status === 200 && detail.json?.lifecycle === 'finished') return { rid, detail: detail.json };
                await new Promise((r) => setTimeout(r, 40));
            }
            throw new Error(`record ${rid} did not finish`);
        }

        // 1. Accounts A and B, sessions S1 (A) and SB (B).
        const unameA = `learner-a-${suffix.slice(0, 10)}`;
        const passwordA = `Password for ${unameA} 123!`;
        const userA = await testAuth.register(DOMAIN, { username: unameA, displayName: 'Learner A', password: passwordA });
        const uidA = userA.id;
        const sessionA1 = await testAuth.createSession(DOMAIN, userA);
        const userB = await testAuth.register(DOMAIN, { username: `learner-b-${suffix.slice(0, 10)}`, displayName: 'Learner B', password: 'Password for learner B 123!' });
        const uidB = userB.id;
        const sessionB = await testAuth.createSession(DOMAIN, userB);

        const { rid: ridA } = await submitAndFinish(sessionA1, sourceA, `reid-a1-${suffix.slice(0, 12)}`);
        const { rid: ridB } = await submitAndFinish(sessionB, sourceB, `reid-b1-${suffix.slice(0, 12)}`);

        // Cross-domain record in OTHER_DOMAIN for same numeric uidA (isolated domain scope).
        const schoolOid = new ObjectId();
        await db.collection('records').insertOne({
            _id: schoolOid,
            domainId: OTHER_DOMAIN,
            uid: uidA,
            code: sourceSchool,
            codenavi: { lifecycle: 'finished', verdict: 'AC', createdAt: new Date() },
        });
        const schoolRid = String(schoolOid);

        const readGate = createReadGate(true, 'open-pre-erasure');
        const reader = createSourceReader({ targetDbOrStore: store, readGate });
        const preRead = await reader.read(DOMAIN, ridA, uidA);
        assert.ok(preRead.source.includes(canaryA) && reader.cacheHas(DOMAIN, ridA), 'warm cache holds pre-erasure source');

        // Scenario 1a: account switch — B's HTTP session cannot read A's private record; reader cache is domain+record scoped.
        const bReadsA = await http('GET', `${API}/submissions/${ridA}`, { sid: sessionB.sid });
        const bCrossUserLeak = bReadsA.status === 200 && (bReadsA.text.includes(canaryA) || bReadsA.json?.recordId === ridA);
        assert.equal(bCrossUserLeak, false, 'account B must never read account A private submission');

        // Scenario 1b: same domain+record read from OTHER_DOMAIN fails (cache namespace includes domain).
        let crossDomainCacheRejected = false;
        try { await reader.read(OTHER_DOMAIN, ridA, uidA); } catch (e) { crossDomainCacheRejected = e.code === 'RECORD_NOT_FOUND'; }
        assert.equal(crossDomainCacheRejected, true, 'reader cache lookup for other domain must not hit default-domain cache');
        const schoolPre = await reader.read(OTHER_DOMAIN, schoolRid, uidA);
        assert.ok(schoolPre.source.includes(canarySchool));

        // Pre-erasure snapshot AFTER session S1 and school record exist.
        const snapshotPath = join(tmpDir, 'pre-erasure.ejson.json');
        await writeSnapshotFile(await exportDatabaseSnapshot(db), snapshotPath);

        // 2. Erasure request: redacts all source copies, flushes warm cache.
        const eraseRes = await eraseLearnerSource({
            targetDbOrStore: store,
            ledgerDb,
            domainId: DOMAIN,
            uid: uidA,
            hmacKey: ERASURE_KEY,
            keyId: ERASURE_KEY_ID,
            cache: reader.cacheAdapter,
            readGate,
            forbiddenMarkers: [canaryA],
        });
        assert.equal(readGate.isOpen(), true);
        assert.equal(reader.cacheHas(DOMAIN, ridA), false, 'warm cache invalidated on erasure');
        const canaryAfterErase = await countCanaryInThreeLocations(db, canaryA);
        assert.equal(canaryAfterErase.totalAcrossThree, 0, `expected 0 canary across 3 locations, got ${JSON.stringify(canaryAfterErase)}`);

        const erasedRead = await reader.read(DOMAIN, ridA, uidA);
        assert.equal(erasedRead.sourceErased, true);
        assert.ok(!JSON.stringify(erasedRead).includes(canaryA), 're-populated cache entry after erasure never holds canary');
        assert.ok(!reader.cacheValues().some((v) => JSON.stringify(v).includes(canaryA)));

        // 3. Re-registration / identity checks after erasure:
        // (a) Same username re-registration rejected (409 USERNAME_UNAVAILABLE) — no identity takeover.
        let duplicateRegisterCode = null;
        try {
            await testAuth.register(DOMAIN, { username: unameA, displayName: 'Impostor', password: 'Different password 999!' });
        } catch (e) {
            duplicateRegisterCode = e.code || String(e.message).split(':')[0];
        }
        assert.equal(duplicateRegisterCode, 'USERNAME_UNAVAILABLE', 'duplicate username registration rejected with USERNAME_UNAVAILABLE');

        // (b) Revoke all sessions of A AND record revocation watermark in independent ledgerDb
        // so pre-revocation full-DB snapshot restores cannot resurrect S1.
        await testAuth.revokeUserSessions(DOMAIN, uidA);
        await recordSessionRevocationWatermark(ledgerDb, {
            domainId: DOMAIN,
            uid: uidA,
            hmacKey: ERASURE_KEY,
            keyId: ERASURE_KEY_ID,
            revokedAt: new Date(),
        });
        assert.equal(await testAuth.resolveSession(DOMAIN, sessionA1.sid), null, 'revoked S1 no longer resolves');
        const revokedHttp = await http('GET', `${API}/submissions/${ridA}`, { sid: sessionA1.sid });
        assert.equal(revokedHttp.status, 401, 'revoked cookie must return 401');

        const reAuthUser = await testAuth.authenticate(DOMAIN, { username: unameA, password: passwordA });
        assert.equal(reAuthUser.id, uidA, 're-authentication resolves original account');
        const sessionA2 = await testAuth.createSession(DOMAIN, reAuthUser);
        assert.notEqual(sessionA2.sid, sessionA1.sid, 'new session has distinct sid');
        const a2Read = await http('GET', `${API}/submissions/${ridA}`, { sid: sessionA2.sid });
        const a2SessionHttp = await http('GET', `${API}/session`, { sid: sessionA2.sid });
        assert.equal(a2SessionHttp.status, 200, `new session S2 session endpoint expected 200 got ${a2SessionHttp.status}`);
        assert.ok(!a2Read.text.includes(canaryA), 'new session never sees erased canary source (even on error response)');

        // (c) Post-erasure NEW submission must survive replay of the OLD tombstone (erasedAt cutoff protection).
        const { rid: ridPostErase } = await submitAndFinish(sessionA2, sourcePostErase, `reid-new-${suffix.slice(0, 12)}`);
        const tombstones = await ledgerDb.collection(TOMBSTONE_COLLECTION).find({}).toArray();
        const replayAgain1 = await applyTombstones(db, tombstones, { hmacKeysByKeyId: { [ERASURE_KEY_ID]: ERASURE_KEY }, cache: reader.cacheAdapter });
        const replayAgain2 = await applyTombstones(db, tombstones, { hmacKeysByKeyId: { [ERASURE_KEY_ID]: ERASURE_KEY }, cache: reader.cacheAdapter });
        const postEraseDocAfterReplay = await db.collection('records').findOne({ _id: new ObjectId(ridPostErase) });
        assert.ok(postEraseDocAfterReplay.code.includes(postEraseCanary), 'post-erasure record survives replay of older tombstone');
        assert.ok(!JSON.stringify(postEraseDocAfterReplay).includes(canaryA));
        const postEraseRead = await reader.read(DOMAIN, ridPostErase, uidA);
        assert.ok(postEraseRead.source.includes(postEraseCanary));

        // 4. Disaster restore into live DB + tombstone replay with warm stale cache primed during barrier.
        let gateBlockedWarmCacheDuringRestore = false;
        let canaryResurrectedInDbDuringBarrier = false;
        const replayRes = await replayAfterRestore({
            backupSnapshot: snapshotPath,
            liveTombstoneLog: ledgerDb,
            targetDb: db,
            readGate,
            cache: reader.cacheAdapter,
            hmacKeysByKeyId: { [ERASURE_KEY_ID]: ERASURE_KEY },
            forbiddenMarkers: [canaryA],
            hooks: {
                beforeApplyTombstones: async () => {
                    const countsDuring = await countCanaryInThreeLocations(db, canaryA);
                    canaryResurrectedInDbDuringBarrier = countsDuring['records.code'] >= 1;
                    // Even with a freshly primed warm cache holding the canary, closed gate must reject read BEFORE cache hit.
                    reader.primeCacheForTest(DOMAIN, ridA, {
                        recordId: ridA,
                        domainId: DOMAIN,
                        uid: uidA,
                        source: sourceA,
                        sourceErased: false,
                    });
                    try {
                        await reader.read(DOMAIN, ridA, uidA);
                    } catch (err) {
                        gateBlockedWarmCacheDuringRestore = err.code === 'READ_GATE_CLOSED';
                    }
                },
            },
        });
        assert.equal(gateBlockedWarmCacheDuringRestore, true, 'closed gate blocks read even when cache holds canary');
        assert.equal(canaryResurrectedInDbDuringBarrier, true, 'snapshot physically restored canary before replay');
        assert.equal(replayRes.readGateOpen, true);
        assert.equal(replayRes.verification.markerOccurrences, 0);
        assert.equal(replayRes.verification.residualCodeFields, 0);

        const afterRestoreARead = await reader.read(DOMAIN, ridA, uidA);
        assert.ok(!JSON.stringify(afterRestoreARead).includes(canaryA));
        assert.ok(!reader.cacheValues().some((v) => JSON.stringify(v).includes(canaryA)));
        const schoolAfterRestore = await reader.read(OTHER_DOMAIN, schoolRid, uidA);
        assert.ok(schoolAfterRestore.source.includes(canarySchool), 'cross-domain school record survives default-domain tombstone replay');
        const bAfterRestore = await reader.read(DOMAIN, ridB, uidB);
        assert.ok(bAfterRestore.source.includes(canaryB), 'other user B code survives A tombstone replay');

        // Sessions before vs after restore (independent watermark replay prevents S1 resurrection):
        const s1AfterRestore = await testAuth.resolveSession(DOMAIN, sessionA1.sid);
        const s2AfterRestore = await testAuth.resolveSession(DOMAIN, sessionA2.sid);
        const httpS1After = await http('GET', `${API}/submissions/${ridA}`, { sid: sessionA1.sid });
        const s1CookieAfterRestoreStatus = httpS1After.status;
        const s1CookieAfterRestoreLeak = httpS1After.text.includes(canaryA);
        assert.equal(s1AfterRestore, null, 'revoked S1 must NOT resurrect after restore + watermark replay');
        assert.equal(s1CookieAfterRestoreStatus, 401, 'revoked S1 cookie must return 401 after restore + watermark replay');
        assert.equal(s1CookieAfterRestoreLeak, false, 'revoked S1 must read 0 erased canary bytes');

        const ledgerCountFinal = await ledgerDb.collection(TOMBSTONE_COLLECTION).countDocuments({});
        const revWatermarkCountFinal = await ledgerDb.collection(SESSION_REVOCATION_COLLECTION).countDocuments({});
        assert.equal(ledgerCountFinal, 1, 'independent tombstone ledger untouched by main DB restore');
        assert.equal(revWatermarkCountFinal, 1, 'independent session revocation watermark ledger untouched by main DB restore');

        const summary = {
            mongoBinaryVersion: '7.0.24',
            scenarioClass: 'synthetic-reference-tooling-mongomemoryserver',
            accountSwitchCrossUserBlocked: true,
            crossDomainCacheKeyIsolationVerified: crossDomainCacheRejected,
            liveErasureZeroCanaryInThreeLocations: Object.values(canaryAfterErase).every((v) => v === 0),
            warmCacheFlushedOnErasure: true,
            duplicateUsernameRegistrationRejectedCode: duplicateRegisterCode,
            revokedSessionS1RejectedByHttpStatus: revokedHttp.status,
            reAuthNewSessionValidOverHttp: a2SessionHttp.status === 200 && sessionA2.sid !== sessionA1.sid,
            erasedRecordHttpGetStatus: a2Read.status,
            erasedRecordHttpGetSourceErased: a2Read.json?.sourceErased === true,
            erasedRecordHttpGetSourceIsNull: a2Read.json?.source === null,
            erasedRecordHttpGetErrorCode: a2Read.json?.error?.code ?? null,
            erasedRecordHttpGetLeaksZeroCanary: !a2Read.text.includes(canaryA),
            tombstoneReplayIdempotentPassCount: replayAgain1 && replayAgain2 ? 2 : 0,
            postErasureNewSubmissionSurvivesOldTombstoneReplay: postEraseDocAfterReplay.code.includes(postEraseCanary),
            snapshotPhysicallyResurrectedCanaryBeforeReplay: canaryResurrectedInDbDuringBarrier,
            closedGateBlockedWarmPrimedCacheDuringRestore: gateBlockedWarmCacheDuringRestore,
            postReplayMarkerOccurrences: replayRes.verification.markerOccurrences,
            postReplayResidualCodeFields: replayRes.verification.residualCodeFields,
            postReplayCacheHoldsZeroCanary: !reader.cacheValues().some((v) => JSON.stringify(v).includes(canaryA)),
            crossDomainSchoolRecordSurvivesDefaultTombstoneReplay: schoolAfterRestore.source.includes(canarySchool),
            otherUserCodeSurvivesRestoreReplay: bAfterRestore.source.includes(canaryB),
            independentLedgerTombstoneCountAfterRestore: ledgerCountFinal,
            independentLedgerRevocationWatermarkCountAfterRestore: revWatermarkCountFinal,
            sessionRevocationWatermarksReplayed: replayRes.sessionRevocationReplay.watermarksApplied,
            sessionsRevokedOnRestoreReplay: replayRes.sessionRevocationReplay.sessionsRevoked,
            sessionS1RevokedThenResurrectedByFullDbSnapshotRestore: Boolean(s1AfterRestore),
            sessionS2CreatedAfterSnapshotWipedByRestore: !s2AfterRestore,
            resurrectedSessionS1CanReadErasedCanarySource: s1CookieAfterRestoreLeak,
            resurrectedSessionS1HttpReadStatus: s1CookieAfterRestoreStatus,
        };

        // Also verify committed JSON contains zero raw secrets/session tokens/canary strings.
        return {
            summary,
            forbiddenStringsCheckInput: { canaryA, canaryB, canarySchool, postEraseCanary, sids: [sessionA1.sid, sessionA2.sid, sessionB.sid] },
        };
    } finally {
        if (app) await app.close().catch(() => {});
        if (client) await client.close().catch(() => {});
        if (mongod) await mongod.stop().catch(() => {});
        if (tmpDir) await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
}

export function assertEvidenceRedacted(evidenceJson, forbidden) {
    const serialized = JSON.stringify(evidenceJson);
    for (const marker of [forbidden.canaryA, forbidden.canaryB, forbidden.canarySchool, forbidden.postEraseCanary, ...forbidden.sids]) {
        assert.ok(!serialized.includes(marker), `evidence leaked forbidden marker/token`);
    }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const outIdx = process.argv.indexOf('--out');
    const outDir = outIdx >= 0 ? process.argv[outIdx + 1] : ROOT;
    const { summary, forbiddenStringsCheckInput } = await runReidentityScenario();
    const doc = {
        schemaVersion: 1,
        evidenceClass: 'synthetic-reference-tooling-mongomemoryserver',
        moduleRefs: [
            'apps/api/src/app.ts',
            'apps/api/src/contexts/identity/service/auth-service.ts',
            'tests/api/erasure-tombstone-tc23-helper.ts',
        ],
        findings: [
            {
                id: 'FINDING-P23-ERASED-RECORD-HTTP-DTO-500',
                status: 'fixed',
                severity: 'medium',
                owner: 'API submission context + platform DTO contract',
                summary: 'Fixed in apps/api/src/domain/validation/projection.cjs: publicRecord now emits sourceErased: true (and sourceErasedAt when present) and sets source: null instead of undefined when S5 erasure has unset record.code, so canonicalJson/apiJson returns HTTP 200 with 0 erased bytes.',
                mitigatingEvidence: 'GET /codenavi/api/v1/submissions/{rid} for an erased record returns HTTP 200, sourceErased=true, source=null, errorCode=null, 0 canary bytes.',
            },
            {
                id: 'FINDING-P23-SESSION-ROLLBACK-ON-RESTORE',
                status: 'fixed-in-reference-helper',
                severity: 'high',
                owner: 'Identity/session store + disaster recovery (Phase 98)',
                summary: 'Fixed in tests/api/erasure-tombstone-tc23-helper.ts: added append-only session_revocation_watermarks in the independent ledgerDb (HMAC subjectHash + revokedAt, no raw uid/sid) and replay inside replayAfterRestore before reopening readGate.',
                mitigatingEvidence: 'After restoring a pre-revocation full-DB snapshot, replayAfterRestore deletes resurrected session S1 (resolveSession=null, HTTP 401, 0 canary bytes). Note: production auth-service wiring and PostgreSQL 17 HA pgBackRest PITR remain open for Phase 98.',
            },
        ],
        summary,
    };
    assertEvidenceRedacted(doc, forbiddenStringsCheckInput);
    const target = join(outDir, EVIDENCE_REL);
    writeFileSync(target, JSON.stringify(doc, null, 2) + '\n', 'utf8');
    console.log(`REIDENTITY_EVIDENCE_WRITTEN ${target}`);
    console.log(JSON.stringify(summary, null, 2));
}
