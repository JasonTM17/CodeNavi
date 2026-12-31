/**
 * V3-P5 / PROF-07 — in-app navigation instead of full document reloads.
 *
 * Controller-verified inventory on `main`: 4 `location.reload()` calls
 * (`main.mjs`, `core/http/api.mjs`, `features/auth/auth-forms.mjs`,
 * `features/workspace/workspace-view.mjs`) plus 6 `location.href = ...`
 * assignments and 1 `location.replace(...)` (auth/author/contest views). Every
 * one of those is a full document load: it drops in-flight work, re-imports the
 * whole module graph and is the failure mode behind the stale-ES-module class of
 * bugs (LBUG-06). They must route through `core/router/navigation.mjs`.
 *
 * Two oracles:
 *  1. static: no source file may contain a full-navigation sink (the scanner is
 *     proven non-vacuous on a synthetic sample);
 *  2. behavioural: `navigateTo` emits one cancelable `codenavi:navigate` event
 *     with the resolved in-app URL, refuses cross-origin targets, and carries
 *     `restartSession` for the flows that genuinely need a session re-boot —
 *     without ever touching `location.reload`.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import test from 'node:test';

const ROOT = resolve(import.meta.dirname, '../..');
const SRC = join(ROOT, 'apps/web/src');

if (!globalThis.location) {
    globalThis.location = {
        pathname: '/codenavi/',
        href: 'http://127.0.0.1:8080/codenavi/',
        origin: 'http://127.0.0.1:8080',
        search: '',
        hash: '',
        reload: () => {
            throw new Error('location.reload must never be called');
        },
    };
}

const { NAVIGATE_EVENT, navigateTo, resolveNavigation } = await import(
    '../../apps/web/src/core/router/navigation.mjs'
);

const FULL_NAVIGATION_SINKS = [
    ['location.reload(', /location\.reload\s*\(/],
    ['location.href assignment', /(?:window\.|document\.)?location\.href\s*=/],
    ['location.replace(', /(?:window\.|document\.)?location\.replace\s*\(/],
    ['location.assign(', /(?:window\.|document\.)?location\.assign\s*\(/],
    ['history.go(0)', /history\.go\s*\(\s*0\s*\)/],
];

function sourceFiles(dir = SRC, out = []) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) sourceFiles(full, out);
        else if (/\.(?:mjs|js)$/.test(entry.name)) out.push(full);
    }
    return out;
}

/** Drop block/line comments so documentation about the banned sinks is not a hit. */
function codeOnly(text) {
    const out = [];
    let inBlock = false;
    for (const line of text.split(/\r?\n/)) {
        const trimmedStart = line.trimStart();
        if (inBlock) {
            if (trimmedStart.includes('*/')) inBlock = false;
            continue;
        }
        if (trimmedStart.startsWith('/*')) {
            inBlock = !trimmedStart.includes('*/');
            continue;
        }
        if (trimmedStart.startsWith('//')) continue;
        out.push(line);
    }
    return out;
}

function scanForFullNavigations(sources) {
    const hits = [];
    for (const [file, text] of sources) {
        const rel = relative(ROOT, file).replaceAll('\\', '/');
        for (const line of codeOnly(text)) {
            for (const [name, pattern] of FULL_NAVIGATION_SINKS) {
                if (pattern.test(line)) hits.push(`${rel}: ${name}`);
            }
        }
    }
    return hits;
}

test('static: no web source performs a full document navigation', () => {
    const sources = sourceFiles().map((file) => [file, readFileSync(file, 'utf8')]);
    assert.ok(sources.length > 100, `expected the whole web tree, scanned ${sources.length} files`);
    assert.deepEqual(scanForFullNavigations(sources), [], 'full navigations must go through navigateTo()');
});

test('oracle is non-vacuous: the scanner flags every planted sink', () => {
    const planted = [
        'if (x) location.reload();',
        'location.href = `${base}/account`;',
        'window.location.href = target;',
        "scheduleResetRedirect(() => { location.replace(`${base}/account`); });",
        'location.assign(url);',
        'history.go(0);',
    ].join('\n');
    const hits = scanForFullNavigations([[join(SRC, 'main.mjs'), planted]]);
    assert.equal(hits.length, 6, `every planted sink must be caught: ${hits.join(' | ')}`);
});

test('the ten verified navigation sites now call navigateTo / restartSession', () => {
    const read = (rel) => readFileSync(join(SRC, rel), 'utf8');
    const expected = {
        'main.mjs': ['NAVIGATE_EVENT', 'restartApplication'],
        'core/http/api.mjs': ['navigateTo('],
        'features/auth/auth-view.mjs': ['navigateTo('],
        'features/auth/auth-forms.mjs': ['navigateTo('],
        'features/workspace/session-invalid-view.mjs': ['navigateTo('],
        'features/authoring/author-view.mjs': ['navigateTo('],
        'features/contests/contest-view.mjs': ['navigateTo('],
    };
    for (const [file, needles] of Object.entries(expected)) {
        const text = read(file);
        for (const needle of needles) assert.ok(text.includes(needle), `${file} must use ${needle}`);
    }
    // The session-re-boot path (logout, password change, reset, verify, account
    // change) is the SPA equivalent of a reload and has to stay explicit.
    const restartCallers = ['core/http/api.mjs', 'features/auth/auth-view.mjs', 'features/auth/auth-forms.mjs', 'features/workspace/session-invalid-view.mjs']
        .filter((file) => /restartSession:\s*true/.test(read(file)));
    assert.deepEqual(restartCallers, [
        'core/http/api.mjs',
        'features/auth/auth-view.mjs',
        'features/auth/auth-forms.mjs',
        'features/workspace/session-invalid-view.mjs',
    ], 'every replaced reload must request an explicit session re-boot');
});

function withRouterHost(run) {
    const events = [];
    const warnings = [];
    const originalWindow = globalThis.window;
    const originalWarn = console.warn;
    // A mounted router cancels the event (`dispatchEvent` returns false).
    globalThis.window = {
        dispatchEvent(event) {
            event.preventDefault();
            events.push(event);
            return false;
        },
    };
    console.warn = (...args) => warnings.push(args.map(String).join(' '));
    try {
        run(events, warnings);
    } finally {
        console.warn = originalWarn;
        globalThis.window = originalWindow;
    }
}

test('resolveNavigation keeps same-origin in-app URLs and refuses external redirects', () => {
    assert.deepEqual(resolveNavigation('/codenavi/leaderboard'), {
        url: '/codenavi/leaderboard',
        replace: false,
        restartSession: false,
    });
    assert.deepEqual(resolveNavigation('/codenavi/account?reset=abc', { replace: true }), {
        url: '/codenavi/account?reset=abc',
        replace: true,
        restartSession: false,
    });
    assert.deepEqual(resolveNavigation('/codenavi/game', { restartSession: true }), {
        url: '/codenavi/game',
        replace: false,
        restartSession: true,
    });
    assert.equal(resolveNavigation(null), null, 'a target is required: no implicit current-URL navigation');
    assert.equal(resolveNavigation(''), null, 'an empty target is not a navigation');
    assert.equal(
        resolveNavigation('http://127.0.0.1:8080/codenavi/game').url,
        '/codenavi/game',
        'absolute same-origin URLs resolve to their app path',
    );
    assert.equal(resolveNavigation('https://evil.example/x'), null, 'cross-origin targets are refused');
    assert.equal(resolveNavigation('//evil.example/x'), null, 'protocol-relative targets are refused');
    assert.equal(resolveNavigation('javascript:alert(1)'), null, 'javascript: URLs are refused');
    assert.equal(
        resolveNavigation('/codenavi/game', {}, 'http://127.0.0.1:8080/codenavi/history').url,
        '/codenavi/game',
    );
});

test('navigateTo emits one cancelable event and never reloads the document', () => {
    withRouterHost((events) => {
        assert.equal(navigateTo('/codenavi/history'), true);
        assert.equal(events.length, 1, 'exactly one navigation event');
        assert.equal(events[0].type, NAVIGATE_EVENT);
        assert.equal(events[0].cancelable, true);
        assert.deepEqual(events[0].detail, {
            url: '/codenavi/history',
            replace: false,
            restartSession: false,
        });
        assert.equal(navigateTo('https://evil.example/x'), false, 'cross-origin navigation is refused');
        assert.equal(events.length, 1, 'a refused target dispatches nothing');
    });
});

test('a same-URL restart is the reload replacement and keeps the replace flag', () => {
    withRouterHost((events, warnings) => {
        const href = location.href;
        assert.equal(navigateTo(href, { restartSession: true }), true);
        assert.deepEqual(events[0].detail, {
            url: '/codenavi/',
            replace: false,
            restartSession: true,
        });
        assert.deepEqual(warnings, [], 'the router host handled it, so nothing is dropped');
    });
});

test('with no router mounted the navigation is announced, not silently swallowed', () => {
    const originalWindow = globalThis.window;
    const warnings = [];
    const originalWarn = console.warn;
    globalThis.window = undefined;
    console.warn = (...args) => warnings.push(args.map(String).join(' '));
    try {
        assert.equal(navigateTo('/codenavi/history'), false);
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /router/i);
    } finally {
        console.warn = originalWarn;
        globalThis.window = originalWindow;
    }
});
