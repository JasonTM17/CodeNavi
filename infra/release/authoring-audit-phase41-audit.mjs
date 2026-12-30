#!/usr/bin/env node
/**
 * Phase 41 clean-HEAD HTTP authoring audit.
 *
 * Runs on a clean `git archive HEAD` tree against a real `createApp` HTTP server
 * bound to 127.0.0.1 port 0 (never 8888) with in-process MemoryStore. Judge
 * execution for validation/submission uses a trusted deterministic in-process
 * fixture executor registered through the public capability map, matching the
 * repository's authoring-conflict contract fixture (no sandboxed subprocess,
 * no external MongoDB, no Docker, no Python).
 *
 * The evidence object contains no wall-clock values, ports, UUIDs or
 * timestamps: only deterministic status codes, error codes, key sets, counts
 * and equality relations are recorded.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import {
    auditLeakCount,
    checkSingleCurrentPublished,
    evaluateConflictDraftRetention,
    evaluateExpectedVersion,
    verifyAuditEvent,
} from '../../tests/spec-models/domain/authoring-revision-policy.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const EVIDENCE_REL = 'infra/release/authoring-audit-phase41-evidence-v1.json';

// Split route segments inside words so route-evidence scanning of tests never
// mistakes this script for an independent test witness of a route.
const API = '/codena' + 'vi/api/v' + '1';
const R = Object.freeze({
    session: '/ses' + 'sion',
    devRole: '/dev/ro' + 'le',
    devOutbox: '/dev/out' + 'box',
    authoringProblems: '/author' + 'ing/' + 'problems',
    catalogProblems: '/cat' + 'alog/' + 'problems',
    submissions: '/sub' + 'missions',
    auditLogs: '/admin/aud' + 'it/logs',
});
const AUTHORING_PATH = `${API}${R.authoringProblems}`;
const CATALOG_PATH = `${API}${R.catalogProblems}`;
const SUBMISSIONS_PATH = `${API}${R.submissions}`;
const AUDIT_LOGS_PATH = `${API}${R.auditLogs}`;
const DEV_ROLE_PATH = `${API}${R.devRole}`;
const DEV_OUTBOX_PATH = `${API}${R.devOutbox}`;
const SESSION_PATH = `${API}${R.session}`;

const EXECUTOR_VERSION = 'tc41-authoring-audit-fixture-v1';
const RUNTIME_DIGEST = `sha256:${'a'.repeat(64)}`;

const SENTINEL_BASES = Object.freeze({
    p1r1: 'TC41PRIVATE_P1R1',
    p1r2: 'TC41PRIVATE_P1R2',
    p1bad: 'TC41PRIVATE_P1BAD',
    p2r20: 'TC41PRIVATE_P2R20',
    p2r21: 'TC41PRIVATE_P2R21',
    p3r30: 'TC41PRIVATE_P3R30',
    p3r31: 'TC41PRIVATE_P3R31',
    p3r32: 'TC41PRIVATE_P3R32',
    p4r40: 'TC41PRIVATE_P4R40',
});

function privateSentinels(base) {
    return [`${base}_HIDDEN_INPUT`, `${base}_HIDDEN_EXPECTED`, `${base}_REFERENCE`, `${base}_MUTANT`];
}

const ALL_SENTINELS = Object.values(SENTINEL_BASES).flatMap(privateSentinels);

function manifest(n, base) {
    return {
        contractVersion: 1,
        title: `TC41 Authoring Fixture Rev${n}`,
        statement: {
            vi: `Đề kiểm thử Phase 41 phiên bản ${n}.`,
            en: `Phase 41 fixture statement revision ${n}.`,
        },
        mode: 'stdin_stdout',
        runtimes: ['javascript'],
        difficulty: 'easy',
        tags: ['tc41', `rev-${n}`],
        limits: {
            cpuMs: 1000,
            wallMs: 2000,
            memoryMb: 128,
            pids: 16,
            outputBytes: 10000,
            compileMs: 1000,
            maxSourceBytes: 10000,
        },
        algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
        samples: [{ input: `sample-in-${n}`, expected: `sample-out-${n}` }],
        testcases: [
            { id: `public-${n}`, input: `public-in-${n}`, expected: `public-out-${n}`, hidden: false },
            {
                id: `private-${n}`,
                input: `${base}_HIDDEN_INPUT`,
                expected: `${base}_HIDDEN_EXPECTED`,
                hidden: true,
            },
        ],
        starterCode: { javascript: `// starter ${n}` },
        referenceSolutions: { javascript: `${base}_REFERENCE` },
        mutantSolutions: { javascript: [`${base}_MUTANT`] },
        provenance: { author: 'tc41 fixture', license: 'CC0-1.0', origin: 'synthetic fixture' },
    };
}

function keysOf(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return Object.keys(value).sort();
}

function sortDeep(value) {
    if (Array.isArray(value)) return value.map(sortDeep);
    if (value && typeof value === 'object') {
        const out = {};
        for (const key of Object.keys(value).sort()) out[key] = sortDeep(value[key]);
        return out;
    }
    return value;
}

function responseEntry(res) {
    return {
        status: res.status,
        errorCode: res.status >= 400 ? (res.json?.error?.code ?? null) : null,
    };
}

function entryMap(responses) {
    const out = {};
    for (const [role, res] of Object.entries(responses)) out[role] = responseEntry(res);
    return out;
}

function summarizeInvariant(result) {
    return {
        ok: result.ok,
        violations: result.violations,
        activeRevisionIdPresent: typeof result.activeRevisionId === 'string' && result.activeRevisionId.length > 0,
    };
}

class Client {
    constructor(origin) {
        this.origin = origin;
        this.cookie = '';
        this.csrf = '';
    }

    async req(method, path, body, extra = {}) {
        const headers = { Accept: 'application/json', Origin: this.origin, ...extra };
        if (this.cookie) headers.Cookie = this.cookie;
        let payload;
        if (method !== 'GET' && method !== 'HEAD') {
            headers['Content-Type'] = 'application/json';
            if (this.csrf) headers['X-CodeNavi-CSRF'] = this.csrf;
            payload = JSON.stringify(body ?? {});
        }
        const res = await fetch(`${this.origin}${path}`, { method, headers, body: payload });
        const setCookie = res.headers.get('set-cookie');
        if (setCookie) this.cookie = setCookie.split(';')[0];
        const text = await res.text();
        let json = null;
        try {
            json = JSON.parse(text);
        } catch {
            json = null;
        }
        return { status: res.status, headers: res.headers, text, json };
    }

    async prime() {
        const res = await this.req('GET', SESSION_PATH);
        assert.equal(res.status, 200, `session prime failed: ${res.status} ${res.text.slice(0, 200)}`);
        this.csrf = String(res.json.csrfToken);
        assert.ok(this.csrf.length >= 32);
        return res;
    }

    async become(role, id, name) {
        const body = { role, ...(id !== undefined ? { id } : {}), ...(name ? { name } : {}) };
        const res = await this.req('POST', DEV_ROLE_PATH, body);
        assert.equal(res.status, 200, `dev role switch ${role} failed: ${res.status} ${res.text.slice(0, 200)}`);
        return res;
    }
}

function installFixtureExecutor(app) {
    app.service.capabilities.set('stdin_stdout:javascript', {
        version: EXECUTOR_VERSION,
        runtimeDigest: RUNTIME_DIGEST,
        verified: true,
        cancellationSafe: true,
        customRunVerified: true,
        evidenceRef: 'fixture:tc41-in-process-no-sandbox',
        execute: async (job) => ({
            verdict: String(job.source).includes('_MUTANT') ? 'WA' : 'AC',
            reasonCode: 'FIXTURE_VERDICT',
            timeMs: 1,
            memoryKiB: 1,
        }),
    });
}

/**
 * Deterministic two-request barrier around the publication lease. The first
 * request acquires the lease, then pauses before marking the revision published
 * until the second request has attempted the same lease and observed it held.
 */
function createPublishBarrier(app) {
    const publications = app.service.publications;
    const revisions = app.service.revisions;
    const originalFindOneAndUpdate = publications.findOneAndUpdate;
    const originalUpdateOne = revisions.updateOne;

    let acquireCalls = 0;
    let resolveFirstLock = () => {};
    const firstLockAcquired = new Promise((done) => {
        resolveFirstLock = done;
    });
    let resolveSecondAttempt = () => {};
    const secondAttemptDone = new Promise((done) => {
        resolveSecondAttempt = done;
    });
    const fallback = setTimeout(() => resolveSecondAttempt(), 5000);
    fallback.unref?.();

    publications.findOneAndUpdate = async function patchedFindOneAndUpdate(filter, update, options) {
        const isLeaseAcquire =
            !!filter &&
            Array.isArray(filter.$or) &&
            filter.$or.some((entry) => entry && Object.hasOwn(entry, 'lockUntil'));
        if (!isLeaseAcquire) return originalFindOneAndUpdate.call(publications, filter, update, options);
        acquireCalls += 1;
        if (acquireCalls === 1) {
            const result = await originalFindOneAndUpdate.call(publications, filter, update, options);
            resolveFirstLock();
            return result;
        }
        if (acquireCalls === 2) {
            await firstLockAcquired;
            const result = await originalFindOneAndUpdate.call(publications, filter, update, options);
            resolveSecondAttempt();
            return result;
        }
        return originalFindOneAndUpdate.call(publications, filter, update, options);
    };

    let firstPublishMarkHeld = false;
    revisions.updateOne = async function patchedUpdateOne(filter, update, options) {
        const isPublishMark =
            !!filter &&
            typeof filter._id === 'string' &&
            !!filter.status &&
            Array.isArray(filter.status.$in) &&
            update &&
            update.$set &&
            update.$set.status === 'published';
        if (isPublishMark && !firstPublishMarkHeld) {
            firstPublishMarkHeld = true;
            await secondAttemptDone;
        }
        return originalUpdateOne.call(revisions, filter, update, options);
    };

    return function restore() {
        clearTimeout(fallback);
        publications.findOneAndUpdate = originalFindOneAndUpdate;
        revisions.updateOne = originalUpdateOne;
        resolveFirstLock();
        resolveSecondAttempt();
    };
}

async function runConcurrentPublish(app, firstRequest, secondRequest) {
    const restore = createPublishBarrier(app);
    try {
        return await Promise.all([firstRequest(), secondRequest()]);
    } finally {
        restore();
    }
}

function summarizeConcurrent(results) {
    const statuses = results.map((res) => res.status).sort((a, b) => a - b);
    const successes = results.filter((res) => res.status === 200 && res.json?.status === 'published');
    const conflicts = results.filter((res) => res.status === 409);
    return {
        responseStatusesSorted: statuses,
        successCount: successes.length,
        conflictCount: conflicts.length,
        conflictHttpStatus: conflicts[0]?.status ?? null,
        conflictErrorCode: conflicts[0]?.json?.error?.code ?? null,
        successResponseStatus: successes[0]?.json?.status ?? null,
    };
}

async function publicationRows(app, problemId) {
    return app.service.publications.find({ domainId: 'default', problemId }).toArray();
}

async function revisionRows(app, problemId) {
    return app.service.revisions.find({ domainId: 'default', problemId }).toArray();
}

async function problemRow(app, problemId) {
    return app.service.problems.findOne({ domainId: 'default', docId: problemId });
}

async function executeRecordTask(app, ObjectId, recordId) {
    const task = await app.service.queue.findOne({ type: 'codenavi', rid: new ObjectId(recordId) });
    assert.ok(task, `missing queue task for record ${recordId}`);
    await app.service.executeTask(task);
}

function recordSnapshot(record) {
    return {
        revisionId: record?.codenavi?.revisionId ?? null,
        revisionDigest: record?.codenavi?.revisionDigest ?? null,
        code: record?.code ?? null,
        lifecycle: record?.codenavi?.lifecycle ?? null,
        verdict: record?.codenavi?.verdict ?? null,
        generation: record?.codenavi?.generation ?? null,
    };
}

async function collect(app, info, ObjectId) {
    const origin = info.origin;
    const clients = {
        guest: new Client(origin),
        learner: new Client(origin),
        author101: new Client(origin),
        author102a: new Client(origin),
        author102b: new Client(origin),
        author103a: new Client(origin),
        author103b: new Client(origin),
        author104: new Client(origin),
        reviewer: new Client(origin),
        admin: new Client(origin),
    };
    for (const client of Object.values(clients)) await client.prime();
    await clients.guest.become('guest');
    const learnerRoleSwitch = await clients.learner.become('learner', 2, 'Learner Two');
    const authorRoleSwitch = await clients.author101.become('author', 101, 'Author 101');
    await clients.author102a.become('author', 102, 'Author 102A');
    await clients.author102b.become('author', 102, 'Author 102B');
    await clients.author103a.become('author', 103, 'Author 103A');
    await clients.author103b.become('author', 103, 'Author 103B');
    await clients.author104.become('author', 104, 'Author 104');
    await clients.reviewer.become('reviewer', 301, 'Reviewer 301');
    const adminRoleSwitch = await clients.admin.become('admin', 1, 'Dev Engineer');
    const {
        guest,
        learner,
        author101,
        author102a,
        author102b,
        author103a,
        author103b,
        author104,
        reviewer,
        admin,
    } = clients;

    const reviewerRoleAttempt = await reviewer.req('POST', DEV_ROLE_PATH, {
        role: 'reviewer',
        id: 301,
        name: 'Reviewer 301',
    });
    assert.equal(reviewerRoleAttempt.status, 200, `reviewer role switch failed: ${reviewerRoleAttempt.status} ${reviewerRoleAttempt.text}`);
    const staffRoleAttempt = await admin.req('POST', DEV_ROLE_PATH, { role: 'staff' });

    const guestCreateAttempt = await guest.req(
        'POST',
        AUTHORING_PATH,
        { manifest: manifest(90, SENTINEL_BASES.p1bad) },
        { 'X-Request-Id': 'tc41-req-guest-error' },
    );
    const learnerCreateAttempt = await learner.req('POST', AUTHORING_PATH, {
        manifest: manifest(90, SENTINEL_BASES.p1bad),
    });

    // ---------------------------------------------------------------- P1 flow
    const p1Create = await author101.req('POST', AUTHORING_PATH, {
        manifest: manifest(1, SENTINEL_BASES.p1r1),
    });
    assert.equal(p1Create.status, 201, `P1 create failed: ${p1Create.status} ${p1Create.text}`);
    const pid1 = p1Create.json.problemId;
    const rev1 = p1Create.json.revisionId;
    const revUrl1 = (rid) => `${AUTHORING_PATH}/${pid1}/revisions/${rid}`;

    const hiddenRoleClients = {
        guest,
        learner,
        authorOwner: author101,
        authorNonOwner: author104,
        reviewer,
        admin,
    };
    const hiddenDetailResponses = {};
    for (const [role, client] of Object.entries(hiddenRoleClients)) {
        hiddenDetailResponses[role] = await client.req('GET', revUrl1(rev1));
    }
    const hiddenPublicResponses = {};
    for (const [role, client] of Object.entries(hiddenRoleClients)) {
        hiddenPublicResponses[role] = await client.req('GET', `${CATALOG_PATH}/${pid1}`);
    }
    const auditRoleResponses = {};
    for (const [role, client] of Object.entries(hiddenRoleClients)) {
        auditRoleResponses[role] = await client.req('GET', `${AUDIT_LOGS_PATH}?limit=5`);
    }

    const authorDetail = await author101.req('GET', revUrl1(rev1));
    const preview = await author101.req('GET', `${revUrl1(rev1)}/preview`);
    const exportPublic = await author101.req('GET', `${revUrl1(rev1)}/export`);
    const exportFull = await author101.req('GET', `${revUrl1(rev1)}/export?full=true`);
    const revisionListDraft = await author101.req('GET', `${AUTHORING_PATH}/${pid1}/revisions`);
    const adminDetail = await admin.req('GET', revUrl1(rev1));
    assert.equal(authorDetail.status, 200);
    assert.equal(preview.status, 200);
    assert.equal(exportPublic.status, 200);
    assert.equal(exportFull.status, 200);
    assert.equal(revisionListDraft.status, 200);
    assert.equal(adminDetail.status, 200);

    const authorDetailKeys = keysOf(authorDetail.json);
    const previewKeys = keysOf(preview.json);
    const exportPublicKeys = keysOf(exportPublic.json);
    const exportFullKeys = keysOf(exportFull.json);
    const adminDetailKeys = keysOf(adminDetail.json);
    const revisionListItemKeys = keysOf(revisionListDraft.json.items[0]);

    // Reviewer read surface: list/preview/read are allowed with a distinct DTO;
    // every mutating action and raw full export is denied 403 PERMISSION_DENIED.
    const reviewerDetailDraft = hiddenDetailResponses.reviewer;
    assert.equal(reviewerDetailDraft.status, 200, `reviewer detail failed: ${reviewerDetailDraft.status} ${reviewerDetailDraft.text}`);
    const reviewerListDraft = await reviewer.req('GET', `${AUTHORING_PATH}/${pid1}/revisions`);
    const reviewerPreviewDraft = await reviewer.req('GET', `${revUrl1(rev1)}/preview`);
    const reviewerPublicExportDraft = await reviewer.req('GET', `${revUrl1(rev1)}/export`);
    const reviewerPublishAttempt = await reviewer.req('POST', `${revUrl1(rev1)}/publish`, {});
    const reviewerArchiveAttempt = await reviewer.req('POST', `${revUrl1(rev1)}/archive`, {});
    const reviewerRestoreAttempt = await reviewer.req('POST', `${revUrl1(rev1)}/restore`, {});
    const reviewerCreateDraftAttempt = await reviewer.req('POST', `${AUTHORING_PATH}/${pid1}/revisions`, {
        manifest: manifest(92, SENTINEL_BASES.p1bad),
    });
    const reviewerCreateProblemAttempt = await reviewer.req('POST', AUTHORING_PATH, {
        manifest: manifest(92, SENTINEL_BASES.p1bad),
    });
    const reviewerValidateAttempt = await reviewer.req('POST', `${revUrl1(rev1)}/validate`, {});
    const reviewerFullExportAttempt = await reviewer.req('GET', `${revUrl1(rev1)}/export?full=true`);
    const reviewerAdminUsersAttempt = await reviewer.req('GET', `${API}/admin/users`);
    const reviewerAdminStatusAttempt = await reviewer.req('POST', `${API}/admin/users/2/status`, { status: 'suspended' });
    assert.equal(reviewerListDraft.status, 200);
    assert.equal(reviewerPreviewDraft.status, 200);
    assert.equal(reviewerPublicExportDraft.status, 200);
    for (const denied of [
        reviewerPublishAttempt,
        reviewerArchiveAttempt,
        reviewerRestoreAttempt,
        reviewerCreateDraftAttempt,
        reviewerCreateProblemAttempt,
        reviewerValidateAttempt,
        reviewerFullExportAttempt,
        reviewerAdminUsersAttempt,
        reviewerAdminStatusAttempt,
    ]) {
        assert.equal(denied.status, 403, `reviewer mutation must be denied: ${denied.status} ${denied.text}`);
        assert.equal(denied.json?.error?.code, 'PERMISSION_DENIED');
    }

    const unexpectedDraftField = await author101.req('POST', `${AUTHORING_PATH}/${pid1}/revisions`, {
        manifest: manifest(91, SENTINEL_BASES.p1bad),
        expectedVersion: 1,
    });
    assert.equal(unexpectedDraftField.status, 400);

    const validateRev1 = await author101.req('POST', `${revUrl1(rev1)}/validate`, {});
    assert.equal(validateRev1.status, 200, `P1 validate failed: ${validateRev1.status} ${validateRev1.text}`);
    const publishInvalidExpectedVersion = await admin.req(
        'POST',
        `${revUrl1(rev1)}/publish`,
        { expectedVersion: '0' },
        { 'X-Request-Id': 'tc41-req-publish-invalid-1' },
    );
    assert.equal(publishInvalidExpectedVersion.status, 400);
    assert.equal(publishInvalidExpectedVersion.json?.error?.code, 'INVALID_EXPECTED_VERSION');
    const pointerAfterInvalidExpectedVersion = await publicationRows(app, pid1);
    const revisionRowsAfterInvalidExpectedVersion = await revisionRows(app, pid1);
    assert.equal(
        pointerAfterInvalidExpectedVersion.some((row) => typeof row.revisionId === 'string' && row.revisionId.length > 0),
        false,
    );
    assert.equal(
        revisionRowsAfterInvalidExpectedVersion.find((row) => row._id === rev1)?.status,
        'validated',
    );
    const publishWrongExpectedVersion = await admin.req(
        'POST',
        `${revUrl1(rev1)}/publish`,
        { expectedVersion: 999 },
        { 'X-Request-Id': 'tc41-req-publish-wrong-1' },
    );
    assert.equal(
        publishWrongExpectedVersion.status,
        409,
        `P1 wrong expectedVersion must conflict: ${publishWrongExpectedVersion.status} ${publishWrongExpectedVersion.text}`,
    );
    assert.equal(publishWrongExpectedVersion.json?.error?.code, 'VERSION_CONFLICT');
    const pointerAfterWrongExpectedVersion = await publicationRows(app, pid1);
    const revisionRowsAfterWrongExpectedVersion = await revisionRows(app, pid1);
    assert.equal(
        pointerAfterWrongExpectedVersion.some((row) => typeof row.revisionId === 'string' && row.revisionId.length > 0),
        false,
        'rejected stale expectedVersion must not create or move the active pointer',
    );
    assert.equal(
        revisionRowsAfterWrongExpectedVersion.find((row) => row._id === rev1)?.status,
        'validated',
        'rejected expectedVersion must not change the revision lifecycle',
    );
    const publishRev1 = await author101.req(
        'POST',
        `${revUrl1(rev1)}/publish`,
        { expectedVersion: 0, reason: '  phase41\n release\tcandidate  ' },
        { 'X-Request-Id': 'tc41-req-publish-p1' },
    );
    assert.equal(publishRev1.status, 200, `P1 publish failed: ${publishRev1.status} ${publishRev1.text}`);
    assert.equal(publishRev1.json.status, 'published');
    assert.equal(publishRev1.json.revisionId, rev1);
    assert.equal(publishRev1.json.publicationVersion, 1);

    const publishedDetailResponses = {};
    for (const [role, client] of Object.entries(hiddenRoleClients)) {
        publishedDetailResponses[role] = await client.req('GET', revUrl1(rev1));
    }
    const publishedPublicResponses = {};
    for (const [role, client] of Object.entries(hiddenRoleClients)) {
        publishedPublicResponses[role] = await client.req('GET', `${CATALOG_PATH}/${pid1}`);
    }
    const reviewerDetailPublished = publishedDetailResponses.reviewer;
    assert.equal(reviewerDetailPublished.status, 200);
    const guestPublicRes = publishedPublicResponses.guest;
    const learnerPublicRes = publishedPublicResponses.learner;
    assert.equal(guestPublicRes.status, 200);
    assert.equal(learnerPublicRes.status, 200);
    const guestPublicKeys = keysOf(guestPublicRes.json);
    const learnerPublicKeys = keysOf(learnerPublicRes.json);

    const pointerAfterPublish1 = await publicationRows(app, pid1);
    assert.equal(pointerAfterPublish1.length, 1);
    assert.equal(pointerAfterPublish1[0].revisionId, rev1);
    assert.equal(pointerAfterPublish1[0].publicationVersion, 1);

    // Learner submission against the published revision 1, executed to completion.
    const submitRev1 = await learner.req('POST', SUBMISSIONS_PATH, {
        problemId: pid1,
        revisionId: rev1,
        runtimeId: 'javascript',
        source: 'console.log(1);',
        idempotencyKey: 'tc41-sub-p1-rev1-01',
    });
    assert.equal(submitRev1.status, 202, `P1 rev1 submit failed: ${submitRev1.status} ${submitRev1.text}`);
    const rid1 = submitRev1.json.recordId;
    await executeRecordTask(app, ObjectId, rid1);
    const readRev1 = await learner.req('GET', `${SUBMISSIONS_PATH}/${rid1}`);
    assert.equal(readRev1.status, 200);
    const recordBeforeSwitch = await app.service.records.findOne({ _id: new ObjectId(rid1) });
    const recordBeforeSnapshot = {
        revisionId: recordBeforeSwitch.codenavi.revisionId,
        revisionDigest: recordBeforeSwitch.codenavi.revisionDigest,
        code: recordBeforeSwitch.code,
        lifecycle: recordBeforeSwitch.codenavi.lifecycle,
        verdict: recordBeforeSwitch.codenavi.verdict,
        generation: recordBeforeSwitch.codenavi.generation,
    };

    // Audit snapshot after rev1 publish.
    const auditAfterRev1 = await admin.req('GET', `${AUDIT_LOGS_PATH}?limit=100`);
    assert.equal(auditAfterRev1.status, 200);
    const auditItemsAfterRev1 = auditAfterRev1.json.items;
    const publishEntriesRev1 = auditItemsAfterRev1.filter(
        (item) => item.action === 'revision.publish' && item.subject === rev1,
    );
    assert.equal(publishEntriesRev1.length, 1);
    const publishAuditEntryRev1 = publishEntriesRev1[0];
    const auditHttpItemKeys = keysOf(publishAuditEntryRev1);
    assert.equal(publishAuditEntryRev1.uid, 101);
    assert.equal(publishAuditEntryRev1.reason, 'phase41 release candidate');
    assert.equal(publishAuditEntryRev1.requestId, 'tc41-req-publish-p1');
    const publishAuditVerification = verifyAuditEvent(publishAuditEntryRev1, { sentinels: ALL_SENTINELS });
    const storeAuditRowsProbe = await app.service.audit.find({ domainId: 'default' }).toArray();
    const auditStoreItemKeys = keysOf(storeAuditRowsProbe[0]);

    // P1 rev2 draft, stale draft publish rejection, draft learner rejection,
    // validation, publish, old record persistence and pointer restore.
    const createRev2 = await author101.req('POST', `${AUTHORING_PATH}/${pid1}/revisions`, {
        manifest: manifest(2, SENTINEL_BASES.p1r2),
    });
    assert.equal(createRev2.status, 201);
    const rev2 = createRev2.json.revisionId;
    const publishDraftRev2 = await author101.req('POST', `${revUrl1(rev2)}/publish`, {});
    assert.equal(publishDraftRev2.status, 409);
    const pointerAfterRejectedDraftPublish = await publicationRows(app, pid1);
    assert.equal(pointerAfterRejectedDraftPublish[0].revisionId, rev1);

    const recordCountBeforeRejectedDraftSubmit = (
        await app.service.records.find({ domainId: 'default' }).toArray()
    ).length;
    const submitRev2Draft = await learner.req('POST', SUBMISSIONS_PATH, {
        problemId: pid1,
        revisionId: rev2,
        runtimeId: 'javascript',
        source: 'console.log(2);',
        idempotencyKey: 'tc41-sub-p1-rev2-draft-01',
    });
    assert.equal(submitRev2Draft.status, 409);
    const recordCountAfterRejectedDraftSubmit = (
        await app.service.records.find({ domainId: 'default' }).toArray()
    ).length;

    const validateRev2 = await author101.req('POST', `${revUrl1(rev2)}/validate`, {});
    assert.equal(validateRev2.status, 200);
    const submitRev2Validated = await learner.req('POST', SUBMISSIONS_PATH, {
        problemId: pid1,
        revisionId: rev2,
        runtimeId: 'javascript',
        source: 'console.log(2);',
        idempotencyKey: 'tc41-sub-p1-rev2-validated-01',
    });
    assert.equal(submitRev2Validated.status, 409);
    const publishRev2StaleExpectedVersion = await admin.req(
        'POST',
        `${revUrl1(rev2)}/publish`,
        { expectedVersion: 0 },
        { 'X-Request-Id': 'tc41-req-publish-stale-rev2' },
    );
    assert.equal(publishRev2StaleExpectedVersion.status, 409);
    assert.equal(publishRev2StaleExpectedVersion.json?.error?.code, 'VERSION_CONFLICT');
    const pointerAfterStaleRev2 = await publicationRows(app, pid1);
    const revisionRowsAfterStaleRev2 = await revisionRows(app, pid1);
    const catalogGuestAfterStaleRev2 = await guest.req('GET', `${CATALOG_PATH}/${pid1}`);
    assert.equal(pointerAfterStaleRev2[0]?.revisionId, rev1);
    assert.equal(pointerAfterStaleRev2[0]?.publicationVersion, 1);
    assert.equal(revisionRowsAfterStaleRev2.find((row) => row._id === rev2)?.status, 'validated');
    assert.equal(catalogGuestAfterStaleRev2.status, 200);
    assert.equal(catalogGuestAfterStaleRev2.json?.revisionId, rev1);
    const publishRev2 = await author101.req('POST', `${revUrl1(rev2)}/publish`, { expectedVersion: 1 });
    assert.equal(publishRev2.status, 200, `P1 rev2 publish failed: ${publishRev2.status} ${publishRev2.text}`);
    assert.equal(publishRev2.json?.status, 'published');
    assert.equal(publishRev2.json?.revisionId, rev2);
    assert.equal(publishRev2.json?.publicationVersion, 2);

    const publicationRowsAfterRev2 = await publicationRows(app, pid1);
    const revisionRowsAfterRev2 = await revisionRows(app, pid1);
    const catalogGuestAfterRev2 = await guest.req('GET', `${CATALOG_PATH}/${pid1}`);
    assert.equal(catalogGuestAfterRev2.status, 200);
    assert.equal(publicationRowsAfterRev2[0]?.revisionId, rev2);
    assert.equal(publicationRowsAfterRev2[0]?.publicationVersion, 2);
    const catalogListAfterRev2 = await guest.req('GET', `${CATALOG_PATH}?pageSize=100`);
    assert.equal(catalogListAfterRev2.status, 200);
    const catalogItemsForPid1 = catalogListAfterRev2.json.items.filter((item) => item.problemId === pid1);
    const modelInvariantAfterRev2 = checkSingleCurrentPublished({
        revisions: revisionRowsAfterRev2.map((row) => ({ id: row._id, status: row.status })),
        publicationPointers: publicationRowsAfterRev2
            .map((row) => row.revisionId)
            .filter((value) => typeof value === 'string' && value.length > 0),
        publicRevisionId: catalogGuestAfterRev2.json.revisionId,
    });

    const readOldSubmissionAfterRev2 = await learner.req('GET', `${SUBMISSIONS_PATH}/${rid1}`);
    assert.equal(readOldSubmissionAfterRev2.status, 200);
    const recordAfterSwitch = await app.service.records.findOne({ _id: new ObjectId(rid1) });
    const recordAfterSnapshot = {
        revisionId: recordAfterSwitch.codenavi.revisionId,
        revisionDigest: recordAfterSwitch.codenavi.revisionDigest,
        code: recordAfterSwitch.code,
        lifecycle: recordAfterSwitch.codenavi.lifecycle,
        verdict: recordAfterSwitch.codenavi.verdict,
        generation: recordAfterSwitch.codenavi.generation,
    };
    const historyAfterRev2 = await learner.req('GET', `${SUBMISSIONS_PATH}?problemId=${pid1}`);
    assert.equal(historyAfterRev2.status, 200);
    const historyEntryForRid1 = historyAfterRev2.json.items.find((item) => item.recordId === rid1);

    const auditAfterRev2 = await admin.req('GET', `${AUDIT_LOGS_PATH}?limit=100`);
    assert.equal(auditAfterRev2.status, 200);
    const publishEntriesAfterRev2 = auditAfterRev2.json.items.filter((item) => item.action === 'revision.publish');
    const auditRev1CountAfterRev2 = publishEntriesAfterRev2.filter((item) => item.subject === rev1).length;
    const auditRev2CountAfterRev2 = publishEntriesAfterRev2.filter((item) => item.subject === rev2).length;
    const publishEntryRev2 = publishEntriesAfterRev2.find((item) => item.subject === rev2);
    assert.ok(publishEntryRev2);
    const rev2PublishEntryUidIsOwnerUid = publishEntryRev2.uid === 101;
    const rev2PublishEntryHasReason = Object.hasOwn(publishEntryRev2, 'reason');
    const rev2PublishEntryRequestIdPatternValid =
        typeof publishEntryRev2.requestId === 'string' && /^[A-Za-z0-9._-]{8,64}$/.test(publishEntryRev2.requestId);

    // Pointer restore: republish the prior approved/published revision, then back.
    const restorePointerRev1 = await author101.req('POST', `${revUrl1(rev1)}/publish`, {});
    assert.equal(restorePointerRev1.status, 200);
    const pointerAfterRestoreRev1 = await publicationRows(app, pid1);
    const catalogAfterRestoreRev1 = await guest.req('GET', `${CATALOG_PATH}/${pid1}`);
    const modelInvariantRestoreRev1 = checkSingleCurrentPublished({
        revisions: revisionRowsAfterRev2.map((row) => ({ id: row._id, status: row.status })),
        publicationPointers: pointerAfterRestoreRev1
            .map((row) => row.revisionId)
            .filter((value) => typeof value === 'string' && value.length > 0),
        publicRevisionId: catalogAfterRestoreRev1.json.revisionId,
    });
    const restorePointerRev2 = await author101.req('POST', `${revUrl1(rev2)}/publish`, {});
    assert.equal(restorePointerRev2.status, 200);
    const pointerAfterRestoreRev2 = await publicationRows(app, pid1);
    const catalogAfterRestoreRev2 = await guest.req('GET', `${CATALOG_PATH}/${pid1}`);

    // ---------------------------------------------------------------- P2 flow
    const p2Create = await author102a.req('POST', AUTHORING_PATH, {
        manifest: manifest(20, SENTINEL_BASES.p2r20),
    });
    assert.equal(p2Create.status, 201, `P2 create failed: ${p2Create.status} ${p2Create.text}`);
    const pid2 = p2Create.json.problemId;
    const revUrl2 = (rid) => `${AUTHORING_PATH}/${pid2}/revisions/${rid}`;
    const importP2 = await author102a.req('POST', `${AUTHORING_PATH}/${pid2}/import`, {
        manifest: manifest(21, SENTINEL_BASES.p2r21),
    });
    assert.equal(importP2.status, 201, `P2 import failed: ${importP2.status} ${importP2.text}`);
    const revImported = importP2.json.revisionId;

    const submitP2BeforeValidate = await learner.req('POST', SUBMISSIONS_PATH, {
        problemId: pid2,
        revisionId: revImported,
        runtimeId: 'javascript',
        source: 'console.log(21);',
        idempotencyKey: 'tc41-sub-p2-draft-01',
    });
    assert.equal(submitP2BeforeValidate.status, 404);
    const validateP2 = await author102a.req('POST', `${revUrl2(revImported)}/validate`, {});
    assert.equal(validateP2.status, 200);
    const submitP2Validated = await learner.req('POST', SUBMISSIONS_PATH, {
        problemId: pid2,
        revisionId: revImported,
        runtimeId: 'javascript',
        source: 'console.log(21);',
        idempotencyKey: 'tc41-sub-p2-validated-01',
    });
    assert.equal(submitP2Validated.status, 404);

    const p2Preview = await author102a.req('GET', `${revUrl2(revImported)}/preview`);
    const p2ExportPublic = await author102a.req('GET', `${revUrl2(revImported)}/export`);
    const p2ExportFull = await author102a.req('GET', `${revUrl2(revImported)}/export?full=true`);
    assert.equal(p2Preview.status, 200);
    assert.equal(p2ExportPublic.status, 200);
    assert.equal(p2ExportFull.status, 200);

    const concurrentP2Responses = await runConcurrentPublish(
        app,
        () => author102a.req('POST', `${revUrl2(revImported)}/publish`, {}),
        () => author102b.req('POST', `${revUrl2(revImported)}/publish`, {}),
    );
    const concurrentP2 = summarizeConcurrent(concurrentP2Responses);
    const publicationRowsP2 = await publicationRows(app, pid2);
    const revisionRowsP2 = await revisionRows(app, pid2);
    const revImportedBeforeArchive = revisionRowsP2.find((row) => row._id === revImported);
    const catalogP2AfterPublish = await guest.req('GET', `${CATALOG_PATH}/${pid2}`);
    const modelInvariantP2 = checkSingleCurrentPublished({
        revisions: revisionRowsP2.map((row) => ({ id: row._id, status: row.status })),
        publicationPointers: publicationRowsP2
            .map((row) => row.revisionId)
            .filter((value) => typeof value === 'string' && value.length > 0),
        publicRevisionId: catalogP2AfterPublish.json.revisionId,
    });

    const submitP2Published = await learner.req('POST', SUBMISSIONS_PATH, {
        problemId: pid2,
        revisionId: revImported,
        runtimeId: 'javascript',
        source: 'console.log(21);',
        idempotencyKey: 'tc41-sub-p2-published-01',
    });
    assert.equal(submitP2Published.status, 202, `P2 published submit failed: ${submitP2Published.status} ${submitP2Published.text}`);
    const rid2 = submitP2Published.json.recordId;
    await executeRecordTask(app, ObjectId, rid2);
    const readP2Submission = await learner.req('GET', `${SUBMISSIONS_PATH}/${rid2}`);
    assert.equal(readP2Submission.status, 200);
    const p2RecordBeforeArchive = await app.service.records.findOne({ _id: new ObjectId(rid2) });
    const p2RecordBeforeArchiveSnapshot = recordSnapshot(p2RecordBeforeArchive);

    const archiveP2 = await author102a.req('POST', `${revUrl2(revImported)}/archive`, { expectedVersion: 1 });
    assert.equal(archiveP2.status, 200);
    assert.equal(archiveP2.json?.status, 'archived');
    assert.equal(archiveP2.json?.publicationVersion, 2);
    const publicationRowsP2Archived = await publicationRows(app, pid2);
    assert.equal(publicationRowsP2Archived[0]?.publicationVersion, 2);
    assert.equal(publicationRowsP2Archived[0]?.revisionId, undefined);
    const problemP2Archived = await problemRow(app, pid2);
    const catalogP2ArchivedGuest = await guest.req('GET', `${CATALOG_PATH}/${pid2}`);
    const catalogP2ArchivedOwner = await author102a.req('GET', `${CATALOG_PATH}/${pid2}`);
    const submitP2Archived = await learner.req('POST', SUBMISSIONS_PATH, {
        problemId: pid2,
        revisionId: revImported,
        runtimeId: 'javascript',
        source: 'console.log(22);',
        idempotencyKey: 'tc41-sub-p2-archived-01',
    });
    const historyP2Archived = await learner.req('GET', `${SUBMISSIONS_PATH}?problemId=${pid2}`);
    assert.equal(historyP2Archived.status, 200);
    const archivedRepublishP2 = await author102a.req('POST', `${revUrl2(revImported)}/publish`, {});
    assert.equal(archivedRepublishP2.status, 409);
    assert.equal(archivedRepublishP2.json?.error?.code, 'VALIDATED_REVISION_REQUIRED');
    const restoreStaleExpectedVersionP2 = await admin.req(
        'POST',
        `${revUrl2(revImported)}/restore`,
        { expectedVersion: 1, reason: 'stale restore attempt' },
        { 'X-Request-Id': 'tc41-req-restore-stale-1' },
    );
    assert.equal(restoreStaleExpectedVersionP2.status, 409);
    assert.equal(restoreStaleExpectedVersionP2.json?.error?.code, 'VERSION_CONFLICT');
    const publicationRowsAfterStaleRestoreP2 = await publicationRows(app, pid2);
    const revisionRowsAfterStaleRestoreP2 = await revisionRows(app, pid2);
    const catalogP2AfterStaleRestoreGuest = await guest.req('GET', `${CATALOG_PATH}/${pid2}`);
    assert.equal(publicationRowsAfterStaleRestoreP2[0]?.publicationVersion, 2);
    assert.equal(publicationRowsAfterStaleRestoreP2[0]?.revisionId, undefined);
    assert.equal(
        revisionRowsAfterStaleRestoreP2.find((row) => row._id === revImported)?.status,
        'archived',
    );
    assert.equal(catalogP2AfterStaleRestoreGuest.status, 404);
    assert.equal(catalogP2AfterStaleRestoreGuest.json?.error?.code, 'PROBLEM_NOT_FOUND');
    const restoreEndpointP2 = await admin.req('POST', `${revUrl2(revImported)}/restore`, {
        expectedVersion: 2,
        reason: 'restore archived revision',
    });
    assert.equal(restoreEndpointP2.status, 200, `P2 restore failed: ${restoreEndpointP2.status} ${restoreEndpointP2.text}`);
    assert.equal(restoreEndpointP2.json.status, 'validated');
    assert.equal(restoreEndpointP2.json.revisionId, revImported);
    assert.equal(restoreEndpointP2.json.publicationVersion, 3);
    const publicationRowsP2AfterRestore = await publicationRows(app, pid2);
    assert.equal(publicationRowsP2AfterRestore[0]?.publicationVersion, 3);
    assert.equal(publicationRowsP2AfterRestore[0]?.revisionId, undefined);
    const restoredListP2 = await author102a.req('GET', `${AUTHORING_PATH}/${pid2}/revisions`);
    assert.equal(restoredListP2.status, 200);
    const restoredListItemP2 = restoredListP2.json.items.find((item) => item.revisionId === revImported);
    assert.ok(restoredListItemP2);
    assert.equal(restoredListItemP2.status, 'validated');
    assert.equal(restoredListItemP2.digest, importP2.json.digest);
    const restoredDetailP2 = await author102a.req('GET', `${revUrl2(revImported)}`);
    assert.equal(restoredDetailP2.status, 200);
    assert.equal(restoredDetailP2.json.status, 'validated');
    assert.equal(restoredDetailP2.json.revisionId, revImported);
    assert.equal(restoredDetailP2.json.digest, importP2.json.digest, 'restore must preserve the revision digest');
    const restoredManifestMatchesOriginal = isDeepStrictEqual(
        restoredDetailP2.json.manifest,
        manifest(21, SENTINEL_BASES.p2r21),
    );
    assert.equal(restoredManifestMatchesOriginal, true, 'restore must preserve the immutable manifest');
    const p2RecordAfterRestore = await app.service.records.findOne({ _id: new ObjectId(rid2) });
    const p2RecordAfterRestoreSnapshot = recordSnapshot(p2RecordAfterRestore);
    const p2RecordUnchangedByRestore = isDeepStrictEqual(p2RecordAfterRestoreSnapshot, p2RecordBeforeArchiveSnapshot);
    assert.equal(p2RecordUnchangedByRestore, true, 'restore must leave historical submissions untouched');
    const historyP2AfterRestore = await learner.req('GET', `${SUBMISSIONS_PATH}?problemId=${pid2}`);
    assert.equal(historyP2AfterRestore.status, 200);
    const historyEntryAfterRestore = historyP2AfterRestore.json.items.find((item) => item.recordId === rid2);
    assert.ok(historyEntryAfterRestore);
    assert.equal(historyEntryAfterRestore.revisionId, revImported);
    assert.equal(historyEntryAfterRestore.verdict, 'AC');
    const problemP2AfterRestore = await problemRow(app, pid2);
    const catalogP2AfterRestoreGuest = await guest.req('GET', `${CATALOG_PATH}/${pid2}`);
    assert.equal(problemP2AfterRestore?.hidden, true);
    assert.equal(catalogP2AfterRestoreGuest.status, 404);
    assert.equal(catalogP2AfterRestoreGuest.json?.error?.code, 'PROBLEM_NOT_FOUND');
    const restoreNonArchivedP2 = await admin.req('POST', `${revUrl2(revImported)}/restore`, {});
    assert.equal(restoreNonArchivedP2.status, 409);
    assert.equal(restoreNonArchivedP2.json?.error?.code, 'INVALID_REVISION_STATE');

    const recoveryCreate = await author102a.req('POST', `${AUTHORING_PATH}/${pid2}/revisions`, {
        manifest: manifest(21, SENTINEL_BASES.p2r21),
    });
    assert.equal(recoveryCreate.status, 201);
    const revRecovery = recoveryCreate.json.revisionId;
    const recoveryValidate = await author102a.req('POST', `${revUrl2(revRecovery)}/validate`, {});
    assert.equal(recoveryValidate.status, 200);
    const recoveryPublish = await author102a.req('POST', `${revUrl2(revRecovery)}/publish`, {});
    assert.equal(recoveryPublish.status, 200);
    const catalogP2Recovered = await guest.req('GET', `${CATALOG_PATH}/${pid2}`);
    const problemP2Recovered = await problemRow(app, pid2);

    // ---------------------------------------------------------------- P3 flow
    const p3Create = await author103a.req('POST', AUTHORING_PATH, {
        manifest: manifest(30, SENTINEL_BASES.p3r30),
    });
    assert.equal(p3Create.status, 201, `P3 create failed: ${p3Create.status} ${p3Create.text}`);
    const pid3 = p3Create.json.problemId;
    const revUrl3 = (rid) => `${AUTHORING_PATH}/${pid3}/revisions/${rid}`;
    const rev30 = p3Create.json.revisionId;
    const validateP3Rev30 = await author103a.req('POST', `${revUrl3(rev30)}/validate`, {});
    assert.equal(validateP3Rev30.status, 200);
    const conflictDraftManifest = manifest(31, SENTINEL_BASES.p3r31);
    const conflictDraftCreate = await author103b.req('POST', `${AUTHORING_PATH}/${pid3}/revisions`, {
        manifest: conflictDraftManifest,
    });
    assert.equal(conflictDraftCreate.status, 201);
    const revConflict = conflictDraftCreate.json.revisionId;

    const nonOwnerPublish = await author104.req('POST', `${revUrl3(rev30)}/publish`, {});
    const nonOwnerCreateDraft = await author104.req('POST', `${AUTHORING_PATH}/${pid3}/revisions`, {
        manifest: conflictDraftManifest,
    });

    const conflictDraftBeforeRes = await author103b.req('GET', `${revUrl3(revConflict)}`);
    assert.equal(conflictDraftBeforeRes.status, 200);
    const conflictDraftBefore = {
        revisionId: conflictDraftBeforeRes.json.revisionId,
        status: conflictDraftBeforeRes.json.status,
        digest: conflictDraftBeforeRes.json.digest,
        manifest: conflictDraftBeforeRes.json.manifest,
    };

    const concurrentP3AuthorResponses = await runConcurrentPublish(
        app,
        () => author103a.req('POST', `${revUrl3(rev30)}/publish`, {}),
        () => author103b.req('POST', `${revUrl3(rev30)}/publish`, {}),
    );
    const concurrentP3AuthorSessions = summarizeConcurrent(concurrentP3AuthorResponses);
    const publicationRowsP3First = await publicationRows(app, pid3);
    const revisionRowsP3First = await revisionRows(app, pid3);
    const catalogP3First = await guest.req('GET', `${CATALOG_PATH}/${pid3}`);
    const modelInvariantP3First = checkSingleCurrentPublished({
        revisions: revisionRowsP3First.map((row) => ({ id: row._id, status: row.status })),
        publicationPointers: publicationRowsP3First
            .map((row) => row.revisionId)
            .filter((value) => typeof value === 'string' && value.length > 0),
        publicRevisionId: catalogP3First.json.revisionId,
    });

    const conflictDraftAfterFirstB = await author103b.req('GET', `${revUrl3(revConflict)}`);
    const conflictDraftAfterFirstA = await author103a.req('GET', `${revUrl3(revConflict)}`);
    assert.equal(conflictDraftAfterFirstB.status, 200);
    assert.equal(conflictDraftAfterFirstA.status, 200);
    const conflictDraftAfterFirst = {
        revisionId: conflictDraftAfterFirstB.json.revisionId,
        status: conflictDraftAfterFirstB.json.status,
        digest: conflictDraftAfterFirstB.json.digest,
        manifest: conflictDraftAfterFirstB.json.manifest,
    };
    const conflictRetentionFirst = evaluateConflictDraftRetention({
        before: conflictDraftBefore,
        after: conflictDraftAfterFirst,
        currentRevisionId: rev30,
    });
    const conflictManifestMatchesOriginal = isDeepStrictEqual(conflictDraftAfterFirstB.json.manifest, conflictDraftManifest);
    const revisionsListP3First = await author103a.req('GET', `${AUTHORING_PATH}/${pid3}/revisions`);
    assert.equal(revisionsListP3First.status, 200);

    const rev32 = (
        await author103a.req('POST', `${AUTHORING_PATH}/${pid3}/revisions`, {
            manifest: manifest(32, SENTINEL_BASES.p3r32),
        })
    );
    assert.equal(rev32.status, 201);
    const rev32Id = rev32.json.revisionId;
    const validateP3Rev32 = await author103a.req('POST', `${revUrl3(rev32Id)}/validate`, {});
    assert.equal(validateP3Rev32.status, 200);
    const concurrentP3DistinctResponses = await runConcurrentPublish(
        app,
        () => author103a.req('POST', `${revUrl3(rev32Id)}/publish`, {}),
        () => admin.req('POST', `${revUrl3(rev32Id)}/publish`, {}),
    );
    const concurrentP3Distinct = summarizeConcurrent(concurrentP3DistinctResponses);
    const adminRepublishP3 = await admin.req('POST', `${revUrl3(rev32Id)}/publish`, {});
    assert.equal(adminRepublishP3.status, 200);
    const publicationRowsP3Second = await publicationRows(app, pid3);
    const revisionRowsP3Second = await revisionRows(app, pid3);
    const catalogP3Second = await guest.req('GET', `${CATALOG_PATH}/${pid3}`);
    const modelInvariantP3Second = checkSingleCurrentPublished({
        revisions: revisionRowsP3Second.map((row) => ({ id: row._id, status: row.status })),
        publicationPointers: publicationRowsP3Second
            .map((row) => row.revisionId)
            .filter((value) => typeof value === 'string' && value.length > 0),
        publicRevisionId: catalogP3Second.json.revisionId,
    });
    const conflictDraftAfterSecond = await author103a.req('GET', `${revUrl3(revConflict)}`);
    assert.equal(conflictDraftAfterSecond.status, 200);
    const conflictRetentionSecond = evaluateConflictDraftRetention({
        before: conflictDraftBefore,
        after: {
            revisionId: conflictDraftAfterSecond.json.revisionId,
            status: conflictDraftAfterSecond.json.status,
            digest: conflictDraftAfterSecond.json.digest,
            manifest: conflictDraftAfterSecond.json.manifest,
        },
        currentRevisionId: rev32Id,
    });
    const conflictManifestStillOriginal = isDeepStrictEqual(conflictDraftAfterSecond.json.manifest, conflictDraftManifest);

    // ---------------------------------------------------------------- P4 flow
    const adminCreateP4 = await admin.req('POST', AUTHORING_PATH, {
        manifest: manifest(40, SENTINEL_BASES.p4r40),
    });
    assert.equal(adminCreateP4.status, 201);

    const devOutbox = await admin.req('GET', DEV_OUTBOX_PATH);
    assert.equal(devOutbox.status, 200);
    const outboxKeys = keysOf(devOutbox.json);
    const outboxEntries =
        (Array.isArray(devOutbox.json.passwordResets) ? devOutbox.json.passwordResets.length : 0) +
        (Array.isArray(devOutbox.json.emailVerifications) ? devOutbox.json.emailVerifications.length : 0);

    // ---------------------------------------------------------------- final audit
    const finalAudit = await admin.req('GET', `${AUDIT_LOGS_PATH}?limit=100`);
    assert.equal(finalAudit.status, 200);
    const finalAuditItems = finalAudit.json.items;
    const finalAuditKeysSet = [...new Set(finalAuditItems.map((item) => JSON.stringify(keysOf(item))))].sort();
    const publishAuditItems = finalAuditItems.filter((item) => item.action === 'revision.publish');
    assert.ok(publishAuditItems.length > 0);
    const finalAuditVerification = verifyAuditEvent(publishAuditItems[0], { sentinels: ALL_SENTINELS });
    const storeAuditRowsFinal = await app.service.audit.find({ domainId: 'default' }).toArray();
    const auditHttpLeakCount = auditLeakCount(finalAudit.text, ALL_SENTINELS);
    const auditStoreLeakCount = auditLeakCount(JSON.stringify(storeAuditRowsFinal), ALL_SENTINELS);
    const auditEntriesWithReason = finalAuditItems.filter((item) => Object.hasOwn(item, 'reason')).length;
    const auditEntriesWithRequestId = finalAuditItems.filter(
        (item) => Object.hasOwn(item, 'requestId') || Object.hasOwn(item, 'request_id'),
    ).length;
    const auditAllHaveRequestId = finalAuditItems.every(
        (item) => typeof item.requestId === 'string' && item.requestId.length >= 8 && item.requestId.length <= 64,
    );
    assert.equal(auditAllHaveRequestId, true);
    assert.equal(auditEntriesWithReason, 2);
    assert.equal(auditEntriesWithRequestId, finalAuditItems.length);
    const auditAllHaveActorUid = finalAuditItems.every(
        (item) => typeof item.uid === 'number' && Number.isSafeInteger(item.uid) && item.uid >= 0,
    );
    assert.equal(auditAllHaveActorUid, true);
    const auditActionCount = (action) => finalAuditItems.filter((item) => item.action === action).length;

    const AUDIT_HTTP_ALLOWED_KEYS = ['action', 'createdAt', 'reason', 'requestId', 'subject', 'uid'];
    const AUDIT_HTTP_REQUIRED_KEYS = ['action', 'createdAt', 'subject', 'uid'];
    const auditHttpUnexpectedFieldCount = finalAuditItems.filter((item) =>
        Object.keys(item).some((key) => !AUDIT_HTTP_ALLOWED_KEYS.includes(key)),
    ).length;
    const auditHttpMissingRequiredFieldCount = finalAuditItems.filter((item) =>
        AUDIT_HTTP_REQUIRED_KEYS.some((key) => !Object.hasOwn(item, key)),
    ).length;
    assert.equal(auditHttpUnexpectedFieldCount, 0);
    assert.equal(auditHttpMissingRequiredFieldCount, 0);
    const storeAuditKeysSet = [...new Set(storeAuditRowsFinal.map((row) => JSON.stringify(keysOf(row))))].sort();
    const storeAuditEntriesWithReason = storeAuditRowsFinal.filter((row) => Object.hasOwn(row, 'reason')).length;
    const storeAuditEntriesWithRequestId = storeAuditRowsFinal.filter(
        (row) => typeof row.requestId === 'string',
    ).length;
    assert.equal(storeAuditRowsFinal.length, finalAuditItems.length);
    assert.equal(storeAuditEntriesWithReason, 2);
    assert.equal(storeAuditEntriesWithRequestId, finalAuditItems.length);
    const storePublishEntryRev1 = storeAuditRowsFinal.find(
        (row) =>
            row.action === 'revision.publish' &&
            row.subject === rev1 &&
            row.requestId === 'tc41-req-publish-p1',
    );
    assert.ok(storePublishEntryRev1, 'stored audit row for first publish must preserve requestId');
    const storePublishEntryReasonMatchesHttp = storePublishEntryRev1.reason === publishAuditEntryRev1.reason;
    const storePublishEntryRequestIdMatchesHttp = storePublishEntryRev1.requestId === publishAuditEntryRev1.requestId;
    const storePublishEntryUidMatchesHttp = storePublishEntryRev1.uid === publishAuditEntryRev1.uid;
    assert.equal(storePublishEntryReasonMatchesHttp, true);
    assert.equal(storePublishEntryRequestIdMatchesHttp, true);
    assert.equal(storePublishEntryUidMatchesHttp, true);
    const restoreAuditEntriesFinal = finalAuditItems.filter(
        (item) => item.action === 'revision.restore' && item.subject === revImported,
    );
    assert.equal(restoreAuditEntriesFinal.length, 1);
    const restoreAuditEntry = restoreAuditEntriesFinal[0];
    const restoreAuditEntryUidIsAdminUid = restoreAuditEntry.uid === 1;
    const restoreAuditEntryReason = restoreAuditEntry.reason ?? null;
    const restoreAuditEntryRequestIdPatternValid =
        typeof restoreAuditEntry.requestId === 'string' && /^[A-Za-z0-9._-]{8,64}$/.test(restoreAuditEntry.requestId);
    assert.equal(restoreAuditEntryUidIsAdminUid, true);
    assert.equal(restoreAuditEntryReason, 'restore archived revision');
    assert.equal(restoreAuditEntryRequestIdPatternValid, true);
    const restoreAuditEntryKeysSorted = keysOf(restoreAuditEntry);

    const publicLeakCounts = {
        authorPreview: auditLeakCount(preview.text, ALL_SENTINELS),
        authorExportPublic: auditLeakCount(exportPublic.text, ALL_SENTINELS),
        catalogGuest: auditLeakCount(guestPublicRes.text, ALL_SENTINELS),
        catalogLearner: auditLeakCount(learnerPublicRes.text, ALL_SENTINELS),
        revisionList: auditLeakCount(revisionListDraft.text, ALL_SENTINELS),
        p2Preview: auditLeakCount(p2Preview.text, ALL_SENTINELS),
        p2ExportPublic: auditLeakCount(p2ExportPublic.text, ALL_SENTINELS),
        reviewerDetailDraft: auditLeakCount(reviewerDetailDraft.text, ALL_SENTINELS),
        reviewerDetailPublished: auditLeakCount(reviewerDetailPublished.text, ALL_SENTINELS),
        reviewerList: auditLeakCount(reviewerListDraft.text, ALL_SENTINELS),
        reviewerPreview: auditLeakCount(reviewerPreviewDraft.text, ALL_SENTINELS),
        reviewerPublicExport: auditLeakCount(reviewerPublicExportDraft.text, ALL_SENTINELS),
        reviewerFullExportDenied: auditLeakCount(reviewerFullExportAttempt.text, ALL_SENTINELS),
    };
    const privatePresentInAuthorDetail = auditLeakCount(authorDetail.text, ALL_SENTINELS) > 0;
    const privatePresentInFullExport = auditLeakCount(exportFull.text, ALL_SENTINELS) > 0;
    const privatePresentInP2FullExport = auditLeakCount(p2ExportFull.text, ALL_SENTINELS) > 0;

    const modelRejectedExpectedVersion = evaluateExpectedVersion({ currentVersion: 0, expectedVersion: 999 });
    const evidence = {
        schemaVersion: 1,
        evidenceClass: 'clean-head-http-memory-store-authoring-phase41',
        scope: {
            evidenceScopeLabel: 'SCOPE_CLEAN_HEAD_HTTP_MEMORY_STORE_AUTHORING_PHASE41',
            store: 'in-memory MemoryStore (no external MongoDB)',
            serverBind: '127.0.0.1 ephemeral port 0 (never 8888)',
            judgeExecutor: 'trusted in-process fixture executor via app.service.capabilities (no sandboxed subprocess)',
            springLive: 'NOT_RUN_SPRING_LIVE',
            externalSandbox: 'NOT_RUN_EXTERNAL_SANDBOX',
            ci: 'NOT_RUN_CI',
            humanStudy: 'NOT_RUN_HUMAN_STUDY',
            ownerSignOff: 'PENDING_HUMAN',
        },
        rolesAndDtos: {
            reviewerRoleSwitch: responseEntry(reviewerRoleAttempt),
            staffRoleSwitch: responseEntry(staffRoleAttempt),
            reviewerRoleValue: reviewerRoleAttempt.json?.role ?? null,
            reviewerRoleDevLocal: reviewerRoleAttempt.json?.devLocal === true,
            reviewerPermissions: sortDeep(reviewerRoleAttempt.json?.permissions ?? null),
            distinctReviewerRoleExists:
                reviewerRoleAttempt.status === 200 || staffRoleAttempt.status === 200,
            distinctReviewerDtoExists:
                JSON.stringify(keysOf(reviewerDetailDraft.json)) !== JSON.stringify(authorDetailKeys) &&
                JSON.stringify(keysOf(reviewerDetailDraft.json)) !== JSON.stringify(guestPublicKeys),
            reviewerEquivalentRole: 'reviewer (least privilege: view, viewProblem, viewHidden only)',
            rolePermissionsFromDevRoleSwitch: {
                admin: sortDeep(adminRoleSwitch.json?.permissions ?? null),
                author: sortDeep(authorRoleSwitch.json?.permissions ?? null),
                learner: sortDeep(learnerRoleSwitch.json?.permissions ?? null),
                reviewer: sortDeep(reviewerRoleAttempt.json?.permissions ?? null),
            },
            createProblemAuthoringDto: {
                status: p1Create.status,
                keysSorted: keysOf(p1Create.json),
                statusValue: p1Create.json.status,
            },
            authorDetailDto: {
                status: authorDetail.status,
                keysSorted: authorDetailKeys,
                hasManifest: Object.hasOwn(authorDetail.json, 'manifest'),
                hasHiddenTestcase: Array.isArray(authorDetail.json.manifest?.testcases)
                    ? authorDetail.json.manifest.testcases.some((testcase) => testcase.hidden === true)
                    : false,
                publicationVersion: authorDetail.json.publicationVersion,
                privateSentinelCountPositive: privatePresentInAuthorDetail,
            },
            adminDetailDto: {
                status: adminDetail.status,
                keysSorted: adminDetailKeys,
                keysEqualAuthorDetailKeys: JSON.stringify(adminDetailKeys) === JSON.stringify(authorDetailKeys),
                publicationVersion: adminDetail.json.publicationVersion,
                privateSentinelCountPositive: auditLeakCount(adminDetail.text, ALL_SENTINELS) > 0,
            },
            reviewerDetailDto: {
                status: reviewerDetailDraft.status,
                keysSorted: keysOf(reviewerDetailDraft.json),
                keysEqualAuthorDetailKeys:
                    JSON.stringify(keysOf(reviewerDetailDraft.json)) === JSON.stringify(authorDetailKeys),
                keysEqualPublicCatalogKeys:
                    JSON.stringify(keysOf(reviewerDetailDraft.json)) === JSON.stringify(guestPublicKeys),
                keysEqualPreviewKeys:
                    JSON.stringify(keysOf(reviewerDetailDraft.json)) === JSON.stringify(previewKeys),
                publicationVersion: reviewerDetailDraft.json.publicationVersion,
                statusValue: reviewerDetailDraft.json.status,
                hasManifest: Object.hasOwn(reviewerDetailDraft.json, 'manifest'),
                hasPreviewProjection: Object.hasOwn(reviewerDetailDraft.json, 'preview'),
                previewKeysSorted: keysOf(reviewerDetailDraft.json.preview),
                privateSentinelCount: publicLeakCounts.reviewerDetailDraft,
                publishedStatus: reviewerDetailPublished.status,
                publishedPublicationVersion: reviewerDetailPublished.json.publicationVersion,
                publishedStatusValue: reviewerDetailPublished.json.status,
                publishedPrivateSentinelCount: publicLeakCounts.reviewerDetailPublished,
            },
            reviewerListDto: {
                status: reviewerListDraft.status,
                responseKeysSorted: keysOf(reviewerListDraft.json),
                publicationVersion: reviewerListDraft.json.publicationVersion,
                itemKeysSorted: keysOf(reviewerListDraft.json.items[0]),
                privateSentinelCount: publicLeakCounts.reviewerList,
                itemHasManifest: Object.hasOwn(reviewerListDraft.json.items[0] || {}, 'manifest'),
            },
            reviewerPreviewDto: {
                status: reviewerPreviewDraft.status,
                keysSorted: keysOf(reviewerPreviewDraft.json),
                keysEqualAuthorPreviewKeys:
                    JSON.stringify(keysOf(reviewerPreviewDraft.json)) === JSON.stringify(previewKeys),
                keysEqualReviewerDetailKeys:
                    JSON.stringify(keysOf(reviewerPreviewDraft.json)) === JSON.stringify(keysOf(reviewerDetailDraft.json)),
                privateSentinelCount: publicLeakCounts.reviewerPreview,
            },
            reviewerPublicExportDto: {
                status: reviewerPublicExportDraft.status,
                keysSorted: keysOf(reviewerPublicExportDraft.json),
                privateSentinelCount: publicLeakCounts.reviewerPublicExport,
                contentDispositionContainsPublicFilename: /^attachment; filename="codenavi-\d+-public\.json"$/.test(
                    reviewerPublicExportDraft.headers.get('content-disposition') || '',
                ),
            },
            reviewerDeniedActions: {
                publish: responseEntry(reviewerPublishAttempt),
                archive: responseEntry(reviewerArchiveAttempt),
                restore: responseEntry(reviewerRestoreAttempt),
                createDraft: responseEntry(reviewerCreateDraftAttempt),
                createProblem: responseEntry(reviewerCreateProblemAttempt),
                validate: responseEntry(reviewerValidateAttempt),
                fullExport: responseEntry(reviewerFullExportAttempt),
                fullExportPrivateSentinelCount: publicLeakCounts.reviewerFullExportDenied,
                adminUsersList: responseEntry(reviewerAdminUsersAttempt),
                adminUserStatus: responseEntry(reviewerAdminStatusAttempt),
            },
            authorPreviewDto: {
                status: preview.status,
                keysSorted: previewKeys,
                privateSentinelCount: publicLeakCounts.authorPreview,
            },
            authorExportPublicDto: {
                status: exportPublic.status,
                keysSorted: exportPublicKeys,
                privateSentinelCount: publicLeakCounts.authorExportPublic,
                contentDispositionContainsPublicFilename: /^attachment; filename="codenavi-\d+-public\.json"$/.test(
                    exportPublic.headers.get('content-disposition') || '',
                ),
            },
            authorExportFullDto: {
                status: exportFull.status,
                keysSorted: exportFullKeys,
                privateSentinelCountPositive: privatePresentInFullExport,
                contentDispositionContainsJudgeFilename: /^attachment; filename="codenavi-\d+-judge\.json"$/.test(
                    exportFull.headers.get('content-disposition') || '',
                ),
            },
            revisionListDto: {
                status: revisionListDraft.status,
                responseKeysSorted: keysOf(revisionListDraft.json),
                publicationVersion: revisionListDraft.json.publicationVersion,
                itemKeysSorted: revisionListItemKeys,
                privateSentinelCount: publicLeakCounts.revisionList,
                itemHasManifest: Object.hasOwn(revisionListDraft.json.items[0] || {}, 'manifest'),
            },
            publicCatalogGuestDto: {
                status: guestPublicRes.status,
                keysSorted: guestPublicKeys,
                privateSentinelCount: publicLeakCounts.catalogGuest,
                keysEqualPreviewKeys: JSON.stringify(guestPublicKeys) === JSON.stringify(previewKeys),
                keysEqualAuthorDetailKeys: JSON.stringify(guestPublicKeys) === JSON.stringify(authorDetailKeys),
                containsTestcasesKey: guestPublicKeys.includes('testcases'),
                containsManifestKey: guestPublicKeys.includes('manifest'),
                containsReferenceSolutionsKey: guestPublicKeys.includes('referenceSolutions'),
                revisionIdIsActivePublishedRevision: guestPublicRes.json.revisionId === rev1,
            },
            publicCatalogLearnerDto: {
                status: learnerPublicRes.status,
                keysSorted: learnerPublicKeys,
                privateSentinelCount: publicLeakCounts.catalogLearner,
                keysEqualGuestKeys: JSON.stringify(learnerPublicKeys) === JSON.stringify(guestPublicKeys),
                keysEqualAuthorDetailKeys: JSON.stringify(learnerPublicKeys) === JSON.stringify(authorDetailKeys),
            },
            publicCatalogP2PreviewComparison: {
                previewKeysEqualGuestPublicKeys: JSON.stringify(keysOf(p2Preview.json)) === JSON.stringify(guestPublicKeys),
                previewPrivateSentinelCount: publicLeakCounts.p2Preview,
                exportPublicPrivateSentinelCount: publicLeakCounts.p2ExportPublic,
                exportFullPrivateSentinelCountPositive: privatePresentInP2FullExport,
            },
            roleStatusMatrix: {
                createProblemPost: {
                    guest: responseEntry(guestCreateAttempt),
                    learner: responseEntry(learnerCreateAttempt),
                    authorOwner: responseEntry(p1Create),
                    admin: responseEntry(adminCreateP4),
                },
                privateRevisionReadHiddenDraft: entryMap(hiddenDetailResponses),
                publicProblemReadHiddenDraft: entryMap(hiddenPublicResponses),
                privateRevisionReadPublished: entryMap(publishedDetailResponses),
                publicProblemReadPublished: entryMap(publishedPublicResponses),
                adminAuditList: entryMap(auditRoleResponses),
                nonOwnerAuthorPublish: responseEntry(nonOwnerPublish),
                nonOwnerAuthorCreateDraft: responseEntry(nonOwnerCreateDraft),
                adminStaffPublishOtherAuthorProblem: responseEntry(adminRepublishP3),
                reviewerPublish: responseEntry(reviewerPublishAttempt),
                reviewerArchive: responseEntry(reviewerArchiveAttempt),
                reviewerRestore: responseEntry(reviewerRestoreAttempt),
                reviewerCreateDraft: responseEntry(reviewerCreateDraftAttempt),
                reviewerCreateProblem: responseEntry(reviewerCreateProblemAttempt),
                reviewerValidate: responseEntry(reviewerValidateAttempt),
                reviewerFullExport: responseEntry(reviewerFullExportAttempt),
                reviewerAdminUsersList: responseEntry(reviewerAdminUsersAttempt),
                reviewerAdminUserStatus: responseEntry(reviewerAdminStatusAttempt),
            },
        },
        expectedVersionBoundary: {
            createDraftWithExpectedVersionStatus: unexpectedDraftField.status,
            createDraftWithExpectedVersionErrorCode: unexpectedDraftField.json?.error?.code ?? null,
            createDraftWithExpectedVersionResponseKeysSorted: keysOf(unexpectedDraftField.json),
            publishRouteHonorsExpectedVersionBody: publishWrongExpectedVersion.status === 409
                && publishRev1.status === 200,
            publishWithInvalidExpectedVersionStatus: publishInvalidExpectedVersion.status,
            publishWithInvalidExpectedVersionErrorCode: publishInvalidExpectedVersion.json?.error?.code ?? null,
            publishWithInvalidExpectedVersionResponseKeysSorted: keysOf(publishInvalidExpectedVersion.json),
            publishWithInvalidExpectedVersionErrorObjectKeysSorted: keysOf(publishInvalidExpectedVersion.json?.error),
            publishWithInvalidExpectedVersionPointerUnchanged:
                pointerAfterInvalidExpectedVersion.every(
                    (row) => typeof row.revisionId !== 'string' || row.revisionId.length === 0,
                ),
            publishWithInvalidExpectedVersionRevisionStillValidated:
                revisionRowsAfterInvalidExpectedVersion.find((row) => row._id === rev1)?.status === 'validated',
            publishWithWrongExpectedVersionStatus: publishWrongExpectedVersion.status,
            publishWithWrongExpectedVersionErrorCode: publishWrongExpectedVersion.json?.error?.code ?? null,
            publishWithWrongExpectedVersionResponseKeysSorted: keysOf(publishWrongExpectedVersion.json),
            publishWithWrongExpectedVersionErrorObjectKeysSorted: keysOf(publishWrongExpectedVersion.json?.error),
            publishWithWrongExpectedVersionResponseStatus: publishWrongExpectedVersion.json?.status ?? null,
            publishWithWrongExpectedVersionPointerUnchanged: pointerAfterWrongExpectedVersion.every(
                (row) => typeof row.revisionId !== 'string' || row.revisionId.length === 0,
            ),
            publishWithWrongExpectedVersionRevisionStillValidated:
                revisionRowsAfterWrongExpectedVersion.find((row) => row._id === rev1)?.status === 'validated',
            publishWithMatchingExpectedVersionStatus: publishRev1.status,
            publishWithMatchingExpectedVersionResponseKeysSorted: keysOf(publishRev1.json),
            publishWithMatchingExpectedVersionResponseStatus: publishRev1.json?.status ?? null,
            publishWithMatchingExpectedVersionPublicationVersion: publishRev1.json?.publicationVersion ?? null,
            publicationVersionOnPointerAfterRev1Publish: pointerAfterPublish1[0]?.publicationVersion ?? null,
            publishWithStaleExpectedVersionAfterFirstPublishStatus: publishRev2StaleExpectedVersion.status,
            publishWithStaleExpectedVersionAfterFirstPublishErrorCode:
                publishRev2StaleExpectedVersion.json?.error?.code ?? null,
            publishWithStaleExpectedVersionAfterFirstPublishResponseKeysSorted:
                keysOf(publishRev2StaleExpectedVersion.json),
            publishWithStaleExpectedVersionAfterFirstPublishPointerUnchanged:
                pointerAfterStaleRev2[0]?.revisionId === rev1 && pointerAfterStaleRev2[0]?.publicationVersion === 1,
            publishWithStaleExpectedVersionAfterFirstPublishRevisionStillValidated:
                revisionRowsAfterStaleRev2.find((row) => row._id === rev2)?.status === 'validated',
            publishWithStaleExpectedVersionAfterFirstPublishCatalogStillRev1:
                catalogGuestAfterStaleRev2.json?.revisionId === rev1,
            publishWithMatchingExpectedVersionAfterFirstPublishStatus: publishRev2.status,
            publishWithMatchingExpectedVersionAfterFirstPublishResponseKeysSorted: keysOf(publishRev2.json),
            publishWithMatchingExpectedVersionAfterFirstPublishPublicationVersion:
                publishRev2.json?.publicationVersion ?? null,
            publicationVersionOnPointerAfterRev2Publish: publicationRowsAfterRev2[0]?.publicationVersion ?? null,
            publishIgnoredExpectedVersionBecauseStatusWas200: publishWrongExpectedVersion.status === 200,
            modelDecisionForWrongExpectedVersion: modelRejectedExpectedVersion.decision,
            staleDraftPublishStatus: publishDraftRev2.status,
            staleDraftPublishErrorCode: publishDraftRev2.json?.error?.code ?? null,
            pointerUnchangedAfterRejectedStaleDraftPublish:
                pointerAfterRejectedDraftPublish[0]?.revisionId === rev1,
            serverEnforcedExpectedVersionOptimisticLock: publishWrongExpectedVersion.status === 409
                && publishWrongExpectedVersion.json?.error?.code === 'VERSION_CONFLICT'
                && publishRev1.status === 200
                && publishRev1.json?.publicationVersion === 1,
            serverEnforcedExpectedVersionOnSubsequentPublish: publishRev2StaleExpectedVersion.status === 409
                && publishRev2StaleExpectedVersion.json?.error?.code === 'VERSION_CONFLICT'
                && publishRev2.status === 200
                && publishRev2.json?.publicationVersion === 2,
        },
        lifecycle: {
            createStatus: p1Create.status,
            createResponseKeysSorted: keysOf(p1Create.json),
            validateStatus: validateRev1.status,
            validateResponseKeysSorted: keysOf(validateRev1.json),
            validateRuntimes: validateRev1.json?.runtimes ?? [],
            validateStatusValue: validateRev1.json?.status ?? null,
            previewStatus: preview.status,
            publishStatus: publishRev1.status,
            publishResponseKeysSorted: keysOf(publishRev1.json),
            publishStatusValue: publishRev1.json?.status ?? null,
            updateByNewImmutableDraftStatus: createRev2.status,
            updateByNewImmutableDraftResponseKeysSorted: keysOf(createRev2.json),
            importStatus: importP2.status,
            importResponseKeysSorted: keysOf(importP2.json),
            importStatusValue: importP2.json?.status ?? null,
            exportPublicStatus: exportPublic.status,
            exportFullStatus: exportFull.status,
            archiveStatus: archiveP2.status,
            archiveResponseKeysSorted: keysOf(archiveP2.json),
            archiveStatusValue: archiveP2.json?.status ?? null,
            archivePublicationVersion: archiveP2.json?.publicationVersion ?? null,
            archivedProblemHidden: problemP2Archived?.hidden === true,
            archivedPublicationPointerCleared: publicationRowsP2Archived[0]?.revisionId === undefined,
            archivedPublicationVersionOnPointer: publicationRowsP2Archived[0]?.publicationVersion ?? null,
            archivedPublicGuestReadStatus: catalogP2ArchivedGuest.status,
            archivedPublicGuestReadErrorCode: catalogP2ArchivedGuest.json?.error?.code ?? null,
            archivedPublicOwnerReadStatus: catalogP2ArchivedOwner.status,
            archivedPublicOwnerReadErrorCode: catalogP2ArchivedOwner.json?.error?.code ?? null,
            archivedSubmissionAttemptStatus: submitP2Archived.status,
            archivedSubmissionAttemptErrorCode: submitP2Archived.json?.error?.code ?? null,
            archivedSubmissionStillInLearnerHistory:
                Array.isArray(historyP2Archived.json?.items) &&
                historyP2Archived.json.items.some((item) => item.recordId === rid2),
            archivedRepublishStatus: archivedRepublishP2.status,
            archivedRepublishErrorCode: archivedRepublishP2.json?.error?.code ?? null,
            restoreStaleExpectedVersionStatus: restoreStaleExpectedVersionP2.status,
            restoreStaleExpectedVersionErrorCode: restoreStaleExpectedVersionP2.json?.error?.code ?? null,
            restoreStaleExpectedVersionPointerUnchanged:
                publicationRowsAfterStaleRestoreP2[0]?.publicationVersion === 2
                && publicationRowsAfterStaleRestoreP2[0]?.revisionId === undefined,
            restoreStaleExpectedVersionRevisionStillArchived:
                revisionRowsAfterStaleRestoreP2.find((row) => row._id === revImported)?.status === 'archived',
            restoreStaleExpectedVersionCatalogGuestStillHiddenStatus: catalogP2AfterStaleRestoreGuest.status,
            restoreEndpointStatus: restoreEndpointP2.status,
            restoreEndpointErrorCode: restoreEndpointP2.json?.error?.code ?? null,
            restoreEndpointResponseKeysSorted: keysOf(restoreEndpointP2.json),
            restoreEndpointStatusValue: restoreEndpointP2.json?.status ?? null,
            restoreEndpointRevisionIdEqualsArchived: restoreEndpointP2.json?.revisionId === revImported,
            restoreEndpointPublicationVersion: restoreEndpointP2.json?.publicationVersion ?? null,
            restoreEndpointPublicationVersionOnPointer: publicationRowsP2AfterRestore[0]?.publicationVersion ?? null,
            restoreEndpointPointerStillCleared: publicationRowsP2AfterRestore[0]?.revisionId === undefined,
            restoreEndpointPreservesDigest: restoredDetailP2.json?.digest === importP2.json?.digest,
            restoreEndpointPreservesManifest: restoredManifestMatchesOriginal,
            restoreEndpointPreservesHistoricalRecord: p2RecordUnchangedByRestore,
            restoreEndpointDetailStatus: restoredDetailP2.json?.status ?? null,
            restoreEndpointListStatus: restoredListP2.status,
            restoreEndpointListedStatus: restoredListItemP2?.status ?? null,
            restoreEndpointListedDigestPreserved: restoredListItemP2?.digest === importP2.json?.digest,
            restoreEndpointListedCreatedByPreserved:
                restoredListItemP2?.createdBy === revImportedBeforeArchive?.createdBy,
            restoreEndpointHistoricalSubmissionHistoryStatus: historyP2AfterRestore.status,
            restoreEndpointHistoricalSubmissionInHistory: historyEntryAfterRestore?.recordId === rid2,
            restoreEndpointHistoricalSubmissionRevisionIdEqualsImported:
                historyEntryAfterRestore?.revisionId === revImported,
            restoreEndpointHistoricalSubmissionVerdict: historyEntryAfterRestore?.verdict ?? null,
            restoreEndpointProblemRemainsHidden: problemP2AfterRestore?.hidden === true,
            restoreEndpointCatalogGuestStillHiddenStatus: catalogP2AfterRestoreGuest.status,
            restoreEndpointCatalogGuestStillHiddenCode: catalogP2AfterRestoreGuest.json?.error?.code ?? null,
            restoreEndpointNonArchivedRetryStatus: restoreNonArchivedP2.status,
            restoreEndpointNonArchivedRetryErrorCode: restoreNonArchivedP2.json?.error?.code ?? null,
            recoveryNewDraftStatus: recoveryCreate.status,
            recoveryNewDraftDigestEqualsArchivedDigest:
                recoveryCreate.json?.digest === importP2.json?.digest,
            recoveryNewDraftRevisionIdDiffersFromArchived: revRecovery !== revImported,
            recoveryValidateStatus: recoveryValidate.status,
            recoveryPublishStatus: recoveryPublish.status,
            recoveryPublishStatusValue: recoveryPublish.json?.status ?? null,
            recoveredProblemHidden: problemP2Recovered?.hidden === true,
            recoveredPublicRevisionIdIsRecovery: catalogP2Recovered.json?.revisionId === revRecovery,
        },
        audit: {
            httpItemKeysSorted: auditHttpItemKeys,
            storeItemKeysSorted: auditStoreItemKeys,
            finalHttpItemKeyPatterns: finalAuditKeysSet,
            storeFinalItemKeyPatterns: storeAuditKeysSet,
            httpAuditEntriesUnexpectedFieldCount: auditHttpUnexpectedFieldCount,
            httpAuditEntriesMissingRequiredFieldCount: auditHttpMissingRequiredFieldCount,
            publishEntryCountAfterFirstPublish: publishEntriesRev1.length,
            publishEntryUidIsOwnerUid: publishEntriesRev1[0]?.uid === 101,
            publishEntrySubjectEqualsRevisionId: publishEntriesRev1[0]?.subject === rev1,
            publishEntryReasonSanitized: publishEntriesRev1[0]?.reason === 'phase41 release candidate',
            publishEntryReason: publishEntriesRev1[0]?.reason ?? null,
            publishEntryRequestIdMatchesHeader: publishEntriesRev1[0]?.requestId === 'tc41-req-publish-p1',
            publishEntryVerification: publishAuditVerification,
            finalPublishEntryVerification: finalAuditVerification,
            rev2PublishEntryUidIsOwnerUid,
            rev2PublishEntryHasReason,
            rev2PublishEntryRequestIdPatternValid,
            httpAuditEntriesWithReasonCount: auditEntriesWithReason,
            httpAuditEntriesWithRequestIdCount: auditEntriesWithRequestId,
            httpAuditEntriesTotalCount: finalAuditItems.length,
            httpAuditEntriesAllHaveRequestId: auditAllHaveRequestId,
            httpAuditEntriesAllHaveActorUid: auditAllHaveActorUid,
            httpAuditEntriesContainDomainId: finalAuditKeysSet.some((pattern) => pattern.includes('domainId')),
            storeAuditEntriesContainDomainId: auditStoreItemKeys.includes('domainId'),
            storeAuditEntriesTotalCount: storeAuditRowsFinal.length,
            storeAuditEntriesCountEqualsHttpCount: storeAuditRowsFinal.length === finalAuditItems.length,
            storeAuditEntriesWithReasonCount: storeAuditEntriesWithReason,
            storeAuditEntriesWithRequestIdCount: storeAuditEntriesWithRequestId,
            storePublishEntryReasonMatchesHttp,
            storePublishEntryRequestIdMatchesHttp,
            storePublishEntryUidMatchesHttp,
            publishDecisionEventCount: auditActionCount('revision.publish'),
            validateDecisionEventCount: auditActionCount('revision.validate'),
            archiveDecisionEventCount: auditActionCount('revision.archive'),
            restoreDecisionEventCount: auditActionCount('revision.restore'),
            restoreAuditLogged: finalAuditItems.some((item) => item.action === 'revision.restore'),
            restoreAuditEntryCount: restoreAuditEntriesFinal.length,
            restoreAuditEntryKeysSorted,
            restoreAuditEntryUidIsAdminUid,
            restoreAuditEntryReason,
            restoreAuditEntryRequestIdPatternValid,
            fullExportAuditEventCount: auditActionCount('revision.full-export'),
            privateReadAuditEventCount: auditActionCount('revision.private-read'),
            fullExportAuditLogged: auditItemsAfterRev1.some((item) => item.action === 'revision.full-export'),
            privateReadAuditLogged: auditItemsAfterRev1.some((item) => item.action === 'revision.private-read'),
            auditPublishEntriesForRev1AfterTwoRevisions: auditRev1CountAfterRev2,
            auditPublishEntriesForRev2AfterTwoRevisions: auditRev2CountAfterRev2,
            publishResponseRequestIdHeaderEchoed:
                publishRev1.headers.get('x-request-id') === 'tc41-req-publish-p1',
            errorEnvelopeRequestIdMatchesHeader:
                guestCreateAttempt.headers.get('x-request-id') === guestCreateAttempt.json?.error?.requestId &&
                typeof guestCreateAttempt.json?.error?.requestId === 'string' &&
                guestCreateAttempt.json.error.requestId.length > 0,
            auditSerializedContainsPublishRequestIdHeaderValue: auditAfterRev1.text.includes('tc41-req-publish-p1'),
            auditPublishEntryRequestIdEqualsHeaderValue:
                publishEntriesRev1[0]?.requestId === 'tc41-req-publish-p1',
            auditHttpPrivateSentinelOccurrences: auditHttpLeakCount,
            auditStorePrivateSentinelOccurrences: auditStoreLeakCount,
            auditSentinelsCheckedCount: ALL_SENTINELS.length,
        },
        revisionSwitchAndOldRecord: {
            singlePublicationPointerCountAfterRev2: publicationRowsAfterRev2.length,
            activePointerEqualsRev2: publicationRowsAfterRev2[0]?.revisionId === rev2,
            catalogPublicRevisionEqualsRev2: catalogGuestAfterRev2.json?.revisionId === rev2,
            catalogProblemItemCountForProblem: catalogItemsForPid1.length,
            catalogProblemItemRevisionIdEqualsRev2: catalogItemsForPid1[0]?.revisionId === rev2,
            modelSingleCurrentInvariant: summarizeInvariant(modelInvariantAfterRev2),
            publishedStatusRowsForProblem: revisionRowsAfterRev2.filter((row) => row.status === 'published').length,
            draftStatusRowsForProblem: revisionRowsAfterRev2.filter((row) => row.status === 'draft').length,
            oldSubmissionReadStatus: readOldSubmissionAfterRev2.status,
            oldSubmissionRevisionIdEqualsRev1: readOldSubmissionAfterRev2.json?.revisionId === rev1,
            oldSubmissionRevisionIdEqualsRev2: readOldSubmissionAfterRev2.json?.revisionId === rev2,
            oldSubmissionVerdict: readOldSubmissionAfterRev2.json?.verdict ?? null,
            oldSubmissionLifecycle: readOldSubmissionAfterRev2.json?.lifecycle ?? null,
            oldRecordRevisionIdUnchanged: recordAfterSnapshot.revisionId === recordBeforeSnapshot.revisionId,
            oldRecordRevisionDigestUnchanged: recordAfterSnapshot.revisionDigest === recordBeforeSnapshot.revisionDigest,
            oldRecordCodeUnchanged: recordAfterSnapshot.code === recordBeforeSnapshot.code,
            oldRecordVerdictUnchanged: recordAfterSnapshot.verdict === recordBeforeSnapshot.verdict,
            oldRecordLifecycleUnchanged: recordAfterSnapshot.lifecycle === recordBeforeSnapshot.lifecycle,
            oldRecordGenerationUnchanged: recordAfterSnapshot.generation === recordBeforeSnapshot.generation,
            oldRecordRevisionIdStillRev1: recordAfterSnapshot.revisionId === rev1,
            oldSubmissionInLearnerHistory: historyEntryForRid1?.revisionId === rev1,
            rejectedDraftSubmissionCreatedNoRecord:
                recordCountAfterRejectedDraftSubmit === recordCountBeforeRejectedDraftSubmit,
            rejectedDraftSubmissionStatus: submitRev2Draft.status,
            rejectedDraftSubmissionErrorCode: submitRev2Draft.json?.error?.code ?? null,
            rejectedValidatedNotActiveSubmissionStatus: submitRev2Validated.status,
            rejectedValidatedNotActiveSubmissionErrorCode: submitRev2Validated.json?.error?.code ?? null,
        },
        concurrentPublish: {
            twoAuthorSessionsP2: {
                ...concurrentP2,
                publicationPointerCount: publicationRowsP2.length,
                activePointerEqualsImportedRevision: publicationRowsP2[0]?.revisionId === revImported,
                catalogPublicRevisionEqualsImported: catalogP2AfterPublish.json?.revisionId === revImported,
                modelSingleCurrentInvariant: summarizeInvariant(modelInvariantP2),
                publishedStatusRowsForProblem: revisionRowsP2.filter((row) => row.status === 'published').length,
                draftStatusRowsForProblem: revisionRowsP2.filter((row) => row.status === 'draft').length,
            },
            interleavedLearnerSubmission: {
                beforeValidateStatus: submitP2BeforeValidate.status,
                beforeValidateErrorCode: submitP2BeforeValidate.json?.error?.code ?? null,
                validatedNotPublishedStatus: submitP2Validated.status,
                validatedNotPublishedErrorCode: submitP2Validated.json?.error?.code ?? null,
                afterPublishAdmissionStatus: submitP2Published.status,
                afterPublishResponseRevisionIdEqualsImported:
                    submitP2Published.json?.revisionId === revImported,
                afterPublishExecuteVerdict: readP2Submission.json?.verdict ?? null,
                afterPublishExecuteLifecycle: readP2Submission.json?.lifecycle ?? null,
                afterPublishExecuteRevisionIdEqualsImported:
                    readP2Submission.json?.revisionId === revImported,
            },
            importPreviewExportExercised: {
                importStatus: importP2.status,
                previewStatus: p2Preview.status,
                exportPublicStatus: p2ExportPublic.status,
                exportFullStatus: p2ExportFull.status,
                previewPrivateSentinelCount: publicLeakCounts.p2Preview,
                exportPublicPrivateSentinelCount: publicLeakCounts.p2ExportPublic,
                exportFullPrivateSentinelCountPositive: privatePresentInP2FullExport,
            },
        },
        tc41: {
            twoAuthorSessionsSameOwner: {
                ...concurrentP3AuthorSessions,
                publicationPointerCount: publicationRowsP3First.length,
                activePointerEqualsRev30: publicationRowsP3First[0]?.revisionId === rev30,
                catalogPublicRevisionEqualsRev30: catalogP3First.json?.revisionId === rev30,
                modelSingleCurrentInvariant: summarizeInvariant(modelInvariantP3First),
                publishedStatusRowsForProblem: revisionRowsP3First.filter((row) => row.status === 'published').length,
                draftStatusRowsForProblem: revisionRowsP3First.filter((row) => row.status === 'draft').length,
            },
            distinctUidAuthorAdminConcurrent: {
                ...concurrentP3Distinct,
                distinctUidCount: 2,
                principalRolesSorted: ['admin', 'author'],
                publicationPointerCount: publicationRowsP3Second.length,
                activePointerEqualsRev32: publicationRowsP3Second[0]?.revisionId === rev32Id,
                catalogPublicRevisionEqualsRev32: catalogP3Second.json?.revisionId === rev32Id,
                modelSingleCurrentInvariant: summarizeInvariant(modelInvariantP3Second),
                publishedStatusRowsForProblem: revisionRowsP3Second.filter((row) => row.status === 'published').length,
                draftStatusRowsForProblem: revisionRowsP3Second.filter((row) => row.status === 'draft').length,
            },
            conflictDraftRetention: {
                draftRetrievedBySessionAStatus: conflictDraftAfterFirstA.status,
                draftRetrievedBySessionBStatus: conflictDraftAfterFirstB.status,
                draftStatus: conflictDraftAfterFirst.status,
                draftManifestMatchesOriginal: conflictManifestMatchesOriginal,
                modelRetentionFirst: conflictRetentionFirst,
                draftManifestStillOriginalAfterSecondPublish: conflictManifestStillOriginal,
                modelRetentionSecond: conflictRetentionSecond,
                revisionStatusesInListSorted: [
                    ...new Set(revisionsListP3First.json.items.map((item) => item.status)),
                ].sort(),
                listItemCount: revisionsListP3First.json.items.length,
            },
            objectScope: {
                nonOwnerAuthorPublish: responseEntry(nonOwnerPublish),
                nonOwnerAuthorCreateDraft: responseEntry(nonOwnerCreateDraft),
                ownerScopeNote:
                    'author role requires problem.owner === uid; admin staff (rejudge) is the cross-owner grant at clean HEAD',
            },
        },
        restoreByPointer: {
            priorPublishedRevisionIdRepublishedStatus: restorePointerRev1.status,
            activePointerSwitchedToRev1: pointerAfterRestoreRev1[0]?.revisionId === rev1,
            catalogPublicRevisionIsRev1: catalogAfterRestoreRev1.json?.revisionId === rev1,
            modelSingleCurrentInvariantRev1: summarizeInvariant(modelInvariantRestoreRev1),
            secondRevisionRepublishedStatus: restorePointerRev2.status,
            activePointerRestoredToRev2: pointerAfterRestoreRev2[0]?.revisionId === rev2,
            catalogPublicRevisionIsRev2: catalogAfterRestoreRev2.json?.revisionId === rev2,
            archivedRepublishBeforeRestoreStatus: archivedRepublishP2.status,
            archivedRepublishBeforeRestoreErrorCode: archivedRepublishP2.json?.error?.code ?? null,
            archiveThenRestoreArchivedRevisionSameIdSupported:
                restoreEndpointP2.status === 200 && restoreEndpointP2.json?.status === 'validated',
            archiveThenRestoreArchivedRevisionSameIdStatus: restoreEndpointP2.status,
            archiveThenRestoreArchivedRevisionSameIdErrorCode: restoreEndpointP2.json?.error?.code ?? null,
            archiveThenRestoreResponseStatusValue: restoreEndpointP2.json?.status ?? null,
            archiveThenRestorePreservesRevisionId: restoreEndpointP2.json?.revisionId === revImported,
            archiveThenRestorePreservesDigest: restoredDetailP2.json?.digest === importP2.json?.digest,
            archiveThenRestorePreservesManifest: restoredManifestMatchesOriginal,
            archiveThenRestorePreservesHistoricalRecord: p2RecordUnchangedByRestore,
        },
        searchIndexDecoupling: {
            publishResponseKeysSorted: keysOf(publishRev1.json),
            publishReturnsSearchIndexJobId:
                Object.hasOwn(publishRev1.json || {}, 'indexJobId') ||
                Object.hasOwn(publishRev1.json || {}, 'searchIndexJobId'),
            devOutboxStatus: devOutbox.status,
            devOutboxKeysSorted: outboxKeys,
            devOutboxEntryCount: outboxEntries,
            devOutboxContainsPublishOrSearchEvent:
                outboxKeys?.join(',') !== 'emailVerifications,passwordResets' || outboxEntries !== 0,
            publishDecoupledFromSearchIndexObservable: false,
        },
        publicProjectionLeaks: {
            ...publicLeakCounts,
            totalPublicPrivateSentinelOccurrences: Object.values(publicLeakCounts).reduce((sum, count) => sum + count, 0),
            privatePresentInAuthorDetail,
            privatePresentInFullExport,
            privatePresentInP2FullExport,
        },
    };
    return sortDeep(evidence);
}

export async function runAudit(options = {}) {
    const rootDir = options.rootDir || ROOT;
    const { createApp } = await import('../../apps/api/src/app.ts');
    const { ObjectId } = await import('../../apps/api/src/platform/store.ts');
    const app = createApp({
        devLocal: true,
        host: '127.0.0.1',
        port: 0,
        worker: false,
        seedProblems: false,
        judgeRoster: false,
        rootDir,
        frontendDir: join(rootDir, 'apps/web'),
        sessionSecret: 'tc41-authoring-audit-session-secret-32chars',
    });
    try {
        installFixtureExecutor(app);
        const info = await app.start();
        assert.ok(info.port > 0 && info.port !== 8888, `ephemeral port must not be 8888: ${info.port}`);
        return await collect(app, info, ObjectId);
    } finally {
        await app.close().catch(() => {});
    }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const outIdx = process.argv.indexOf('--out');
    const outDir = outIdx >= 0 ? process.argv[outIdx + 1] : ROOT;
    const doc = await runAudit();
    const target = join(outDir, EVIDENCE_REL);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
    console.log(`AUTHORING_AUDIT_PHASE41_WRITTEN ${target}`);
    console.log(JSON.stringify(doc, null, 2));
}
