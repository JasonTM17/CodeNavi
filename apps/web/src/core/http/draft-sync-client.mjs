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
} = {}) {
    if (typeof apiFn !== 'function') throw new TypeError('createDraftSyncClient requires an apiFn');
    const mountedOwner = ownerIdentityOf(getSession());
    const controller = new AbortController();
    let abortReason = null;
    let baseVersion = 0;
    let lastRequest = null;
    let pauseUntilMs = 0;
    let lastRetryAfterMs = 0;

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

    async function pushDraft({ track, problemId, language, revisionId, content, baseVersion: base }) {
        const request = { path: draftPath({ track, problemId, language, revisionId }) };
        const nextBase = base === undefined || base === null ? baseVersion : Number(base) || 0;
        lastRequest = { track, problemId, language, revisionId, content };
        const result = await call({
            request,
            body: { code: content, version: nextBase },
            method: 'PUT',
            onOk: (data) => {
                const version = Number(data?.version);
                if (Number.isFinite(version) && version > 0) baseVersion = version;
                pauseUntilMs = 0;
                lastRetryAfterMs = 0;
                return { ok: true, version, updatedAt: data?.updatedAt ?? null };
            },
        });
        if (result.conflict) result.content = content;
        return result;
    }

    async function pullDraft({ track, problemId, language, revisionId }) {
        const result = await call({
            request: { path: draftPath({ track, problemId, language, revisionId }) },
            body: undefined,
            method: 'GET',
            onOk: (data) => ({
                ok: true,
                draft: data,
                version: Number(data?.version) || 0,
                awaitingRemote: false,
            }),
        });
        if (result.error?.status === 404) return { ok: false, missing: true, awaitingRemote: false };
        if (result.ok) baseVersion = result.version;
        return result;
    }

    async function deleteDraft({ track, problemId, language, revisionId, baseVersion: base }) {
        return call({
            request: { path: draftPath({ track, problemId, language, revisionId }) },
            body: { version: Number(base) || 0 },
            method: 'DELETE',
            onOk: () => ({ ok: true, deleted: true }),
        });
    }

    /**
     * Resolve one `409` in the learner's favour:
     *  - `keep-server` adopts `serverVersion` (and the server code) locally, no write;
     *  - `overwrite` retries exactly one PUT with `baseVersion = serverVersion`.
     */
    async function resolveConflict({ resolution, conflict, content }) {
        const serverVersion = Number(conflict?.serverVersion) || 0;
        if (resolution === 'keep-server') {
            baseVersion = serverVersion;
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
            onOk: (data) => ({ ok: true, preferences: data }),
        });
    }

    async function writePreferences(preferences) {
        return call({
            request: { path: '/learning/preferences' },
            body: preferences,
            method: 'PUT',
            onOk: (data) => ({ ok: true, preferences: data }),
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
        baseVersion: () => baseVersion,
        setBaseVersion: (next) => {
            baseVersion = Number(next) || 0;
        },
        owner: mountedOwner,
        get lastRetryAfterMs() {
            return lastRetryAfterMs;
        },
    };
}
