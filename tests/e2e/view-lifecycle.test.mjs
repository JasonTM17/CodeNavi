/**
 * Node-safe lifecycle regression for components that touch the DOM lazily.
 * No browser/DOM library is required: the profile strip only needs a tiny
 * container double, and its API module is imported lazily inside the task.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = {
    pathname: '/codenavi/history',
    href: 'http://localhost/codenavi/history',
    origin: 'http://localhost',
};

const { renderProfileStrip } = await import('../../apps/web/src/components/profile-strip.mjs');
const { createWorkspaceDraftSession } = await import('../../apps/web/src/features/workspace/draft-session.mjs');
const { createWorkspaceSubmissionSession } = await import('../../apps/web/src/features/workspace/submission-session.mjs');
const { stepIndexOf } = await import('../../apps/web/src/features/workspace/result-panel.mjs');
const { createLevelDrafts } = await import('../../apps/web/src/features/game/level-drafts.mjs');
const { createGameLevelSession } = await import('../../apps/web/src/features/game/level-session.mjs');

function fakeTimers() {
    let nextId = 1;
    const active = new Map();
    return {
        active,
        setTimer(fn, ms) {
            const id = nextId++;
            active.set(id, { fn, ms });
            return id;
        },
        clearTimer(id) {
            if (id != null) active.delete(id);
        },
        async flushNext() {
            const first = active.entries().next();
            if (first.done) return false;
            const [id, entry] = first.value;
            active.delete(id);
            await entry.fn();
            return true;
        },
    };
}

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function memoryStorage(seed = {}) {
    const map = new Map(Object.entries(seed));
    return {
        map,
        get(key) {
            return map.has(key) ? map.get(key) : null;
        },
        getItem(key) {
            return map.has(key) ? map.get(key) : null;
        },
        setItem(key, value) {
            map.set(key, String(value));
        },
        removeItem(key) {
            map.delete(key);
        },
    };
}

test('profile strip disposed before its lazy import resolves never mutates the container', async () => {
    const calls = [];
    const container = {
        setAttribute(...args) {
            calls.push(['setAttribute', ...args]);
        },
        removeAttribute(...args) {
            calls.push(['removeAttribute', ...args]);
        },
        replaceChildren(...args) {
            calls.push(['replaceChildren', ...args]);
        },
    };
    const handle = renderProfileStrip(container);
    handle.dispose();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(calls, []);
});

test('profile strip aborted by its host signal never mutates the container', async () => {
    const calls = [];
    const container = {
        setAttribute(...args) {
            calls.push(['setAttribute', ...args]);
        },
        removeAttribute(...args) {
            calls.push(['removeAttribute', ...args]);
        },
        replaceChildren(...args) {
            calls.push(['replaceChildren', ...args]);
        },
    };
    const controller = new AbortController();
    const handle = renderProfileStrip(container, { signal: controller.signal });
    controller.abort();
    await new Promise((resolve) => setTimeout(resolve, 20));
    handle.dispose();
    assert.deepEqual(calls, []);
});

test('workspace draft session guards account switch, session invalidation, storage failure and restore', async () => {
    const timers = fakeTimers();
    const writes = [];
    const statuses = [];
    let allowWrite = true;
    let source = 'starter()';
    const customInput = { value: '' };
    const local = memoryStorage();
    const cs = {
        session: { domainId: 'default', user: { id: 7 } },
        sessionInvalid: false,
        suppressDraftWrite: false,
        editor: {
            getValue: () => source,
            setValue: (v) => {
                source = v;
            },
        },
    };
    const problem = { problemId: 10, revisionId: 'rev-1', mode: 'stdin_stdout', samples: [{ input: '42' }] };
    const session = createWorkspaceDraftSession({
        problem,
        getRuntime: () => 'javascript',
        getClientState: () => cs,
        getCustomInput: () => customInput,
        getStarter: () => 'starter()',
        onStatusChange: (s) => statuses.push(s),
        writeDraftFn: (key, val) => {
            if (!allowWrite) return false;
            writes.push([key, val]);
            local.setItem(key, val);
            return true;
        },
        storageRef: local,
        localStorageRef: local,
        setTimer: timers.setTimer,
        clearTimer: timers.clearTimer,
    });

    session.restoreDraft();
    assert.equal(session.isDirty(), false);
    assert.equal(source, 'starter()');
    assert.equal(customInput.value, '42');
    assert.equal(writes.length, 0);

    // Debounced edit saves once and reports 'saved'.
    source = 'solve(1)';
    session.saveDraft();
    session.saveDraft();
    assert.equal(session.isDirty(), true);
    assert.equal(timers.active.size, 1);
    await timers.flushNext();
    assert.equal(writes.length, 1);
    assert.equal(writes[0][1], 'solve(1)');
    assert.equal(statuses.at(-1), 'saved');
    // Unchanged flush skips write.
    assert.equal(session.flushDraft(), false);
    assert.equal(writes.length, 1);

    // Storage failure degrades to 'unavailable' without throwing.
    allowWrite = false;
    source = 'solve(2)';
    assert.equal(session.flushDraft(), false);
    assert.equal(statuses.at(-1), 'unavailable');
    allowWrite = true;

    // Switching account prevents flushing previous user's buffer into new user's key.
    source = 'alice-secret';
    customInput.value = 'alice-input';
    session.saveDraft();
    session.scheduleCustomInputSave();
    cs.session = { domainId: 'default', user: { id: 8 } };
    const writesBeforeSwitch = writes.length;
    assert.equal(session.canWrite(), false);
    assert.equal(session.flushDraft(), false);
    assert.equal(session.flushCustomInput(), false);
    session.dispose();
    session.dispose(); // idempotent double dispose
    assert.equal(writes.length, writesBeforeSwitch);
    assert.equal(timers.active.size, 0);

    // sessionInvalid / suppressDraftWrite also block writes.
    cs.session = { domainId: 'default', user: { id: 7 } };
    cs.sessionInvalid = true;
    assert.equal(session.canWrite(), false);
    cs.sessionInvalid = false;
    cs.suppressDraftWrite = true;
    assert.equal(session.canWrite(), false);
});

test('workspace submission session: single POST, idempotency retry, single timer, late-response fence, double dispose and resume', async () => {
    const timers = fakeTimers();
    const posts = [];
    const notices = [];
    const rendered = [];
    let pollDeferred = deferred();
    let pollCount = 0;
    let alive = true;
    const cs = {
        session: { domainId: 'default', user: { id: 7 } },
        sessionInvalid: false,
        editor: { getValue: () => 'console.log(1)' },
    };
    let freshCalls = 0;
    let idSeq = 1;
    const problem = { problemId: 1, revisionId: 'rev-1', mode: 'stdin_stdout' };

    const session = createWorkspaceSubmissionSession({
        main: {},
        pid: 1,
        problem,
        isSysDesign: false,
        supportsCustom: true,
        viewSignal: new AbortController().signal,
        live: () => alive,
        getRuntime: () => 'javascript',
        getRunKind: () => 'samples',
        getCustomInputValue: () => '',
        isAvailable: () => true,
        isRunAvailable: () => true,
        onRenderResult: (rec) => rendered.push(rec),
        getClientState: () => cs,
        freshSessionFn: async () => {
            freshCalls += 1;
        },
        noticeFn: (msg, err) => notices.push({ msg, err: Boolean(err) }),
        createId: () => `key-${idSeq++}`,
        setTimer: timers.setTimer,
        clearTimer: timers.clearTimer,
        apiFn: async (path, body) => {
            if (path === '/submissions/runs') {
                posts.push({ path, body });
                if (posts.length === 1) throw new Error('transient');
                return { recordId: 'rec-1', lifecycle: 'queued' };
            }
            if (path === '/submissions/rec-1') {
                pollCount += 1;
                return pollDeferred.promise;
            }
            throw new Error(`unexpected api path: ${path}`);
        },
    });

    // Transient submit failure followed by identical retry reuses idempotency key.
    await session.submit('run');
    assert.equal(posts.length, 1);
    await Promise.all([session.submit('run'), session.submit('run')]);
    assert.equal(posts.length, 2, 'double click during submit sends exactly one POST');
    assert.equal(posts[1].body.idempotencyKey, posts[0].body.idempotencyKey);
    assert.equal(timers.active.size, 1, 'exactly one poll timer scheduled');

    // Double dispose clears timers and fences late poll resolution (no cancel API sent).
    const flushPromise = timers.flushNext();
    // Wait until pollSubmission finishes freshSessionFn and actually awaits pollDeferred.
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(pollCount, 1);
    session.dispose();
    session.dispose();
    alive = false;
    assert.equal(timers.active.size, 0);
    pollDeferred.resolve({ recordId: 'rec-1', lifecycle: 'finished', verdict: 'AC' });
    await flushPromise;
    assert.equal(rendered.length, 1, 'only the initial queued render ran; late poll dropped');
    assert.equal(pollCount, 1);
    assert.ok(freshCalls >= 2);

    // Resume-after-reload attaches to pending record and polls without POSTing.
    const resumeTimers = fakeTimers();
    const resumePosts = [];
    const resumeRendered = [];
    const resumeSession = createWorkspaceSubmissionSession({
        main: {},
        pid: 1,
        problem,
        isSysDesign: false,
        supportsCustom: true,
        viewSignal: new AbortController().signal,
        live: () => true,
        getRuntime: () => 'javascript',
        getRunKind: () => 'samples',
        getCustomInputValue: () => '',
        isAvailable: () => true,
        isRunAvailable: () => true,
        onRenderResult: (rec) => resumeRendered.push(rec),
        getClientState: () => cs,
        freshSessionFn: async () => {},
        noticeFn: () => {},
        setTimer: resumeTimers.setTimer,
        clearTimer: resumeTimers.clearTimer,
        apiFn: async (path, body) => {
            if (body) resumePosts.push({ path, body });
            if (path === '/submissions?problemId=1') {
                return { items: [{ recordId: 'rec-resume', pid: 1, lifecycle: 'running', generation: 1, sequence: 1 }] };
            }
            if (path === '/submissions/rec-resume') {
                return { recordId: 'rec-resume', pid: 1, lifecycle: 'finished', verdict: 'AC', generation: 1, sequence: 2 };
            }
            throw new Error(`unexpected ${path}`);
        },
    });
    await resumeSession.resumePendingSubmission();
    assert.equal(resumePosts.length, 0, 'resume must never auto-submit');
    await resumeTimers.flushNext();
    assert.equal(resumeRendered.at(-1)?.verdict, 'AC');
    assert.equal(resumeTimers.active.size, 0);
    resumeSession.dispose();

    assert.equal(stepIndexOf('queued'), 0);
    assert.equal(stepIndexOf('running'), 1);
    assert.equal(stepIndexOf('finished'), 2);
    assert.equal(stepIndexOf('canceled'), 2);
});

test('game level drafts and session enforce owner isolation, single submit, idempotency, UI-only cancel and 3x remount safety', async () => {
    const store = memoryStorage();
    let currentSession = { domainId: 'default', user: { id: 11 } };
    let sessionInvalid = false;
    const drafts = createLevelDrafts({
        levelId: 41,
        getRevisionId: () => 'rev-g1',
        getSession: () => currentSession,
        isSessionInvalid: () => sessionInvalid,
        storage: store,
    });
    assert.equal(drafts.writeSysDesign('{"nodes":[]}'), true);
    assert.equal(drafts.writeCode('python', 'print(1)'), true);
    // Switching account blocks writes/removes through the stale level handle.
    currentSession = { domainId: 'default', user: { id: 12 } };
    assert.equal(drafts.writeSysDesign('{"nodes":["leak"]}'), false);
    assert.equal(drafts.removeSysDesign(), false);
    assert.equal(drafts.writeCode('python', 'leak'), false);
    currentSession = { domainId: 'default', user: { id: 11 } };
    sessionInvalid = true;
    assert.equal(drafts.writeCode('python', 'invalid'), false);
    assert.equal(store.map.size, 2);

    // 3x mount/dispose: 1 click creates strictly 1 POST, 0 lingering waiters, UI dispose never calls /cancel.
    const allCalls = [];
    for (let mount = 0; mount < 3; mount += 1) {
        const timers = fakeTimers();
        const results = [];
        const profileUpdates = [];
        const postKeys = [];
        let alive = true;
        let idSeq = 1;
        const gs = createGameLevelSession({
            levelId: 41,
            getRevisionId: () => 'rev-g1',
            getRuntime: () => 'sysdesign_sim',
            getSource: () => '{"nodes":[]}',
            live: () => alive,
            onResult: async (_purpose, rec) => results.push(rec),
            onProfileRefresh: (p) => profileUpdates.push(p),
            createId: () => `gkey-${mount}-${idSeq++}`,
            setTimer: timers.setTimer,
            clearTimer: timers.clearTimer,
            apiFn: async (path, body) => {
                allCalls.push(path);
                if (path === '/game/runs') {
                    postKeys.push(body.idempotencyKey);
                    if (mount === 0 && postKeys.length === 1) throw new Error('network down');
                    return { recordId: `grec-${mount}` };
                }
                if (path === `/submissions/grec-${mount}`) {
                    if (mount === 2) return { recordId: `grec-${mount}`, lifecycle: 'running' };
                    return { recordId: `grec-${mount}`, lifecycle: 'finished', verdict: 'AC', stars: 3 };
                }
                if (path === '/game/profile') return { signedIn: true, runsUsed: mount + 1, runLimit: 50 };
                throw new Error(`unexpected ${path}`);
            },
        });

        if (mount === 0) {
            await gs.submit('submit'); // fails transiently
            await Promise.all([gs.submit('submit'), gs.submit('submit')]); // double submit
            assert.equal(postKeys.length, 2);
            assert.equal(postKeys[0], postKeys[1], 'retry preserves idempotencyKey');
            assert.equal(results.length, 1);
            assert.equal(profileUpdates.length, 1);
        } else if (mount === 1) {
            await Promise.all([gs.submit('submit'), gs.submit('submit')]);
            assert.equal(postKeys.length, 1, '1 click produces exactly 1 POST');
            assert.equal(results.length, 1);
        } else {
            const pending = gs.submit('submit');
            await new Promise((resolve) => setTimeout(resolve, 10));
            gs.dispose();
            gs.dispose(); // idempotent
            alive = false;
            await pending;
            assert.equal(results.length, 0, 'late result after dispose must not award stars');
            assert.equal(profileUpdates.length, 0);
            assert.equal(timers.active.size, 0);
        }
        gs.dispose();
    }
    assert.equal(allCalls.some((p) => p.includes('/cancel')), false, 'UI dispose never cancels server jobs');
});
