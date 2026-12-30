/**
 * Pure IDE history constants, validation, key/digest helpers, and retention model
 * (split from ./ide-history.mjs, re-exported there).
 */
import { fail, plain } from './primitives.mjs';

/** Stable reason codes for UI branches and i18n. */
export const HISTORY_CODES = Object.freeze({
    INVALID_OWNER: 'INVALID_OWNER',
    INVALID_HISTORY: 'INVALID_HISTORY',
    INVALID_SCOPE: 'INVALID_SCOPE',
    INVALID_LAYER: 'INVALID_LAYER',
    INVALID_SNAPSHOT: 'INVALID_SNAPSHOT',
    INVALID_CLOCK: 'INVALID_CLOCK',
    INVALID_NAME: 'INVALID_NAME',
    INVALID_RECORD: 'INVALID_RECORD',
    INVALID_DIGEST: 'INVALID_DIGEST',
    INVALID_TEXT: 'INVALID_TEXT',
    FORBIDDEN_OWNER: 'FORBIDDEN_OWNER',
    SNAPSHOT_TOO_LARGE: 'SNAPSHOT_TOO_LARGE',
    UNKNOWN_ENTRY: 'UNKNOWN_ENTRY',
    SUBMITTED_IMMUTABLE: 'SUBMITTED_IMMUTABLE',
    RECORD_CONFLICT: 'RECORD_CONFLICT',
    RESTORE_TO_SUBMITTED_FORBIDDEN: 'RESTORE_TO_SUBMITTED_FORBIDDEN',
    DIFF_TOO_LARGE: 'DIFF_TOO_LARGE',
});

/** Layer ids, oldest-to-newest responsibility. */
export const HISTORY_LAYERS = Object.freeze(['autosave', 'manual', 'submitted']);

/** Autosave ring depth for one (problem, revision, runtime, owner). */
export const MAX_AUTOSAVE_ENTRIES = 20;

/** Named checkpoint limit for one (problem, revision, runtime, owner). */
export const MAX_MANUAL_ENTRIES = 30;

/** Submitted copy limit for one (problem, revision, runtime, owner). */
export const MAX_SUBMITTED_ENTRIES = 50;

/** One snapshot byte bound; mirrors `MAX_SOURCE_BYTES` (primitives.cjs:24). */
export const MAX_SNAPSHOT_BYTES = 262144;

/** Byte budget for the autosave ring of one scope (8 × the snapshot bound). */
export const MAX_AUTOSAVE_BYTES = 2097152;

/** Diff refuses a side longer than this instead of truncating it silently. */
export const MAX_DIFF_LINES = 2000;

const MAX_OWNER_BYTES = 160;
export const MAX_SCOPE_ID_BYTES = 64;
const MAX_NAME_BYTES = 120;
const MAX_RECORD_ID_BYTES = 64;
const MAX_DIGEST_BYTES = 128;

const utf8Encoder = new TextEncoder();

export function utf8Bytes(text) {
    return utf8Encoder.encode(String(text)).length;
}

/**
 * FNV-1a 64-bit over UTF-16 code points: deterministic, dependency free and
 * identical in Node and the browser. Same convention as the custom-test
 * digest in `custom-tests.mjs:106-117`; it binds snapshots, it is not a secret.
 */
export function digestSource(text) {
    if (typeof text !== 'string') fail(HISTORY_CODES.INVALID_TEXT);
    let hash = 0xcbf29ce484222325n;
    const prime = 0x100000001b3n;
    const mask = 0xffffffffffffffffn;
    for (const character of text) {
        hash ^= BigInt(character.codePointAt(0));
        hash = (hash * prime) & mask;
    }
    return `fnv1a64:${hash.toString(16).padStart(16, '0')}`;
}

export function ownerOf(owner) {
    if (typeof owner !== 'string') fail(HISTORY_CODES.INVALID_OWNER);
    const value = owner.trim();
    if (!value || utf8Bytes(value) > MAX_OWNER_BYTES) fail(HISTORY_CODES.INVALID_OWNER);
    return value;
}

/**
 * Derive an owner key from the real session shape used by
 * `draftKey` in `core/state/state.mjs:86-101`: `session.domainId` plus
 * `session.user.id`. A session without a real user has no owner.
 */
export function ownerKeyOf(session) {
    if (!plain(session)) fail(HISTORY_CODES.INVALID_OWNER);
    const domainId = typeof session.domainId === 'string' ? session.domainId.trim() : '';
    const userId = session.user?.id ?? session.userId;
    if (!domainId || utf8Bytes(domainId) > MAX_SCOPE_ID_BYTES) fail(HISTORY_CODES.INVALID_OWNER);
    if (!Number.isSafeInteger(userId) || userId < 1) fail(HISTORY_CODES.INVALID_OWNER);
    return `domain:${encodeURIComponent(domainId)}:user:${userId}`;
}

export function scopeOf(scope) {
    if (!plain(scope)) fail(HISTORY_CODES.INVALID_SCOPE);
    const { problemId, revisionId, runtimeId } = scope;
    if (!Number.isSafeInteger(problemId) || problemId <= 0) fail(HISTORY_CODES.INVALID_SCOPE);
    if (typeof revisionId !== 'string' || !revisionId.trim() || utf8Bytes(revisionId) > MAX_SCOPE_ID_BYTES) {
        fail(HISTORY_CODES.INVALID_SCOPE);
    }
    if (typeof runtimeId !== 'string' || !runtimeId.trim() || utf8Bytes(runtimeId) > MAX_SCOPE_ID_BYTES) {
        fail(HISTORY_CODES.INVALID_SCOPE);
    }
    return Object.freeze({
        problemId,
        revisionId: revisionId.trim(),
        runtimeId: runtimeId.trim(),
    });
}

/** Storage key for one layer scope: problem + revision + runtime (no language). */
export function historyScopeKey(scope) {
    const safe = scopeOf(scope);
    return `problem:${safe.problemId}:rev:${safe.revisionId}:runtime:${safe.runtimeId}`;
}

export function clockOf(now) {
    if (!Number.isSafeInteger(now) || now < 0) fail(HISTORY_CODES.INVALID_CLOCK);
    return now;
}

export function digestOf(value) {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string' || !value.trim() || utf8Bytes(value) > MAX_DIGEST_BYTES) {
        fail(HISTORY_CODES.INVALID_DIGEST);
    }
    return value.trim();
}

export function layerOf(value, fallback = 'autosave') {
    const layer = value === undefined || value === null ? fallback : value;
    if (!HISTORY_LAYERS.includes(layer)) fail(HISTORY_CODES.INVALID_LAYER, { layer });
    return layer;
}

export function nameOf(value) {
    if (typeof value !== 'string') fail(HISTORY_CODES.INVALID_NAME);
    const name = value.trim();
    if (!name || utf8Bytes(name) > MAX_NAME_BYTES || /[\u0000-\u001f]/u.test(name)) {
        fail(HISTORY_CODES.INVALID_NAME);
    }
    return name;
}

export function recordIdOf(value) {
    if (typeof value !== 'string') fail(HISTORY_CODES.INVALID_RECORD);
    const recordId = value.trim();
    if (!recordId || utf8Bytes(recordId) > MAX_RECORD_ID_BYTES || /[\u0000-\u001f]/u.test(recordId)) {
        fail(HISTORY_CODES.INVALID_RECORD);
    }
    return recordId;
}

export function generationOf(value) {
    if (!Number.isSafeInteger(value) || value < 0) fail(HISTORY_CODES.INVALID_RECORD);
    return value;
}

export function sourceOf(value) {
    if (typeof value !== 'string') fail(HISTORY_CODES.INVALID_SNAPSHOT);
    const bytes = utf8Bytes(value);
    if (bytes > MAX_SNAPSHOT_BYTES) {
        fail(HISTORY_CODES.SNAPSHOT_TOO_LARGE, { bytes, limit: MAX_SNAPSHOT_BYTES });
    }
    return value;
}

export function assertHistory(history) {
    if (!plain(history) || history.v !== 1 || !Number.isSafeInteger(history.seq) || history.seq < 0) {
        fail(HISTORY_CODES.INVALID_HISTORY);
    }
    if (typeof history.owner !== 'string' || !history.owner) fail(HISTORY_CODES.INVALID_HISTORY);
    if (!Array.isArray(history.entries)) fail(HISTORY_CODES.INVALID_HISTORY);
    return history;
}

export function assertOwnerMatch(history, owner) {
    if (ownerOf(owner) !== history.owner) fail(HISTORY_CODES.FORBIDDEN_OWNER);
}

export function freezeHistory(owner, seq, entries) {
    return Object.freeze({ v: 1, owner, seq, entries: Object.freeze(entries) });
}

export function makeEntry({
    id,
    seq,
    layer,
    owner,
    scope,
    source,
    name,
    recordId,
    generation,
    customTestsDigest,
    now,
    sourceDigest,
    origin,
}) {
    const key = historyScopeKey(scope);
    const bytes = utf8Bytes(source);
    if (bytes > MAX_SNAPSHOT_BYTES) {
        fail(HISTORY_CODES.SNAPSHOT_TOO_LARGE, { bytes, limit: MAX_SNAPSHOT_BYTES });
    }
    return Object.freeze({
        id,
        seq,
        layer,
        owner,
        scope,
        scopeKey: key,
        source,
        bytes,
        sourceDigest: digestOf(sourceDigest) ?? digestSource(source),
        name,
        recordId,
        generation,
        customTestsDigest,
        createdAt: now,
        origin,
    });
}

/** A new, empty history owned by exactly one account session key. */
export function createHistory(owner) {
    return freezeHistory(ownerOf(owner), 0, []);
}

export function layerEntries(entries, key, layer) {
    return entries.filter((entry) => entry.layer === layer && entry.scopeKey === key);
}

/**
 * Retention for one layer of one scope. Entries are stored in insertion order,
 * so the eviction order is explicit and deterministic: drop the OLDEST entries
 * first (by insertion time, whatever their size), then keep dropping the oldest
 * survivors until the byte budget is met. Size never decides who leaves: an
 * ancient 10-byte autosave leaves before a newer 256 KiB snapshot, and the
 * newest snapshots are always the last to go.
 */
export function applyRetention(entries, key, layer) {
    const cap =
        layer === 'autosave'
            ? MAX_AUTOSAVE_ENTRIES
            : layer === 'manual'
              ? MAX_MANUAL_ENTRIES
              : MAX_SUBMITTED_ENTRIES;
    const mine = layerEntries(entries, key, layer);
    let drop = mine.length > cap ? mine.length - cap : 0;
    if (layer === 'autosave') {
        let total = mine.slice(drop).reduce((sum, entry) => sum + entry.bytes, 0);
        while (total > MAX_AUTOSAVE_BYTES && drop < mine.length - 1) {
            total -= mine[drop].bytes;
            drop += 1;
        }
    }
    if (drop === 0) return entries;
    const victims = new Set(mine.slice(0, drop).map((entry) => entry.id));
    return entries.filter((entry) => !victims.has(entry.id));
}
