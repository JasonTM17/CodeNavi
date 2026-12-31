import {
    sameSession,
    stringifyJson,
    getClientState,
    setSession,
    invalidateSession,
} from '../state/state.mjs';
import { empty, button } from '../ui/dom.mjs';
import { t } from '../i18n/i18n.mjs';
import { navigateTo } from '../router/navigation.mjs';

// S5: single base constant for every API call and app link. Derive any host
// prefix once so the app still works when mounted under a subpath.
const mount = location.pathname.indexOf('/codenavi');
export const base = `${mount >= 0 ? location.pathname.slice(0, mount) : ''}/codenavi`;

// S1: backward-compatible view of the encapsulated store in state.mjs.
export const clientState = getClientState();

// S3: fetch timeouts — short for mutations, longer for (poll) GETs.
export const API_TIMEOUTS = Object.freeze({ mutation: 20000, read: 45000 });

export const ETAG_CACHE_MAX = 64;
const etagCache = new Map();
let lastEtagSessionKey = null;
let etagCacheEpoch = 0;

function isValidUserId(userId) {
    if (typeof userId === 'number') return Number.isSafeInteger(userId) && userId > 0;
    if (typeof userId === 'string') return userId.trim().length > 0;
    return false;
}

function etagSessionKey() {
    const session = clientState.session;
    const domainId = session?.domainId;
    const userId = session?.user?.id;
    if ((typeof domainId === 'string' || typeof domainId === 'number') && isValidUserId(userId)) {
        return `${domainId}:${userId}`;
    }
    return 'anonymous';
}

export function clearEtagCache() {
    etagCacheEpoch += 1;
    etagCache.clear();
}

function trimEtagCache() {
    while (etagCache.size > ETAG_CACHE_MAX) {
        const oldest = etagCache.keys().next().value;
        if (oldest === undefined) break;
        etagCache.delete(oldest);
    }
}

const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE']);

function readRetryAfter(headers) {
    const raw = headers?.get?.('retry-after');
    if (typeof raw !== 'string') return undefined;
    const trimmed = raw.trim();
    return trimmed ? trimmed : undefined;
}

export function api(path, body, options) {
    return request(path, body, options);
}

function abortReason(signal) {
    const reason = signal?.reason;
    if (reason && (reason.name === 'AbortError' || reason instanceof Error)) return reason;
    if (typeof DOMException === 'function') {
        try { return new DOMException('Aborted', 'AbortError'); } catch {}
    }
    const error = new Error('Aborted');
    error.name = 'AbortError';
    return error;
}

/**
 * Race one caller's AbortSignal against a shared promise without poisoning
 * the shared promise: the shared work keeps running for other callers and
 * only this caller observes an AbortError.
 */
export function raceWithAbort(sharedPromise, signal) {
    if (!signal) return sharedPromise;
    if (signal.aborted) {
        Promise.resolve(sharedPromise).catch(() => {});
        return Promise.reject(abortReason(signal));
    }
    return new Promise((resolve, reject) => {
        let settled = false;
        const onAbort = () => {
            if (settled) return;
            settled = true;
            reject(abortReason(signal));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        Promise.resolve(sharedPromise).then(
            (value) => {
                if (settled) return;
                settled = true;
                signal.removeEventListener('abort', onAbort);
                resolve(value);
            },
            (error) => {
                if (settled) return;
                settled = true;
                signal.removeEventListener('abort', onAbort);
                reject(error);
            },
        );
    });
}

async function request(path, body, { method, timeoutMs, signal } = {}) {
    const resolvedMethod =
        method === undefined ? (body === undefined ? 'GET' : 'POST') : String(method).trim().toUpperCase();
    if (!ALLOWED_METHODS.has(resolvedMethod)) {
        throw Object.assign(new Error(`Unsupported HTTP method: ${resolvedMethod}`), {
            code: 'METHOD_NOT_ALLOWED',
        });
    }
    const isGet = resolvedMethod === 'GET';
    const hasBody = !isGet && body !== undefined;
    const currentSessionKey = etagSessionKey();
    if (lastEtagSessionKey !== null && lastEtagSessionKey !== currentSessionKey) {
        etagCacheEpoch += 1;
        etagCache.clear();
    }
    lastEtagSessionKey = currentSessionKey;
    const startEpoch = etagCacheEpoch;
    const etagKey = `${currentSessionKey}:${path}`;
    const cachedEtag = isGet ? etagCache.get(etagKey) : undefined;

    const timeout = AbortSignal.timeout(
        timeoutMs ?? (isGet ? API_TIMEOUTS.read : API_TIMEOUTS.mutation),
    );
    const effective =
        signal && typeof AbortSignal.any === 'function' ? AbortSignal.any([timeout, signal]) : (signal || timeout);
    let response;
    try {
        response = await fetch(`${base}/api/v1${path}`, {
            method: resolvedMethod,
            credentials: 'same-origin',
            redirect: 'error',
            cache: isGet ? 'no-cache' : 'no-store',
            signal: effective,
            headers: {
                Accept: 'application/json',
                ...(isGet
                    ? cachedEtag?.etag
                        ? { 'If-None-Match': cachedEtag.etag }
                        : {}
                    : {
                          'X-CodeNavi-CSRF': clientState.session?.csrfToken || '',
                          ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
                      }),
            },
            ...(hasBody ? { body: stringifyJson(body) } : {}),
        });
    } catch (e) {
        if (e?.name === 'TimeoutError') {
            throw Object.assign(new Error('Request timed out'), { code: 'TIMEOUT' });
        }
        throw e;
    }
    if (isGet && response.status === 304 && cachedEtag) {
        etagCache.delete(etagKey);
        etagCache.set(etagKey, cachedEtag);
        return cachedEtag.data;
    }
    if (response.status === 204) {
        return null;
    }
    const retryAfter = readRetryAfter(response.headers);
    if (!response.headers.get('content-type')?.includes('json')) {
        // S4: only 401/419 mean session trouble; any other non-JSON body (e.g. a
        // 502 HTML error page) maps to a status-based code instead.
        const code =
            response.status === 401 || response.status === 419 ? 'SESSION_REQUIRED' : `HTTP_${response.status}`;
        const err = Object.assign(new Error('Invalid response'), { code, status: response.status });
        if (retryAfter !== undefined) err.retryAfter = retryAfter;
        throw err;
    }
    const data = await response.json();
    if (!response.ok) {
        const err = Object.assign(new Error('API error'), {
            code: data?.error?.code || `HTTP_${response.status}`,
            status: response.status,
            body: data,
        });
        if (retryAfter !== undefined) err.retryAfter = retryAfter;
        throw err;
    }
    if (isGet && response.status === 200 && etagCacheEpoch === startEpoch) {
        const etag = response.headers.get('etag');
        if (etag) {
            etagCache.delete(etagKey);
            etagCache.set(etagKey, { etag, data });
            trimEtagCache();
        }
    }
    return data;
}

/**
 * S6: session-change presentation. Background callers (draft sync, pollers)
 * deliberately pass no DOM host, so an account switch detected there used to
 * invalidate the session and stop polling with nothing shown to the user.
 * One view-scoped sink now owns that presentation; it runs exactly once per
 * detected change, and with no sink and no host the reason is logged instead of
 * being swallowed.
 */
let sessionNoticeSink = null;
/** Identity of the last ended session already presented; null = nothing pending. */
let endedSessionKey = null;

/** Register the view-scoped presenter for an account-change notice. Returns a release function. */
export function setSessionNoticeSink(sink) {
    sessionNoticeSink = typeof sink === 'function' ? sink : null;
    return () => {
        if (sessionNoticeSink === sink) sessionNoticeSink = null;
    };
}

function sessionIdentityKey() {
    const session = clientState.session;
    const userId = session?.user?.id;
    const validUser = typeof userId === 'string' ? userId.trim().length > 0 : isValidUserId(userId);
    return validUser ? `${session?.domainId ?? ''}:${userId}` : 'anonymous';
}

function accountChangedNotice() {
    return {
        code: 'SESSION_CHANGED',
        reason: 'account-changed',
        message: t('Tài khoản đã thay đổi', 'Account changed'),
    };
}

/** Render the account-change prompt into a view-owned container (browser only). */
export function renderAccountChangeNotice(main) {
    main.replaceChildren(
        empty(
            t('Tài khoản đã thay đổi', 'Account changed'),
            t(
                'Mở lại không gian của tài khoản hiện tại. Bản nháp trước đó vẫn được giữ nguyên.',
                'Reopen the current account workspace. Previous drafts are preserved.',
            ),
        ),
        button(t('Mở lại', 'Open workspace'), () =>
            navigateTo(location.href, { restartSession: true }),
        ),
    );
    return true;
}

/**
 * Surface one account change: the DOM host when a view passed one, else the
 * registered sink, else a console diagnostic. Keyed on the ended session so a
 * stopped poll does not stream the same notice, while a later, different
 * account change is still announced.
 */
function announceSessionChange(main) {
    const key = sessionIdentityKey();
    if (endedSessionKey === key) return true;
    endedSessionKey = key;
    const notice = accountChangedNotice();
    if (main && typeof main.replaceChildren === 'function') {
        try {
            renderAccountChangeNotice(main);
            return true;
        } catch {}
    }
    if (sessionNoticeSink) {
        try {
            if (sessionNoticeSink(notice) !== false) return true;
        } catch {}
    }
    console.warn('[codenavi] account changed; background requests stay stopped until reload', notice.code);
    return false;
}
export async function freshSession(main) {
    if (clientState.sessionInvalid) {
        // Session ended: never re-ask /auth/session and never act as the new
        // account, but the caller must not stop silently either.
        announceSessionChange(main);
        throw Object.assign(new Error('Account changed'), { code: 'SESSION_CHANGED' });
    }
    const fresh = await api('/auth/session');
    if (!sameSession(clientState.session, fresh)) {
        invalidateSession(fresh);
        clearEtagCache();
        announceSessionChange(main);
        throw Object.assign(new Error('Account changed'), { code: 'SESSION_CHANGED' });
    }
    // Re-established: this is the live account, so a later change is a new event.
    endedSessionKey = null;
    setSession(fresh);
}

/**
 * D6: freshSession + api + sessionInvalid guard, with one retry on CSRF after
 * refreshing the session token. Later phases adopt this at their call sites.
 */
export async function guardedApi(main, path, body, options) {
    await freshSession(main);
    try {
        return await api(path, body, options);
    } catch (e) {
        if ((e?.code === 'CSRF' || e?.code === 'CSRF_INVALID') && !clientState.sessionInvalid) {
            await freshSession(main);
            return api(path, body, options);
        }
        throw e;
    }
}
