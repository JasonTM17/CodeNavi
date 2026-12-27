/**
 * Pure contract for the IDE history panel (plan F1, row `Lịch sử`).
 *
 * Three separate layers per (problem, revision, runtime) and per owner:
 *  - `autosave`: a bounded ring of automatic snapshots (last 20, plus a 2 MiB
 *    byte budget for that scope). Oldest autosaves are evicted first.
 *  - `manual`: named checkpoints the learner saved on purpose. A full layer
 *    evicts its oldest checkpoint first.
 *  - `submitted`: immutable copies tied to a server `recordId` + `generation`.
 *    Neither autosave nor restore ever rewrites one, and no written layer
 *    evicts another: each layer has its own retention rule.
 *
 * Owner scoping is the isolation boundary on a shared machine: every read
 * takes `owner`, and a history that belongs to someone else returns nothing.
 * Writes from a non-owner throw `FORBIDDEN_OWNER` instead of touching data.
 *
 * Snapshot text is bounded by `MAX_SNAPSHOT_BYTES = 262144`, which mirrors
 * `MAX_SOURCE_BYTES` in `apps/api/src/domain/validation/primitives.cjs:24`
 * (also `executor.ts:89`), so a snapshot the editor can hold is a snapshot the
 * judge would accept, and no oversized copy is ever stored locally.
 *
 * `digestSource` is the same FNV-1a 64-bit convention as
 * `apps/web/src/domain/custom-tests.mjs:106-117` (text digest only; the custom
 * test module still owns its canonical case/snapshot digest, which this module
 * never recomputes). `customTestsDigest` is carried through verbatim so a
 * submitted copy stays bound to the exact ordered case list that produced it
 * (the history binding already shipped in `custom-tests.mjs`).
 *
 * The clock is injected (`now`, epoch milliseconds) on every write; this module
 * never reads `Date.now()`. No DOM, no storage, no fetch, no clock read: safe
 * in Node tests and in the browser.
 */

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
const MAX_SCOPE_ID_BYTES = 64;
const MAX_NAME_BYTES = 120;
const MAX_RECORD_ID_BYTES = 64;
const MAX_DIGEST_BYTES = 128;

function fail(code, details = null) {
    const error = new Error(code);
    error.code = code;
    if (details) Object.assign(error, details);
    throw error;
}

function plain(value) {
    return (
        value !== null &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        [Object.prototype, null].includes(Object.getPrototypeOf(value))
    );
}

const utf8Encoder = new TextEncoder();

function utf8Bytes(text) {
    return utf8Encoder.encode(String(text)).length;
}

function deepFreeze(value) {
    if (Array.isArray(value)) {
        for (const item of value) deepFreeze(item);
        return Object.freeze(value);
    }
    if (plain(value)) {
        for (const child of Object.values(value)) deepFreeze(child);
        return Object.freeze(value);
    }
    return value;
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

function ownerOf(owner) {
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

function scopeOf(scope) {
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

function clockOf(now) {
    if (!Number.isSafeInteger(now) || now < 0) fail(HISTORY_CODES.INVALID_CLOCK);
    return now;
}

function digestOf(value) {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string' || !value.trim() || utf8Bytes(value) > MAX_DIGEST_BYTES) {
        fail(HISTORY_CODES.INVALID_DIGEST);
    }
    return value.trim();
}

function layerOf(value, fallback = 'autosave') {
    const layer = value === undefined || value === null ? fallback : value;
    if (!HISTORY_LAYERS.includes(layer)) fail(HISTORY_CODES.INVALID_LAYER, { layer });
    return layer;
}

function nameOf(value) {
    if (typeof value !== 'string') fail(HISTORY_CODES.INVALID_NAME);
    const name = value.trim();
    if (!name || utf8Bytes(name) > MAX_NAME_BYTES || /[\u0000-\u001f]/u.test(name)) {
        fail(HISTORY_CODES.INVALID_NAME);
    }
    return name;
}

function recordIdOf(value) {
    if (typeof value !== 'string') fail(HISTORY_CODES.INVALID_RECORD);
    const recordId = value.trim();
    if (!recordId || utf8Bytes(recordId) > MAX_RECORD_ID_BYTES || /[\u0000-\u001f]/u.test(recordId)) {
        fail(HISTORY_CODES.INVALID_RECORD);
    }
    return recordId;
}

function generationOf(value) {
    if (!Number.isSafeInteger(value) || value < 0) fail(HISTORY_CODES.INVALID_RECORD);
    return value;
}

function sourceOf(value) {
    if (typeof value !== 'string') fail(HISTORY_CODES.INVALID_SNAPSHOT);
    const bytes = utf8Bytes(value);
    if (bytes > MAX_SNAPSHOT_BYTES) {
        fail(HISTORY_CODES.SNAPSHOT_TOO_LARGE, { bytes, limit: MAX_SNAPSHOT_BYTES });
    }
    return value;
}

function assertHistory(history) {
    if (!plain(history) || history.v !== 1 || !Number.isSafeInteger(history.seq) || history.seq < 0) {
        fail(HISTORY_CODES.INVALID_HISTORY);
    }
    if (typeof history.owner !== 'string' || !history.owner) fail(HISTORY_CODES.INVALID_HISTORY);
    if (!Array.isArray(history.entries)) fail(HISTORY_CODES.INVALID_HISTORY);
    return history;
}

function assertOwnerMatch(history, owner) {
    if (ownerOf(owner) !== history.owner) fail(HISTORY_CODES.FORBIDDEN_OWNER);
}

function freezeHistory(owner, seq, entries) {
    return Object.freeze({ v: 1, owner, seq, entries: Object.freeze(entries) });
}

function makeEntry({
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

function layerEntries(entries, key, layer) {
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
function applyRetention(entries, key, layer) {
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

/**
 * Record one automatic snapshot. Identical content on the same scope is a
 * no-op (the editor debounce already does this), so typing does not flood
 * the ring. The ring keeps the newest `MAX_AUTOSAVE_ENTRIES` snapshots and
 * stays inside `MAX_AUTOSAVE_BYTES`, evicting the oldest first.
 */
export function recordAutosave(history, { owner, scope, source, now, sourceDigest } = {}) {
    assertHistory(history);
    assertOwnerMatch(history, owner);
    const safeScope = scopeOf(scope);
    const text = sourceOf(source);
    const digest = digestOf(sourceDigest) ?? digestSource(text);
    const key = historyScopeKey(safeScope);
    const mine = layerEntries(history.entries, key, 'autosave');
    const latest = mine.length ? mine[mine.length - 1] : null;
    if (latest && latest.source === text && latest.sourceDigest === digest) return history;
    const seq = history.seq + 1;
    const entry = makeEntry({
        id: `entry-${seq}`,
        seq,
        layer: 'autosave',
        owner: history.owner,
        scope: safeScope,
        source: text,
        name: null,
        recordId: null,
        generation: null,
        customTestsDigest: null,
        now: clockOf(now),
        sourceDigest: digest,
        origin: null,
    });
    const entries = applyRetention([...history.entries, entry], key, 'autosave');
    return freezeHistory(history.owner, seq, entries);
}

/** Save one named checkpoint. A full manual layer evicts its oldest entry. */
export function saveCheckpoint(history, { owner, scope, name, source, now, sourceDigest } = {}) {
    assertHistory(history);
    assertOwnerMatch(history, owner);
    const safeScope = scopeOf(scope);
    const label = nameOf(name);
    const text = sourceOf(source);
    const key = historyScopeKey(safeScope);
    const seq = history.seq + 1;
    const entry = makeEntry({
        id: `entry-${seq}`,
        seq,
        layer: 'manual',
        owner: history.owner,
        scope: safeScope,
        source: text,
        name: label,
        recordId: null,
        generation: null,
        customTestsDigest: null,
        now: clockOf(now),
        sourceDigest,
        origin: null,
    });
    const entries = applyRetention([...history.entries, entry], key, 'manual');
    return freezeHistory(history.owner, seq, entries);
}

/**
 * Record the immutable local copy of one server submission. `recordId` +
 * `generation` come from the public record projection
 * (`apps/api/src/domain/validation/projection.cjs:192-203`). Re-recording the
 * same record is idempotent and never rewrites the stored copy; a different
 * source for one `recordId` is a conflict, not an edit.
 */
export function recordSubmitted(
    history,
    {
        owner,
        scope,
        source,
        recordId,
        generation,
        now,
        sourceDigest,
        customTestsDigest = null,
    } = {},
) {
    assertHistory(history);
    assertOwnerMatch(history, owner);
    const safeScope = scopeOf(scope);
    const text = sourceOf(source);
    const id = recordIdOf(recordId);
    const gen = generationOf(generation);
    const cases = digestOf(customTestsDigest);
    const key = historyScopeKey(safeScope);
    const digest = digestOf(sourceDigest) ?? digestSource(text);
    const existing = history.entries.find(
        (entry) => entry.layer === 'submitted' && entry.recordId === id,
    );
    if (existing) {
        if (existing.scopeKey !== key || existing.sourceDigest !== digest) {
            fail(HISTORY_CODES.RECORD_CONFLICT, { recordId: id });
        }
        return history;
    }
    const seq = history.seq + 1;
    const entry = makeEntry({
        id: `entry-${seq}`,
        seq,
        layer: 'submitted',
        owner: history.owner,
        scope: safeScope,
        source: text,
        name: null,
        recordId: id,
        generation: gen,
        customTestsDigest: cases,
        now: clockOf(now),
        sourceDigest: digest,
        origin: null,
    });
    const entries = applyRetention([...history.entries, entry], key, 'submitted');
    return freezeHistory(history.owner, seq, entries);
}

/** Reads return nothing for another owner: a shared browser never leaks drafts. */
export function listEntries(history, { owner, scope, layer } = {}) {
    assertHistory(history);
    if (ownerOf(owner) !== history.owner) return Object.freeze([]);
    const safeScope = scopeOf(scope);
    const safeLayer = layerOf(layer, 'autosave');
    const key = historyScopeKey(safeScope);
    const mine = layerEntries(history.entries, key, safeLayer);
    return Object.freeze(mine.slice().reverse());
}

/** All three layers of one scope, newest first inside each layer. */
export function listLayers(history, { owner, scope } = {}) {
    assertHistory(history);
    if (ownerOf(owner) !== history.owner) {
        return Object.freeze({
            autosave: Object.freeze([]),
            manual: Object.freeze([]),
            submitted: Object.freeze([]),
        });
    }
    const safeScope = scopeOf(scope);
    const key = historyScopeKey(safeScope);
    const byLayer = (layer) => Object.freeze(layerEntries(history.entries, key, layer).slice().reverse());
    return Object.freeze({
        autosave: byLayer('autosave'),
        manual: byLayer('manual'),
        submitted: byLayer('submitted'),
    });
}

/** Select one exact version by id. Another owner, or an unknown id, gets null. */
export function selectEntry(history, { owner, entryId } = {}) {
    assertHistory(history);
    if (ownerOf(owner) !== history.owner) return null;
    if (typeof entryId !== 'string' || !entryId.trim()) return null;
    return history.entries.find((entry) => entry.id === entryId.trim()) ?? null;
}

/** Delete an autosave or checkpoint. A submitted copy belongs to the record. */
export function deleteEntry(history, { owner, entryId } = {}) {
    assertHistory(history);
    assertOwnerMatch(history, owner);
    const target = selectEntry(history, { owner, entryId });
    if (!target) fail(HISTORY_CODES.UNKNOWN_ENTRY, { entryId });
    if (target.layer === 'submitted') fail(HISTORY_CODES.SUBMITTED_IMMUTABLE, { entryId });
    return freezeHistory(
        history.owner,
        history.seq,
        history.entries.filter((entry) => entry.id !== target.id),
    );
}

/**
 * Delete local drafts for one problem + revision across every runtime.
 * Submitted copies stay: they mirror server records and are not drafts.
 */
export function clearDraft(history, { owner, problemId, revisionId } = {}) {
    assertHistory(history);
    assertOwnerMatch(history, owner);
    if (!Number.isSafeInteger(problemId) || problemId <= 0) fail(HISTORY_CODES.INVALID_SCOPE);
    if (typeof revisionId !== 'string' || !revisionId.trim() || utf8Bytes(revisionId) > MAX_SCOPE_ID_BYTES) {
        fail(HISTORY_CODES.INVALID_SCOPE);
    }
    const revision = revisionId.trim();
    const kept = history.entries.filter(
        (entry) =>
            entry.layer === 'submitted' ||
            entry.scope.problemId !== problemId ||
            entry.scope.revisionId !== revision,
    );
    if (kept.length === history.entries.length) return history;
    return freezeHistory(history.owner, history.seq, kept);
}

/**
 * Restore any version as a NEW entry: a new id, the injected timestamp and an
 * `origin` pointer to the exact source entry. The source entry is never
 * modified, and a submitted record is never rewritten (the caller only gets a
 * fresh local draft). `layer: 'submitted'` is refused: contracts come from the
 * server, not from the editor.
 */
export function restoreAsNew(snapshot, { now, layer, id = null, seq = null } = {}) {
    if (!plain(snapshot)) fail(HISTORY_CODES.INVALID_SNAPSHOT);
    if (!HISTORY_LAYERS.includes(snapshot.layer)) fail(HISTORY_CODES.INVALID_LAYER);
    const targetLayer = layerOf(layer, snapshot.layer === 'manual' ? 'manual' : 'autosave');
    if (targetLayer === 'submitted') fail(HISTORY_CODES.RESTORE_TO_SUBMITTED_FORBIDDEN);
    const owner = ownerOf(snapshot.owner);
    const scope = scopeOf(snapshot.scope);
    const text = sourceOf(snapshot.source);
    const instant = clockOf(now);
    const digest = digestOf(snapshot.sourceDigest) ?? digestSource(text);
    const originId = typeof snapshot.id === 'string' && snapshot.id ? snapshot.id : null;
    const entryId =
        id ??
        `restore:${instant}:${digestSource(`${originId}\n${snapshot.layer}\n${targetLayer}\n${digest}`).slice(-12)}`;
    return makeEntry({
        id: entryId,
        seq: Number.isSafeInteger(seq) ? seq : null,
        layer: targetLayer,
        owner,
        scope,
        source: text,
        name: targetLayer === 'manual' ? (snapshot.name ?? null) : null,
        recordId: snapshot.recordId ?? null,
        generation: snapshot.generation ?? null,
        customTestsDigest: snapshot.customTestsDigest ?? null,
        now: instant,
        sourceDigest: digest,
        origin: Object.freeze({ id: originId, layer: snapshot.layer }),
    });
}

/** Insert the result of `restoreAsNew` into the history without touching the origin. */
export function restoreEntry(history, { owner, entryId, now, layer } = {}) {
    assertHistory(history);
    assertOwnerMatch(history, owner);
    const source = selectEntry(history, { owner, entryId });
    if (!source) fail(HISTORY_CODES.UNKNOWN_ENTRY, { entryId });
    const seq = history.seq + 1;
    const entry = restoreAsNew(source, { now, layer, id: `entry-${seq}`, seq });
    const entries = applyRetention([...history.entries, entry], entry.scopeKey, entry.layer);
    return freezeHistory(history.owner, seq, entries);
}

/**
 * Opening a problem whose revision moved forward must ask before replacing a
 * real local draft. It asks only when a draft exists on a different revision;
 * same revision, missing draft or unknown revision ids never prompt.
 */
export function requiresDraftConfirmation({ draftRevisionId, nextRevisionId, hasDraft } = {}) {
    if (hasDraft !== true) return false;
    if (typeof draftRevisionId !== 'string' || !draftRevisionId.trim()) return false;
    if (typeof nextRevisionId !== 'string' || !nextRevisionId.trim()) return false;
    return draftRevisionId.trim() !== nextRevisionId.trim();
}

function splitLines(text) {
    return text.replace(/\r\n/g, '\n').split('\n');
}

function diffText(name, value) {
    if (typeof value !== 'string') fail(HISTORY_CODES.INVALID_TEXT, { side: name });
    return splitLines(value);
}

/**
 * Deterministic line diff (LCS, delete-before-add tie-break, matching
 * `computeLineDiff` in `components/diff-view.mjs:19-63`).
 *
 * Returns 1-based line numbers: `added`/`removed` are lists of
 * `{ line, text }`, and every hunk carries `fromStart`/`fromCount` on the left
 * side and `toStart`/`toCount` on the right side. `editedLines` is the exact
 * number of edited lines on each side. Identical text returns empty lists.
 * Inputs above `MAX_DIFF_LINES` per side are refused with `DIFF_TOO_LARGE`
 * rather than silently truncated, so a displayed diff is never a partial lie.
 */
export function diffVersions(left, right) {
    const a = diffText('left', left);
    const b = diffText('right', right);
    if (a.length > MAX_DIFF_LINES || b.length > MAX_DIFF_LINES) {
        fail(HISTORY_CODES.DIFF_TOO_LARGE, {
            limit: MAX_DIFF_LINES,
            leftLines: a.length,
            rightLines: b.length,
        });
    }
    const n = a.length;
    const m = b.length;
    const stride = m + 1;
    const dp = new Uint32Array((n + 1) * stride);
    for (let i = n - 1; i >= 0; i -= 1) {
        for (let j = m - 1; j >= 0; j -= 1) {
            dp[i * stride + j] =
                a[i] === b[j]
                    ? dp[(i + 1) * stride + j + 1] + 1
                    : Math.max(dp[(i + 1) * stride + j], dp[i * stride + j + 1]);
        }
    }
    const rows = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
        if (a[i] === b[j]) {
            rows.push({ type: 'same', text: a[i], leftLine: i + 1, rightLine: j + 1 });
            i += 1;
            j += 1;
        } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
            rows.push({ type: 'del', text: a[i], leftLine: i + 1, rightLine: null });
            i += 1;
        } else {
            rows.push({ type: 'add', text: b[j], leftLine: null, rightLine: j + 1 });
            j += 1;
        }
    }
    while (i < n) {
        rows.push({ type: 'del', text: a[i], leftLine: i + 1, rightLine: null });
        i += 1;
    }
    while (j < m) {
        rows.push({ type: 'add', text: b[j], leftLine: null, rightLine: j + 1 });
        j += 1;
    }

    const added = [];
    const removed = [];
    const hunks = [];
    let hunk = null;
    let lastLeft = 0;
    let lastRight = 0;
    for (const row of rows) {
        if (row.type !== 'same') {
            if (!hunk) {
                hunk = {
                    rows: [],
                    fromStart: lastLeft + 1,
                    fromCount: 0,
                    toStart: lastRight + 1,
                    toCount: 0,
                };
            }
            if (row.type === 'del') {
                if (hunk.fromCount === 0) hunk.fromStart = row.leftLine;
                hunk.fromCount += 1;
                removed.push({ line: row.leftLine, text: row.text });
            } else if (row.type === 'add') {
                if (hunk.toCount === 0) hunk.toStart = row.rightLine;
                hunk.toCount += 1;
                added.push({ line: row.rightLine, text: row.text });
            }
            hunk.rows.push({
                type: row.type,
                text: row.text,
                leftLine: row.leftLine,
                rightLine: row.rightLine,
            });
        } else {
            if (hunk) {
                hunks.push(hunk);
                hunk = null;
            }
            lastLeft = row.leftLine;
            lastRight = row.rightLine;
        }
    }
    if (hunk) hunks.push(hunk);

    return deepFreeze({
        added,
        removed,
        hunks,
        leftLines: n,
        rightLines: m,
        editedLines: { left: removed.length, right: added.length },
        identical: added.length === 0 && removed.length === 0,
    });
}
