import {
    sameSession,
    stringifyJson,
    getClientState,
    setSession,
    invalidateSession,
} from '../state/state.mjs';
import { empty, button } from '../ui/dom.mjs';
import { t } from '../i18n/i18n.mjs';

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

export async function api(path, body, options) {
    if (globalThis.location?.hostname === '127.0.0.1' &&
        globalThis.document?.querySelector?.('meta[name="cn-local-spring"]')?.content === '1') {
        const { localRequest } = await import('./spring-local.mjs');
        return localRequest(request, path, body, options);
    }
    return request(path, body, options);
}

async function request(path, body, { timeoutMs, signal } = {}) {
    const isGet = body === undefined;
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
            method: isGet ? 'GET' : 'POST',
            credentials: 'same-origin',
            redirect: 'error',
            signal: effective,
            headers: {
                Accept: 'application/json',
                ...(isGet
                    ? cachedEtag?.etag
                        ? { 'If-None-Match': cachedEtag.etag }
                        : {}
                    : {
                          'Content-Type': 'application/json',
                          'X-CodeNavi-CSRF': clientState.session?.csrfToken || '',
                      }),
            },
            ...(isGet ? {} : { body: stringifyJson(body) }),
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
    if (!response.headers.get('content-type')?.includes('json')) {
        // S4: only 401/419 mean session trouble; any other non-JSON body (e.g. a
        // 502 HTML error page) maps to a status-based code instead.
        const code =
            response.status === 401 || response.status === 419 ? 'SESSION_REQUIRED' : `HTTP_${response.status}`;
        throw Object.assign(new Error('Invalid response'), { code });
    }
    const data = await response.json();
    if (!response.ok) {
        throw Object.assign(new Error('API error'), {
            code: data?.error?.code || `HTTP_${response.status}`,
        });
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

export async function freshSession(main) {
    if (clientState.sessionInvalid) {
        throw Object.assign(new Error('Account changed'), { code: 'SESSION_CHANGED' });
    }
    const fresh = await api('/session');
    if (!sameSession(clientState.session, fresh)) {
        invalidateSession(fresh);
        clearEtagCache();
        if (main) {
            main.replaceChildren(
                empty(
                    t('Tài khoản đã thay đổi', 'Account changed'),
                    t(
                        'Tải lại trang để mở không gian của tài khoản hiện tại. Bản nháp trước đó vẫn được giữ nguyên.',
                        'Reload to open the current account workspace. Previous drafts are preserved.',
                    ),
                ),
                button(t('Tải lại', 'Reload'), () => location.reload()),
            );
        }
        throw Object.assign(new Error('Account changed'), { code: 'SESSION_CHANGED' });
    }
    setSession(fresh);
}

/**
 * D6: freshSession + api + sessionInvalid guard, with one retry on CSRF after
 * refreshing the session token. Later phases adopt this at their call sites.
 */
export async function guardedApi(main, path, body) {
    await freshSession(main);
    try {
        return await api(path, body);
    } catch (e) {
        if ((e?.code === 'CSRF' || e?.code === 'CSRF_INVALID') && !clientState.sessionInvalid) {
            await freshSession(main);
            return api(path, body);
        }
        throw e;
    }
}
