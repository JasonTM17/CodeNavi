import { test } from 'node:test';
import assert from 'node:assert/strict';

if (!globalThis.location) {
    globalThis.location = new URL('http://127.0.0.1:8080/codenavi/');
}

const {
    newerRecord,
    applyPolledRecord,
    normalizeLifecycle,
    isTerminalLifecycle,
    normalizeSubmissionRecord,
} = await import('../../apps/web/src/core/state/state.mjs');
const { createWorkspaceSubmissionSession } = await import(
    '../../apps/web/src/features/workspace/submission-session.mjs'
);
const { lifecycleLabel } = await import('../../apps/web/src/features/workspace/result-labels.mjs');
const { setLocale } = await import('../../apps/web/src/core/i18n/i18n.mjs');

function createHarness({ apiFn, pid = 1, problem = { problemId: pid, revisionId: 'rev-1', mode: 'stdin_stdout' } }) {
    const timers = new Map();
    let nextTimer = 0;
    const seen = [];
    const notices = [];
    const resumed = [];
    let isLive = true;
    const cs = { session: { domainId: 'default', user: { id: 42 } }, sessionInvalid: false, editor: { getValue: () => 'print(1)' } };

    const session = createWorkspaceSubmissionSession({
        pid,
        problem,
        live: () => isLive,
        getRuntime: () => 'python',
        isAvailable: () => true,
        isRunAvailable: () => true,
        getClientState: () => cs,
        apiFn,
        freshSessionFn: async () => {},
        noticeFn: (msg) => {
            if (msg) notices.push(msg);
        },
        createId: () => 'idem-key-synthetic-01',
        onRenderResult: (rec) => seen.push({ recordId: rec.recordId, lifecycle: rec.lifecycle, verdict: rec.verdict, generation: rec.generation }),
        onResume: (rec) => resumed.push(rec),
        setTimer: (fn) => {
            const id = ++nextTimer;
            timers.set(id, fn);
            return id;
        },
        clearTimer: (id) => timers.delete(id),
    });

    async function flushNextTimer() {
        const entry = timers.entries().next().value;
        if (!entry) return false;
        const [id, fn] = entry;
        timers.delete(id);
        await fn();
        return true;
    }

    return {
        session,
        timers,
        seen,
        notices,
        resumed,
        cs,
        setLive: (v) => {
            isLive = v;
        },
        flushNextTimer,
    };
}

test('B01: terminal response without sequence settles on first poll with 0 active timers', async () => {
    const base = {
        recordId: 'rec-b01',
        problemId: 1,
        revisionId: 'rev-1',
        runtimeId: 'python',
        generation: 1,
        purpose: 'submit',
        lifecycle: 'queued',
        verdict: null,
    };
    let polls = 0;
    const h = createHarness({
        apiFn: async (path) => {
            if (path === '/submissions') return base;
            polls += 1;
            // Spring response intentionally omits `sequence`
            return { ...base, generation: 2, lifecycle: 'finished', verdict: 'AC' };
        },
    });

    await h.session.submit('submit');
    assert.equal(h.timers.size, 1);
    await h.flushNextTimer();
    assert.equal(polls, 1);
    assert.equal(h.session.getCurrent().lifecycle, 'finished');
    assert.equal(h.session.getCurrent().verdict, 'AC');
    assert.equal(h.timers.size, 0);
    assert.equal(h.session.hasActiveTimer(), false);
    h.session.dispose();
});

test('B01: terminal response in same generation without sequence settles and blocks queued regression', () => {
    const queued = { recordId: 'r1', generation: 1, lifecycle: 'queued', verdict: null };
    const running = { recordId: 'r1', generation: 1, lifecycle: 'running', verdict: null };
    const finished = { recordId: 'r1', generation: 1, lifecycle: 'finished', verdict: 'AC' };
    const rejudge = { recordId: 'r1', generation: 2, lifecycle: 'queued', verdict: null };

    const afterRun = newerRecord(queued, running);
    assert.equal(afterRun.lifecycle, 'running');

    // Delayed queued poll must not regress running -> queued
    assert.equal(newerRecord(afterRun, queued).lifecycle, 'running');

    // Terminal without sequence must be accepted
    const afterDone = newerRecord(afterRun, finished);
    assert.equal(afterDone.lifecycle, 'finished');
    assert.equal(afterDone.verdict, 'AC');

    // Stale queued/running in same generation must not reopen terminal
    assert.equal(newerRecord(afterDone, queued).lifecycle, 'finished');
    assert.equal(newerRecord(afterDone, running).lifecycle, 'finished');

    // Rejudge with higher generation must advance cleanly
    const afterRejudge = newerRecord(afterDone, rejudge);
    assert.equal(afterRejudge.generation, 2);
    assert.equal(afterRejudge.lifecycle, 'queued');

    // Older generation must be rejected
    assert.equal(newerRecord(afterRejudge, finished).generation, 2);

    // Explicit sequence ordering is preserved when present
    const seq2 = { recordId: 'r1', generation: 2, sequence: 2, lifecycle: 'running' };
    const seq1 = { recordId: 'r1', generation: 2, sequence: 1, lifecycle: 'queued' };
    assert.equal(applyPolledRecord(seq2, 'r1', seq1).sequence, 2);
});

test('B02: cancelled, canceled, and failed_infra stop polling immediately and never resume', async () => {
    assert.equal(normalizeLifecycle('cancelled'), 'canceled');
    assert.equal(isTerminalLifecycle('finished'), true);
    assert.equal(isTerminalLifecycle('canceled'), true);
    assert.equal(isTerminalLifecycle('cancelled'), true);
    assert.equal(isTerminalLifecycle('failed_infra'), true);
    assert.equal(isTerminalLifecycle('leased'), false);
    assert.equal(isTerminalLifecycle('queued'), false);

    for (const terminal of ['finished', 'canceled', 'cancelled', 'failed_infra']) {
        const base = {
            recordId: `rec-${terminal}`,
            problemId: 1,
            revisionId: 'rev-1',
            runtimeId: 'python',
            generation: 1,
            purpose: 'submit',
            lifecycle: 'queued',
            verdict: null,
        };
        const h = createHarness({
            apiFn: async (path) => {
                if (path === '/submissions') return base;
                return { ...base, generation: 2, lifecycle: terminal, verdict: terminal === 'finished' ? 'AC' : null };
            },
        });
        await h.session.submit('submit');
        await h.flushNextTimer();
        assert.equal(h.timers.size, 0, `${terminal} must leave 0 timers`);
        assert.equal(h.session.hasActiveTimer(), false);
        h.session.dispose();
    }

    // Resume after refresh: terminal states must NOT resume; leased MUST resume
    for (const [state, expectResume] of [
        ['finished', 0],
        ['canceled', 0],
        ['cancelled', 0],
        ['failed_infra', 0],
        ['leased', 1],
    ]) {
        const h = createHarness({
            apiFn: async () => [{ recordId: `r-${state}`, pid: 1, generation: 1, lifecycle: state }],
        });
        await h.session.resumePendingSubmission();
        assert.equal(h.resumed.length, expectResume, `resume count for ${state}`);
        assert.equal(h.timers.size, expectResume, `timer count for ${state}`);
        h.session.dispose();
    }
});

test('B02: cancel racing with stale in-flight GET settles cleanly with 0 timers', async () => {
    let resolveSlowPoll;
    const base = {
        recordId: 'rec-race',
        problemId: 1,
        revisionId: 'rev-1',
        runtimeId: 'python',
        generation: 1,
        purpose: 'submit',
        lifecycle: 'queued',
        verdict: null,
    };
    const h = createHarness({
        apiFn: async (path) => {
            if (path === '/submissions') return base;
            if (path === '/submissions/rec-race/cancel') {
                return { recordId: 'rec-race', problemId: 1, generation: 2, sequence: 2, lifecycle: 'cancelled', cancelled: true };
            }
            return new Promise((resolve) => {
                resolveSlowPoll = () => resolve({ ...base, generation: 1, sequence: 1, lifecycle: 'running' });
            });
        },
    });

    await h.session.submit('submit');
    const pollPromise = h.flushNextTimer();
    await h.session.cancel();
    assert.equal(h.session.getCurrent().lifecycle, 'canceled');
    assert.equal(h.session.getCurrent().runtimeId, 'python');
    assert.equal(h.session.getCurrent().purpose, 'submit');
    assert.equal(h.timers.size, 0);

    // Stale GET resolves after cancel
    resolveSlowPoll();
    await pollPromise;
    assert.equal(h.session.getCurrent().lifecycle, 'canceled');
    assert.equal(h.timers.size, 0);
    h.session.dispose();
});

test('B02: failed_infra label is localized in VI and EN and distinct from WA', () => {
    setLocale('vi');
    const viLabel = lifecycleLabel('failed_infra');
    assert.ok(viLabel.length > 0 && !/\bWA\b/.test(viLabel));
    assert.notEqual(viLabel, lifecycleLabel('finished'));

    setLocale('en');
    const enLabel = lifecycleLabel('failed_infra');
    assert.ok(enLabel.length > 0 && !/\bWA\b/.test(enLabel));
    assert.notEqual(enLabel, viLabel);
});

test('B03: resumePendingSubmission accepts array and wrapper and rejects records for wrong pid', async () => {
    for (const [label, payload, expectResume] of [
        ['array matching pid', [{ recordId: 'r-arr', pid: 1, generation: 1, lifecycle: 'leased' }], 1],
        ['wrapper matching problemId', { items: [{ recordId: 'r-wrap', problemId: 1, generation: 1, lifecycle: 'leased' }] }, 1],
        ['array wrong pid', [{ recordId: 'r-wrong-a', pid: 2, generation: 1, lifecycle: 'leased' }], 0],
        ['wrapper wrong pid', { items: [{ recordId: 'r-wrong-w', pid: 2, generation: 1, lifecycle: 'leased' }] }, 0],
    ]) {
        const h = createHarness({ pid: 1, apiFn: async () => payload });
        await h.session.resumePendingSubmission();
        assert.equal(h.resumed.length, expectResume, label);
        assert.equal(h.timers.size, expectResume, label);
        if (expectResume === 1) {
            assert.equal(h.session.getCurrent().problemId, 1);
        }
        h.session.dispose();
    }

    const norm = normalizeSubmissionRecord({ recordId: 'x', pid: 21, lifecycle: 'cancelled' });
    assert.equal(norm.problemId, 21);
    assert.equal(norm.lifecycle, 'canceled');
});
