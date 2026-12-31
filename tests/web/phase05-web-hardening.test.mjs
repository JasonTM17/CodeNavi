/**
 * Phase 5 web regressions: C23 HTTP cache/CSRF/AbortSignal/XSS + C28 studios +
 * C29 lifecycle copy/signal/bfcache. Pure/offline: a tiny fake DOM covers the
 * DOM builders and modal; source assertions cover browser-only wiring.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';

if (!globalThis.location) {
    globalThis.location = {
        pathname: '/codenavi/',
        href: 'http://127.0.0.1:8080/codenavi/',
        origin: 'http://127.0.0.1:8080',
        search: '',
        hash: '',
    };
}

const ROOT = resolve(import.meta.dirname, '../..');
const SRC = join(ROOT, 'apps/web/src');
const read = (rel) => readFileSync(join(SRC, rel), 'utf8');

const { api, clearEtagCache, raceWithAbort } = await import('../../apps/web/src/core/http/api.mjs');
const { setSession, getClientState } = await import('../../apps/web/src/core/state/state.mjs');
const { loadCatalogPage, invalidateCatalog } = await import('../../apps/web/src/core/http/catalog-cache.mjs');
const { normalizeRevisionId, authoringRevisionPath } = await import('../../apps/web/src/features/authoring/author-import.mjs');
const { el, svgEl } = await import('../../apps/web/src/core/ui/dom.mjs');
const { createGraphDocument, deleteNodes, undo } = await import('../../apps/web/src/domain/sysdesign/graph-document.mjs');
const { touredKeyFor } = await import('../../apps/web/src/core/interactions/tour.mjs');
const { tutorDeniedMessage, isTutorAuthError, tutorAuthMessage } = await import('../../apps/web/src/components/tutor-drawer.mjs');
const { setLocale } = await import('../../apps/web/src/core/i18n/i18n.mjs');
const { bindWorkspaceLifecycle } = await import('../../apps/web/src/features/workspace/workspace-lifecycle.mjs');
const { anyModalOpen } = await import('../../apps/web/src/core/interactions/shortcuts.mjs');
const { createDraftConflictModal } = await import('../../apps/web/src/components/draft-conflict-modal.mjs');

function makeFakeDom() {
    class ClassList {
        constructor() { this.set = new Set(); }
        add(...names) { for (const name of names) this.set.add(name); }
        remove(...names) { for (const name of names) this.set.delete(name); }
        toggle(name, force) {
            if (force === undefined) {
                if (this.set.has(name)) this.set.delete(name);
                else this.set.add(name);
            } else if (force) this.set.add(name);
            else this.set.delete(name);
            return this.set.has(name);
        }
        contains(name) { return this.set.has(name); }
    }
    class FakeElement {
        constructor(tag, ns = null) {
            this.tagName = String(tag).toUpperCase();
            this.namespaceURI = ns;
            this.attributes = new Map();
            this.children = [];
            this.listeners = new Map();
            this.classList = new ClassList();
            this.className = '';
            this.textContent = '';
            this.id = '';
            this.hidden = false;
            this.disabled = false;
            this.tabIndex = 0;
            this.value = '';
            this.checked = false;
            this.type = '';
            this.title = '';
            this.role = '';
            this.href = '';
            this.src = '';
            this.action = '';
            this.data = '';
            this.poster = '';
            this.ownerDocument = null;
            this.parentElement = null;
            this.dataset = {};
        }
        setAttribute(key, value) {
            this.attributes.set(String(key), String(value));
            if (key === 'class') this.className = String(value);
            if (key === 'hidden') this.hidden = true;
            if (key === 'disabled') this.disabled = true;
        }
        getAttribute(key) { return this.attributes.has(key) ? this.attributes.get(key) : null; }
        removeAttribute(key) {
            this.attributes.delete(key);
            if (key === 'hidden') this.hidden = false;
            if (key === 'disabled') this.disabled = false;
        }
        hasAttribute(key) { return this.attributes.has(key); }
        addEventListener(type, fn, opts) {
            const list = this.listeners.get(type) || [];
            list.push({ fn, opts });
            this.listeners.set(type, list);
        }
        removeEventListener(type, fn) {
            const list = this.listeners.get(type) || [];
            this.listeners.set(type, list.filter((entry) => entry.fn !== fn));
        }
        dispatch(type, init = {}) {
            const event = {
                type,
                target: this,
                currentTarget: this,
                defaultPrevented: false,
                preventDefault() { this.defaultPrevented = true; },
                stopPropagation() {},
                ...init,
            };
            for (const entry of [...(this.listeners.get(type) || [])]) entry.fn(event);
            return event;
        }
        append(...nodes) {
            for (const node of nodes) {
                if (node === null || node === undefined) continue;
                node.parentElement = this;
                this.children.push(node);
            }
        }
        replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
        remove() {
            if (!this.parentElement) return;
            this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
            this.parentElement = null;
        }
        focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this; }
        contains(node) {
            if (node === this) return true;
            return this.children.some((child) => child && typeof child.contains === 'function' && child.contains(node));
        }
    }
    const doc = {
        activeElement: null,
        listeners: new Map(),
        createElement(tag) { const node = new FakeElement(tag); node.ownerDocument = doc; return node; },
        createElementNS(ns, tag) { const node = new FakeElement(tag, ns); node.ownerDocument = doc; return node; },
        addEventListener(type, fn) {
            const list = this.listeners.get(type) || [];
            list.push({ fn });
            this.listeners.set(type, list);
        },
        removeEventListener(type, fn) {
            const list = this.listeners.get(type) || [];
            this.listeners.set(type, list.filter((entry) => entry.fn !== fn));
        },
        querySelector() { return null; },
        querySelectorAll() { return []; },
    };
    doc.body = doc.createElement('body');
    doc.documentElement = doc.createElement('html');
    return doc;
}

function allElements(root, out = []) {
    out.push(root);
    for (const child of root.children || []) if (child && typeof child === 'object') allElements(child, out);
    return out;
}

test('C23: API GETs bypass the browser HTTP cache (cache: no-cache)', async (t) => {
    setSession({ domainId: 'd1', user: { id: 7 }, csrfToken: 'tok' });
    clearEtagCache();
    const calls = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (_url, init) => {
        calls.push(init);
        return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
        });
    };
    t.after(() => { globalThis.fetch = originalFetch; });
    await api('/no-cache-check');
    await api('/no-cache-check', { mutate: true });
    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[0].cache, 'no-cache');
    assert.equal(calls[1].method, 'POST');
    assert.equal(calls[1].cache, 'no-store');
});

test('C23: raceWithAbort rejects only the aborted caller and keeps the shared promise alive', async () => {
    let resolveShared;
    const shared = new Promise((resolve) => { resolveShared = resolve; });
    assert.equal(raceWithAbort(shared, null), shared, 'no signal keeps promise identity');
    const first = new AbortController();
    const second = new AbortController();
    const p1 = raceWithAbort(shared, first.signal);
    const p2 = raceWithAbort(shared, second.signal);
    first.abort();
    await assert.rejects(p1, (error) => error.name === 'AbortError');
    resolveShared({ ok: true });
    assert.deepEqual(await p2, { ok: true });
    const preAborted = new AbortController();
    preAborted.abort();
    await assert.rejects(raceWithAbort(shared, preAborted.signal), (error) => error.name === 'AbortError');
});

test('C23: catalog cache keeps the shared fetch when the first caller aborts', async (t) => {
    setSession({ domainId: 'd1', user: { id: 71 }, csrfToken: 'tok' });
    invalidateCatalog();
    let calls = 0;
    let release = null;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = () => {
        calls += 1;
        return new Promise((resolve) => {
            release = () => resolve(new Response(JSON.stringify({ items: [{ problemId: 1 }], total: 1 }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }));
        });
    };
    t.after(() => {
        globalThis.fetch = originalFetch;
        invalidateCatalog();
    });
    const c1 = new AbortController();
    const c2 = new AbortController();
    const p1 = loadCatalogPage({ page: 1 }, { signal: c1.signal });
    const p2 = loadCatalogPage({ page: 1 }, { signal: c2.signal });
    assert.equal(calls, 1, 'both callers share one in-flight request');
    c1.abort();
    await assert.rejects(p1, (error) => error.name === 'AbortError');
    release();
    const data = await p2;
    assert.equal(data.items[0].problemId, 1);
    assert.equal(calls, 1, 'aborting caller 1 never cancelled the shared request for caller 2');
});

test('C23: authoring revision ids require UUID format and encode every path segment', () => {
    const uuid = '11111111-2222-3333-4444-555555555555';
    assert.equal(normalizeRevisionId(uuid), uuid);
    assert.equal(normalizeRevisionId('../../etc/passwd'), null);
    assert.equal(normalizeRevisionId('not-a-uuid'), null);
    assert.equal(authoringRevisionPath(8, '@/../publish', 'publish'), null);
    assert.equal(
        authoringRevisionPath(8, uuid, 'publish'),
        `/authoring/problems/8/revisions/${uuid}/publish`,
    );
    const view = read('features/authoring/author-view.mjs');
    assert.match(view, /authoringRevisionPath\(problemId, revisionId/);
    assert.equal(view.includes('/revisions/${revisionId}'), false, 'revisionId is never interpolated raw into a URL');
    assert.equal(view.includes('/revisions/${revisionId}/'), false);
});

test('C23: dom.mjs and svgEl enforce URL allowlist, case-insensitive URL attrs, events and dangerous tags', () => {
    const doc = makeFakeDom();
    const previousDocument = globalThis.document;
    globalThis.document = doc;
    try {
        for (const tag of ['script', 'style', 'iframe', 'foreignObject', 'object', 'embed', 'base', 'meta']) {
            assert.throws(() => el(tag), /Unsafe tag/, `el blocks ${tag}`);
            assert.throws(() => svgEl(tag), /Unsafe tag/, `svgEl blocks ${tag}`);
        }
        let clicks = 0;
        const link = el('a', {
            href: 'https://example.com/a',
            ONCLICK: 'alert(1)',
            onclick: () => { clicks += 1; },
        });
        assert.equal(link.href, 'https://example.com/a');
        const clickListeners = link.listeners.get('click') || [];
        assert.equal(clickListeners.length, 1, 'only Function handlers become listeners');
        clickListeners[0].fn();
        assert.equal(clicks, 1);
        assert.equal(el('div', { onclick: 'alert(1)' }).onclick, undefined, 'string on* is dropped');

        for (const unsafe of [
            'javascript:alert(1)',
            'JaVaScRiPt:alert(1)',
            'java\tscript:alert(1)',
            'vbscript:msgbox(1)',
            'data:text/html,<script>alert(1)</script>',
            'data:image/svg+xml,<svg onload=alert(1)>',
            'data:application/xhtml+xml,<x/>',
            '//evil.example/path',
        ]) {
            const node = el('a', {
                href: unsafe,
                src: unsafe,
                action: unsafe,
                formaction: unsafe,
                data: unsafe,
                poster: unsafe,
                srcset: `${unsafe} 1x`,
                HREF: unsafe,
            });
            assert.equal(node.href, '', `href blocked: ${unsafe}`);
            assert.equal(node.src, '', `src blocked: ${unsafe}`);
            assert.equal(node.action, '', `action blocked: ${unsafe}`);
            for (const attr of ['formaction', 'data', 'poster', 'srcset', 'HREF']) {
                assert.equal(node.attributes.has(attr), false, `${attr} blocked: ${unsafe}`);
            }
        }
        assert.equal(
            el('img', { src: 'data:image/png;base64,iVBORw0KGgo=' }).src,
            'data:image/png;base64,iVBORw0KGgo=',
        );
        for (const safe of ['/codenavi/x', '#frag', 'http://example.com/a', 'https://example.com/a']) {
            assert.equal(el('a', { href: safe }).href, safe);
        }
        const blocked = el('div', { innerHTML: '<img src=x>', style: 'color:red', STYLE: 'x' });
        assert.equal(blocked.innerHTML, undefined);
        assert.equal(blocked.attributes.has('style'), false);
        const svgUnsafe = svgEl('a', {
            'xlink:href': 'javascript:alert(1)',
            'XLINK:HREF': 'javascript:alert(2)',
            href: 'javascript:alert(1)',
            transform: 'translate(0 0)',
        });
        assert.equal(svgUnsafe.attributes.has('xlink:href'), false);
        assert.equal(svgUnsafe.attributes.has('XLINK:HREF'), false);
        assert.equal(svgUnsafe.attributes.has('href'), false);
        assert.equal(svgUnsafe.attributes.get('transform'), 'translate(0 0)');
        assert.equal(svgEl('use', { 'xlink:href': '#icon' }).attributes.get('xlink:href'), '#icon');
        let svgClicks = 0;
        const svgEvent = svgEl('g', { onclick: () => { svgClicks += 1; }, onload: 'alert(1)' });
        assert.equal((svgEvent.listeners.get('click') || []).length, 1);
        assert.equal((svgEvent.listeners.get('load') || []).length, 0);
        svgEvent.listeners.get('click')[0].fn();
        assert.equal(svgClicks, 1);
    } finally {
        globalThis.document = previousDocument;
    }
});

test('C23: canvas.mjs escapes node ids in every query selector', () => {
    const canvas = read('components/system-design/canvas.mjs');
    assert.match(canvas, /CSS\.escape/);
    assert.equal(canvas.includes('[data-node-id="${nodeId}"]'), false, 'raw node id selectors are escaped');
    assert.equal(canvas.includes('[data-node-id="${safeNodeId}"]'), false);
    assert.match(canvas, /const nodeSelector = \(nodeId\) =>/);
});

test('C23: auth session update stores setSession and authenticated mutations use guardedApi', () => {
    const auth = read('features/auth/auth-view.mjs');
    assert.match(auth, /api\('\/auth\/session'\)\.then\(\(session\) => \{[\s\S]{0,200}setSession\(session\)/);
    for (const path of ['/auth/logout', '/auth/password/change', '/auth/email/verify/request', '/auth/email/update']) {
        assert.ok(auth.includes(`guardedApi(main, '${path}'`), `${path} must use guardedApi`);
    }
    assert.match(read('features/game/level-view.mjs'), /guardedApi\(main, '\/game\/hints'/);
    assert.match(read('features/game/level-session.mjs'), /guardedApi\(null, path, body, options\)/);
    assert.match(read('components/tutor-drawer.mjs'), /guardedApi\(null, path, body, options\)/);
});

test('C23: level session production mutations refresh the session/CSRF token via guardedApi', async (t) => {
    const previousFetch = globalThis.fetch;
    const session = { domainId: 'd1', user: { id: 7, name: 'Learner' }, csrfToken: 'fresh-csrf' };
    setSession({ ...session, csrfToken: 'stale-csrf' });
    clearEtagCache();
    const calls = [];
    globalThis.fetch = async (url, init) => {
        calls.push({ url: String(url), method: init.method, csrf: init.headers['X-CodeNavi-CSRF'] });
        if (String(url).endsWith('/auth/session')) {
            return new Response(JSON.stringify(session), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        if (String(url).endsWith('/submissions/runs')) {
            return new Response(JSON.stringify({ recordId: 'rec-1' }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        if (String(url).endsWith('/submissions/rec-1')) {
            return new Response(JSON.stringify({ recordId: 'rec-1', problemId: 1, lifecycle: 'finished', verdict: 'AC' }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        }
        if (String(url).endsWith('/game/profile')) {
            return new Response(JSON.stringify({ signedIn: true }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        throw new Error(`Unexpected request: ${url}`);
    };
    t.after(() => { globalThis.fetch = previousFetch; });
    const { createGameLevelSession } = await import('../../apps/web/src/features/game/level-session.mjs');
    let result = null;
    const levelSession = createGameLevelSession({
        levelId: '1',
        getRevisionId: () => '11111111-2222-3333-4444-555555555555',
        getRuntime: () => 'python',
        getSource: () => 'print(1)',
        live: () => true,
        onResult: async (_purpose, record) => { result = record; },
        pollIntervalMs: 0,
        delayFn: () => 0,
    });
    await levelSession.submit('run');
    assert.ok(result);
    const post = calls.find((call) => call.url.endsWith('/submissions/runs'));
    assert.equal(post.method, 'POST');
    assert.equal(post.csrf, 'fresh-csrf', 'mutation uses the refreshed CSRF token after freshSession');
    assert.ok(calls.findIndex((call) => call.url.endsWith('/auth/session')) < calls.indexOf(post));
});

test('C28: graph document deleteNodes is one undo step; controller fixes zoom/delete/activateNode', () => {
    const doc = createGraphDocument({
        nodes: [
            { id: 'a', type: 'client_ingress' },
            { id: 'b', type: 'app_server' },
            { id: 'c', type: 'primary_db' },
        ],
        edges: [
            { from: 'a', to: 'b', kind: 'sync' },
            { from: 'b', to: 'c', kind: 'sync' },
        ],
    });
    const next = deleteNodes(doc, ['a', 'c']);
    assert.equal(next.past.length, doc.past.length + 1, 'multi-node delete adds one undo snapshot');
    assert.deepEqual(next.semantic.nodes.map((node) => node.id), ['b']);
    assert.equal(next.semantic.edges.length, 0);
    const restored = undo(next);
    assert.deepEqual(restored.semantic.nodes.map((node) => node.id), ['a', 'b', 'c']);
    assert.equal(restored.semantic.edges.length, 2);

    const controller = read('components/system-design/graph-editor-controller.mjs');
    assert.match(controller, /const selectedDoc = setSelection\(doc, nextSelected\);/);
    assert.match(controller, /\.\.\.selectedDoc\.view/);
    assert.match(controller, /Zoom = \$\{next\.view\.camera\.zoom\.toFixed\(2\)\}/);
    assert.match(controller, /deleteNodes\(doc, toDelete\)/);
});

test('C28: workbench reset/emit, inspector/JSON/RAG history, Delete key and pointercancel cleanup are wired', () => {
    const workbench = read('components/system-design/workbench.mjs');
    const resetBlock = workbench.slice(workbench.indexOf('onResetStarter: () =>'), workbench.indexOf('onApplyRawJson'));
    assert.match(resetBlock, /emitChange\(\);/);
    const rawBlock = workbench.slice(workbench.indexOf('function applyRawJson'), workbench.indexOf('function renderAll'));
    assert.ok(rawBlock.indexOf('pushHistory();') > 0);
    assert.ok(rawBlock.indexOf('pushHistory();') < rawBlock.indexOf('topology = result.topology;'));
    assert.match(read('components/system-design/inspector.mjs'), /pushHistory\(\);/);
    const rag = read('components/system-design/sd-workbench-rag.mjs');
    assert.match(rag, /pushHistory/);
    assert.match(rag, /addEdge\(appId, nodeId, 'sync'/);
    const renderer = read('components/system-design/sd-canvas-renderer.mjs');
    assert.match(renderer, /ev\.key === 'Delete' \|\| ev\.key === 'Backspace'/);
    assert.match(renderer, /addEventListener\('pointercancel'/);
    assert.match(renderer, /if \(isDisposed\(\) \|\| !getRoot\(\)\.isConnected\) return;/);
    const interaction = read('components/system-design/sd-canvas-interaction.mjs');
    assert.match(interaction, /addEventListener\('pointercancel'/);
    assert.match(interaction, /activeGestures\?\.add\(cleanup\)/);
    assert.match(read('components/pattern-studio/blueprint.mjs'), /addEventListener\('pointercancel'/);
});

test('C28: draft conflict modal locks modals, hides keep on deleted, cancels on backdrop and restores focus', () => {
    const doc = makeFakeDom();
    const previousDocument = globalThis.document;
    globalThis.document = doc;
    try {
        const trigger = doc.createElement('button');
        let canceled = 0;
        let kept = 0;
        const modal = createDraftConflictModal({
            serverVersion: 4,
            serverCode: 'print(1)',
            localCode: 'print(2)',
            deleted: true,
            returnFocusTo: trigger,
            onCancel: () => { canceled += 1; },
            onKeepServer: () => { kept += 1; },
            documentRef: doc,
        });
        assert.equal(anyModalOpen(), false);
        modal.open();
        assert.equal(anyModalOpen(), true, 'setModal(draft-conflict, true) is active');
        assert.equal(modal.isOpen(), true);
        const buttons = allElements(modal.dialog).filter((node) => node.tagName === 'BUTTON');
        const keepBtn = buttons.find((node) => node.textContent === modal.copy.keepLabel);
        const overwriteBtn = buttons.find((node) => node.textContent === modal.copy.overwriteLabel);
        assert.ok(keepBtn && overwriteBtn);
        assert.equal(keepBtn.disabled, true);
        assert.equal(keepBtn.hidden, true);
        assert.equal(doc.activeElement, overwriteBtn, 'focus starts on overwrite when server draft is deleted');
        modal.settle('keep-server');
        assert.equal(modal.isOpen(), true, 'deleted tombstone cannot adopt a missing server draft');
        modal.element.dispatch('click');
        assert.equal(modal.isOpen(), false);
        assert.equal(anyModalOpen(), false, 'setModal(draft-conflict, false) releases shortcuts');
        assert.equal(canceled, 1);
        assert.equal(kept, 0);
        assert.equal(doc.activeElement, trigger, 'focus returns to the trigger');
        const workspace = read('features/workspace/workspace-view.mjs');
        assert.match(workspace, /returnFocusTo: typeof document !== 'undefined' \? document\.activeElement : null/);
    } finally {
        globalThis.document = previousDocument;
    }
});

test('C29: tour key is scoped by (domainId, userId), start is abortable and stop never records toured', () => {
    const a = touredKeyFor('default', 7);
    const b = touredKeyFor('tenant-a', 7);
    const c = touredKeyFor('default', 8);
    assert.equal(new Set([a, b, c]).size, 3);
    assert.ok(a.includes('default') && a.includes('7'));
    assert.equal(touredKeyFor('', 7), null);
    const tour = read('core/interactions/tour.mjs');
    assert.match(tour, /new AbortController\(\)/);
    assert.match(tour, /api\('\/submissions\?page=1&pageSize=1', undefined, \{ signal: controller\.signal \}\)/);
    const stopBlock = tour.slice(tour.indexOf('function stop()'), tour.indexOf('function finish()'));
    assert.equal(stopBlock.includes('storage.set'), false, 'stop() cleans up without writing toured');
    const finishBlock = tour.slice(tour.indexOf('function finish()'), tour.indexOf('function reposition()'));
    assert.match(finishBlock, /storage\.set\(key, '1'\)/);
    assert.match(tour, /dispose\(\) \{\s*stop\(\);/);
});

test('C29: tutor copy handles consent-not-granted, level-not-unlocked and HTTP 401', () => {
    setLocale('vi');
    assert.match(tutorDeniedMessage('consent-not-granted'), /lưu ngữ cảnh/);
    assert.match(tutorDeniedMessage('level-not-unlocked'), /màn chơi/);
    setLocale('en');
    assert.match(tutorDeniedMessage('consent-not-granted'), /context retention/i);
    assert.match(tutorDeniedMessage('level-not-unlocked'), /level/i);
    assert.equal(isTutorAuthError({ status: 401 }), true);
    assert.equal(isTutorAuthError({ code: 'SESSION_REQUIRED' }), true);
    assert.equal(isTutorAuthError({ code: 'OTHER' }), false);
    assert.match(tutorAuthMessage(), /signed out|expired/i);
    setLocale('vi');
    const tutor = read('components/tutor-drawer.mjs');
    assert.match(tutor, /isTutorAuthError\(err\)/);
    assert.match(tutor, /tutorDeniedMessage\(data\?\.policyReason\)/);
});

test('C29: contest view renders scoring and forwards signal; history compare normalizes records', () => {
    const contest = read('features/contests/contest-view.mjs');
    assert.match(contest, /String\(contest\.scoring \|\| 'acm'\)\.toUpperCase\(\)/);
    assert.match(contest, /api\('\/contests', undefined, \{ signal: ctx\?\.signal \}\)/);
    const history = read('features/history/history-view.mjs');
    const compare = history.slice(history.indexOf('async function compareSelected'), history.indexOf('const view ='));
    assert.match(compare, /normalizeSubmissionRecord\(rawA\)/);
    assert.match(compare, /normalizeSubmissionRecord\(rawB\)/);
});

test('C29: bfcache pageshow resume helper and particle visibilitychange restore loops', () => {
    const winListeners = new Map();
    const docListeners = new Map();
    const add = (map, type, fn) => { const list = map.get(type) || []; list.push(fn); map.set(type, list); };
    const remove = (map, type, fn) => map.set(type, (map.get(type) || []).filter((entry) => entry !== fn));
    const emit = (map, type, event = {}) => { for (const fn of [...(map.get(type) || [])]) fn(event); };
    const win = { addEventListener: (type, fn) => add(winListeners, type, fn), removeEventListener: (type, fn) => remove(winListeners, type, fn) };
    const doc = { addEventListener: (type, fn) => add(docListeners, type, fn), removeEventListener: (type, fn) => remove(docListeners, type, fn) };
    let resumed = 0;
    let hidden = 0;
    let flushed = 0;
    const handle = bindWorkspaceLifecycle({
        win,
        doc,
        live: () => true,
        onPagehide: () => { flushed += 1; },
        onVisibility: () => { hidden += 1; },
        onResume: () => { resumed += 1; },
    });
    emit(winListeners, 'pageshow', { persisted: true });
    emit(winListeners, 'pageshow', { persisted: false });
    assert.equal(resumed, 1, 'only bfcache pageshow resumes');
    emit(docListeners, 'visibilitychange');
    assert.equal(hidden, 1);
    emit(winListeners, 'pagehide');
    assert.equal(flushed, 1);
    handle.dispose();
    emit(winListeners, 'pageshow', { persisted: true });
    assert.equal(resumed, 1, 'dispose removes the pageshow listener');
    const renderer = read('components/system-design/sd-canvas-renderer.mjs');
    assert.match(renderer, /addEventListener\('visibilitychange', onVisibility\)/);
    assert.match(renderer, /removeEventListener\('visibilitychange', onVisibility\)/);
    assert.match(read('features/workspace/workspace-view.mjs'), /bindWorkspaceLifecycle\(/);
});
