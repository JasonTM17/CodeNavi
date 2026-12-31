/**
 * A13 web half: contest submission path, wire body, status mapping, draft
 * selection and the single-flight gate. Pure/injected-API only: no DOM, no
 * network, no live Spring.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

// `api.mjs` reads `location` at module scope, so the web-origin shim must exist
// before any frontend module is imported.
if (!globalThis.location) {
    globalThis.location = { pathname: '/codenavi/', search: '', hash: '', href: 'http://127.0.0.1:8080/codenavi/' };
}

const MODULE = '../../apps/web/src/features/contests/contest-submit.mjs';
const {
    contestSubmissionPath,
    contestSubmitBody,
    contestSubmitOutcome,
    contestSubmitErrorMessage,
    createSubmitGate,
    contestDraftCandidate,
    createContestSubmitController,
    contestEntryAllowed,
} = await import(MODULE);
const { contestProblemEntries } = await import('../../apps/web/src/features/contests/contest-clarifications.mjs');

const { setLocale, errorMessage } = await import('../../apps/web/src/core/i18n/i18n.mjs');
const { readFileSync } = await import('node:fs');

const source = (relative) => readFileSync(new URL(`../../apps/web/src/${relative}`, import.meta.url), 'utf8');

const SESSION = { domainId: 'default', user: { id: 7 } };
const UUID = '11111111-2222-3333-4444-555555555555';

function apiError({ code, status, body } = {}) {
    return Object.assign(new Error('API error'), { code, status, body });
}

test('A13: contest submission path is the canonical contest route', () => {
    assert.equal(contestSubmissionPath(UUID), `/contests/${UUID}/submissions`);
    assert.equal(contestSubmissionPath(` ${UUID} `), `/contests/${UUID}/submissions`);
    assert.equal(contestSubmissionPath(''), null);
    assert.equal(contestSubmissionPath(null), null);
    assert.equal(contestSubmissionPath(undefined), null);
});

test('A13: submission body matches SubmissionRequestDto and never leaks contestId', () => {
    const body = contestSubmitBody({
        problemId: 7,
        revisionId: UUID,
        runtimeId: 'python',
        source: 'print(1)',
        idempotencyKey: 'key-1',
    });
    assert.deepEqual(body, {
        problemId: 7,
        revisionId: UUID,
        runtimeId: 'python',
        source: 'print(1)',
        idempotencyKey: 'key-1',
    });
    assert.equal(Object.hasOwn(body, 'contestId'), false, 'the controller takes contestId from the path, not the body');

    const noRevision = contestSubmitBody({
        problemId: 8,
        runtimeId: 'cpp',
        source: 'int main(){}',
        idempotencyKey: 'key-2',
    });
    assert.deepEqual(noRevision, { problemId: 8, runtimeId: 'cpp', source: 'int main(){}', idempotencyKey: 'key-2' });

    assert.equal(contestSubmitBody({ problemId: 0, runtimeId: 'cpp', source: 'x', idempotencyKey: 'k' }), null);
    assert.equal(contestSubmitBody({ problemId: 7, runtimeId: 'cpp', source: '', idempotencyKey: 'k' }), null);
    assert.equal(contestSubmitBody({ problemId: 7, runtimeId: 'cpp', source: 'x' }), null);
});

test('A13: controller error codes map to distinct learner outcomes', () => {
    assert.equal(contestSubmitOutcome(apiError({ code: 'CONTEST_NOT_FOUND', status: 404 })), 'not-found');
    assert.equal(contestSubmitOutcome(apiError({ code: 'CONTEST_NOT_RUNNING', status: 409 })), 'not-running');
    assert.equal(contestSubmitOutcome(apiError({ code: 'CONTEST_NOT_REGISTERED', status: 403 })), 'not-registered');
    assert.equal(contestSubmitOutcome(apiError({ code: 'PROBLEM_NOT_IN_CONTEST', status: 400 })), 'problem-not-in-contest');
    assert.equal(contestSubmitOutcome(apiError({ code: 'AUTHENTICATION_REQUIRED', status: 401 })), 'session-required');
    // Status fallbacks when the body carried no code.
    assert.equal(contestSubmitOutcome(apiError({ status: 404 })), 'not-found');
    assert.equal(contestSubmitOutcome(apiError({ status: 409 })), 'not-running');
    assert.equal(contestSubmitOutcome(apiError({ status: 403 })), 'not-registered');
    assert.equal(contestSubmitOutcome(apiError({ status: 400 })), 'problem-not-in-contest');
    assert.equal(contestSubmitOutcome(apiError({ code: 'HTTP_500', status: 500 })), 'unknown');
    // The endpoint pins one status per decision, so an unknown typed code that
    // still carries 409 is not-running rather than a bland "unknown".
    assert.equal(contestSubmitOutcome(apiError({ code: 'CONTEST_WINDOW_CLOSED', status: 409 })), 'not-running');
    // A body-validation failure keeps its own catalogue copy.
    assert.equal(contestSubmitOutcome(apiError({ code: 'UNEXPECTED_FIELD', status: 400 })), 'unknown');
    assert.equal(contestSubmitOutcome(apiError({ code: 'INVALID_CONTEST_ID', status: 400 })), 'unknown');
    assert.notEqual(
        contestSubmitErrorMessage(apiError({ code: 'UNEXPECTED_FIELD', status: 400 })),
        contestSubmitErrorMessage(apiError({ status: 400 })),
        'a rejected body must not be reported as "problem not in contest"',
    );
});

test('A13: error messages are localized, distinct and never "undefined"', () => {
    const cases = [
        ['not-found', apiError({ code: 'CONTEST_NOT_FOUND', status: 404 })],
        ['not-running', apiError({ code: 'CONTEST_NOT_RUNNING', status: 409 })],
        ['not-registered', apiError({ code: 'CONTEST_NOT_REGISTERED', status: 403 })],
        ['problem-not-in-contest', apiError({ code: 'PROBLEM_NOT_IN_CONTEST', status: 400 })],
    ];
    setLocale('vi');
    const vi = cases.map(([, error]) => contestSubmitErrorMessage(error));
    setLocale('en');
    const en = cases.map(([, error]) => contestSubmitErrorMessage(error));
    setLocale('vi');
    for (const message of [...vi, ...en]) {
        assert.equal(typeof message, 'string');
        assert.ok(message.length > 0);
        assert.equal(message.includes('undefined'), false);
    }
    assert.equal(new Set(vi).size, cases.length, 'each status gets its own message');
    for (let i = 0; i < cases.length; i += 1) assert.notEqual(vi[i], en[i], `${cases[i][0]} is localized`);
});

test('A13: the single-flight gate refuses overlap and re-arms after completion', () => {
    const gate = createSubmitGate();
    assert.equal(gate.isBusy(), false);
    assert.equal(gate.begin(), true);
    assert.equal(gate.isBusy(), true);
    assert.equal(gate.begin(), false, 'a second attempt cannot start while one is in flight');
    gate.end();
    assert.equal(gate.isBusy(), false);
    assert.equal(gate.begin(), true, 'a later attempt is allowed again');
    gate.end();
});

test('A13: draft selection picks the first runtime with a non-empty saved draft', () => {
    const detail = {
        problemId: 7,
        revisionId: UUID,
        mode: 'stdin_stdout',
        runtimes: ['cpp', 'python'],
    };
    const keys = {
        cpp: `codenavi:draft:1:default:7:7:${UUID}:cpp:stdin_stdout`,
        python: `codenavi:draft:1:default:7:7:${UUID}:python:stdin_stdout`,
    };
    const sources = { [keys.cpp]: '   ', [keys.python]: 'print(1)' };
    const candidate = contestDraftCandidate({
        problem: detail,
        session: SESSION,
        readDraft: (key) => sources[key] ?? null,
    });
    assert.deepEqual(candidate, { runtimeId: 'python', source: 'print(1)' });

    assert.equal(contestDraftCandidate({ problem: detail, session: null, readDraft: () => 'x' }), null);
    assert.equal(
        contestDraftCandidate({ problem: detail, session: SESSION, readDraft: () => null }),
        null,
    );
});

test('A13: 202 adopts recordId/contestId and sends exactly one idempotent request', async () => {
    const accepted = [];
    const calls = [];
    let idSeq = 0;
    let releaseFirst = () => {};
    const deferred = new Promise((resolve) => {
        releaseFirst = resolve;
    });
    const controller = createContestSubmitController({
        contestId: UUID,
        getSession: () => SESSION,
        apiFn: async (path, body) => {
            calls.push({ path, body });
            await deferred;
            return { recordId: 'rec-1', contestId: UUID, lifecycle: 'queued', verdict: null };
        },
        fetchProblem: async () => ({ problemId: 7, revisionId: UUID, mode: 'stdin_stdout', runtimes: ['python'] }),
        readDraft: (key) => (key.includes(':python:') ? 'print(1)' : null),
        createId: () => `idem-${++idSeq}`,
        onAccepted: (result) => accepted.push(result),
    });

    const first = controller.submit({ problemId: 7 });
    const second = controller.submit({ problemId: 8 });
    const secondResult = await second;
    assert.equal(secondResult.busy, true, 'overlapping submits never reach the server');
    assert.equal(calls.length, 1);

    releaseFirst();
    const result = await first;
    assert.equal(result.ok, true);
    assert.equal(result.recordId, 'rec-1');
    assert.equal(result.contestId, UUID);
    assert.equal(calls[0].path, `/contests/${UUID}/submissions`);
    assert.equal(calls[0].body.idempotencyKey, 'idem-1');
    assert.equal(calls[0].body.runtimeId, 'python');
    assert.deepEqual(accepted, [{ ok: true, recordId: 'rec-1', contestId: UUID, runtimeId: 'python' }]);
    assert.equal(controller.isBusy(), false);
});

test('A13: registration/window problems surface the mapped message and no record', async () => {
    const notices = [];
    const controller = createContestSubmitController({
        contestId: UUID,
        getSession: () => SESSION,
        apiFn: async () => {
            throw apiError({ code: 'CONTEST_NOT_REGISTERED', status: 403, body: { error: { code: 'CONTEST_NOT_REGISTERED' } } });
        },
        fetchProblem: async () => ({ problemId: 7, revisionId: UUID, mode: 'stdin_stdout', runtimes: ['python'] }),
        readDraft: () => 'print(1)',
        createId: () => 'idem-1',
        onMessage: (message) => notices.push(message),
    });
    const result = await controller.submit({ problemId: 7 });
    assert.equal(result.ok, false);
    assert.equal(result.outcome, 'not-registered');
    assert.equal(typeof result.message, 'string');
    assert.ok(result.message.length > 0);
    assert.equal(notices.length, 1);
});

test('A13: a missing local draft sends nothing and explains how to continue', async () => {
    let calls = 0;
    const notices = [];
    const controller = createContestSubmitController({
        contestId: UUID,
        getSession: () => SESSION,
        apiFn: async () => {
            calls += 1;
            return { recordId: 'r' };
        },
        fetchProblem: async () => ({ problemId: 7, revisionId: UUID, mode: 'stdin_stdout', runtimes: ['python'] }),
        readDraft: () => null,
        onMessage: (message) => notices.push(message),
    });
    const result = await controller.submit({ problemId: 7 });
    assert.equal(result.ok, false);
    assert.equal(result.missingDraft, true);
    assert.equal(calls, 0);
    assert.equal(notices.length, 1);
    assert.equal(notices[0].includes('undefined'), false);
    assert.equal(controller.isBusy(), false);
});

test('A13: a retried identical entry reuses its idempotency key; edited code gets a new one', async () => {
    const calls = [];
    let idSeq = 0;
    let draft = 'print(1)';
    let attempt = 0;
    const controller = createContestSubmitController({
        contestId: UUID,
        getSession: () => SESSION,
        apiFn: async (path, body) => {
            calls.push({ path, key: body.idempotencyKey, source: body.source });
            attempt += 1;
            if (attempt === 1) throw Object.assign(new Error('Timeout'), { code: 'TIMEOUT' });
            return { recordId: 'rec-2', contestId: UUID };
        },
        fetchProblem: async () => ({ problemId: 7, revisionId: UUID, mode: 'stdin_stdout', runtimes: ['python'] }),
        readDraft: () => draft,
        createId: () => `idem-${++idSeq}`,
    });

    const failed = await controller.submit({ problemId: 7 });
    assert.equal(failed.ok, false);
    assert.equal(failed.outcome, 'unknown');

    const retried = await controller.submit({ problemId: 7 });
    assert.equal(retried.ok, true);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].key, calls[0].key, 'the same attempt keeps one key so the server can dedupe');

    draft = 'print(2)';
    const edited = await controller.submit({ problemId: 7 });
    assert.equal(edited.ok, true);
    assert.equal(calls.length, 3);
    assert.notEqual(calls[2].key, calls[1].key, 'edited source is a new attempt with a new key');
});

test('A13: an entry row is offered only while running, registered and available', () => {
    const running = { state: 'running', registered: true };
    const row = { problemId: 7, title: 'Two sum', available: true };
    assert.equal(contestEntryAllowed(running, row), true);
    assert.equal(contestEntryAllowed({ state: 'upcoming', registered: true }, row), false, 'no entry before the start');
    assert.equal(contestEntryAllowed({ state: 'ended', registered: true }, row), false, 'no entry after the window');
    assert.equal(contestEntryAllowed({ state: 'running', registered: false }, row), false, 'registration is required');
    assert.equal(contestEntryAllowed(running, { ...row, available: false }), false, 'an unavailable problem cannot be entered');
    assert.equal(contestEntryAllowed(running, { ...row, problemId: 0 }), false);
    assert.equal(contestEntryAllowed(running, null), false);
    assert.equal(contestEntryAllowed(null, row), false);
});

test('A13: entry eligibility follows the contest problem availability flags', () => {
    const rows = [
        { problemId: 1 },
        { problemId: 2, available: false },
        { problemId: 3, availability: false },
        { problemId: 4, availability: 'unavailable' },
        { problemId: 5, availability: 'available' },
    ];
    const detail = { state: 'running', registered: true, problems: rows };
    const entries = contestProblemEntries(detail);
    assert.deepEqual(
        entries.map((entry) => [entry.problemId, entry.available]),
        [[1, true], [2, false], [3, false], [4, false], [5, true]],
    );
    assert.equal(contestEntryAllowed(detail, entries[2]), false);
    assert.equal(contestEntryAllowed(detail, entries[4]), true);
});

test('A13: entry copy never reuses the clarification-only message', () => {
    const entry = errorMessage({ code: 'CONTEST_ENTRY_NOT_RUNNING' });
    const clarification = errorMessage({ code: 'CONTEST_NOT_RUNNING' });
    assert.notEqual(entry, clarification, 'a submit-time 409 must not say "clarifications only"');
    for (const code of ['CONTEST_NOT_REGISTERED', 'PROBLEM_NOT_IN_CONTEST']) {
        const text = errorMessage({ code });
        assert.equal(typeof text, 'string');
        assert.ok(text.length > 0);
        assert.equal(text.includes('undefined'), false);
    }
});

test('A13: the contest detail view submits through the guarded API and the poller', () => {
    const view = source('features/contests/contest-view.mjs');
    assert.match(view, /createContestSubmitController\(/);
    assert.match(view, /apiFn: \(path, body\) => guardedApi\(main, path, body\)/);
    assert.match(view, /fetchProblem: \(problemId\) => fetchProblemCached\(problemId, \{ force: true \}\)/);
    assert.match(view, /createContestSubmitButton\(\{ problem, submit: /);
    assert.match(view, /problemAction: \(problem\) => \(contestEntryAllowed\(detail, problem\)/);
    assert.match(view, /refreshBoard = \(\) => \{ void tick\(\); \};/, 'the accepted entry refreshes through the existing poller');
    assert.match(view, /onAccepted: \(\{ recordId \}\) => \{/);
    assert.equal(/fetch\(/.test(view), false, 'no direct fetch wrapper');
    assert.equal(/innerHTML/.test(view), false);
    assert.equal(/location\.reload/.test(view), false, 'no full-page reload');
});

test('A13: the problem row renders the action and the button guards double submit', () => {
    const list = source('features/contests/contest-clarifications.mjs');
    assert.match(list, /const action = problemAction \? problemAction\(problem\) : null;/);
    assert.match(list, /\[link, status, action\]/);
    const module = source('features/contests/contest-submit.mjs');
    assert.match(module, /type: 'button'/, 'the action is a real keyboard-reachable button');
    assert.match(module, /if \(inflight \|\| buttonEl\.disabled\) return;/);
    assert.match(module, /buttonEl\.disabled = true;\s*\n\s*buttonEl\.setAttribute\('aria-busy', 'true'\);/);
    assert.equal(module.includes('innerHTML'), false);
});
