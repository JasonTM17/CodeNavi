/**
 * Authenticated 4-pillar remote draft & preference client (RD-04 / BR-03 / BR-17).
 *
 * Wraps `core/http/api.mjs` so every mounted view can own a disposable sync
 * controller: no module-global draft state, one `AbortController` per client,
 * and owner fencing bound to `ownerIdentityOf(session)`.
 *
 * Contract (see `plans/.../phase-03-track-b-*.md` Function Checklist):
 *  - `pullDraft`   GET    `/learning/drafts/{track}/{problemId}`
 *  - `pushDraft`   PUT    `/learning/drafts/{track}/{problemId}`
 *  - `deleteDraft` DELETE `/learning/drafts/{track}/{problemId}`
 *  - `readPreferences` / `writePreferences` GET / PUT `/learning/preferences`
 *
 * Wire fields are the Spring DTOs (`apps/server/.../learning/dto/LearningDtos.kt`),
 * pinned by `tests/web/draft-wire-contract.test.mjs`:
 *  - request bodies carry `content` + `baseVersion` (`SyncDraftRequest`),
 *    `baseVersion` (`DeleteDraftRequest`), `settings` + `baseVersion`
 *    (`SavePreferencesRequest`). `version` is not an optimistic-lock input
 *    (`LearningController.readBaseVersion` reads `baseVersion` only).
 *  - responses: `DraftSavedResponse`/`DraftDeletedResponse` (`version`,
 *    `updatedAt`), `DraftHttpResponse.exists === false` for "no remote draft"
 *    (legacy 404 still tolerated), `PreferencesHttpResponse.settings`.
 * Structured returns instead of thrown errors keep the view layer in charge of
 * the `409` recovery modal and the `429` `Retry-After` banner.
 *
 * Zero DOM access: `core/state/draft-store.mjs` stays the only storage port and
 * MUST NOT import this module (tests/infra/folder-layout.test.mjs).
 */
import { ownerIdentityOf } from '../state/draft-store.mjs';

/** Floors that keep a hostile `Retry-After` from freezing the editor forever. */
export const RETRY_AFTER_MAX_MS = 5 * 60_000;

/**
 * Parse a `Retry-After` header value into milliseconds from `nowMs`.
 * Accepts delta-seconds (`"12"`) and HTTP-dates (`"Wed, 30 Dec 2026 12:00:00 GMT"`).
 * Unparsable, missing or already-past values degrade to `0` (no pause).
 */
export function parseRetryAfterMs(value, nowMs = Date.now()) {
    if (value === undefined || value === null) return 0;
    const raw = String(value).trim();
    if (!raw) return 0;
    if (/^\d+$/u.test(raw)) {
        return Math.min(Number(raw) * 1000, RETRY_AFTER_MAX_MS);
    }
    if (/^-\d+/u.test(raw)) return 0;
    const at = Date.parse(raw);
    if (Number.isNaN(at)) return 0;
    return Math.min(Math.max(at - nowMs, 0), RETRY_AFTER_MAX_MS);
}

function draftPath({ track, problemId, language, revisionId }) {
    const query = new URLSearchParams();
    if (language) query.set('language', String(language));
    if (revisionId) query.set('revisionId', String(revisionId));
    const suffix = query.toString() ? `?${query}` : '';
    return `/learning/drafts/${encodeURIComponent(String(track))}/${encodeURIComponent(String(problemId))}${suffix}`;
}

function abortResult(reason) {
    return { ok: false, aborted: true, reason };
}

/**
 * Create one disposable remote-sync controller for a mounted view.
 * @param {object} options
 * @param {(path: string, body?: unknown, options?: object) => Promise<unknown>} [options.apiFn]
 * @param {() => object} [options.getSession]
 * @param {AbortSignal} [options.signal] view-scoped signal (route navigation)
 * @param {() => number} [options.now] injectable clock for deterministic tests
 */
export function createDraftSyncClient({
    apiFn,
    getSession = () => null,
    signal = null,
    now = () => Date.now(),
    pullOnFirstWrite = true,
} = {}) {
    if (typeof apiFn !== 'function') throw new TypeError('createDraftSyncClient requires an apiFn');
    const mountedOwner = ownerIdentityOf(getSession());
    const controller = new AbortController();
    let abortReason = null;
    let preferencesVersion = 0;
    let lastRequest = null;
    let pauseUntilMs = 0;
    let lastRetryAfterMs = 0;

    /**
     * A16: optimistic-lock state is per draft identity. One `baseVersion` shared
     * by all languages let a `cpp` draft version authorize a `python` write
     * (and vice versa), which is a self-inflicted `409` and a lost write.
     */
    const draftLocks = new Map();
    let lastDraftKey = '';

    function draftKeyOf({ track, problemId, language, revisionId } = {}) {
        return `${track ?? ''}:${problemId ?? ''}:${language ?? ''}:${revisionId ?? ''}`;
    }

    function lockFor(args) {
        const key = draftKeyOf(args || {});
        let lock = draftLocks.get(key);
        if (!lock) {
            lock = { baseVersion: 0, firstWriteBaseLoaded: false };
            draftLocks.set(key, lock);
        }
        lastDraftKey = key;
        return lock;
    }

    function currentLock() {
        return lastDraftKey ? draftLocks.get(lastDraftKey) ?? null : null;
    }

    const abortFromView = () => abort('view-unmounted');
    if (signal) {
        if (signal.aborted) abort('view-unmounted');
        else signal.addEventListener('abort', abortFromView, { once: true });
    }

    function abort(reason = 'aborted') {
        if (abortReason !== null) return;
        abortReason = String(reason);
        controller.abort();
    }

    function ownerMatches() {
        return ownerIdentityOf(getSession()) === mountedOwner;
    }

    function paused() {
        return pauseUntilMs > 0 && now() < pauseUntilMs;
    }

    function noteRetryAfter(err) {
        const ms = parseRetryAfterMs(err?.retryAfter, now());
        lastRetryAfterMs = ms;
        if (ms > 0) pauseUntilMs = now() + ms;
        return ms;
    }

    function failure(err) {
        if (err?.name === 'AbortError' || abortReason !== null) return abortResult(abortReason ?? 'aborted');
        const status = Number(err?.status) || 0;
        const code = String(err?.code || `HTTP_${status}`);
        const retryAfterMs = noteRetryAfter(err);
        if (status === 429 || (status === 503 && retryAfterMs > 0)) {
            return { ok: false, rateLimited: true, retryAfterMs, code };
        }
        if (status === 409 && code === 'DRAFT_CONFLICT') {
            const body = err?.body ?? {};
            return {
                ok: false,
                conflict: true,
                serverVersion: Number(body.serverVersion) || 0,
                serverCode: typeof body.serverCode === 'string' ? body.serverCode : '',
                deleted: Boolean(body.deleted),
                updatedAt: body.updatedAt ?? null,
            };
        }
        return { ok: false, error: { code, status } };
    }

    /**
     * Guarded call: returns a structured result so every public method shares
     * the abort/conflict/backoff mapping without repeating a try/catch.
     */
    async function call({ request, body, method, onOk }) {
        if (abortReason !== null) return abortResult(abortReason);
        if (!ownerMatches()) {
            abort('account-switch');
            return abortResult('account-switch');
        }
        try {
            const data = await apiFn(request.path, body, { method, signal: controller.signal });
            return onOk ? onOk(data) : { ok: true, data };
        } catch (err) {
            return failure(err);
        }
    }

    /**
     * Optimistic locking needs a base the server recognizes. The local draft is
     * the SSOT and is pushed without a prior read, so a draft that already
     * exists remotely (other tab/device, or the same learner returning) would
     * answer 409 on the very first autosave. The base is therefore read once per
     * draft identity, before the first write, from `DraftHttpResponse.version`;
     * a missing draft leaves the base at 0. `pullOnFirstWrite: false` keeps
     * injected-fixture lanes that model a single method call unchanged.
     */
    /** Returns false when nothing needs loading, else a promise for the load. */
    function loadFirstWriteBase(args) {
        if (!pullOnFirstWrite) return false;
        const lock = lockFor(args);
        if (lock.firstWriteBaseLoaded) return false;
        lock.firstWriteBaseLoaded = true;
        return pullDraft(args).then((result) => {
            // A16: a network/HTTP failure must not mark the base as loaded, or
            // the next write would lock with 0 against a real remote draft.
            if (result?.error) lock.firstWriteBaseLoaded = false;
            return true;
        });
    }

    /**
     * Writes are serialized too: two overlapping PUTs carry the same base and
     * the second is answered with a self-inflicted 409 (`DRAFT_CONFLICT`), and a
     * queued write locks with the version it was handed back.
     */
    let pendingWrites = 0;
    let writeQueueTail = null;
    function serializedWrite(task) {
        pendingWrites += 1;
        const start = () => task().finally(() => {
            pendingWrites -= 1;
        });
        // Nothing queued: start now so a caller that abort()s in the same turn
        // still owns an in-flight request. Otherwise wait for the write ahead.
        const run = writeQueueTail ? writeQueueTail.then(start, start) : start();
        writeQueueTail = run
            .then(() => {}, () => {})
            .then(() => {
                if (pendingWrites === 0) writeQueueTail = null;
            });
        return run;
    }

    async function pushDraft({ track, problemId, language, revisionId, content, baseVersion: base }) {
        const request = { path: draftPath({ track, problemId, language, revisionId }) };
        const lock = lockFor({ track, problemId, language, revisionId });
        const callerBase = base === undefined || base === null ? null : Number(base) || 0;
        // A write already in flight here means the caller's base was computed
        // before that write settled; use the version the server just returned
        // for this draft identity.
        const queued = pendingWrites > 0;
        lastRequest = { track, problemId, language, revisionId, content };
        return serializedWrite(() => {
            const loading = loadFirstWriteBase({ track, problemId, language, revisionId });
            const write = (loadedBase) => {
                const nextBase = queued || loadedBase ? lock.baseVersion : (callerBase ?? lock.baseVersion);
                return call({
                    request,
                    // Spring `SyncDraftRequest` locks on `baseVersion` and reads the
                    // code from `content`/`code`; `version` is ignored
                    // (LearningController.readBaseVersion), so the old name lost the lock.
                    body: { content, baseVersion: nextBase },
                    method: 'PUT',
                    onOk: (data) => {
                        const version = Number(data?.version);
                        if (Number.isFinite(version) && version > 0) lock.baseVersion = version;
                        pauseUntilMs = 0;
                        lastRetryAfterMs = 0;
                        return { ok: true, version, updatedAt: data?.updatedAt ?? null };
                    },
                }).then((result) => {
                    if (result.conflict) result.content = content;
                    return result;
                });
            };
            // No base to load: start the write in this same turn so an abort()
            // issued by the caller still meets an in-flight request.
            return loading === false ? write(false) : loading.then(() => write(true));
        });
    }

    async function pullDraft({ track, problemId, language, revisionId }) {
        const lock = lockFor({ track, problemId, language, revisionId });
        const result = await call({
            request: { path: draftPath({ track, problemId, language, revisionId }) },
            body: undefined,
            method: 'GET',
            // Spring answers a missing draft with 200 `{ exists: false }`
            // (`DraftHttpResponse`), which is "no remote draft", not a draft
            // whose content is an empty string. A deleted tombstone still
            // carries its version, which the next overwrite must lock against
            // (A18), so the version is recorded even when `exists === false`.
            onOk: (data) => {
                const version = Number(data?.version) || 0;
                if (data?.exists === false) {
                    lock.baseVersion = version;
                    return { ok: false, missing: true, awaitingRemote: false, deleted: Boolean(data?.deleted), version };
                }
                return {
                    ok: true,
                    draft: data,
                    version,
                    awaitingRemote: false,
                };
            },
        });
        if (result.error?.status === 404) return { ok: false, missing: true, awaitingRemote: false };
        if (result.ok) lock.baseVersion = result.version;
        return result;
    }

    async function deleteDraft({ track, problemId, language, revisionId, baseVersion: base }) {
        const lock = lockFor({ track, problemId, language, revisionId });
        const callerBase = base === undefined || base === null ? null : Number(base) || 0;
        const queued = pendingWrites > 0;
        return serializedWrite(() => {
            const loading = loadFirstWriteBase({ track, problemId, language, revisionId });
            const erase = (loadedBase) => {
                const nextBase = queued || loadedBase ? lock.baseVersion : (callerBase ?? lock.baseVersion);
                return call({
                    request: { path: draftPath({ track, problemId, language, revisionId }) },
                    // `DeleteDraftRequest.baseVersion` (query fallback also exists).
                    body: { baseVersion: nextBase },
                    method: 'DELETE',
                    onOk: (data) => {
                        const version = Number(data?.version) || 0;
                        // A16/A18: a successful delete advances the durable
                        // version; a later overwrite must not reuse the pre-delete base.
                        if (version > 0) lock.baseVersion = version;
                        return {
                            ok: true,
                            deleted: true,
                            version,
                        };
                    },
                });
            };
            return loading === false ? erase(false) : loading.then(() => erase(true));
        });
    }

    /**
     * Resolve one `409` in the learner's favour:
     *  - `keep-server` adopts `serverVersion` (and the server code) locally, no write;
     *  - `overwrite` retries exactly one PUT with `baseVersion = serverVersion`.
     */
    async function resolveConflict({ resolution, conflict, content }) {
        const serverVersion = Number(conflict?.serverVersion) || 0;
        const lock = lastRequest ? lockFor(lastRequest) : currentLock();
        if (resolution === 'keep-server') {
            if (lock) lock.baseVersion = serverVersion;
            return { ok: true, version: serverVersion, content: conflict?.serverCode ?? '', kept: 'server' };
        }
        if (resolution !== 'overwrite') {
            return { ok: false, error: { code: 'CONFLICT_RESOLUTION_UNKNOWN', status: 0 } };
        }
        if (!lastRequest) return { ok: false, error: { code: 'CONFLICT_REQUEST_LOST', status: 0 } };
        return pushDraft({ ...lastRequest, content: content ?? lastRequest.content, baseVersion: serverVersion });
    }

    async function readPreferences() {
        return call({
            request: { path: '/learning/preferences' },
            body: undefined,
            method: 'GET',
            onOk: (data) => {
                // `PreferencesHttpResponse`: { ok, version, settings, updatedAt }
                preferencesVersion = Number(data?.version) || 0;
                return {
                    ok: true,
                    preferences: data?.settings ?? {},
                    version: preferencesVersion,
                    preferencesVersion,
                    updatedAt: data?.updatedAt ?? null,
                };
            },
        });
    }

    async function writePreferences(preferences) {
        return call({
            request: { path: '/learning/preferences' },
            // `SavePreferencesRequest`: { settings, baseVersion }
            body: { settings: preferences, baseVersion: preferencesVersion },
            method: 'PUT',
            onOk: (data) => {
                preferencesVersion = Number(data?.version) || preferencesVersion;
                return {
                    ok: true,
                    preferences: data?.settings ?? preferences,
                    version: preferencesVersion,
                    preferencesVersion,
                    updatedAt: data?.updatedAt ?? null,
                };
            },
        });
    }

    function clearPause() {
        pauseUntilMs = 0;
        lastRetryAfterMs = 0;
    }

    function dispose() {
        signal?.removeEventListener?.('abort', abortFromView);
        abort('disposed');
    }

    return {
        pushDraft,
        pullDraft,
        deleteDraft,
        resolveConflict,
        readPreferences,
        writePreferences,
        abort,
        dispose,
        ownerMatches,
        isAborted: () => abortReason !== null,
        abortReason: () => abortReason,
        isPaused: paused,
        pauseRemainingMs: () => (paused() ? pauseUntilMs - now() : 0),
        pauseUntilMs: () => pauseUntilMs,
        resetPause: clearPause,
        baseVersion: () => currentLock()?.baseVersion ?? 0,
        preferencesVersion: () => preferencesVersion,
        setBaseVersion: (next) => {
            const lock = currentLock();
            if (lock) lock.baseVersion = Number(next) || 0;
        },
        owner: mountedOwner,
        get lastRetryAfterMs() {
            return lastRetryAfterMs;
        },
    };
}
