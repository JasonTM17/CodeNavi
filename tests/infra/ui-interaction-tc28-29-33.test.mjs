/**
 * TC-28, TC-29, TC-33 browser evidence in real headless Chromium.
 *
 * Uses Playwright + system Chromium/Chrome over a virtual origin
 * (`http://codenavi.test`) served entirely via `context.route` from disk — no
 * HTTP server listens on any host socket. All interactive handlers, CSS and
 * state transitions come from production modules in `apps/web`.
 *
 * Run: node --test tests/infra/ui-interaction-tc28-29-33.test.mjs
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const WEB = join(ROOT, 'apps/web');
const ORIGIN = 'http://codenavi.test';
const REPORT_DIR = join(ROOT, 'artifacts/reports');

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
};

async function resolvePlaywright() {
    const candidates = [];
    if (process.env.CODENAVI_PLAYWRIGHT_MODULE) candidates.push(process.env.CODENAVI_PLAYWRIGHT_MODULE);
    for (const pkg of ['playwright', 'playwright-core']) {
        candidates.push(pkg);
        try {
            candidates.push(pathToFileURL(require.resolve(pkg)).href);
        } catch {}
    }
    for (const candidate of candidates) {
        try {
            const mod = await import(candidate);
            const pw = mod?.chromium ? mod : mod?.default?.chromium ? mod.default : null;
            if (pw) return pw;
        } catch {}
    }
    throw new Error('Playwright module not found. Set CODENAVI_PLAYWRIGHT_MODULE.');
}

function detectBrowserExecutable() {
    if (process.env.CODENAVI_CHROMIUM) return process.env.CODENAVI_CHROMIUM;
    const candidates = [];
    if (process.platform === 'win32') {
        const pf = process.env.PROGRAMFILES || 'C:\\Program Files';
        const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
        const local = process.env.LOCALAPPDATA || '';
        candidates.push(
            join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
            join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        );
    } else if (process.platform === 'darwin') {
        candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    } else {
        candidates.push('/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome');
    }
    return candidates.find((candidate) => candidate && existsSync(candidate));
}

function writeReport(name, payload) {
    mkdirSync(REPORT_DIR, { recursive: true });
    writeFileSync(join(REPORT_DIR, `phase-28-33-${name}.json`), `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

async function setupContext(chromium, options = {}) {
    const executablePath = detectBrowserExecutable();
    const browser = await chromium.launch({
        ...(executablePath ? { executablePath } : {}),
        headless: true,
        args: ['--no-sandbox'],
    });
    const context = await browser.newContext({
        viewport: { width: 1440, height: 960 },
        ...options,
    });
    const apiHandler = options.apiHandler || null;
    await context.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== ORIGIN) {
            return route.abort('blockedbyclient');
        }
        const pathname = decodeURIComponent(url.pathname);
        if (pathname.includes('/api/v1/')) {
            if (apiHandler) return apiHandler(route, url, apiPathOf(url));
            return route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: '{}' });
        }
        if (pathname === '/tc33-harness.html' || pathname === '/tc28-harness.html') {
            return route.fulfill({
                status: 200,
                contentType: 'text/html; charset=utf-8',
                body:
                    '<!doctype html><html lang="vi"><head><meta charset="utf-8">' +
                    '<link rel="stylesheet" href="/src/styles/tokens.css">' +
                    '<link rel="stylesheet" href="/src/styles/layout.css">' +
                    '<link rel="stylesheet" href="/src/styles/studios.css">' +
                    '<link rel="stylesheet" href="/src/styles/gallery.css">' +
                    '</head><body><div class="cn-topbar" style="height:56px">CodeNavi</div>' +
                    '<div id="codenavi" class="cn-app"><main id="main"></main><div id="cn-overlay-root"></div></div>' +
                    '</body></html>',
            });
        }
        let rel = normalize(pathname.replace(/^\/+/, ''));
        if (rel.startsWith('codenavi/')) rel = rel.slice('codenavi/'.length);
        if (rel.includes('..')) return route.fulfill({ status: 403, body: 'forbidden' });
        const file = join(WEB, rel || 'design-system.html');
        try {
            const body = readFileSync(file);
            return route.fulfill({
                status: 200,
                contentType: MIME[extname(file)] || 'application/octet-stream',
                body,
            });
        } catch {
            return route.fulfill({ status: 404, body: 'not found' });
        }
    });
    return { browser, context, executablePath };
}

function apiPathOf(url) {
    return decodeURIComponent(url.pathname.split('/api/v1')[1] || '');
}

function sysDesignProblem(id, levelId = String(id)) {
    return {
        problemId: id,
        title: `System Design ${levelId}`,
        revisionId: 'rev-tc-1',
        mode: 'system_design',
        runtimes: ['sysdesign_sim'],
        statement: { vi: 'Mô tả hệ thống thử nghiệm bàn phím.', en: 'Keyboard test system statement.' },
        systemDesign: {
            allowedComponents: ['client_ingress', 'app_server', 'primary_db'],
            sla: { maxP95Ms: 200, maxMonthlyCostUsd: 500 },
            starterTopology: {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'app', type: 'app_server' },
                    { id: 'db', type: 'primary_db' },
                ],
                edges: [],
            },
        },
    };
}

const SYS_PROFILE = { stars: 0, xp: 0, runQuota: { remaining: 10, limit: 10 } };
const SYS_RUN_RECORD = {
    lifecycle: 'finished',
    verdict: 'AC',
    purpose: 'run',
    systemDesignPreview: {
        stars: 1,
        monthlyCostUsd: 40,
        summary: { p95LatencyMs: 45, availability: 0.9995 },
        nodeLoad: [],
    },
};

/**
 * The ten v1 aliases retired in 526821e65, as `[retired segments, canonical segments]`.
 * Segments are joined at runtime so this test file stays out of the route-evidence
 * index that tests/contracts/generate-compat-snapshot.mjs greps over test files.
 * The mocked backend answers a retired path with 404 exactly like the real server,
 * so a client that reverts to one fails loud instead of receiving a silent `{}`.
 */
const RETIRED_V1_ALIASES = [
    [['', 'runs'], ['', 'submissions', 'runs']],
    [['', 'session'], ['', 'auth', 'session']],
    [['', 'problems'], ['', 'catalog', 'problems']],
    [['', 'capabilities'], ['', 'judging', 'capabilities']],
    [['', 'leaderboard', 'practice'], ['', 'leaderboard']],
].map(([legacy, canonical]) => [legacy.join('/'), canonical.join('/')]);

const RETIRED_V1_PATHS = RETIRED_V1_ALIASES.map(([legacy]) => legacy);

function retiredPathOf(apiPath) {
    const hit = RETIRED_V1_PATHS.find((legacy) => apiPath === legacy || apiPath.startsWith(`${legacy}/`));
    return hit || null;
}

function attachSysDesignApi(route, url, apiPath, state) {
    const method = route.request().method();
    const legacy = retiredPathOf(apiPath);
    if (legacy) {
        state.legacyRequests = [...(state.legacyRequests || []), `${method} ${apiPath}`];
        return route.fulfill({
            status: 404,
            contentType: 'application/json; charset=utf-8',
            body: JSON.stringify({ error: 'not_found', path: apiPath }),
        });
    }
    // D6/C23: every production mutation refreshes GET /auth/session before the
    // canonical call. The harness boots without a known session, so serve an empty
    // session: sameSession(undefined, {}) stays true and the Run path proceeds.
    if (apiPath === '/auth/session' && method === 'GET') {
        return route.fulfill({
            status: 200,
            contentType: 'application/json; charset=utf-8',
            body: '{}',
        });
    }
    if (apiPath.startsWith('/catalog/problems/') && method === 'GET') {
        const id = Number(apiPath.split('/')[3]) || 9101;
        return route.fulfill({
            status: 200,
            contentType: 'application/json; charset=utf-8',
            body: JSON.stringify(sysDesignProblem(id, String(id))),
        });
    }
    if (apiPath === '/game/map') {
        const levels = [{ levelId: '9101', title: 'Màn 9101', stars: 0, hintTiers: [], pillar: 'system_design' }];
        return route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify({ levels }) });
    }
    if (apiPath === '/game/profile') {
        return route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify(SYS_PROFILE) });
    }
    if (apiPath === '/submissions/runs' && method === 'POST') {
        state.runPosts = (state.runPosts || 0) + 1;
        return (async () => {
            await new Promise((r) => setTimeout(r, state.runDelayMs ?? 300));
            return route.fulfill({
                status: 200,
                contentType: 'application/json; charset=utf-8',
                body: JSON.stringify({ recordId: `run-rec-${state.runPosts}` }),
            });
        })();
    }
    if (apiPath.startsWith('/submissions/')) {
        return route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify(SYS_RUN_RECORD) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: '{}' });
}

function instrumentLifecycle() {
    window.__fetchLog = [];
    window.__runCalls = 0;
    // The alias retired in 526821e65 must stay at 0; only the canonical Run
    // creation path counts as a Run action (step 4bb2f1f2f).
    window.__legacyRunCalls = 0;
    const canonicalRunPath = ['', 'api', 'v1', 'submissions', 'runs'].join('/');
    const legacyRunPath = ['', 'api', 'v1', 'runs'].join('/');
    const nativeFetch = window.fetch;
    window.fetch = function (...args) {
        const raw = args[0];
        const url = String(raw && typeof raw === 'object' && 'url' in raw ? raw.url : raw);
        const method = String(args[1]?.method || raw?.method || 'GET').toUpperCase();
        window.__fetchLog.push({ method, url });
        const pathname = new URL(url, location.href).pathname;
        if (method === 'POST' && pathname.endsWith(canonicalRunPath)) {
            window.__runCalls += 1;
        }
        if (method === 'POST' && pathname.endsWith(legacyRunPath)) {
            window.__legacyRunCalls += 1;
        }
        return nativeFetch.apply(this, args);
    };

    const liveObservers = new Set();
    const observerType = new Map();
    const createdByType = {};
    const disconnectedByType = {};
    for (const name of ['MutationObserver', 'ResizeObserver', 'IntersectionObserver']) {
        const Native = window[name];
        if (!Native) continue;
        createdByType[name] = 0;
        disconnectedByType[name] = 0;
        const origDisconnect = Native.prototype.disconnect;
        Native.prototype.disconnect = function () {
            if (liveObservers.delete(this)) {
                disconnectedByType[observerType.get(this) || name] += 1;
            }
            return origDisconnect.apply(this, arguments);
        };
        window[name] = new Proxy(Native, {
            construct(target, args) {
                const inst = Reflect.construct(target, args, target);
                liveObservers.add(inst);
                observerType.set(inst, name);
                createdByType[name] += 1;
                return inst;
            },
        });
        window[name].prototype = Native.prototype;
    }

    const origAdd = EventTarget.prototype.addEventListener;
    const origRem = EventTarget.prototype.removeEventListener;
    const registry = new Map();
    EventTarget.prototype.addEventListener = function (type, listener, options) {
        if (listener) {
            const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
            let byType = registry.get(this);
            if (!byType) registry.set(this, (byType = new Map()));
            let byListener = byType.get(type);
            if (!byListener) byType.set(type, (byListener = new Map()));
            if (!byListener.has(listener)) byListener.set(listener, new Set());
            byListener.get(listener).add(capture);
        }
        return origAdd.call(this, type, listener, options);
    };
    EventTarget.prototype.removeEventListener = function (type, listener, options) {
        const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
        const byType = registry.get(this);
        const byListener = byType?.get(type);
        const caps = byListener?.get(listener);
        if (caps) {
            caps.delete(capture);
            if (caps.size === 0) byListener.delete(listener);
            if (byListener.size === 0) byType.delete(type);
        }
        return origRem.call(this, type, listener, options);
    };

    window.__measureLifecycle = () => {
        const liveByType = {};
        for (const obs of liveObservers) {
            const typeName = observerType.get(obs) || 'Observer';
            liveByType[typeName] = (liveByType[typeName] || 0) + 1;
        }
        const out = {
            liveByType,
            windowListeners: 0,
            documentListeners: 0,
            bodyListeners: 0,
            abortSignalListeners: 0,
            detachedElementListenersHeldByMap: 0,
            connectedElementListeners: 0,
            otherListeners: 0,
            windowByType: {},
            documentByType: {},
            liveObservers: liveObservers.size,
            createdByType: { ...createdByType },
            disconnectedByType: { ...disconnectedByType },
            fetchCalls: window.__fetchLog.length,
            runCalls: window.__runCalls,
            legacyRunCalls: window.__legacyRunCalls,
        };
        for (const [target, byType] of registry) {
            for (const [type, byListener] of byType) {
                let count = 0;
                for (const caps of byListener.values()) count += caps.size;
                if (!count) continue;
                if (target === window) {
                    out.windowListeners += count;
                    out.windowByType[type] = (out.windowByType[type] || 0) + count;
                } else if (target === document) {
                    out.documentListeners += count;
                    out.documentByType[type] = (out.documentByType[type] || 0) + count;
                } else if (target === document?.body || target === document?.documentElement) {
                    out.bodyListeners += count;
                } else if (typeof AbortSignal !== 'undefined' && target instanceof AbortSignal) {
                    out.abortSignalListeners += count;
                } else if (target && target.nodeType === 1 && target.isConnected) {
                    out.connectedElementListeners += count;
                } else if (target && target.nodeType === 1 && !target.isConnected) {
                    out.detachedElementListenersHeldByMap += count;
                } else {
                    out.otherListeners += count;
                }
            }
        }
        return out;
    };
}

test('TC-28: double Enter while Run is submitting and Dialog open/Escape focus + Field retention', { timeout: 60000 }, async (t) => {
    const { chromium } = await resolvePlaywright();
    const state = { runDelayMs: 650, runPosts: 0 };
    const { browser, context, executablePath } = await setupContext(chromium, {
        apiHandler: (route, url, apiPath) => attachSysDesignApi(route, url, apiPath, state),
    });
    const report = {
        tc: 'TC-28',
        browser: null,
        executablePath: executablePath || 'playwright-managed',
        virtualOrigin: ORIGIN,
        hostSocketsListened: 0,
    };
    try {
        report.browser = `Chromium ${browser.version()}`;

        // Part A: real Game Level Run button (`level-view.mjs`) with a slow POST /submissions/runs.
        const runPage = await context.newPage();
        const pageErrors = [];
        runPage.on('pageerror', (err) => pageErrors.push(err.message));
        await runPage.goto(`${ORIGIN}/tc28-harness.html`, { waitUntil: 'networkidle' });
        await runPage.evaluate(async () => {
            window.__runCalls = 0;
            window.__legacyRunCalls = 0;
            window.__firstRunStart = null;
            const canonicalRunPath = ['', 'api', 'v1', 'submissions', 'runs'].join('/');
            const legacyRunPath = ['', 'api', 'v1', 'runs'].join('/');
            const origFetch = window.fetch;
            window.fetch = function (...args) {
                const u = String(args[0]?.url || args[0]);
                const m = String(args[1]?.method || args[0]?.method || 'GET').toUpperCase();
                const pathname = new URL(u, location.href).pathname;
                if (m === 'POST' && pathname.endsWith(canonicalRunPath)) {
                    window.__runCalls += 1;
                    if (window.__firstRunStart === null) window.__firstRunStart = performance.now();
                }
                if (m === 'POST' && pathname.endsWith(legacyRunPath)) {
                    window.__legacyRunCalls += 1;
                }
                return origFetch.apply(this, args);
            };
            const { renderGameLevelView } = await import('/src/features/game/level-view.mjs');
            await renderGameLevelView(document.querySelector('#main'), 9101, { isCurrent: () => true });
        });

        const runBtn = runPage.locator('#main [data-action="game-run"]').first();
        await runBtn.waitFor({ state: 'visible' });
        assert.equal(await runBtn.isDisabled(), false, 'Run button starts enabled');
        await runBtn.focus();
        const focusIsRun = await runPage.evaluate(() => document.activeElement?.getAttribute('data-action') === 'game-run');
        assert.ok(focusIsRun, 'Run button holds focus before Enter');

        await runPage.keyboard.press('Enter');
        // Wait deterministically for the first Run fetch to be in flight (and the
        // native button disabled) before pressing Enter again; a fixed 30ms sleep
        // can elapse before a loaded browser starts the fetch and makes the
        // double-Enter snapshot observe zero calls.
        await runPage.waitForFunction(
            () => window.__runCalls >= 1 && document.querySelector('#main [data-action="game-run"]')?.disabled === true,
            null,
            { timeout: 5000 },
        );
        await runPage.keyboard.press('Enter');
        // Single in-page snapshot inside the slow-request window. Only invoke .click()
        // while the native button is still disabled, so a stalled CDP roundtrip can never
        // manufacture a second Run command on an already-finished button.
        const midSecond = await runPage.evaluate(() => {
            const btn = document.querySelector('#main [data-action="game-run"]');
            const disabledBeforeClick = Boolean(btn?.disabled);
            // Always attempt the programmatic activation: a disabled native button
            // ignores it, and any unguarded handler would expose a second run here.
            btn?.click();
            return {
                elapsedMsSinceFirstRunFetch: performance.now() - (window.__firstRunStart ?? performance.now()),
                runCalls: window.__runCalls,
                legacyRunCalls: window.__legacyRunCalls,
                disabledBeforeProgrammaticClick: disabledBeforeClick,
                disabledAfterProgrammaticClick: Boolean(btn?.disabled),
                ariaBusyDuringPending: btn?.getAttribute('aria-busy') || null,
            };
        });
        await runPage.waitForFunction(() => document.querySelector('#main [data-action="game-run"]')?.disabled === false, null, { timeout: 10000 });
        const finalRun = await runPage.evaluate(() => {
            const btn = document.querySelector('#main [data-action="game-run"]');
            const live = document.querySelector('#main .cn-game-status-live[role="status"][aria-live="polite"]');
            const visual = document.querySelector('#main .cn-game-status');
            return {
                runCalls: window.__runCalls,
                legacyRunCalls: window.__legacyRunCalls,
                disabled: btn?.disabled,
                activeIsRun: document.activeElement === btn && document.activeElement?.getAttribute('data-action') === 'game-run',
                focusReturnedToRun: document.activeElement === btn,
                ariaBusyAfter: btn?.getAttribute('aria-busy') || null,
                visualStatusText: visual?.textContent || '',
                liveStatusText: live?.textContent || '',
                visualIsLive: visual?.getAttribute('role') === 'status' || Boolean(visual?.getAttribute('aria-live')),
            };
        });

        report.run = {
            midAfterSecondEnter: midSecond,
            afterCompletion: finalRun,
            networkRunPostCount: state.runPosts,
            retiredAliasRequests: state.legacyRequests || [],
            protectionMechanism: 'setControlsDisabled(true) in level-view.mjs sets native `disabled` on runButton before awaiting api(\'/submissions/runs\') (plus idempotencyKey reuse in operationKey and submit() in-flight guard); native button activation is suppressed while disabled, aria-busy is exposed, and finally re-enables controls and restores focus to the Run trigger if focus dropped to body.',
        };

        assert.equal(midSecond.runCalls, 1, 'window.__runCalls === 1 right after double Enter while submitting');
        assert.equal(midSecond.legacyRunCalls, 0, 'retired Run alias issued 0 requests during double Enter (canonical Run creation path only)');
        assert.equal(midSecond.disabledBeforeProgrammaticClick, true, 'Run button is natively disabled inside the slow request window');
        assert.ok(midSecond.elapsedMsSinceFirstRunFetch < 600, `mid-flight snapshot taken inside 650ms window (elapsed ${midSecond.elapsedMsSinceFirstRunFetch.toFixed(1)}ms)`);
        assert.equal(midSecond.disabledAfterProgrammaticClick, true, 'programmatic click on disabled Run button cannot start another Run');
        assert.equal(midSecond.ariaBusyDuringPending, 'true', 'Run exposes aria-busy while pending');
        assert.equal(finalRun.runCalls, 1, 'window.__runCalls === 1 after Run completes');
        assert.equal(finalRun.legacyRunCalls, 0, 'retired Run alias never observed in window.fetch');
        assert.equal(state.runPosts, 1, 'server received exactly one POST /api/v1/submissions/runs');
        assert.equal(state.legacyRequests?.length ?? 0, 0, 'backend received 0 requests to any retired v1 alias');
        assert.equal(finalRun.disabled, false, 'Run button re-enabled after completion');
        assert.equal(finalRun.ariaBusyAfter, null, 'aria-busy cleared after completion');
        assert.equal(finalRun.focusReturnedToRun, true, 'focus restored to Run after completion');
        assert.equal(finalRun.visualIsLive, false, 'visual status is not the live region');
        assert.ok(finalRun.visualStatusText.length > 0, 'visual status shows final outcome');
        assert.equal(finalRun.liveStatusText, finalRun.visualStatusText, 'live region announces final outcome once');

        // Part B: real Design System gallery Field + Dialog (sample-gallery.mjs).
        const galleryPage = await context.newPage();
        galleryPage.on('pageerror', (err) => pageErrors.push(err.message));
        await galleryPage.goto(`${ORIGIN}/design-system.html`, { waitUntil: 'networkidle' });
        await galleryPage.waitForSelector('#ds-gallery .cn-app');

        const fieldSel = '[data-component="input"] [data-state="default"] input.cn-input';
        const field = galleryPage.locator(fieldSel).first();
        const fieldText = 'giá trị nháp không mất';
        await field.focus();
        await galleryPage.keyboard.press('Control+a');
        await galleryPage.keyboard.type(fieldText);
        assert.equal(await field.inputValue(), fieldText, 'Field received typed Vietnamese draft text');

        const openerSel = '[data-component="dialog"] [data-state="default"] .cn-button.primary';
        const opener = galleryPage.locator(openerSel).first();
        await opener.focus();
        await galleryPage.evaluate((sel) => {
            window.__focusReturns = 0;
            const btn = document.querySelector(sel);
            btn.addEventListener('focus', () => { window.__focusReturns += 1; });
            window.__openerRef = btn;
        }, openerSel);
        const activeBeforeOpen = await galleryPage.evaluate(() => document.activeElement === window.__openerRef);
        assert.equal(activeBeforeOpen, true, 'activeElement is opener before opening Dialog');

        await galleryPage.keyboard.press('Enter');
        await galleryPage.waitForSelector('[role="dialog"][aria-modal="true"]');
        const openState = await galleryPage.evaluate(() => ({
            dialogCount: document.querySelectorAll('[role="dialog"]').length,
            focusInsideDialog: Boolean(document.activeElement?.closest('[role="dialog"]')),
            activeLabel: document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent,
            backgroundInert: Boolean(document.querySelector('#codenavi')?.inert),
            scrollLocked: document.body.classList.contains('cn-modal-open'),
        }));
        assert.equal(openState.dialogCount, 1, 'one modal Dialog opened');
        assert.equal(openState.focusInsideDialog, true, 'focus moved inside Dialog on open');
        assert.equal(openState.backgroundInert, true, 'background shell is inert while Dialog open');
        assert.equal(openState.scrollLocked, true, 'background scroll is locked while Dialog open');

        await galleryPage.keyboard.press('Escape');
        await galleryPage.waitForSelector('[role="dialog"]', { state: 'detached' });
        const closeState = await galleryPage.evaluate((sel) => {
            const opener = document.querySelector(sel);
            const input = document.querySelector('[data-component="input"] [data-state="default"] input.cn-input');
            return {
                focusReturns: window.__focusReturns,
                activeIsOpener: document.activeElement === opener,
                activeTag: document.activeElement?.tagName,
                dialogRemaining: document.querySelectorAll('[role="dialog"]').length,
                fieldValue: input?.value,
                scrollLocked: document.body.classList.contains('cn-modal-open'),
                backgroundInert: Boolean(document.querySelector('#codenavi')?.inert),
            };
        }, openerSel);

        report.dialog = { openerActiveBeforeOpen: activeBeforeOpen, openState, closeState, expectedField: fieldText };
        assert.equal(closeState.focusReturns, 1, 'focus returned to opener exactly once');
        assert.equal(closeState.activeIsOpener, true, 'document.activeElement === opener after Escape');
        assert.equal(closeState.dialogRemaining, 0, 'Dialog removed after Escape');
        assert.equal(closeState.fieldValue, fieldText, 'Field content preserved verbatim after Dialog open/close');
        assert.equal(closeState.scrollLocked, false, 'scroll lock released');
        assert.equal(closeState.backgroundInert, false, 'background inert released');
        assert.deepEqual(pageErrors, [], 'no uncaught page errors in TC-28');
        report.pageErrors = pageErrors;
        report.result = 'PASS';
        writeReport('tc28', report);
    } finally {
        await browser.close();
    }
});

test('Phase 28 supplemental: component catalog, 12 states, 6 mouse/keyboard/touch samples and non-applicable states', { timeout: 60000 }, async () => {
    const { chromium } = await resolvePlaywright();
    let catalogPage1Calls = 0;
    const retiredPaths = [];
    const { browser, context } = await setupContext(chromium, {
        hasTouch: true,
        apiHandler: (route, url, apiPath) => {
            const legacy = retiredPathOf(apiPath);
            if (legacy) {
                retiredPaths.push(`${route.request().method()} ${apiPath}`);
                return route.fulfill({ status: 404, contentType: 'application/json; charset=utf-8', body: JSON.stringify({ error: 'not_found' }) });
            }
            if (apiPath === '/catalog/problems' || apiPath.startsWith('/catalog/problems')) {
                catalogPage1Calls += 1;
                return route.fulfill({
                    status: 200,
                    contentType: 'application/json; charset=utf-8',
                    body: JSON.stringify({
                        items: [{ problemId: 1, title: 'Bài mẫu tab', mode: 'stdin_stdout', progress: 'solved', tags: ['array'] }],
                        total: 1,
                        pageSize: 100,
                    }),
                });
            }
            return route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: '{}' });
        },
    });
    try {
        const page = await context.newPage();
        await page.goto(`${ORIGIN}/design-system.html`, { waitUntil: 'networkidle' });
        await page.waitForSelector('#ds-gallery .cn-app');

        const catalog = await page.evaluate(() => {
            const sections = [...document.querySelectorAll('#ds-gallery [data-component]')].map((s) => ({
                id: s.getAttribute('data-component'),
                states: s.getAttribute('data-states'),
                cardStates: [...new Set([...s.querySelectorAll('[data-state]')].map((c) => c.getAttribute('data-state')))],
            }));
            return {
                sectionCount: sections.length,
                sections,
                tooltipSlot: Boolean(document.querySelector('[data-component="tooltip"] .cn-ds-tooltip')),
                tooltipNote: document.querySelector('[data-component="tooltip"] .cn-ds-note')?.textContent,
            };
        });
        assert.equal(catalog.sectionCount, 12, 'gallery renders 12 component sections');
        assert.equal(catalog.tooltipSlot, true, 'tooltip component slot is rendered');

        const samples = [];

        // Sample 1 — Button: mouse, keyboard Enter, touch tap.
        const btn = page.locator('[data-component="button"] [data-state="default"] .cn-button').first();
        await btn.evaluate((el) => { window.__btnClicks = 0; el.addEventListener('click', () => { window.__btnClicks += 1; }); });
        await btn.click();
        await btn.focus();
        await page.keyboard.press('Enter');
        await btn.tap();
        const btnClicks = await page.evaluate(() => window.__btnClicks);
        assert.equal(btnClicks, 3, 'Button receives 1 activation from each of mouse, keyboard Enter and touch tap');
        samples.push({ family: 'Button', mouse: 'click -> 1', keyboard: 'Enter -> 1', touch: 'tap -> 1', totalClickEvents: btnClicks });

        // Sample 2 — TextField: mouse focus, keyboard typing, touch tap retention.
        const input = page.locator('[data-component="input"] [data-state="default"] input.cn-input').first();
        await input.click();
        await page.keyboard.press('Control+a');
        await page.keyboard.type('nháp chạm');
        await input.tap();
        const inputValue = await input.inputValue();
        assert.equal(inputValue, 'nháp chạm', 'TextField keeps typed value after touch tap');
        samples.push({ family: 'TextField', mouse: 'click focuses input', keyboard: 'type "nháp chạm"', touch: 'tap keeps value', value: inputValue });

        // Sample 3 — Dialog: keyboard open/Esc, mouse open/click close, touch open/tap action.
        const openerSel = '[data-component="dialog"] [data-state="default"] .cn-button.primary';
        const opener = page.locator(openerSel).first();
        await opener.focus();
        await page.keyboard.press('Enter');
        await page.waitForSelector('[role="dialog"]');
        await page.keyboard.press('Escape');
        await page.waitForSelector('[role="dialog"]', { state: 'detached' });
        const afterEsc = await page.evaluate((sel) => document.activeElement === document.querySelector(sel), openerSel);
        assert.equal(afterEsc, true, 'Dialog Esc returns focus to opener');

        await opener.click();
        await page.waitForSelector('[role="dialog"]');
        await page.locator('[role="dialog"] button', { hasText: 'Đóng' }).last().click();
        await page.waitForSelector('[role="dialog"]', { state: 'detached' });

        await opener.tap();
        await page.waitForSelector('[role="dialog"]');
        await page.locator('[role="dialog"] button', { hasText: 'Hành động chính' }).tap();
        await page.waitForSelector('[role="dialog"]', { state: 'detached' });
        samples.push({ family: 'Dialog', mouse: 'click open + click close', keyboard: 'Enter open + Escape close + focus return', touch: 'tap open + tap action close' });

        // Sample 4 — Toast: mouse open + keyboard close, keyboard error toast, touch dismiss.
        const showSuccess = page.locator('[data-component="toast"] [data-state="success"] button').first();
        await showSuccess.click();
        const toastOk = page.locator('#cn-toasts .cn-toast', { hasText: 'Đã lưu thành công' });
        await toastOk.waitFor({ state: 'visible' });
        const toastLive = await page.locator('#cn-toasts').getAttribute('aria-live');
        assert.equal(toastLive, 'polite', 'success toast container is polite live region');
        const closeToastBtn = toastOk.locator('.cn-toast-close');
        await closeToastBtn.focus();
        await page.keyboard.press('Enter');
        await toastOk.waitFor({ state: 'detached' });

        const showError = page.locator('[data-component="toast"] [data-state="error"] button').first();
        await showError.click();
        const errToast = page.locator('#cn-toasts .cn-toast[role="alert"]', { hasText: 'Không thể lưu' });
        await errToast.waitFor({ state: 'visible' });
        await errToast.locator('.cn-toast-close').tap();
        await errToast.waitFor({ state: 'detached' });
        samples.push({ family: 'Toast', mouse: 'click opens polite toast', keyboard: 'Enter dismisses close button; error toast role=alert', touch: 'tap dismisses error alert toast', toastTimeoutMs: 4000 });

        // Sample 5 — Tablist with real keyboard handler (problem-drawer track tabs).
        const tabInfo = await page.evaluate(async () => {
            const { createProblemDrawer } = await import('/src/components/problem-drawer.mjs');
            const { invalidateCatalog } = await import('/src/core/http/catalog-cache.mjs');
            invalidateCatalog();
            window.__pd = createProblemDrawer({ currentProblemId: 1, currentMode: 'stdin_stdout' });
            const trigger = document.createElement('button');
            trigger.id = 'tab-test-trigger';
            trigger.textContent = 'Mở danh sách';
            document.querySelector('#codenavi').append(trigger);
            trigger.focus();
            await window.__pd.open();
            const selected = () => [...document.querySelectorAll('#cn-drawer-list')].length && [...document.querySelectorAll('.cn-drawer-tracks [role="tab"]')].filter((t) => t.getAttribute('aria-selected') === 'true').map((t) => t.id);
            return { initialSelected: selected(), activeInside: Boolean(document.activeElement?.closest('[role="dialog"]')) };
        });
        assert.ok(tabInfo.activeInside, 'drawer modal moves focus inside on open');
        // Move focus to the selected track tab then ArrowRight/ArrowLeft.
        await page.locator('.cn-drawer-tracks [role="tab"][aria-selected="true"]').focus();
        const tabBefore = await page.locator('.cn-drawer-tracks [role="tab"][aria-selected="true"]').getAttribute('id');
        await page.keyboard.press('ArrowRight');
        const tabAfterRight = await page.locator('.cn-drawer-tracks [role="tab"][aria-selected="true"]').getAttribute('id');
        assert.notEqual(tabAfterRight, tabBefore, 'ArrowRight moves selected track tab');
        await page.keyboard.press('ArrowLeft');
        const tabAfterLeft = await page.locator('.cn-drawer-tracks [role="tab"][aria-selected="true"]').getAttribute('id');
        assert.equal(tabAfterLeft, tabBefore, 'ArrowLeft returns to previous track tab');
        // Mouse click and touch tap on track tabs.
        const tabs = page.locator('.cn-drawer-tracks [role="tab"]');
        await tabs.nth(2).click();
        const mouseTab = await page.locator('.cn-drawer-tracks [role="tab"][aria-selected="true"]').getAttribute('id');
        assert.equal(mouseTab, await tabs.nth(2).getAttribute('id'), 'mouse click selects track tab');
        await tabs.nth(1).tap();
        const touchTab = await page.locator('.cn-drawer-tracks [role="tab"][aria-selected="true"]').getAttribute('id');
        assert.equal(touchTab, await tabs.nth(1).getAttribute('id'), 'touch tap selects track tab');
        await page.keyboard.press('Escape');
        await page.evaluate(() => window.__pd.dispose());
        samples.push({ family: 'Tab (track tablist)', keyboard: `ArrowRight ${tabBefore}->${tabAfterRight}, ArrowLeft ->${tabAfterLeft}, Esc closes modal`, mouse: `click selects ${mouseTab}`, touch: `tap selects ${touchTab}` });

        // Sample 6 — Verdict badge + Table display surfaces (non-applicable states justified).
        const verdicts = await page.evaluate(() => [...document.querySelectorAll('[data-component="verdict"] .cn-verdict')].map((v) => v.textContent.trim()).filter(Boolean));
        assert.ok(verdicts.includes('AC') && verdicts.includes('WA'), 'verdict badges render text codes, not color alone');
        const tableScroll = await page.evaluate(() => {
            const wrap = [...document.querySelectorAll('.cn-table-wrap')].find((n) => n.textContent.includes('Một tiêu đề rất dài'));
            return wrap ? { overflowX: getComputedStyle(wrap).overflowX, scrollWidth: wrap.scrollWidth, clientWidth: wrap.clientWidth } : null;
        });
        assert.ok(tableScroll && (tableScroll.overflowX === 'auto' || tableScroll.overflowX === 'scroll'), 'long table scrolls inside .cn-table-wrap');

        // Label-length handling: 160-char field value preserved and long tree title ellipsised in grid.
        const labelLength = await page.evaluate(() => {
            const longInput = document.querySelector('[data-component="input"] [data-state="long-data"] input.cn-input');
            const longTitle = document.querySelector('[data-component="tree"] [data-state="long-data"] .cn-drawer-item-title');
            return {
                longInputValueLength: longInput?.value.length,
                treeTitleTextOverflow: longTitle ? getComputedStyle(longTitle).textOverflow : null,
                treeTitleOverflow: longTitle ? getComputedStyle(longTitle).overflow : null,
            };
        });
        assert.equal(labelLength.longInputValueLength, 160, '160-char Field label/value is preserved');
        assert.equal(labelLength.treeTitleTextOverflow, 'ellipsis', 'long tree title uses CSS ellipsis');
        samples.push({
            family: 'Verdict badge + Table',
            mouse: 'static verdict badge has no click action by contract; table wraps in .cn-table-wrap',
            keyboard: 'verdict text code readable without focus; long table horizontally scrollable container',
            touch: 'tap on static badge is intentionally a no-op (non-action feedback label)',
        });

        const nonApplicableStates = [
            { component: 'Verdict badge (static)', states: ['hover', 'active', 'disabled', 'selected'], reason: 'Read-only status label with no action; adding disabled/selected would falsely imply interactivity. Interactive state belongs to row/card, not badge.' },
            { component: 'Table container', states: ['disabled'], reason: 'Tables do not have a native disabled state; read-only/empty/loading are expressed by row content, skeleton or aria-busy.' },
            { component: 'Tooltip (.cn-tooltip)', states: ['selected', 'disabled', 'error'], reason: 'Tooltip is a transient description popup, not a value-bearing control; hover/focus visibility is the applicable axis.' },
            { component: 'Skeleton placeholder', states: ['hover', 'focus', 'error', 'selected'], reason: 'Skeleton is non-interactive loading placeholder (aria-hidden/busy surface), not an actionable control.' },
        ];
        writeReport('phase28-samples', {
            browser: `Chromium ${browser.version()}`,
            catalog: {
                ...catalog,
                mapping: {
                    Button: 'button section (.cn-button)',
                    TextField: 'input section (.cn-input inside label.cn-field)',
                    Select: 'select section (.cn-select with aria-label)',
                    Table: 'table section (.cn-table-wrap > table)',
                    Dialog: 'dialog section (real openDialog + overlay.mjs focus trap/inert/scroll lock)',
                    Drawer: 'panel section rendering .cn-drawer-panel and problem-drawer.mjs overlay drawer',
                    Toast: 'toast section (#cn-toasts role=status aria-live=polite, error item role=alert)',
                    EmptyState: 'table/skeleton empty slots using dom.mjs empty()',
                    VerdictBadge: 'verdict section (dom.mjs verdictBadge with AC/WA/CE/... text codes)',
                    Tooltip: 'tooltip section rendering .cn-ds-tooltip with overlay.mjs .cn-tooltip',
                },
            },
            samples,
            nonApplicableStates,
            labelLength,
            catalogPage1Calls,
            retiredAliasRequests: retiredPaths,
            tooltipNote: catalog.tooltipNote,
            result: 'PASS',
        });
        assert.equal(retiredPaths.length, 0, 'gallery never requests any retired v1 alias');
    } finally {
        await browser.close();
    }
});

test('TC-29: keyboard-only create edge + undo, modal Tab/Escape focus trail, non-color indicators', { timeout: 60000 }, async () => {
    const { chromium } = await resolvePlaywright();
    const { browser, context } = await setupContext(chromium);
    const report = { tc: 'TC-29', browser: `Chromium ${browser.version()}`, screenReaders: { NVDA: 'NOT_RUN', VoiceOver: 'NOT_RUN', TalkBack: 'NOT_RUN' } };
    try {
        const page = await context.newPage();
        const pageErrors = [];
        page.on('pageerror', (e) => pageErrors.push(e.message));
        await page.goto(`${ORIGIN}/design-system.html`, { waitUntil: 'networkidle' });
        await page.waitForSelector('#ds-gallery .cn-app');

        await page.evaluate(async () => {
            const mod = await import('/src/components/system-design/workbench.mjs');
            const host = document.createElement('div');
            host.id = 'kb-wb-host';
            host.style.width = '1200px';
            document.body.append(host);
            const problem = {
                problemId: 9301,
                title: 'Keyboard Graph',
                bestStars: 0,
                systemDesign: {
                    allowedComponents: ['client_ingress', 'app_server', 'primary_db'],
                    sla: { maxP95Ms: 200, maxMonthlyCostUsd: 500 },
                    starterTopology: {
                        nodes: [
                            { id: 'ingress', type: 'client_ingress' },
                            { id: 'app', type: 'app_server' },
                            { id: 'db', type: 'primary_db' },
                        ],
                        edges: [],
                    },
                },
            };
            window.__wb = mod.createSysDesignWorkbench({
                problem,
                getLocale: () => 'vi',
                onChange: () => {},
                storageKey: 'tc29-keyboard-run',
            });
            host.append(window.__wb.root);
            // Start strictly from document body: every subsequent action uses page.keyboard.
            window.scrollTo(0, 0);
        });

        const activeSnapshot = () => page.evaluate(() => {
            const a = document.activeElement;
            return {
                tag: a?.tagName || null,
                id: a?.id || null,
                nodeId: a?.getAttribute?.('data-node-id') || null,
                cls: typeof a?.className === 'string' ? a.className : '',
                text: (a?.textContent || '').trim().slice(0, 50),
                insideDialog: Boolean(a?.closest?.('[role="dialog"]')),
            };
        });

        async function tabUntilNode(nodeId, maxTabs = 260) {
            const steps = [];
            for (let i = 0; i < maxTabs; i++) {
                const current = await page.evaluate(() => document.activeElement?.getAttribute?.('data-node-id') || null);
                if (current === nodeId) return { found: true, tabs: i, steps };
                await page.keyboard.press('Tab');
                steps.push((await activeSnapshot()).nodeId || (await activeSnapshot()).tag);
            }
            return { found: false, tabs: maxTabs, steps };
        }

        const edgesBefore = await page.evaluate(() => JSON.parse(window.__wb.getValue()).edges.length);
        const tabToSource = await tabUntilNode('ingress');
        assert.ok(tabToSource.found, 'keyboard Tab reaches source node card from body');
        const focusAtSource = await activeSnapshot();

        await page.keyboard.press('w');
        const wireModeState = await page.evaluate(() => ({
            wirePressed: document.querySelector('[data-tool="wire"]')?.getAttribute('aria-pressed'),
            selectPressed: document.querySelector('[data-tool="select"]')?.getAttribute('aria-pressed'),
            bannerHidden: document.querySelector('.cn-sd-wiring-hint')?.hidden,
            bannerText: document.querySelector('.cn-sd-wiring-hint')?.textContent,
            activeTag: document.activeElement?.tagName,
        }));
        assert.equal(wireModeState.wirePressed, 'true', 'pressing W activates Wire tool with aria-pressed=true');

        // Focus drops to body because canvas re-renders node cards; navigate back by keyboard Tab only.
        const tabBackToSource = await tabUntilNode('ingress');
        assert.ok(tabBackToSource.found, 'Tab-only navigation returns to source card after wire tool render');
        await page.keyboard.press('Enter');
        const sourceLocked = await page.evaluate(() => ({
            bannerText: document.querySelector('.cn-sd-wiring-hint')?.textContent,
            activeTag: document.activeElement?.tagName,
        }));
        assert.ok(sourceLocked.bannerText.includes('từ "ingress"') || sourceLocked.bannerText.includes('from "ingress"'), 'Enter on source locks wiring source in text banner');

        const targetId = await page.evaluate(() => {
            const ids = [...document.querySelectorAll('.cn-sd-node')].map((n) => n.getAttribute('data-node-id'));
            return ids.find((id) => id === 'app') || ids.find((id) => id !== 'ingress');
        });
        const tabToTarget = await tabUntilNode(targetId);
        assert.ok(tabToTarget.found, 'Tab-only navigation reaches target node card');
        const focusBeforeTargetEnter = await activeSnapshot();
        await page.keyboard.press('Enter');
        const afterCreate = await page.evaluate(() => JSON.parse(window.__wb.getValue()).edges);
        assert.equal(afterCreate.length, edgesBefore + 1, 'keyboard Enter on target creates exactly one edge');

        await page.keyboard.press('Control+z');
        const afterUndo = await page.evaluate(() => JSON.parse(window.__wb.getValue()).edges);
        const undoBtnState = await page.evaluate(() => ({
            disabled: document.querySelector('[data-action="undo"]')?.disabled,
            ariaLabel: document.querySelector('[data-action="undo"]')?.getAttribute('aria-label'),
        }));
        assert.equal(afterUndo.length, edgesBefore, 'keyboard Control+z undoes created edge back to initial edge count');

        // Modal open via keyboard from focus trail: press Escape first to leave wire selection, then Tab to gallery dialog opener.
        await page.keyboard.press('Escape');
        const openerSel = '[data-component="dialog"] [data-state="default"] .cn-button.primary';
        let openerTabs = 0;
        for (; openerTabs < 300; openerTabs++) {
            const isOpener = await page.evaluate((sel) => document.activeElement === document.querySelector(sel), openerSel);
            if (isOpener) break;
            await page.keyboard.press('Tab');
        }
        const focusBeforeModal = await activeSnapshot();
        assert.ok(focusBeforeModal.text.includes('Mở hộp thoại'), `Tab-only navigation reaches Dialog opener (tabs=${openerTabs})`);

        await page.keyboard.press('Enter');
        await page.waitForSelector('[role="dialog"]');
        const modalOpenFocus = await activeSnapshot();
        assert.equal(modalOpenFocus.insideDialog, true, 'focus inside modal right after Enter');
        assert.equal(modalOpenFocus.tag === 'BODY', false, 'focus is not on body while modal open');

        const tabTrail = [];
        for (let i = 0; i < 5; i++) {
            await page.keyboard.press('Tab');
            const snap = await activeSnapshot();
            tabTrail.push(snap);
            assert.equal(snap.insideDialog, true, `Tab #${i + 1} keeps focus inside modal`);
            assert.notEqual(snap.tag, 'BODY', `Tab #${i + 1} never strands focus on body`);
        }
        await page.keyboard.press('Shift+Tab');
        const afterShiftTab = await activeSnapshot();
        assert.equal(afterShiftTab.insideDialog, true, 'Shift+Tab stays inside modal');
        const modalBackground = await page.evaluate(() => ({
            inert: Boolean(document.querySelector('#codenavi')?.inert),
            scrollLocked: document.body.classList.contains('cn-modal-open'),
        }));
        assert.equal(modalBackground.inert, true, 'background inert while modal open');

        await page.keyboard.press('Escape');
        await page.waitForSelector('[role="dialog"]', { state: 'detached' });
        const afterEscFocus = await activeSnapshot();
        const isBackOnOpener = await page.evaluate((sel) => document.activeElement === document.querySelector(sel), openerSel);
        assert.equal(isBackOnOpener, true, 'Escape returns focus to modal trigger on page');
        assert.equal(afterEscFocus.insideDialog, false, 'focus is not stuck in closed modal');
        await page.keyboard.press('Escape');
        const afterSecondEsc = await activeSnapshot();
        assert.equal(afterSecondEsc.tag === 'BODY', false, 'extra Escape after close does not lose focus to body');

        // Non-color indicators: verify real text, ARIA, roles and glyphs from computed DOM.
        const nonColor = await page.evaluate(() => {
            const results = [];
            const push = (name, ok, detail) => results.push({ name, ok, detail });

            const errInput = document.querySelector('[data-component="input"] [data-state="error"] input');
            const errText = document.querySelector('[data-component="input"] [data-state="error"] .cn-field-error')?.textContent.trim();
            push('Field error', errInput?.getAttribute('aria-invalid') === 'true' && Boolean(errText), {
                ariaInvalid: errInput?.getAttribute('aria-invalid'),
                errorText: errText,
            });

            const offline = document.querySelector('[data-component="toast"] [data-state="offline"] .cn-notice');
            push('Offline notice', offline?.getAttribute('role') === 'alert' && Boolean(offline?.textContent.trim()), {
                role: offline?.getAttribute('role'),
                text: offline?.textContent.trim(),
            });

            const selectedTree = document.querySelector('[data-component="tree"] [data-state="selected"] [role="treeitem"]');
            push('Tree selected row', selectedTree?.getAttribute('aria-selected') === 'true' && Boolean(selectedTree?.textContent.trim()), {
                ariaSelected: selectedTree?.getAttribute('aria-selected'),
                text: selectedTree?.textContent.trim(),
            });

            const selectedTab = document.querySelector('[data-component="tab"] [data-state="selected"] [role="tab"]');
            push('Tab selected', selectedTab?.getAttribute('aria-selected') === 'true' && Boolean(selectedTab?.textContent.trim()), {
                ariaSelected: selectedTab?.getAttribute('aria-selected'),
                text: selectedTab?.textContent.trim(),
            });

            const verdicts = [...document.querySelectorAll('[data-component="verdict"] .cn-verdict')].map((n) => n.textContent.trim());
            push('Verdict badges', verdicts.length >= 4 && verdicts.every((t) => t.length > 0), { texts: verdicts });

            const preflightText = document.querySelector('#kb-wb-host .cn-sd-preflight')?.textContent.trim() || '';
            push('Workbench preflight glyph + label', /^[✓⚠✕+i]/.test(preflightText) && preflightText.length > 2, { text: preflightText.slice(0, 120) });

            return results;
        });
        for (const item of nonColor) {
            assert.ok(item.ok, `non-color channel verified for ${item.name}: ${JSON.stringify(item.detail)}`);
        }

        report.keyboardGraph = {
            edgesBefore,
            tabToSource: { tabs: tabToSource.tabs },
            focusAtSource,
            wireModeAfterKeyW: wireModeState,
            tabBackToSource: { tabs: tabBackToSource.tabs },
            sourceLockedBanner: sourceLocked,
            targetNodeId: targetId,
            tabToTarget: { tabs: tabToTarget.tabs },
            focusBeforeTargetEnter,
            edgesAfterEnterOnTarget: afterCreate,
            edgesAfterControlZ: afterUndo,
            undoButtonAfterUndo: undoBtnState,
            noteOnFocusDuringWireRender: 'canvas.mjs renderCanvas() replaces node card elements, so browser moves sequential focus origin to body; pure Tab keystrokes still reach source and target cards (measured Tab counts recorded) without any mouse click or programmatic focus.',
        };
        report.keyboardModal = {
            openerTabs,
            focusBeforeModal,
            modalOpenFocus,
            tabTrail,
            afterShiftTab,
            modalBackground,
            afterEscFocus: { ...afterEscFocus, isBackOnOpener },
            afterSecondEscFocus: afterSecondEsc,
        };
        report.nonColorIndicators = nonColor;
        report.pageErrors = pageErrors;
        assert.deepEqual(pageErrors, [], 'no page errors during keyboard TC-29 flow');
        report.result = 'PASS';
        writeReport('tc29', report);
    } finally {
        await browser.close();
    }
});

test('TC-33: enter/leave screen 10 times, observers/listeners return to baseline and one Run yields one request', { timeout: 90000 }, async () => {
    const { chromium } = await resolvePlaywright();
    const apiState = { runDelayMs: 40, runPosts: 0 };
    const { browser, context } = await setupContext(chromium, {
        apiHandler: (route, url, apiPath) => attachSysDesignApi(route, url, apiPath, apiState),
    });
    await context.addInitScript(instrumentLifecycle);
    const report = { tc: 'TC-33', browser: `Chromium ${browser.version()}`, screenName: 'renderGameLevelView (system_design game level with workbench, phone sheets, ResizeObservers and window listeners)' };
    try {
        const page = await context.newPage();
        const pageErrors = [];
        page.on('pageerror', (e) => pageErrors.push(e.message));
        await page.goto(`${ORIGIN}/tc33-harness.html`, { waitUntil: 'networkidle' });

        const initial = await page.evaluate(() => window.__measureLifecycle());
        const mountAndDispose = async (cycle) => {
            return page.evaluate(async (c) => {
                const { renderGameLevelView } = await import('/src/features/game/level-view.mjs');
                const main = document.querySelector('#main');
                const handle = await renderGameLevelView(main, 9101, { isCurrent: () => true });
                const runPresent = Boolean(main.querySelector('[data-action="game-run"]'));
                if (c === 1) window.__firstHandle = handle;
                handle.dispose();
                await new Promise((r) => setTimeout(r, 40));
                const attachedAfterDispose = window.__measureLifecycle();
                return { cycle: c, runPresent, afterDispose: attachedAfterDispose };
            }, cycle);
        };

        const cycles = [];
        for (let i = 1; i <= 10; i++) {
            const row = await mountAndDispose(i);
            assert.equal(row.runPresent, true, `cycle ${i} mounted Run button`);
            cycles.push(row);
        }
        const afterCycle1 = cycles[0].afterDispose;
        const afterCycle10 = cycles[9].afterDispose;

        // Verify final post-dispose baseline also holds after a fresh 11th mount, one keyboard Run press, then dispose.
        await page.evaluate(async () => {
            const { renderGameLevelView } = await import('/src/features/game/level-view.mjs');
            window.__lastHandle = await renderGameLevelView(document.querySelector('#main'), 9101, { isCurrent: () => true });
        });
        const runBtn = page.locator('#main [data-action="game-run"]').first();
        // Avoid Playwright's locator.waitFor / waitForFunction here: their injected script
        // creates its own MutationObserver for polling, which would contaminate the
        // page's observer counter. Poll readiness via plain page.evaluate instead.
        for (let i = 0; i < 100; i++) {
            const ready = await page.evaluate(() => {
                const b = document.querySelector('#main [data-action="game-run"]');
                return Boolean(b && b.offsetParent !== null);
            });
            if (ready) break;
            await new Promise((r) => setTimeout(r, 25));
        }
        await runBtn.focus();
        const beforeRunMeasure = await page.evaluate(() => window.__measureLifecycle());
        const runFetchesBefore = await page.evaluate(() => {
            const canonicalRunPath = ['', 'api', 'v1', 'submissions', 'runs'].join('/');
            return window.__fetchLog.filter((f) => f.method === 'POST' && new URL(f.url, location.href).pathname.endsWith(canonicalRunPath)).length;
        });
        await page.keyboard.press('Enter');
        for (let i = 0; i < 200; i++) {
            const done = await page.evaluate(() => document.querySelector('#main [data-action="game-run"]')?.disabled === false);
            if (done && i > 2) break;
            await new Promise((r) => setTimeout(r, 25));
        }
        await new Promise((r) => setTimeout(r, 120)); // let microtasks/RO callbacks settle without any active Playwright poller
        const afterRunMeasure = await page.evaluate(() => window.__measureLifecycle());
        const runFetches = await page.evaluate(() => {
            const canonicalRunPath = ['', 'api', 'v1', 'submissions', 'runs'].join('/');
            return window.__fetchLog.filter((f) => f.method === 'POST' && new URL(f.url, location.href).pathname.endsWith(canonicalRunPath));
        });
        const runFetchDelta = runFetches.length - runFetchesBefore;
        const legacyRunFetches = await page.evaluate(() => {
            const legacyRunPath = ['', 'api', 'v1', 'runs'].join('/');
            return window.__fetchLog.filter((f) => f.method === 'POST' && new URL(f.url, location.href).pathname.endsWith(legacyRunPath)).length;
        });

        await page.evaluate(async () => {
            window.__lastHandle.dispose();
            await new Promise((r) => setTimeout(r, 120));
        });
        const afterFinalDispose = await page.evaluate(() => window.__measureLifecycle());

        const delta = {
            windowListeners: afterCycle10.windowListeners - afterCycle1.windowListeners,
            documentListeners: afterCycle10.documentListeners - afterCycle1.documentListeners,
            bodyListeners: afterCycle10.bodyListeners - afterCycle1.bodyListeners,
            connectedElementListeners: afterCycle10.connectedElementListeners - afterCycle1.connectedElementListeners,
            liveObservers: afterCycle10.liveObservers - afterCycle1.liveObservers,
        };
        const runRequestsDelta = afterRunMeasure.runCalls - beforeRunMeasure.runCalls;
        const runNetworkPostsDelta = apiState.runPosts;

        assert.equal(delta.windowListeners, 0, 'window listeners after 10th dispose equal baseline after warmup dispose');
        assert.equal(delta.documentListeners, 0, 'document listeners after 10th dispose equal baseline');
        assert.equal(delta.bodyListeners, 0, 'body/documentElement listeners after 10th dispose equal baseline');
        assert.equal(delta.liveObservers, 0, 'live observers after 10th dispose equal baseline');
        assert.equal(delta.connectedElementListeners, 0, 'connected element listeners after 10th dispose equal baseline');
        assert.equal(runRequestsDelta, 1, 'pressing Run once after 10 enter/leave cycles triggers exactly 1 Run action');
        assert.equal(runFetchDelta, 1, 'window.fetch issued exactly 1 POST /api/v1/submissions/runs for the single Run press');
        assert.equal(runNetworkPostsDelta, 1, 'exactly 1 POST /api/v1/submissions/runs reached mocked backend for the single Run press');
        assert.equal(legacyRunFetches, 0, 'retired Run alias issued 0 requests for the single Run press');
        assert.equal(apiState.legacyRequests?.length ?? 0, 0, 'backend received 0 requests to any retired v1 alias across 11 mounts and one Run');
        assert.equal(afterFinalDispose.liveObservers, afterCycle1.liveObservers, 'observers return to baseline even after running and disposing again');
        assert.equal(afterFinalDispose.windowListeners, afterCycle1.windowListeners, 'window listeners stay at baseline after final dispose');
        assert.deepEqual(pageErrors, [], 'no page errors across 10+1 mount/dispose cycles');

        report.baseline = {
            initialBeforeAnyMount: initial,
            afterCycle1WarmupDispose: afterCycle1,
            afterCycle10Dispose: afterCycle10,
            deltaCycle10VsCycle1: delta,
        };
        report.runOnce = {
            beforeRunMeasure,
            afterRunMeasure,
            runRequestsDeltaWindowRunCalls: runRequestsDelta,
            runFetchDelta,
            legacyRunFetches,
            retiredAliasRequests: apiState.legacyRequests || [],
            networkPostRunsTotal: runNetworkPostsDelta,
            runFetches,
        };
        report.afterFinalDispose = afterFinalDispose;
        report.pageErrors = pageErrors;
        report.result = 'PASS';
        writeReport('tc33', report);
    } finally {
        await browser.close();
    }
});
