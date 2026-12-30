/**
 * Wave 2 Web session bug — an account switch met by a *background* caller
 * (draft sync / poller using `guardedApi(null, ...)`) used to invalidate the
 * session and stop polling without telling the user why, so the account-change
 * notice never rendered.
 *
 * Contract proven here (offline lane, injected fetch, no DOM):
 *  1. a detected account switch stops the caller AND surfaces one reason;
 *  2. while the session is invalid, requests are skipped (no `/auth/session`,
 *     no write as the new account) instead of being retried blindly;
 *  3. the reason is logged when no view owns the DOM (never silently swallowed);
 *  4. the notice latch resets only when a fresh session is confirmed equal, so
 *     "session ended" and "session re-established" stay distinct.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

if (!globalThis.location) {
    globalThis.location = {
        pathname: '/codenavi/',
        href: 'http://127.0.0.1:8080/codenavi/',
        origin: 'http://127.0.0.1:8080',
        search: '',
    };
}

const apiModule = await import('../../apps/web/src/core/http/api.mjs');
const { freshSession, guardedApi, clearEtagCache } = apiModule;
const { setSession, getClientState } = await import('../../apps/web/src/core/state/state.mjs');
const { createWorkspaceSubmissionSession } = await import(
    '../../apps/web/src/features/workspace/submission-session.mjs'
);

// Feature probe: the production module must expose the sink, but the tests stay
// behavioural (a missing sink simply receives no notice) so RED reads as
// "reason never surfaced" rather than "import exploded".
const setSessionNoticeSink = apiModule.setSessionNoticeSink ?? (() => () => {});

/**
 * The notice latch is keyed on session identity and module state survives for
 * the whole test file, so each case uses its own ids. That also proves the
 * "one notice per ended session" keying instead of an accidental global flag.
 */
const sessionOf = (id, token = `csrf-${id}`) => ({
    domainId: 'default',
    user: { id, name: `Learner ${id}` },
    csrfToken: token,
});

function resetSession(session) {
    const state = getClientState();
    state.sessionInvalid = false;
    state.suppressDraftWrite = false;
    setSession(session);
    clearEtagCache();
}

/**
 * Install a scripted fetch. `/auth/session` answers `sessionBody()`, every other
 * request records itself and fails the test if it should have been skipped.
 */
function installFetch(t, { sessionBody }) {
    const calls = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url, init = {}) => {
        const href = String(url);
        const method = String(init.method || 'GET').toUpperCase();
        calls.push({ href, method });
        if (href === '/codenavi/api/v1/auth/session') {
            return new Response(JSON.stringify(sessionBody()), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        }
        return new Response(JSON.stringify({ ok: true, version: 3 }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
        });
    };
    t.after(() => {
        globalThis.fetch = origFetch;
    });
    return calls;
}

const sessionCalls = (calls) => calls.filter((c) => c.href === '/codenavi/api/v1/auth/session').length;
const draftWrites = (calls) => calls.filter((c) => c.method === 'PUT' || c.method === 'POST').length;

test('RED-1: an account switch met by a background guardedApi() surfaces one reason instead of stopping silently', async (t) => {
    const A = sessionOf(1);
    const B = sessionOf(29, 'switch-csrf');
    resetSession(A);
    const notices = [];
    const release = setSessionNoticeSink((n) => {
        notices.push(n);
        return true;
    });
    t.after(release);
    const calls = installFetch(t, { sessionBody: () => B });

    // Exact call shape of workspace-view.mjs:200 — no DOM host is passed.
    await assert.rejects(
        () => guardedApi(null, '/learning/drafts/algorithm/8?language=python', { code: 'print(1)', version: 0 }, { method: 'PUT' }),
        (e) => e.code === 'SESSION_CHANGED',
        'the interrupted write must reject with SESSION_CHANGED',
    );

    assert.equal(getClientState().sessionInvalid, true, 'the switched account must not keep the old session');
    assert.equal(draftWrites(calls), 0, 'must never write a draft as the new account');
    assert.equal(notices.length, 1, 'the account change must be surfaced exactly once');
    assert.equal(notices[0]?.code, 'SESSION_CHANGED');
    assert.equal(String(notices[0]?.reason || '').length > 0, true, 'the surfaced reason must say what happened');
});

test('RED-2: while the session is invalid the poll is skipped (no /auth/session, no write) and does not spam the notice', async (t) => {
    const A = sessionOf(101);
    const B = sessionOf(102);
    resetSession(A);
    getClientState().sessionInvalid = true; // another caller already met the switch
    const notices = [];
    const release = setSessionNoticeSink((n) => {
        notices.push(n);
        return true;
    });
    t.after(release);
    const calls = installFetch(t, { sessionBody: () => B });

    await assert.rejects(() => freshSession(null), (e) => e.code === 'SESSION_CHANGED');
    assert.equal(sessionCalls(calls), 0, 'an ended session must not be re-asked');
    assert.equal(notices.length, 1, 'the already-invalid path must still surface the reason');

    await assert.rejects(
        () => guardedApi(null, '/learning/drafts/algorithm/8?language=python', { code: 'x' }, { method: 'PUT' }),
        (e) => e.code === 'SESSION_CHANGED',
    );
    assert.equal(sessionCalls(calls), 0, 'repeated background attempts must stay off the wire');
    assert.equal(draftWrites(calls), 0, 'repeated background attempts must never write');
    assert.equal(notices.length, 1, 'one account change produces one notice, not a poll-by-poll stream');
});

test('RED-3: with no view owning the DOM the stopped request is logged, never swallowed', async (t) => {
    const A = sessionOf(201);
    const B = sessionOf(202);
    resetSession(A);
    const warnings = [];
    const origWarn = console.warn;
    console.warn = (...args) => {
        warnings.push(args.map(String).join(' '));
    };
    t.after(() => {
        console.warn = origWarn;
    });
    const calls = installFetch(t, { sessionBody: () => B });

    await assert.rejects(
        () => guardedApi(null, '/learning/drafts/algorithm/8?language=python', { code: 'x' }, { method: 'PUT' }),
        (e) => e.code === 'SESSION_CHANGED',
    );

    assert.equal(warnings.length, 1, 'a stopped background request must leave one diagnostic line');
    assert.equal(
        warnings.some((line) => line.includes('account changed') || line.includes('SESSION_CHANGED')),
        true,
        'the diagnostic must identify the account change',
    );
    assert.equal(sessionCalls(calls), 1);
});

test('RED-4: "session ended" and "session re-established" stay distinct (latch resets only on an equal session)', async (t) => {
    const A = sessionOf(301);
    const B = sessionOf(302);
    const C = sessionOf(303);
    resetSession(A);
    let serverSession = B;
    const notices = [];
    const release = setSessionNoticeSink((n) => {
        notices.push(n);
        return true;
    });
    t.after(release);
    installFetch(t, { sessionBody: () => serverSession });

    await assert.rejects(() => freshSession(null), (e) => e.code === 'SESSION_CHANGED');
    assert.equal(notices.length, 1);

    // Account reload: a matching /auth/session confirms this is now the live
    // session, so the latch must clear without re-announcing the old change.
    resetSession(B);
    await freshSession(null);
    assert.equal(notices.length, 1, 'a confirmed session must not re-announce the previous change');
    assert.equal(getClientState().sessionInvalid, false);

    // A later, genuinely different session must announce again.
    serverSession = C;
    await assert.rejects(() => guardedApi(null, '/learning/preferences', { theme: 'dark' }, { method: 'PUT' }), (e) => e.code === 'SESSION_CHANGED');
    assert.equal(notices.length, 2, 'a new account change is a new, surfaced event');
});

/**
 * RED-5 reproduces the browser sequence ide.mjs:201: a run is polling every
 * 800ms, another caller (draft autosave) meets the account switch first, and the
 * poll timer armed *before* that is still queued. It must not issue a stale
 * `/submissions/{id}` read after the session ended, or the notice renders while
 * requests keep leaving the page.
 */
test('RED-5: a poll timer armed before the session ended never issues a stale read', async (t) => {
    const state = getClientState();
    state.sessionInvalid = false;
    setSession(sessionOf(401));
    state.editor = { getValue: () => 'print(1)' };
    t.after(() => {
        state.editor = null;
    });

    const requests = [];
    const timers = [];
    const notices = [];
    const view = createWorkspaceSubmissionSession({
        main: null,
        pid: 8,
        problem: { problemId: 8, revisionId: 'rev-8', mode: 'stdin_stdout', runtimes: ['python'] },
        isSysDesign: false,
        supportsCustom: true,
        viewSignal: undefined,
        live: () => true,
        getRuntime: () => 'python',
        getRunKind: () => 'samples',
        getCustomInputValue: () => '',
        isAvailable: () => true,
        isRunAvailable: () => true,
        getClientState: () => state,
        freshSessionFn: async () => {
            if (state.sessionInvalid) throw Object.assign(new Error('Account changed'), { code: 'SESSION_CHANGED' });
        },
        apiFn: async (path) => {
            requests.push(path);
            return path.endsWith('/submissions/r-1')
                ? { recordId: 'r-1', lifecycle: 'running', generation: 1, sequence: 1 }
                : { recordId: 'r-1', lifecycle: 'running', generation: 1, sequence: 1 };
        },
        noticeFn: (message) => notices.push(String(message ?? '')),
        setBusyButtons: () => {},
        setCancelDisabled: () => {},
        setAvailability: () => {},
        onRenderResult: () => {},
        onAfterSubmit: () => {},
        onInvalidateSubmit: () => {},
        createId: () => 'idem-r-1',
        setTimer: (fn) => {
            timers.push(fn);
            return timers.length - 1;
        },
        clearTimer: () => {},
        delayFn: () => 1,
    });
    t.after(() => view.dispose());

    await view.submit('run');
    assert.deepEqual(requests, ['/submissions/runs'], 'submit posts once');

    // First poll passes the periodic session check, then schedules the next one.
    await timers.shift()();
    assert.equal(requests.length, 2, 'first poll reads the record once');
    assert.equal(timers.length, 1, 'next poll timer is armed');

    // Another caller (draft autosave) meets the switch: the session has ended.
    state.sessionInvalid = true;
    const armed = timers.shift();
    await armed();

    assert.equal(requests.length, 2, 'the armed poll must not read the record after the session ended');
    assert.equal(timers.length, 0, 'polling must stay stopped, not reschedule');
    assert.equal(notices.length <= 1, true, 'no poll-by-poll notice stream');
});
