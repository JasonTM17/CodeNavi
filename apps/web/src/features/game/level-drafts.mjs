/**
 * Scoped local draft storage for Game levels (System Design, Algorithm/SQL,
 * and Pattern). Keys include domain + account (or guest fallback) + level +
 * revision (+ runtime for code) so drafts never leak across accounts, and
 * legacy unscoped keys are intentionally ignored.
 */

export const CODE_MODES = new Set(['stdin_stdout', 'function', 'class_sequence', 'sql_query']);

const GAME_DRAFT_KEY_VERSION = 2;
const GAME_DRAFT_PREFIX = 'codenavi:game:draft';
const GAME_CODE_DRAFT_PREFIX = 'codenavi:game:code:draft';

function draftPart(value) {
    if (value === null || value === undefined) return '';
    return String(value).trim();
}

function encodedDraftPart(value, fallback) {
    return encodeURIComponent(draftPart(value) || fallback);
}

function gameDraftOwnerSegment(session) {
    const domainId = encodedDraftPart(session?.domainId, 'default');
    const uid = draftPart(session?.user?.id ?? session?.userId);
    return `domain:${domainId}:uid:${uid ? encodeURIComponent(uid) : 'guest'}`;
}

function buildGameDraftKey(prefix, { session, levelId, revisionId } = {}) {
    const level = draftPart(levelId);
    if (!level) return null;
    const revision = encodedDraftPart(revisionId, 'unknown');
    return `${prefix}:v${GAME_DRAFT_KEY_VERSION}:${gameDraftOwnerSegment(session)}:level:${encodeURIComponent(level)}:revision:${revision}`;
}

/**
 * Scoped localStorage key for a generic (System Design) game draft.
 * Legacy unscoped `codenavi:game:draft:<levelId>` keys have no known owner and
 * are intentionally neither read nor migrated.
 */
export function gameDraftKey(scope = {}) {
    if (!scope || typeof scope !== 'object') return null;
    return buildGameDraftKey(GAME_DRAFT_PREFIX, scope);
}

/**
 * Scoped localStorage key for an Algorithm/SQL code draft. Includes domain,
 * account (or guest fallback), level, revision and runtime. Legacy unscoped
 * keys are intentionally ignored so an unknown owner's draft never leaks.
 */
export function gameCodeDraftKey(scope = {}) {
    if (!scope || typeof scope !== 'object') return null;
    const runtime = draftPart(scope.runtimeId);
    if (!runtime) return null;
    const base = buildGameDraftKey(GAME_CODE_DRAFT_PREFIX, scope);
    return base ? `${base}:runtime:${encodeURIComponent(runtime)}` : null;
}

function resolveDraftStorage(storage) {
    if (storage !== undefined) return storage;
    try {
        return typeof localStorage !== 'undefined' ? localStorage : null;
    } catch {
        return null;
    }
}

/** Read a scoped draft; missing storage/quota/security errors degrade to null. */
export function readGameDraft(key, storage) {
    const target = resolveDraftStorage(storage);
    if (!key || !target) return null;
    try {
        const value = typeof target.getItem === 'function' ? target.getItem(key) : null;
        return typeof value === 'string' ? value : null;
    } catch {
        return null;
    }
}

/** Persist a scoped draft; storage failures never break editing. */
export function writeGameDraft(key, value, storage) {
    const target = resolveDraftStorage(storage);
    if (!key || !target) return false;
    try {
        if (typeof target.setItem !== 'function') return false;
        target.setItem(key, value);
        return true;
    } catch {
        return false;
    }
}

/** Remove a scoped draft; storage failures are reported via the boolean. */
export function removeGameDraft(key, storage) {
    const target = resolveDraftStorage(storage);
    if (!key || !target) return false;
    try {
        if (typeof target.removeItem !== 'function') return false;
        target.removeItem(key);
        return true;
    } catch {
        return false;
    }
}

/**
 * Per-level draft helper binding the initial owner scope so an account switch
 * cannot flush a previous user's buffered draft under the new user's key.
 */
export function createLevelDrafts({
    levelId,
    getRevisionId,
    getSession,
    isSessionInvalid = () => false,
    storage,
}) {
    const initialOwnerSegment = gameDraftOwnerSegment(getSession?.());
    const ownerStillMatches = () =>
        !isSessionInvalid() && gameDraftOwnerSegment(getSession?.()) === initialOwnerSegment;
    const scope = (runtimeId) => ({
        session: getSession?.(),
        levelId,
        revisionId: getRevisionId?.(),
        ...(runtimeId !== undefined ? { runtimeId } : {}),
    });

    const patternDrafts = new Map();
    const codeDrafts = new Map();

    return {
        patternDrafts,
        codeDrafts,
        ownerSegment: initialOwnerSegment,
        ownerStillMatches,
        sysDesignKey: () => gameDraftKey(scope()),
        codeKey: (runtimeId) => gameCodeDraftKey(scope(runtimeId)),
        readSysDesign: () => readGameDraft(gameDraftKey(scope()), storage),
        writeSysDesign: (json) => (ownerStillMatches() ? writeGameDraft(gameDraftKey(scope()), json, storage) : false),
        removeSysDesign: () => (ownerStillMatches() ? removeGameDraft(gameDraftKey(scope()), storage) : false),
        readCode: (runtimeId) => readGameDraft(gameCodeDraftKey(scope(runtimeId)), storage),
        writeCode: (runtimeId, value) =>
            ownerStillMatches() ? writeGameDraft(gameCodeDraftKey(scope(runtimeId)), value, storage) : false,
    };
}
