/**
 * Pure contract for the IDE "Test tự nhập" panel (plan F1, row `Test tự nhập`).
 *
 * The list is ordered per (problem, revision, runtime, language); every
 * operation returns a new deeply frozen list so a caller can never mutate a
 * snapshot that a running case result is bound to. No DOM, no fetch, no
 * storage: safe to run in Node tests and in the browser.
 *
 * The numbers here are the ones the judge already enforces:
 *  - `MAX_CUSTOM_INPUT_BYTES` mirrors `CUSTOM_RUN_LIMITS.inputBytes` in
 *    `packages/judge-algorithm/src/custom-run.ts` and the 65536 byte bound in
 *    `apps/api/src/domain/validation/primitives.cjs` `normalizeCustomInput`.
 *    `tests/e2e/custom-tests.test.mjs` asserts the two values stay equal.
 *  - `MAX_PENDING_CUSTOM_RUNS` mirrors the default `maxPendingPerUser` of
 *    `apps/api/src/contexts/submission/service/submission-context.ts:244`.
 *
 * A custom run result can never be official: the verdict allowlist is
 * `CUSTOM_RUN_VERDICTS`, and `attachResult` writes `official: false` and
 * `affectsScore: false` itself, so a caller cannot opt in.
 */

/** Real custom-input byte budget, before JSON framing (see the module doc). */
export const MAX_CUSTOM_INPUT_BYTES = 65536;

/** Per-user pending queue budget the admission lock already applies. */
export const MAX_PENDING_CUSTOM_RUNS = 10;

/** Completed custom runs carry no verdict; failures reuse the graded codes. */
export const CUSTOM_RUN_VERDICTS = Object.freeze([null, 'CE', 'RE', 'TLE', 'MLE', 'OLE', 'SE']);

/** Reason codes returned before a run is sent. Stable for UI branches and i18n. */
export const CUSTOM_TEST_CODES = Object.freeze({
    INVALID_SCOPE: 'INVALID_SCOPE',
    INVALID_CASE_NAME: 'INVALID_CASE_NAME',
    INVALID_CASE_INPUT: 'INVALID_CASE_INPUT',
    CUSTOM_CASE_TOO_LARGE: 'CUSTOM_CASE_TOO_LARGE',
    UNKNOWN_CASE: 'UNKNOWN_CASE',
    NO_CASES: 'NO_CASES',
    SELECTION_EMPTY: 'SELECTION_EMPTY',
    UNKNOWN_SELECTION: 'UNKNOWN_SELECTION',
    INVALID_PENDING: 'INVALID_PENDING',
    PENDING_LIMIT: 'PENDING_LIMIT',
    STALE_SNAPSHOT: 'STALE_SNAPSHOT',
    MISSING_SOURCE_DIGEST: 'MISSING_SOURCE_DIGEST',
    CASE_INPUT_MISMATCH: 'CASE_INPUT_MISMATCH',
    OFFICIAL_VERDICT_REJECTED: 'OFFICIAL_VERDICT_REJECTED',
    INVALID_RUN_RESULT: 'INVALID_RUN_RESULT',
});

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

/** Canonical JSON: sorted keys, stable number text, signed zero preserved. */
function canonicalJson(value) {
    if (value === null) return 'null';
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) fail(CUSTOM_TEST_CODES.INVALID_CASE_INPUT);
        return Object.is(value, -0) ? '-0' : JSON.stringify(value);
    }
    if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
    if (Array.isArray(value)) {
        return `[${value.map((item) => (item === undefined ? 'null' : canonicalJson(item))).join(',')}]`;
    }
    if (plain(value)) {
        const keys = Object.keys(value)
            .filter((key) => value[key] !== undefined)
            .sort();
        return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
    }
    fail(CUSTOM_TEST_CODES.INVALID_CASE_INPUT);
    return '';
}

/**
 * Bytes the judge counts for a custom-input value: the canonical JSON envelope,
 * which is exactly what `normalizeCustomInput` bounds at 65536 bytes.
 */
export function inputBytes(input) {
    try {
        return utf8Bytes(canonicalJson(input));
    } catch {
        fail(CUSTOM_TEST_CODES.INVALID_CASE_INPUT);
        return 0;
    }
}

function digestText(text) {
    // FNV-1a 64-bit: deterministic, dependency free, and identical in Node and
    // the browser (BigInt only). This binds snapshots; it is not a secret.
    let hash = 0xcbf29ce484222325n;
    const prime = 0x100000001b3n;
    const mask = 0xffffffffffffffffn;
    for (const character of text) {
        hash ^= BigInt(character.codePointAt(0));
        hash = (hash * prime) & mask;
    }
    return `fnv1a64:${hash.toString(16).padStart(16, '0')}`;
}

function cloneInput(input) {
    try {
        return deepFreeze(JSON.parse(canonicalJson(input)));
    } catch {
        fail(CUSTOM_TEST_CODES.INVALID_CASE_INPUT);
        return null;
    }
}

/** Stored case input is deeply frozen: a renderer cannot edit a bound snapshot. */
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

function scopeOf(scope) {
    if (!plain(scope)) fail(CUSTOM_TEST_CODES.INVALID_SCOPE);
    const { problemId, revisionId, runtimeId, language } = scope;
    if (!Number.isSafeInteger(problemId) || problemId <= 0) fail(CUSTOM_TEST_CODES.INVALID_SCOPE);
    if (typeof revisionId !== 'string' || !revisionId.trim() || utf8Bytes(revisionId) > 64) {
        fail(CUSTOM_TEST_CODES.INVALID_SCOPE);
    }
    if (typeof runtimeId !== 'string' || !runtimeId.trim() || utf8Bytes(runtimeId) > 64) {
        fail(CUSTOM_TEST_CODES.INVALID_SCOPE);
    }
    if (typeof language !== 'string' || !language.trim() || utf8Bytes(language) > 64) {
        fail(CUSTOM_TEST_CODES.INVALID_SCOPE);
    }
    return Object.freeze({
        problemId,
        revisionId: revisionId.trim(),
        runtimeId: runtimeId.trim(),
        language: language.trim(),
    });
}

/** Storage/handoff key for one ordered list: problem + revision + runtime + language. */
export function listKey(scope) {
    const safe = scopeOf(scope);
    return `problem:${safe.problemId}:rev:${safe.revisionId}:runtime:${safe.runtimeId}:lang:${safe.language}`;
}

function normalizeName(value) {
    if (typeof value !== 'string') fail(CUSTOM_TEST_CODES.INVALID_CASE_NAME);
    const name = value.trim();
    if (!name || utf8Bytes(name) > 120 || /[\u0000-\u001f]/u.test(name)) {
        fail(CUSTOM_TEST_CODES.INVALID_CASE_NAME);
    }
    return name;
}

function freezeCase(caseValue) {
    Object.freeze(caseValue);
    return caseValue;
}

function freezeList(scope, seq, cases) {
    Object.freeze(cases);
    return Object.freeze({ key: listKey(scope), scope, seq, cases });
}

function casesOf(list) {
    if (list && Array.isArray(list.cases)) return list.cases;
    if (Array.isArray(list)) return list;
    return [];
}

function findIndex(list, caseId) {
    if (typeof caseId !== 'string' || !caseId) fail(CUSTOM_TEST_CODES.UNKNOWN_CASE);
    const index = casesOf(list).findIndex((item) => item.id === caseId);
    if (index < 0) fail(CUSTOM_TEST_CODES.UNKNOWN_CASE, { caseId });
    return index;
}

/** A new empty ordered list scoped to (problem, revision, runtime, language). */
export function createList(scope) {
    return freezeList(scopeOf(scope), 0, []);
}

/** Append one case. The id is stable across renames, moves and duplicate copies. */
export function addCase(list, { name, input }) {
    if (!list || typeof list !== 'object') fail(CUSTOM_TEST_CODES.INVALID_SCOPE);
    const label = normalizeName(name);
    const snapshotInput = cloneInput(input);
    const bytes = inputBytes(snapshotInput);
    if (bytes > MAX_CUSTOM_INPUT_BYTES) {
        fail(CUSTOM_TEST_CODES.CUSTOM_CASE_TOO_LARGE, {
            bytes,
            limit: MAX_CUSTOM_INPUT_BYTES,
        });
    }
    const seq = Number.isSafeInteger(list.seq) ? list.seq + 1 : casesOf(list).length + 1;
    const next = freezeCase({
        id: `case-${seq}`,
        name: label,
        input: snapshotInput,
        inputDigest: digestText(canonicalJson({ v: 1, input: snapshotInput })),
        bytes,
    });
    return freezeList(list.scope, seq, [...casesOf(list), next]);
}

export function renameCase(list, caseId, name) {
    const index = findIndex(list, caseId);
    const label = normalizeName(name);
    const cases = casesOf(list).slice();
    cases[index] = freezeCase({ ...cases[index], name: label });
    return freezeList(list.scope, list.seq ?? cases.length, cases);
}

/** Duplicate in place (right after the source) so a learner keeps the original order. */
export function duplicateCase(list, caseId) {
    const index = findIndex(list, caseId);
    const seq = Number.isSafeInteger(list.seq) ? list.seq + 1 : casesOf(list).length + 1;
    const source = casesOf(list)[index];
    const copy = freezeCase({
        id: `case-${seq}`,
        name: source.name,
        input: source.input,
        inputDigest: source.inputDigest,
        bytes: source.bytes,
    });
    const cases = casesOf(list).slice();
    cases.splice(index + 1, 0, copy);
    return freezeList(list.scope, seq, cases);
}

export function moveCase(list, caseId, direction) {
    if (direction !== 'up' && direction !== 'down') fail(CUSTOM_TEST_CODES.INVALID_CASE_INPUT);
    const index = findIndex(list, caseId);
    const target = direction === 'up' ? index - 1 : index + 1;
    if (target < 0 || target >= casesOf(list).length) return list;
    const cases = casesOf(list).slice();
    const [moved] = cases.splice(index, 1);
    cases.splice(target, 0, moved);
    return freezeList(list.scope, list.seq ?? cases.length, cases);
}

export function deleteCase(list, caseId) {
    const index = findIndex(list, caseId);
    const cases = casesOf(list).slice();
    cases.splice(index, 1);
    return freezeList(list.scope, list.seq ?? cases.length, cases);
}

function frozenCaseDigests(cases) {
    const digests = {};
    for (const item of cases) {
        digests[item.id] = digestText(canonicalJson({ v: 1, input: item.input }));
    }
    return Object.freeze(digests);
}

/**
 * Canonical snapshot binding the exact ordered case list together with the user
 * source digest. Names are presentational and deliberately excluded, so a
 * rename does not invalidate a run that already started.
 */
export function snapshotOf(list, { sourceDigest } = {}) {
    const cases = casesOf(list).map((item) =>
        freezeCase({
            id: item.id,
            name: item.name,
            input: item.input,
            inputDigest: item.inputDigest,
            bytes: item.bytes,
        }),
    );
    const caseDigests = frozenCaseDigests(cases);
    const material = {
        v: 1,
        cases: cases.map((item) => ({ id: item.id, digest: caseDigests[item.id] })),
        sourceDigest: typeof sourceDigest === 'string' && sourceDigest ? sourceDigest : null,
    };
    return Object.freeze({
        version: 1,
        digest: digestText(canonicalJson(material)),
        caseIds: Object.freeze(cases.map((item) => item.id)),
        caseDigests,
        caseCount: cases.length,
        sourceDigest: material.sourceDigest,
    });
}

function boundedNumber(value, max) {
    if (value === undefined) return 0;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) return 0;
    return value;
}

/**
 * Bind one run result to a case and to the snapshot that produced it. A stale
 * list (any edit or reorder), an unknown/stale case, a missing source digest,
 * or an official verdict is refused before the caller can render it.
 */
export function attachResult(list, snapshot, runResult) {
    if (!plain(snapshot) || typeof snapshot.digest !== 'string' || !plain(snapshot.caseDigests)) {
        fail(CUSTOM_TEST_CODES.STALE_SNAPSHOT);
    }
    if (typeof snapshot.sourceDigest !== 'string' || !snapshot.sourceDigest) {
        fail(CUSTOM_TEST_CODES.MISSING_SOURCE_DIGEST);
    }
    const current = snapshotOf(list, { sourceDigest: snapshot.sourceDigest });
    if (current.digest !== snapshot.digest) fail(CUSTOM_TEST_CODES.STALE_SNAPSHOT);
    if (!plain(runResult)) fail(CUSTOM_TEST_CODES.INVALID_RUN_RESULT);
    const { caseId, verdict } = runResult;
    const index = casesOf(list).findIndex((item) => item.id === caseId);
    if (index < 0) fail(CUSTOM_TEST_CODES.UNKNOWN_CASE, { caseId });
    if (!CUSTOM_RUN_VERDICTS.includes(verdict)) {
        fail(CUSTOM_TEST_CODES.OFFICIAL_VERDICT_REJECTED, { verdict });
    }
    if (snapshot.caseDigests[caseId] !== current.caseDigests[caseId]) {
        fail(CUSTOM_TEST_CODES.CASE_INPUT_MISMATCH, { caseId });
    }
    const completed = verdict === null;
    if (completed !== (runResult.executionStatus === 'completed')) {
        fail(CUSTOM_TEST_CODES.INVALID_RUN_RESULT);
    }
    const reasonCode =
        typeof runResult.reasonCode === 'string' && /^[A-Z0-9_]{1,64}$/.test(runResult.reasonCode)
            ? runResult.reasonCode
            : completed
              ? 'CUSTOM_RUN_COMPLETED'
              : 'JUDGE_RESULT';
    return Object.freeze({
        caseId,
        verdict,
        executionStatus: completed ? 'completed' : 'failed',
        reasonCode,
        timeMs: boundedNumber(runResult.timeMs, 86400000),
        memoryKiB: boundedNumber(runResult.memoryKiB, 16 * 1024 * 1024),
        official: false,
        affectsScore: false,
        snapshotDigest: current.digest,
        sourceDigest: snapshot.sourceDigest,
    });
}

/**
 * Pre-send admission for "chạy từng ca hoặc nhóm". Rejects over-limit cases,
 * unknown/empty selections and a full pending queue before any request exists.
 */
export function canRun(list, { selected, pending } = {}) {
    if (pending !== undefined && (!Number.isSafeInteger(pending) || pending < 0)) {
        return { ok: false, code: CUSTOM_TEST_CODES.INVALID_PENDING, limit: MAX_PENDING_CUSTOM_RUNS };
    }
    if (pending !== undefined && pending >= MAX_PENDING_CUSTOM_RUNS) {
        return { ok: false, code: CUSTOM_TEST_CODES.PENDING_LIMIT, limit: MAX_PENDING_CUSTOM_RUNS };
    }
    const cases = casesOf(list);
    if (!cases.length) return { ok: false, code: CUSTOM_TEST_CODES.NO_CASES };
    let chosen;
    if (selected === undefined || selected === null) {
        chosen = cases.slice();
    } else {
        if (!Array.isArray(selected)) {
            return { ok: false, code: CUSTOM_TEST_CODES.UNKNOWN_SELECTION };
        }
        if (!selected.length) return { ok: false, code: CUSTOM_TEST_CODES.SELECTION_EMPTY };
        const byId = new Map(cases.map((item) => [item.id, item]));
        chosen = [];
        for (const id of selected) {
            const item = typeof id === 'string' ? byId.get(id) : undefined;
            if (!item) return { ok: false, code: CUSTOM_TEST_CODES.UNKNOWN_SELECTION, caseId: id };
            if (!chosen.includes(item)) chosen.push(item);
        }
    }
    let totalBytes = 0;
    for (const item of chosen) {
        const bytes = inputBytes(item.input);
        if (bytes > MAX_CUSTOM_INPUT_BYTES) {
            return {
                ok: false,
                code: CUSTOM_TEST_CODES.CUSTOM_CASE_TOO_LARGE,
                caseId: item.id,
                bytes,
                limit: MAX_CUSTOM_INPUT_BYTES,
            };
        }
        totalBytes += bytes;
    }
    return {
        ok: true,
        selected: chosen.map((item) => item.id),
        caseCount: chosen.length,
        totalBytes,
    };
}

/** A run is pending until it settles; cancel is a visible, non-destructive state. */
export function beginRun({ list, snapshot, selected } = {}) {
    const admission = canRun(list, { selected });
    if (!admission.ok) fail(admission.code, admission);
    if (!plain(snapshot) || typeof snapshot.digest !== 'string' || !snapshot.sourceDigest) {
        fail(CUSTOM_TEST_CODES.MISSING_SOURCE_DIGEST);
    }
    return Object.freeze({
        status: 'pending',
        selected: Object.freeze(admission.selected.slice()),
        snapshotDigest: snapshot.digest,
        sourceDigest: snapshot.sourceDigest,
    });
}

export function requestCancel(run) {
    if (!plain(run) || typeof run.status !== 'string') fail(CUSTOM_TEST_CODES.INVALID_RUN_RESULT);
    if (run.status === 'pending') return Object.freeze({ ...run, status: 'cancelling' });
    return run;
}

/**
 * Settle one run. A late result that arrives after cancel is discarded rather
 * than reported as a completed case (the worker may still finish on its side).
 */
export function settleRun(run, result = null) {
    if (!plain(run) || typeof run.status !== 'string') fail(CUSTOM_TEST_CODES.INVALID_RUN_RESULT);
    if (run.status === 'cancelling' || run.status === 'canceled') {
        return Object.freeze({ ...run, status: 'canceled', result: null });
    }
    if (run.status !== 'pending') fail(CUSTOM_TEST_CODES.INVALID_RUN_RESULT);
    return Object.freeze({ ...run, status: 'finished', result: result ? Object.freeze({ ...result }) : null });
}

export function isSettled(run) {
    return !!run && (run.status === 'finished' || run.status === 'canceled');
}

export function isCancelling(run) {
    return !!run && (run.status === 'cancelling' || run.status === 'canceled');
}
