/**
 * Cross-track wire contract: Web learner drafts/preferences ⇄ Spring `learning`.
 *
 * The browser suite runs the SEALED Node oracle, so it can never catch a body
 * field that Spring ignores. This lane pins the real server DTOs
 * (`apps/server/modules/learning/.../dto/LearningDtos.kt` +
 * `LearningController.readBaseVersion`) against the Web client:
 *
 *  - PUT/DELETE `/learning/drafts/{track}/{problemId}` body: `baseVersion`
 *    (+ `content`/`code` for PUT). `version` is **not** an optimistic-lock input.
 *  - PUT `/learning/preferences` body: `settings` + `baseVersion`.
 *  - GET draft 200 `{ exists: false }` means "no remote draft" (Spring answer),
 *    while a legacy 404 must stay tolerated.
 *  - 409 (`serverVersion`/`serverCode`/`deleted`/`updatedAt`) and 429
 *    (`Retry-After`) keep the Track B behaviour.
 *
 * Offline lane: injected `apiFn`, no DOM, no network, no live Spring.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';

if (!globalThis.location) {
    globalThis.location = {
        pathname: '/codenavi/',
        href: 'http://127.0.0.1:8080/codenavi/',
        origin: 'http://127.0.0.1:8080',
        search: '',
    };
}

const ROOT = resolve(import.meta.dirname, '../..');
const DTO_PATH = join(
    ROOT,
    'apps/server/modules/learning/src/main/kotlin/vn/codenavi/learning/dto/LearningDtos.kt',
);
const CONTROLLER_PATH = join(
    ROOT,
    'apps/server/modules/learning/src/main/kotlin/vn/codenavi/learning/controller/LearningController.kt',
);

const { createDraftSyncClient } = await import('../../apps/web/src/core/http/draft-sync-client.mjs');

const SESSION = { domainId: 'd1', user: { id: 7, name: 'Learner' }, csrfToken: 'csrf-a' };

function apiError({ code, status, body, retryAfter }) {
    return Object.assign(new Error('API error'), { code, status, body, retryAfter });
}

function makeClient(apiFn) {
    // Single-endpoint fixtures: the read-modify-write base load is pinned by its
    // own case below through `makeLiveClient()` (production defaults).
    return createDraftSyncClient({ apiFn, getSession: () => SESSION, now: () => 0, pullOnFirstWrite: false });
}

function makeLiveClient(apiFn) {
    return createDraftSyncClient({ apiFn, getSession: () => SESSION, now: () => 0 });
}

const DRAFT = {
    track: 'sql',
    problemId: 21,
    language: 'postgresql',
    revisionId: 'rev-1',
};

// Exact Spring payloads (LearningDtos.kt) -------------------------------------------------

const SAVED_RESPONSE = {
    ok: true,
    track: 'sql',
    problemId: 21,
    language: 'postgresql',
    revisionId: 'rev-1',
    version: 4,
    content: 'SELECT 1;',
    code: 'SELECT 1;',
    updatedAt: '2026-12-30T00:00:01Z',
};
const ABSENT_DRAFT_RESPONSE = {
    exists: false,
    track: 'sql',
    problemId: 21,
    language: 'postgresql',
    revisionId: 'rev-1',
    version: 0,
    content: '',
    code: '',
    deleted: false,
    updatedAt: null,
};
const PRESENT_DRAFT_RESPONSE = {
    ...ABSENT_DRAFT_RESPONSE,
    exists: true,
    version: 5,
    content: 'SELECT 5;',
    code: 'SELECT 5;',
};
const CONFLICT_RESPONSE = {
    error: { code: 'DRAFT_CONFLICT', requestId: 'r-1' },
    serverVersion: 5,
    serverCode: 'SELECT 42;',
    updatedAt: '2026-12-30T00:00:02Z',
    deleted: false,
};
const PREFERENCES_RESPONSE = {
    ok: true,
    version: 2,
    settings: { theme: 'dark', locale: 'vi' },
    updatedAt: '2026-12-30T00:00:03Z',
};

// ---------------------------------------------------------------------------
// Server side pinned read-only: the request DTOs must keep `baseVersion`.
// ---------------------------------------------------------------------------

test('server request DTOs declare baseVersion (not version) and the controller reads it', () => {
    const dto = readFileSync(DTO_PATH, 'utf8');
    const requestBlocks = [
        /data class SyncDraftRequest\([\s\S]*?\)/u,
        /data class DeleteDraftRequest\([\s\S]*?\)/u,
        /data class SavePreferencesRequest\([\s\S]*?\)/u,
    ];
    for (const block of requestBlocks) {
        const text = dto.match(block)?.[0];
        assert.equal(typeof text, 'string', 'request DTO must exist in LearningDtos.kt');
        assert.equal(text.includes('val baseVersion: Long'), true, `${text.split('(')[0]} must carry baseVersion`);
        assert.equal(/\bval version\b/u.test(text), false, 'request DTOs must not name the lock field "version"');
    }
    const controller = readFileSync(CONTROLLER_PATH, 'utf8');
    assert.equal(controller.includes('node.has("baseVersion")'), true, 'readBaseVersion must read baseVersion');
});

// ---------------------------------------------------------------------------
// Drafts: PUT / DELETE
// ---------------------------------------------------------------------------

test('pushDraft() sends { content, baseVersion } and reads DraftSavedResponse.version/updatedAt', async () => {
    const calls = [];
    const client = makeClient(async (path, body, options) => {
        calls.push({ path, body, method: options?.method });
        return SAVED_RESPONSE;
    });

    const result = await client.pushDraft({ ...DRAFT, content: 'SELECT 1;', baseVersion: 3 });

    assert.equal(calls[0].method, 'PUT');
    assert.equal(calls[0].path, '/learning/drafts/sql/21?language=postgresql&revisionId=rev-1');
    assert.deepEqual(
        calls[0].body,
        { content: 'SELECT 1;', baseVersion: 3 },
        'PUT body must use the server field baseVersion; "version" is ignored by Spring',
    );
    assert.equal(Object.hasOwn(calls[0].body, 'version'), false);
    assert.deepEqual(result, { ok: true, version: 4, updatedAt: '2026-12-30T00:00:01Z' });
    assert.equal(client.baseVersion(), 4);
});

test('deleteDraft() sends { baseVersion } and accepts DraftDeletedResponse', async () => {
    const calls = [];
    const client = makeClient(async (path, body, options) => {
        calls.push({ path, body, method: options?.method });
        return {
            ok: true,
            deleted: true,
            track: 'sql',
            problemId: 21,
            language: 'postgresql',
            revisionId: 'rev-1',
            version: 4,
        };
    });

    const result = await client.deleteDraft({ ...DRAFT, baseVersion: 3 });

    assert.equal(calls[0].method, 'DELETE');
    assert.deepEqual(calls[0].body, { baseVersion: 3 }, 'DELETE body must use baseVersion');
    assert.equal(result.ok, true);
    assert.equal(result.deleted, true);
});

test('resolveConflict() retries the PUT with baseVersion = serverVersion', async () => {
    let step = 0;
    const calls = [];
    const client = makeClient(async (path, body, options) => {
        calls.push({ path, body, method: options?.method });
        step += 1;
        if (step === 1) throw apiError({ code: 'DRAFT_CONFLICT', status: 409, body: CONFLICT_RESPONSE });
        return { ...SAVED_RESPONSE, version: 6 };
    });

    const first = await client.pushDraft({ ...DRAFT, content: 'SELECT 1;', baseVersion: 3 });
    assert.equal(first.conflict, true);
    assert.equal(first.serverVersion, 5);
    assert.equal(first.serverCode, 'SELECT 42;');
    assert.equal(first.deleted, false);
    assert.equal(first.updatedAt, '2026-12-30T00:00:02Z');

    const retried = await client.resolveConflict({
        resolution: 'overwrite',
        conflict: first,
        content: 'SELECT 1;',
    });

    assert.deepEqual(calls[1].body, { content: 'SELECT 1;', baseVersion: 5 }, 'overwrite retries with serverVersion');
    assert.equal(retried.ok, true);
    assert.equal(retried.version, 6);
});

test('pushDraft() keeps the 429 Retry-After pause', async () => {
    let nowMs = 0;
    const client = createDraftSyncClient({
        getSession: () => SESSION,
        now: () => nowMs,
        apiFn: async () => {
            throw apiError({ code: 'RATE_LIMITED', status: 429, body: { error: { code: 'RATE_LIMITED' } }, retryAfter: '12' });
        },
    });

    const result = await client.pushDraft({ ...DRAFT, content: 'SELECT 1;', baseVersion: 0 });
    assert.equal(result.rateLimited, true);
    assert.equal(result.retryAfterMs, 12_000);
    assert.equal(client.isPaused(), true);

    nowMs = 12_001;
    assert.equal(client.isPaused(), false);
});

// ---------------------------------------------------------------------------
// Drafts: GET — Spring answers 200 { exists:false }, legacy 404 stays tolerated
// ---------------------------------------------------------------------------

test('pullDraft() treats a 200 { exists:false } body as "no remote draft", like Spring answers', async () => {
    const calls = [];
    const client = makeClient(async (path, body, options) => {
        calls.push({ path, body, method: options?.method });
        return ABSENT_DRAFT_RESPONSE;
    });

    const result = await client.pullDraft(DRAFT);

    assert.equal(calls[0].method, 'GET');
    assert.equal(result.ok, false, 'a non-existent draft is not a usable draft');
    assert.equal(result.missing, true);
    assert.equal(result.awaitingRemote, false);
    assert.equal(client.baseVersion(), 0, 'an absent draft must not adopt a base version');
});

test('pullDraft() reads DraftHttpResponse.version/content for an existing draft', async () => {
    const client = makeClient(async () => PRESENT_DRAFT_RESPONSE);

    const result = await client.pullDraft(DRAFT);

    assert.equal(result.ok, true);
    assert.equal(result.version, 5);
    assert.equal(client.baseVersion(), 5);
    assert.equal(result.draft?.code, 'SELECT 5;');
    assert.equal(result.draft?.revisionId, 'rev-1');
});

test('pullDraft() keeps tolerating a legacy 404 draft answer', async () => {
    const client = makeClient(async () => {
        throw apiError({ code: 'DRAFT_NOT_FOUND', status: 404, body: { error: { code: 'DRAFT_NOT_FOUND' } } });
    });

    const result = await client.pullDraft(DRAFT);
    assert.equal(result.ok, false);
    assert.equal(result.missing, true);
    assert.equal(result.awaitingRemote, false);
});

// ---------------------------------------------------------------------------
// Serialization: a real optimistic lock makes overlapping writes self-conflict
// ---------------------------------------------------------------------------

test('pushDraft() serializes writes so a queued PUT never reuses a stale baseVersion', async () => {
    let version = 0;
    let releaseFirst = () => {};
    const gate = new Promise((resolveGate) => {
        releaseFirst = resolveGate;
    });
    const bodies = [];
    const client = makeClient(async (path, body) => {
        bodies.push(body);
        if (bodies.length === 1) await gate;
        version += 1;
        return { ...SAVED_RESPONSE, version, updatedAt: `2026-12-30T00:00:0${version}Z` };
    });

    const first = client.pushDraft({ ...DRAFT, content: 'A', baseVersion: 0 });
    await Promise.resolve();
    // The caller computed this base before the first write settled (autosave
    // debounce does exactly this); the lock must not see a stale 0.
    const second = client.pushDraft({ ...DRAFT, content: 'AB', baseVersion: 0 });

    assert.equal(bodies.length, 1, 'the queued write must wait for the write in flight');

    releaseFirst();
    await first;
    await second;

    assert.deepEqual(bodies.map((b) => b.baseVersion), [0, 1], 'queued write locks with the version it just received');
    assert.deepEqual(bodies.map((b) => b.content), ['A', 'AB']);
    assert.equal(client.baseVersion(), 2);
});

test('pushDraft() loads the remote base before the first write, so an existing draft is not a self-inflicted 409', async () => {
    const calls = [];
    const client = makeLiveClient(async (path, body, options) => {
        calls.push({ path, body, method: options?.method });
        if (options?.method === 'GET') return PRESENT_DRAFT_RESPONSE;
        return { ...SAVED_RESPONSE, version: 6 };
    });

    const result = await client.pushDraft({ ...DRAFT, content: 'SELECT 6;', baseVersion: 0 });

    assert.equal(calls[0].method, 'GET', 'the base is read from DraftHttpResponse before the first write');
    assert.equal(calls[1].method, 'PUT');
    assert.deepEqual(calls[1].body, { content: 'SELECT 6;', baseVersion: 5 }, 'first write locks on the pulled version');
    assert.equal(result.ok, true);
    assert.equal(client.baseVersion(), 6);

    // Only once: later writes use the version the server returned.
    const second = await client.pushDraft({ ...DRAFT, content: 'SELECT 7;', baseVersion: 6 });
    assert.equal(calls.filter((c) => c.method === 'GET').length, 1, 'the base load happens once per client');
    assert.deepEqual(calls[2].body, { content: 'SELECT 7;', baseVersion: 6 });
    assert.equal(second.version, 6);
});

// ---------------------------------------------------------------------------
// Preferences: PUT body must be { settings, baseVersion }
// ---------------------------------------------------------------------------

test('writePreferences() sends { settings, baseVersion } with the version read from GET', async () => {
    const calls = [];
    const client = makeClient(async (path, body, options) => {
        calls.push({ path, body, method: options?.method });
        if (options?.method === 'GET') return PREFERENCES_RESPONSE;
        return { ...PREFERENCES_RESPONSE, version: 3 };
    });

    const read = await client.readPreferences();
    assert.equal(calls[0].method, 'GET', 'readPreferences() reads the canonical preferences endpoint');
    assert.deepEqual(read.preferences, { theme: 'dark', locale: 'vi' }, 'the settings object is what callers consume');
    assert.equal(read.version, 2);
    assert.equal(read.preferencesVersion, 2);

    const written = await client.writePreferences({ theme: 'light' });
    assert.equal(calls[1].method, 'PUT');
    assert.deepEqual(
        calls[1].body,
        { settings: { theme: 'light' }, baseVersion: 2 },
        'PUT /preferences body must be { settings, baseVersion } (SavePreferencesRequest)',
    );
    assert.equal(written.ok, true);
    assert.equal(written.version, 3);
    assert.equal(client.preferencesVersion(), 3, 'next write must lock with the version the server returned');
});
