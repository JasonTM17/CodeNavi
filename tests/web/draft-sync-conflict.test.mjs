/**
 * Phase 3 (Track B) learner remote-draft UX + canonical route contracts.
 *
 * Covers P3-T02 (`409 DRAFT_CONFLICT` recovery, `Retry-After` backoff) and
 * P3-T03 (zero deprecated v1 alias calls from `apps/web/src/`), plus the
 * `packages/contracts/domain/golden-vectors-v1.json` parity that keeps
 * `engagement.mjs` / `custom-tests.mjs` aligned with the backend SSOT.
 *
 * Offline lane only: the draft client is exercised through an injected
 * `apiFn`, so no network, no live Spring stack and no DOM are required.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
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
const WEB_SRC = join(ROOT, 'apps/web/src');
const GOLDEN_VECTORS = JSON.parse(
    readFileSync(join(ROOT, 'packages/contracts/domain/golden-vectors-v1.json'), 'utf8'),
);

const { createDraftSyncClient, parseRetryAfterMs } = await import(
    '../../apps/web/src/core/http/draft-sync-client.mjs'
);

const SESSION_A = { domainId: 'd1', user: { id: 7, name: 'Learner' }, csrfToken: 'csrf-a' };
const SESSION_B = { domainId: 'd1', user: { id: 9, name: 'Other' }, csrfToken: 'csrf-b' };

function apiError({ code, status, body, retryAfter }) {
    return Object.assign(new Error('API error'), { code, status, body, retryAfter });
}

function makeClient({ session = SESSION_A, apiFn, nowMs = () => Date.parse('2026-12-30T00:00:00Z'), signal } = {}) {
    // These lanes model one method per fixture (`pushDraft`→PUT, `deleteDraft`
    // →DELETE). The production read-modify-write (base loaded from GET before
    // the first write, pinned by draft-wire-contract.test.mjs) is disabled here
    // so the injected apiFn keeps answering exactly the call under test.
    return createDraftSyncClient({
        apiFn,
        getSession: () => session,
        now: nowMs,
        signal,
        pullOnFirstWrite: false,
    });
}

// ---------------------------------------------------------------------------
// P3-T02 — remote draft sync: 200 / 409 / 429
// ---------------------------------------------------------------------------

test('pushDraft() saves over canonical PUT /learning/drafts/{track}/{problemId} and returns the new version', async () => {
    const calls = [];
    const client = makeClient({
        apiFn: async (path, body, options) => {
            calls.push({ path, body, method: options?.method });
            return { ok: true, version: 4, updatedAt: '2026-12-30T00:00:01Z' };
        },
    });

    const result = await client.pushDraft({
        track: 'sql',
        problemId: 21,
        language: 'postgresql',
        revisionId: 'rev-1',
        content: 'SELECT 1;',
        baseVersion: 3,
    });

    assert.deepEqual(result, { ok: true, version: 4, updatedAt: '2026-12-30T00:00:01Z' });
    assert.equal(calls[0].path, '/learning/drafts/sql/21?language=postgresql&revisionId=rev-1');
    assert.equal(calls[0].method, 'PUT');
    // Spring `SyncDraftRequest` locks on `baseVersion`; `version` is ignored
    // (draft-wire-contract.test.mjs pins the DTO). Corrected, not loosened.
    assert.deepEqual(calls[0].body, { content: 'SELECT 1;', baseVersion: 3 });
    assert.equal(Object.hasOwn(calls[0].body, 'version'), false, 'never send the ignored "version" field');
    assert.equal(client.isPaused(), false);
    assert.equal(client.lastRetryAfterMs, 0);
});

test('pushDraft() surfaces 409 DRAFT_CONFLICT as a structured result carrying serverVersion and serverCode', async () => {
    const client = makeClient({
        apiFn: async () => {
            throw apiError({
                code: 'DRAFT_CONFLICT',
                status: 409,
                body: {
                    error: { code: 'DRAFT_CONFLICT', message: 'Version mismatch' },
                    serverVersion: 5,
                    serverCode: 'SELECT 42;',
                    updatedAt: '2026-12-30T00:00:02Z',
                },
            });
        },
    });

    const result = await client.pushDraft({
        track: 'sql',
        problemId: 21,
        language: 'postgresql',
        revisionId: 'rev-1',
        content: 'SELECT 1;',
        baseVersion: 3,
    });

    assert.equal(result.ok, false);
    assert.equal(result.conflict, true);
    assert.equal(result.serverVersion, 5);
    assert.equal(result.serverCode, 'SELECT 42;');
    assert.equal(result.deleted, false);
    assert.equal(result.updatedAt, '2026-12-30T00:00:02Z');
});

test('conflict recovery: "keep server" adopts serverVersion and "overwrite" retries PUT with baseVersion = serverVersion', async () => {
    const calls = [];
    const client = makeClient({
        apiFn: async (path, body, options) => {
            calls.push({ path, body, method: options?.method });
            if (calls.length === 1) {
                throw apiError({
                    code: 'DRAFT_CONFLICT',
                    status: 409,
                    body: { error: { code: 'DRAFT_CONFLICT' }, serverVersion: 5, serverCode: 'SELECT 42;' },
                });
            }
            return { ok: true, version: 6, updatedAt: '2026-12-30T00:00:03Z' };
        },
    });

    const first = await client.pushDraft({
        track: 'sql',
        problemId: 21,
        language: 'postgresql',
        revisionId: 'rev-1',
        content: 'SELECT 1;',
        baseVersion: 3,
    });
    assert.equal(first.conflict, true);

    const kept = await client.resolveConflict({ resolution: 'keep-server', conflict: first, content: 'SELECT 1;' });
    assert.equal(kept.ok, true);
    assert.equal(kept.version, 5);
    assert.equal(kept.content, 'SELECT 42;');
    assert.equal(client.baseVersion(), 5);
    assert.equal(calls.length, 1, 'keep-server must not write to the server');

    const overwritten = await client.resolveConflict({
        resolution: 'overwrite',
        conflict: first,
        content: 'SELECT 1;',
    });
    assert.deepEqual(overwritten, { ok: true, version: 6, updatedAt: '2026-12-30T00:00:03Z' });
    assert.equal(calls.length, 2, 'overwrite retries exactly once');
    assert.equal(calls[1].method, 'PUT');
    assert.deepEqual(calls[1].body, { content: 'SELECT 1;', baseVersion: 5 }, 'retry uses baseVersion = serverVersion');
    assert.equal(client.baseVersion(), 6);
});

test('pushDraft() parses 429 Retry-After into a non-blocking pause window', async () => {
    const nowMs = () => Date.parse('2026-12-30T00:00:00Z');
    const client = makeClient({
        nowMs,
        apiFn: async () => {
            throw apiError({ code: 'RATE_LIMITED', status: 429, body: { error: { code: 'RATE_LIMITED' } }, retryAfter: '12' });
        },
    });

    const result = await client.pushDraft({
        track: 'algorithm',
        problemId: 1,
        language: 'cpp',
        revisionId: 'rev-1',
        content: 'int main(){}',
        baseVersion: 0,
    });

    assert.equal(result.ok, false);
    assert.equal(result.rateLimited, true);
    assert.equal(result.retryAfterMs, 12_000);
    assert.equal(client.isPaused(), true);
    assert.equal(client.pauseRemainingMs(), 12_000);
    assert.equal(client.lastRetryAfterMs, 12_000);

    const late = makeClient({ nowMs: () => nowMs() + 12_000, apiFn: async () => ({ ok: true, version: 1 }) });
    assert.equal(late.isPaused(), false, 'a client with no 429 recorded is never paused');
    assert.equal(client.pauseUntilMs(), nowMs() + 12_000);
    client.resetPause();
    assert.equal(client.isPaused(), false, 'resetPause clears the pause window');
    assert.equal(client.lastRetryAfterMs, 0);
});

test('parseRetryAfterMs() accepts delta-seconds, HTTP-dates, garbage and clamps past dates to zero', () => {
    const base = Date.parse('2026-12-30T00:00:00Z');
    assert.equal(parseRetryAfterMs('3', base), 3_000);
    assert.equal(parseRetryAfterMs(' 0 ', base), 0);
    assert.equal(parseRetryAfterMs('Wed, 30 Dec 2026 00:00:30 GMT', base), 30_000);
    assert.equal(parseRetryAfterMs('Wed, 30 Dec 2026 00:00:00 GMT', base), 0, 'past dates clamp to 0');
    assert.equal(parseRetryAfterMs('later', base), 0, 'unparsable values degrade to no pause');
    assert.equal(parseRetryAfterMs(undefined, base), 0);
    assert.equal(parseRetryAfterMs('-5', base), 0, 'negative seconds never pause backwards');
});

// ---------------------------------------------------------------------------
// BR-03 / BR-04 — account switch and route navigation abort in-flight writes
// ---------------------------------------------------------------------------

test('account switch aborts in-flight remote sync and refuses further writes', async () => {
    let resolveFirst;
    const session = { ...SESSION_A };
    const calls = [];
    const client = createDraftSyncClient({
        getSession: () => session,
        pullOnFirstWrite: false,
        apiFn: (path, body, options) => {
            calls.push({ path, body });
            return new Promise((res, rej) => {
                resolveFirst = res;
                options?.signal?.addEventListener('abort', () =>
                    rej(Object.assign(new Error('aborted'), { name: 'AbortError' }),
                    ), { once: true });
            });
        },
    });

    const inFlight = client.pushDraft({
        track: 'sql', problemId: 21, language: 'postgresql', revisionId: 'rev-1', content: 'SELECT 1;', baseVersion: 3,
    });

    assert.equal(client.ownerMatches(), true);
    session.user = { id: 9, name: 'Other' };
    assert.equal(client.ownerMatches(), false);
    client.abort('account-switch');

    const result = await inFlight;
    assert.equal(result.ok, false);
    assert.equal(result.aborted, true);
    assert.equal(result.reason, 'account-switch');
    assert.equal(calls.length, 1);

    const blocked = await client.pushDraft({
        track: 'sql', problemId: 22, language: 'postgresql', revisionId: 'rev-1', content: 'SELECT 2;', baseVersion: 0,
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.aborted, true);
    assert.equal(calls.length, 1, 'no further network write after the account switch');
    resolveFirst?.({ ok: true, version: 1 });
});

test('navigation abort (external signal) cancels the request and never resolves as a successful save', async () => {
    const controller = new AbortController();
    const client = makeClient({
        signal: controller.signal,
        apiFn: async () => ({ ok: true, version: 1 }),
    });
    controller.abort();
    const result = await client.pushDraft({
        track: 'algorithm', problemId: 2, language: 'cpp', revisionId: 'rev-1', content: 'x', baseVersion: 0,
    });
    assert.equal(result.ok, false);
    assert.equal(result.aborted, true);
});

test('pullDraft() reads the canonical draft endpoint and reports a missing draft without throwing', async () => {
    const missing = makeClient({
        apiFn: async () => {
            throw apiError({ code: 'DRAFT_MISSING', status: 404, body: { error: { code: 'DRAFT_MISSING' } } });
        },
    });
    const result = await missing.pullDraft({ track: 'sql', problemId: 21, language: 'postgresql', revisionId: 'rev-1' });
    assert.equal(result.ok, false);
    assert.equal(result.missing, true);
    assert.equal(result.awaitingRemote, false);
});

// ---------------------------------------------------------------------------
// A16 / A18 — per-language lock state and tombstone versions
// ---------------------------------------------------------------------------

test('A16: baseVersion is isolated per (track, problemId, language, revisionId)', async () => {
    const bodies = [];
    const client = makeClient({
        apiFn: async (path, body) => {
            bodies.push({ path, body });
            return { ok: true, version: path.includes('language=cpp') ? 4 : 9, updatedAt: null };
        },
    });

    await client.pushDraft({ track: 'algorithm', problemId: 1, language: 'cpp', revisionId: 'rev-1', content: 'int main(){}', baseVersion: 3 });
    assert.equal(client.baseVersion(), 4, 'cpp write adopts the cpp version');

    // The workspace no longer hands the client a cached base (A16): the python
    // write must use python's own lock instead of the shared cpp version.
    await client.pushDraft({ track: 'algorithm', problemId: 1, language: 'python', revisionId: 'rev-1', content: 'print(1)' });
    assert.equal(bodies[1].body.baseVersion, 0, 'python must not inherit the cpp base');
    assert.equal(client.baseVersion(), 9);

    await client.pushDraft({ track: 'algorithm', problemId: 1, language: 'cpp', revisionId: 'rev-1', content: 'int main(){return 0;}' });
    assert.equal(bodies[2].body.baseVersion, 4, 'cpp still writes against its own version, not python 9');
    assert.equal(client.baseVersion(), 4);

    const pulled = await client.pullDraft({ track: 'algorithm', problemId: 1, language: 'python', revisionId: 'rev-1' });
    assert.equal(pulled.ok, true);
    assert.equal(client.baseVersion(), 9, 'a python pull only moves the python base');
});

test('A18: pullDraft records a tombstone version and deleteDraft adopts the deleted version', async () => {
    const calls = [];
    const client = makeClient({
        apiFn: async (path, body, options) => {
            calls.push({ path, body, method: options?.method });
            if (options?.method === 'GET') {
                return { exists: false, deleted: true, version: 7, content: '', code: '' };
            }
            if (options?.method === 'DELETE') return { ok: true, deleted: true, version: 8 };
            return { ok: true, version: 9, updatedAt: null };
        },
    });

    const pulled = await client.pullDraft({ track: 'algorithm', problemId: 1, language: 'cpp', revisionId: 'rev-1' });
    assert.equal(pulled.missing, true);
    assert.equal(pulled.deleted, true);
    assert.equal(client.baseVersion(), 7, 'a tombstone base still has to lock the next overwrite');

    const deleted = await client.deleteDraft({ track: 'algorithm', problemId: 1, language: 'cpp', revisionId: 'rev-1', baseVersion: 7 });
    assert.equal(deleted.ok, true);
    assert.equal(client.baseVersion(), 8, 'a successful delete advances the durable base');

    const written = await client.pushDraft({ track: 'algorithm', problemId: 1, language: 'cpp', revisionId: 'rev-1', content: 'int main(){}' });
    assert.equal(written.ok, true);
    assert.equal(calls.at(-1).body.baseVersion, 8, 'the overwrite locks against the deleted version instead of the pre-delete base');
});

test('A16: a failed first-write base load is retried before the next write', async () => {
    let gets = 0;
    let puts = 0;
    const bodies = [];
    const client = createDraftSyncClient({
        getSession: () => SESSION_A,
        apiFn: async (path, body, options) => {
            if (options?.method === 'GET') {
                gets += 1;
                if (gets === 1) throw apiError({ code: 'UPSTREAM_UNAVAILABLE', status: 503 });
                return { exists: true, version: 5, content: 'SELECT 5;', code: 'SELECT 5;' };
            }
            puts += 1;
            bodies.push(body);
            return { ok: true, version: puts === 1 ? 1 : 6, updatedAt: null };
        },
    });

    await client.pushDraft({ track: 'sql', problemId: 21, language: 'postgresql', revisionId: 'rev-1', content: 'SELECT 1;', baseVersion: 0 });
    assert.equal(gets, 1, 'the first base load ran');
    assert.deepEqual(bodies[0].baseVersion, 0, 'the failed load degrades to the caller base');

    const second = await client.pushDraft({ track: 'sql', problemId: 21, language: 'postgresql', revisionId: 'rev-1', content: 'SELECT 2;', baseVersion: 0 });
    assert.equal(gets, 2, 'a failed base load is retried, not cached as loaded');
    assert.deepEqual(bodies[1].baseVersion, 5, 'the retry locks on the real remote version');
    assert.equal(second.ok, true);
});

// ---------------------------------------------------------------------------
// Safety: serverCode must reach the DOM through textContent only (RT-DEEP-07)
// ---------------------------------------------------------------------------

test('draft-conflict-modal.mjs renders serverCode through el({ text }) with zero innerHTML sinks', () => {
    const raw = readFileSync(join(WEB_SRC, 'components/draft-conflict-modal.mjs'), 'utf8');
    const code = raw
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/[^\n]*/g, '');
    assert.doesNotMatch(code, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
    assert.match(raw, /text:\s*serverCode/, 'serverCode must be rendered via el({ text: serverCode })');
    assert.match(raw, /role:\s*'dialog'/);
    assert.match(raw, /'aria-modal':\s*'true'/);
    assert.match(raw, /createFocusTrap/);
});

// ---------------------------------------------------------------------------
// P3-T03 — zero deprecated v1 alias calls from apps/web/src/
// -------------------------------------------------------------------------------------------------------------------------------------------
// Execution ruling: only API path literals are asserted here. SPA route
// literals (router regexes, `${base}/problems/{id}` links, navigateInPlace)
// legitimately keep the human-facing /problems URL and are exempt.
const LEGACY_API_PREFIXES = ['/session', '/problems', '/capabilities', '/runs'];
const NAVIGATION_EXEMPTIONS = ['navigateInPlace(', 'href:', 'href: ', 'pattern:', 'base}/'];
const SRC_EXCLUDE = new Set(['apps/web/src/domain/engagement.mjs']);

function walk(dir) {
    const out = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walk(full));
        else if (/\.(mjs|js)$/.test(entry.name)) out.push(full);
    }
    return out.sort();
}

function stringLiterals(source) {
    const out = [];
    let i = 0;
    const n = source.length;
    while (i < n) {
        const ch = source[i];
        const next = source[i + 1];
        if (ch === '/' && next === '/') {
            i += 2;
            while (i < n && source[i] !== '\n') i += 1;
            continue;
        }
        if (ch === '/' && next === '*') {
            i += 2;
            while (i < n && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
            i += 2;
            continue;
        }
        if (ch === '\'' || ch === '"' || ch === '`') {
            const quote = ch;
            const start = i;
            const before = source.slice(Math.max(0, start - 40), start);
            i += 1;
            let value = '';
            let template = false;
            let interpolatedStart = false;
            while (i < n) {
                const c = source[i];
                if (c === '\\') {
                    value += source[i + 1] ?? '';
                    i += 2;
                    continue;
                }
                if (quote === '`' && c === '$' && source[i + 1] === '{') {
                    template = true;
                    if (value === '') interpolatedStart = true;
                    let depth = 1;
                    i += 2;
                    while (i < n && depth > 0) {
                        if (source[i] === '{') depth += 1;
                        else if (source[i] === '}') depth -= 1;
                        i += 1;
                    }
                    continue;
                }
                if (c === quote) {
                    i += 1;
                    break;
                }
                value += c;
                i += 1;
            }
            out.push({ value, template, interpolatedStart, before });
            continue;
        }
        i += 1;
    }
    return out;
}

test('apps/web/src has zero deprecated v1 alias API calls (canonical routes only)', () => {
    const offenders = [];
    for (const file of walk(WEB_SRC)) {
        const rel = relative(ROOT, file).replaceAll('\\', '/');
        if (SRC_EXCLUDE.has(rel)) continue;
        for (const literal of stringLiterals(readFileSync(file, 'utf8'))) {
            const prefix = LEGACY_API_PREFIXES.find((p) => literal.value.startsWith(p));
            if (!prefix) continue;
            if (literal.interpolatedStart) continue;
            if (NAVIGATION_EXEMPTIONS.some((ex) => literal.before.includes(ex))) continue;
            offenders.push(`${rel}: '${prefix}' (${literal.value.slice(0, 48)})`);
        }
    }
    assert.deepEqual(offenders, [], `deprecated v1 alias API calls remain:\n${offenders.join('\n')}`);
});

test('apps/web/src has zero apps/api mirror references (OVL2-02)', () => {
    const offenders = [];
    for (const file of walk(WEB_SRC)) {
        const rel = relative(ROOT, file).replaceAll('\\', '/');
        if (readFileSync(file, 'utf8').includes('apps/api')) offenders.push(rel);
    }
    assert.deepEqual(offenders, [], `apps/api mirror references remain: ${offenders.join(', ')}`);
});

// ---------------------------------------------------------------------------
// golden-vectors-v1 parity for engagement.mjs / custom-tests.mjs
// -------------------------------------------------------------------------------------------------------------------------------------------
test('custom-tests.mjs stays numerically aligned with golden-vectors-v1 submission limits', async () => {
    const { MAX_CUSTOM_INPUT_BYTES, CUSTOM_RUN_VERDICTS } = await import('../../apps/web/src/domain/custom-tests.mjs');
    assert.equal(
        MAX_CUSTOM_INPUT_BYTES,
        GOLDEN_VECTORS.validation.submissionLimits.maxCustomInputBytes,
        'MAX_CUSTOM_INPUT_BYTES must match the contract submission limit',
    );
    const failing = CUSTOM_RUN_VERDICTS.filter((code) => code !== null);
    for (const code of failing) {
        assert.equal(typeof code, 'string', `custom run verdict ${String(code)} must be a graded code`);
    }
    assert.ok(
        GOLDEN_VECTORS.leaderboard.penaltyVerdicts.some((code) => failing.includes(code)),
        'custom run failure codes must overlap the graded verdict allowlist',
    );
});

test('engagement.mjs counts only graded AC submits, matching golden-vectors non-scoring verdicts', async () => {
    const { computeEngagement } = await import('../../apps/web/src/domain/engagement.mjs');
    const now = new Date('2026-12-30T00:00:00Z');
    const submissions = [
        { problemId: 1, purpose: 'submit', verdict: 'AC', mode: 'system_design', stars: 3, createdAt: '2026-12-29T10:00:00Z' },
        { problemId: 2, purpose: 'run', verdict: 'AC', mode: 'stdin_stdout', createdAt: '2026-12-29T11:00:00Z' },
        ...GOLDEN_VECTORS.leaderboard.nonScoringVerdicts.map((verdict, index) => ({
            problemId: 10 + index,
            purpose: 'submit',
            verdict,
            mode: 'stdin_stdout',
            createdAt: '2026-12-29T12:00:00Z',
        })),
    ];
    const stats = computeEngagement({ submissions, leaderboardItems: [], uid: 7, easyProblems: [] }, now);
    assert.equal(stats.solved, 1, 'purpose=run and non-scoring verdicts never count as solves');
    assert.equal(stats.acceptedCount, 1, 'acceptedCount counts graded AC submits only');
    assert.equal(stats.totalStars, 3, 'stars come from the single graded system_design AC');
});
