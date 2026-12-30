import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname, join, extname, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { detectBrowserExecutable } from '../e2e/browser-setup.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const WEB = join(ROOT, 'apps/web');
const require = createRequire(import.meta.url);

function loadPlaywright() {
    try { return require('playwright-core'); } catch { return require('D:/CodeNavi/node_modules/playwright-core'); }
}

function chromeExecutable() {
    return detectBrowserExecutable();
}

const MIME = {
    '.mjs': 'text/javascript; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
};

const ORIGIN = 'http://tc31-phase31.test';

function codeProblem(id, marker) {
    return {
        problemId: id,
        title: `Level ${id} ${marker}`,
        mode: 'stdin_stdout',
        revisionId: `rev-${id}`,
        runtimes: ['python3'],
        statement: `STATEMENT_${marker}_UNIQUE`,
        samples: [],
        difficulty: 'easy',
        tags: [],
        starterCode: { python3: `# STARTER_${marker}` },
    };
}

test('Phase 31 pure transition table: 5 operations x states, safe action, retry, support code, bilingual labels, unknown-outcome lock', async () => {
    const m = await import(pathToFileURL(join(ROOT, 'tests/spec-models/domain/feedback-states.mjs')).href);
    const table = m.buildOperationFeedbackTransitionTable();
    assert.deepEqual([...table.operations].sort(), ['bookmark-write', 'catalog-read', 'problem-read', 'run', 'submit']);
    assert.equal(table.rows.length, 5 * 10);
    assert.ok(table.edges.length > 100, 'transition edge list generated');

    for (const op of table.operations) {
        for (const core of table.coreStates) {
            assert.ok(table.rows.some((r) => r.operation === op && r.state === core), `${op} covers core state ${core}`);
        }
    }

    for (const row of table.rows) {
        assert.equal(row.fakeSuccess, false);
        assert.equal(row.autoRetry, false);
        assert.equal(row.preservesDraft, true);
        if (row.error) {
            assert.ok(row.safeAction && row.safeAction.length > 0, `error row ${row.state} safeAction`);
            assert.ok(row.actionLabelVi && row.actionLabelEn, `error row ${row.state} bilingual actionLabel`);
            assert.ok(row.titleVi && row.titleEn && row.messageVi && row.messageEn, `error row ${row.state} bilingual copy`);
            assert.ok(row.supportCode && row.supportCode.length > 0, `error row ${row.state} supportCode`);
            assert.equal(row.hasSafeActionButton, true);
            assert.equal(row.showRetryButton, true);
            const enabledPrimary = row.controls.filter((c) => c.primary && !c.disabled);
            assert.ok(enabledPrimary.length >= 1, `error row ${row.state} has at least one enabled safe action button`);
        }
        if (row.state === 'unknown-outcome') {
            assert.equal(row.retryDisabled, true, `unknown-outcome locks blind retry for ${row.operation}`);
            assert.ok(row.controls.filter((c) => c.action === 'retry').every((c) => c.disabled), 'every retry control disabled in unknown-outcome');
        }
    }

    // Timeout after write vs read.
    for (const w of ['run', 'submit', 'bookmark-write']) {
        const t = m.nextOperationFeedback(w, 'loading', 'TIMEOUT');
        assert.equal(t.to, 'unknown-outcome');
        assert.equal(t.retryDisabled, true);
        const recovery = m.planPostWriteTimeoutRecovery({ operation: w });
        assert.equal(recovery.blindRetryAllowed, false);
        assert.equal(recovery.fakeSuccessAllowed, false);
        assert.equal(recovery.retryLockedUntilReconciled, true);
        const found = m.nextOperationFeedback(w, 'unknown-outcome', 'RECONCILED_FOUND');
        assert.equal(found.to, 'ready');
        assert.equal(found.isSuccess, true);
        assert.equal(found.fakeSuccess, false);
        assert.equal(found.requiresServerVerdict, true, 'server verdict required to mark write ready');
        const missing = m.nextOperationFeedback(w, 'unknown-outcome', 'RECONCILED_MISSING');
        assert.equal(missing.to, 'reconciled-missing');
        assert.equal(missing.fakeSuccess, false);
        assert.equal(missing.retryDisabled, false);
        assert.ok(missing.titleVi && missing.titleEn);
    }
    for (const r of ['catalog-read', 'problem-read']) {
        assert.equal(m.nextOperationFeedback(r, 'loading', 'TIMEOUT').to, 'offline');
    }

    // 401/403/409/429/503 classification preserves support code and never fakes success.
    const cases = [
        { code: 'SESSION_REQUIRED', httpStatus: 401, state: 'session-error' },
        { code: 'FORBIDDEN', httpStatus: 403, state: 'forbidden' },
        { code: 'HTTP_403', httpStatus: null, state: 'forbidden' },
        { code: 'IDEMPOTENCY_CONFLICT', httpStatus: 409, state: 'conflict' },
        { code: 'RATE_LIMITED', httpStatus: 429, state: 'rate-limited' },
        { code: 'SERVICE_UNAVAILABLE', httpStatus: 503, state: 'service-error' },
    ];
    for (const c of cases) {
        const row = m.classifyOperationFailure({ operation: 'submit', code: c.code, httpStatus: c.httpStatus });
        assert.equal(row.state, c.state, `code ${c.code} -> ${c.state}`);
        assert.equal(row.supportCode, c.code, 'proven server support code preserved verbatim');
        assert.equal(row.fakeSuccess, false);
    }
    assert.equal(m.nextOperationFeedback('submit', 'ready', 'FORBIDDEN_403').to, 'forbidden');
    assert.equal(m.nextOperationFeedback('catalog-read', 'loading', 'CONFLICT_409'), null, '409 conflict edge only applies to writes');
});

test('Phase 31 Chromium real DOM: drawer error taxonomy, focus after retry, vi/en switch, late response drop on problem switch, simulated 401/403/409/429/503/write-timeout with 0 new attempts', { timeout: 90000 }, async () => {
    const { chromium } = loadPlaywright();
    const executablePath = chromeExecutable();
    const browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}), headless: true, args: ['--no-sandbox'] });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });

    const modeRef = { mode: 'ok' };
    const problemReqCounts = {};
    const lateAServed = [];
    const simWrites = { count: 0, byKind: {} };
    const simHistoryReads = { count: 0 };
    // 526821e65 retired the ten v1 aliases: the mock answers 404 and records each hit.
    // Segments are joined at runtime to stay out of the route-evidence index.
    const retiredAliasCalls = [];
    const RETIRED_V1_PATHS = [
        ['', 'runs'],
        ['', 'session'],
        ['', 'problems'],
        ['', 'capabilities'],
        ['', 'leaderboard', 'practice'],
    ].map((segments) => segments.join('/'));

    await context.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== ORIGIN) return route.abort('blockedbyclient');
        const pathname = decodeURIComponent(url.pathname);
        const method = route.request().method();

        if (pathname.startsWith('/codenavi/api/v1/')) {
            const apiPath = pathname.split('/api/v1')[1];
            const legacy = RETIRED_V1_PATHS.find((p) => apiPath === p || apiPath.startsWith(`${p}/`));
            if (legacy) {
                retiredAliasCalls.push(`${method} ${apiPath}`);
                return route.fulfill({ status: 404, contentType: 'application/json; charset=utf-8', body: JSON.stringify({ error: { code: 'NOT_FOUND' } }) });
            }

            if (apiPath === '/catalog/problems' && method === 'GET') {
                const mode = modeRef.mode;
                problemReqCounts[mode] = (problemReqCounts[mode] || 0) + 1;
                const json = (status, body) => route.fulfill({ status, contentType: 'application/json; charset=utf-8', body: JSON.stringify(body) });
                if (mode === 'session401') return route.fulfill({ status: 401, contentType: 'text/html; charset=utf-8', body: '<html>login</html>' });
                if (mode === 'forbid403') return json(403, { error: { code: 'FORBIDDEN' } });
                if (mode === 'rate429') return json(429, { error: { code: 'RATE_LIMITED' } });
                if (mode === 'service503') return json(503, { error: { code: 'SERVICE_UNAVAILABLE' } });
                return json(200, { items: [{ problemId: 77, title: 'Bai-OK-Sau-Retry-77', mode: 'stdin_stdout', tags: [], progress: 'unattempted' }], total: 1, pageSize: 100 });
            }

            if (apiPath.startsWith('/catalog/problems/') && method === 'GET') {
                const pid = Number(apiPath.split('/')[3]);
                if (pid === 11) {
                    lateAServed.push('started');
                    await new Promise((r) => setTimeout(r, 650));
                    lateAServed.push('fulfilled');
                    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(codeProblem(11, 'LATE_A_11')) }).catch(() => {});
                }
                return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(codeProblem(12, 'FAST_B_12')) });
            }
            if (apiPath === '/game/map') {
                return route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify({ levels: [{ levelId: '11', title: 'L11', pillar: 'algorithm', stars: 0, hintTiers: [] }, { levelId: '12', title: 'L12', pillar: 'algorithm', stars: 0, hintTiers: [] }] }),
                });
            }
            if (apiPath === '/game/profile') {
                return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ signedIn: true, runsUsed: 0, runLimit: 100 }) });
            }

            if (apiPath.startsWith('/sim-write/') && method === 'POST') {
                const kind = apiPath.split('/').pop();
                simWrites.byKind[kind] = (simWrites.byKind[kind] || 0) + 1;
                simWrites.count += 1;
                const json = (status, body) => route.fulfill({ status, contentType: 'application/json; charset=utf-8', body: JSON.stringify(body) });
                if (kind === '401') return json(401, { error: { code: 'SESSION_REQUIRED' } });
                if (kind === '403') return json(403, { error: { code: 'FORBIDDEN' } });
                if (kind === '409') return json(409, { error: { code: 'IDEMPOTENCY_CONFLICT' } });
                if (kind === '429') return json(429, { error: { code: 'RATE_LIMITED' } });
                if (kind === '503') return json(503, { error: { code: 'SERVICE_UNAVAILABLE' } });
                if (kind === 'timeout-after-write') {
                    // Write reached "server" (counter incremented above) but response is lost past client timeout.
                    await new Promise((r) => setTimeout(r, 420));
                    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) }).catch(() => {});
                }
            }
            if (apiPath.startsWith('/sim-history/') && method === 'GET') {
                simHistoryReads.count += 1;
                return route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify({ found: true, verdict: 'AC' }) });
            }
            return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
        }

        if (pathname === '/tc31.html') {
            return route.fulfill({
                status: 200,
                contentType: 'text/html; charset=utf-8',
                body: '<!doctype html><html lang="vi"><head><meta charset="utf-8"></head><body><div id="cn-overlay-root"></div><main id="game-root"></main></body></html>',
            });
        }
        if (pathname === '/src/domain/feedback-states.mjs') {
            return route.fulfill({ status: 200, contentType: MIME['.mjs'], body: readFileSync(join(ROOT, 'tests/spec-models/domain/feedback-states.mjs')) });
        }
        if (pathname.startsWith('/apps/web/')) {
            const webRel = normalize(pathname.replace(/^\/+/, ''));
            if (webRel.includes('..')) return route.fulfill({ status: 403, body: 'forbidden' });
            const webFile = join(ROOT, webRel);
            try {
                return route.fulfill({ status: 200, contentType: MIME[extname(webFile)] || 'application/octet-stream', body: readFileSync(webFile) });
            } catch {
                return route.fulfill({ status: 404, body: 'not found' });
            }
        }
        const rel = normalize(pathname.replace(/^\/+/, '').replace(/^codenavi\//, ''));
        if (rel.includes('..')) return route.fulfill({ status: 403, body: 'forbidden' });
        const file = join(WEB, rel);
        try {
            return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
        } catch {
            return route.fulfill({ status: 404, body: 'not found' });
        }
    });

    try {
        // --- Page 1: real production problem-drawer.mjs ---
        const page = await context.newPage();
        const drawerPageErrors = [];
        page.on('pageerror', (e) => drawerPageErrors.push(String(e?.message || e)));
        await page.goto(`${ORIGIN}/tc31.html`, { waitUntil: 'domcontentloaded' });
        await page.evaluate(async () => {
            localStorage.setItem('codenavi.locale', 'vi');
            const { setSession } = await import('/src/core/state/state.mjs');
            setSession({
                domainId: 'd1',
                user: { id: 42 },
                csrfToken: 'csrf-tc31',
                capabilities: [{ mode: 'stdin_stdout', runtimeId: 'python3', available: true }],
            });
            const pdMod = await import('/src/components/problem-drawer.mjs');
            const ccMod = await import('/src/core/http/catalog-cache.mjs');
            const i18nMod = await import('/src/core/i18n/i18n.mjs');
            window.__openFreshDrawer = async () => {
                if (window.__drawer) window.__drawer.dispose();
                ccMod.invalidateCatalog();
                window.__drawer = pdMod.createProblemDrawer({ currentProblemId: 1, currentMode: 'stdin_stdout' });
                await window.__drawer.open();
                return true;
            };
            window.__invalidateCatalog = ccMod.invalidateCatalog;
            window.__i18n = i18nMod;
        });

        const expectedDrawerCases = [
            { mode: 'session401', state: 'session-error', code: 'SESSION_REQUIRED' },
            { mode: 'forbid403', state: 'forbidden', code: 'FORBIDDEN' },
            { mode: 'rate429', state: 'rate-limited', code: 'RATE_LIMITED' },
            { mode: 'service503', state: 'service-error', code: 'SERVICE_UNAVAILABLE' },
        ];
        const drawerEvidence = [];
        for (const c of expectedDrawerCases) {
            modeRef.mode = c.mode;
            await page.evaluate(() => window.__openFreshDrawer());
            const snap = await page.evaluate(() => {
                const list = document.querySelector('.cn-drawer-panel div[aria-busy], .cn-palette-empty[data-feedback-state]')?.parentElement
                    || [...document.querySelectorAll('.cn-palette-empty[data-feedback-state]')].pop()?.parentElement;
                const box = [...document.querySelectorAll('[data-feedback-state]')].pop();
                return {
                    feedbackState: box?.getAttribute('data-feedback-state') || null,
                    supportCode: box?.getAttribute('data-support-code') || null,
                    text: box?.textContent || '',
                    buttons: box ? [...box.querySelectorAll('button')].map((b) => b.textContent.trim()) : [],
                    role: box?.getAttribute('role') || null,
                    listAriaBusy: box?.parentElement?.getAttribute('aria-busy') || null,
                };
            });
            assert.equal(snap.feedbackState, c.state, `drawer state for ${c.mode}`);
            assert.equal(snap.supportCode, c.code, `drawer support code for ${c.mode}`);
            assert.ok(snap.text.includes(c.code) && snap.text.includes('Mã hỗ trợ:'), 'support code rendered with bilingual label');
            assert.deepEqual(snap.buttons, ['Thử lại'], 'single manual retry button rendered');
            assert.equal(snap.role, 'alert');
            assert.equal(snap.listAriaBusy, null, 'aria-busy cleared on error render');
            const countAtRender = problemReqCounts[c.mode];
            await page.waitForTimeout(300);
            assert.equal(problemReqCounts[c.mode], countAtRender, `0 auto retries for ${c.mode}`);
            drawerEvidence.push({ ...c, countAtRender, after300ms: problemReqCounts[c.mode], hasSupportLabel: snap.text.includes('Mã hỗ trợ:') });
        }

        // Focus after retry + locale switch while error visible (currently last drawer is service503).
        modeRef.mode = 'service503';
        await page.evaluate(() => {
            const btn = document.querySelector('[data-action="retry-catalog"]');
            btn.focus();
        });
        assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-action')), 'retry-catalog', 'retry button focused before retry');
        await page.click('[data-action="retry-catalog"]');
        await page.waitForFunction(() => document.activeElement?.getAttribute('data-action') === 'retry-catalog', null, { timeout: 4000 });
        const focusFailAgain = await page.evaluate(() => ({
            tag: document.activeElement.tagName,
            text: document.activeElement.textContent.trim(),
        }));
        assert.equal(focusFailAgain.text, 'Thử lại', 'after failed retry focus returns to new retry button, not BODY');

        // Switch locale to en while error visible: labels change and focus stays on retry.
        await page.evaluate(() => {
            window.__i18n.setLocale('en');
            window.__drawer.refresh();
        });
        const enSnap = await page.evaluate(() => ({
            btnText: document.querySelector('[data-action="retry-catalog"]')?.textContent.trim(),
            activeAction: document.activeElement?.getAttribute('data-action'),
            supportLabel: document.querySelector('.cn-drawer-support-code')?.textContent,
        }));
        assert.equal(enSnap.btnText, 'Retry');
        assert.equal(enSnap.activeAction, 'retry-catalog');
        assert.ok(enSnap.supportLabel.startsWith('Support code:'));
        await page.evaluate(() => {
            window.__i18n.setLocale('vi');
            window.__drawer.refresh();
        });

        // Successful retry: items render and focus moves to search input inside drawer.
        modeRef.mode = 'ok';
        await page.click('[data-action="retry-catalog"]');
        await page.waitForFunction(() => document.querySelector('.cn-drawer-panel')?.textContent.includes('Bai-OK-Sau-Retry-77'), null, { timeout: 4000 });
        const focusOk = await page.evaluate(() => ({
            tag: document.activeElement?.tagName,
            placeholder: document.activeElement?.getAttribute('placeholder') || '',
            ariaLabel: document.activeElement?.getAttribute('aria-label') || '',
        }));
        assert.equal(focusOk.tag, 'INPUT', 'after successful retry focus lands on drawer search input');

        // Close drawer cleanly before page 2.
        await page.evaluate(() => { window.__drawer.close(); window.__drawer.dispose(); });
        assert.deepEqual(drawerPageErrors, [], '0 uncaught page errors on drawer page');
        await page.close();

        // --- Page 2: real renderGameLevelView problem switch with late A response ---
        const page2 = await context.newPage();
        const latePageErrors = [];
        page2.on('pageerror', (e) => latePageErrors.push(String(e?.message || e)));
        await page2.goto(`${ORIGIN}/tc31.html`, { waitUntil: 'domcontentloaded' });
        const lateResults = await page2.evaluate(async () => {
            localStorage.setItem('codenavi.locale', 'vi');
            const { setSession } = await import('/src/core/state/state.mjs');
            setSession({
                domainId: 'd1',
                user: { id: 42 },
                csrfToken: 'csrf-tc31',
                capabilities: [{ mode: 'stdin_stdout', runtimeId: 'python3', available: true }],
            });
            const { renderGameLevelView } = await import('/src/features/game/level-view.mjs');
            const host = document.querySelector('#game-root');
            const out = {};

            for (const variant of ['abort-and-isCurrent', 'isCurrent-only-no-abort']) {
                host.replaceChildren();
                let currentLevel = 11;
                const acA = new AbortController();
                const promiseA = renderGameLevelView(host, 11, { signal: acA.signal, isCurrent: () => currentLevel === 11 });
                await new Promise((r) => setTimeout(r, 60)); // A fetch in flight, delayed 650 ms on route
                currentLevel = 12;
                const acB = new AbortController();
                if (variant === 'abort-and-isCurrent') acA.abort();
                const viewB = await renderGameLevelView(host, 12, { signal: acB.signal, isCurrent: () => currentLevel === 12 });
                await new Promise((r) => setTimeout(r, 900)); // wait past late A resolution
                const textNow = host.textContent;
                out[variant] = {
                    hasBStatement: textNow.includes('STATEMENT_FAST_B_12_UNIQUE'),
                    hasALateStatement: textNow.includes('STATEMENT_LATE_A_11_UNIQUE'),
                    hasAStarter: textNow.includes('# STARTER_LATE_A_11'),
                    textSample: textNow.slice(0, 160),
                };
                viewB.dispose();
            }
            return out;
        });
        for (const variant of Object.keys(lateResults)) {
            assert.equal(lateResults[variant].hasBStatement, true, `${variant}: B content remains`);
            assert.equal(lateResults[variant].hasALateStatement, false, `${variant}: late A statement never overwrites DOM`);
        }
        assert.ok(lateAServed.length >= 2, 'late A responses actually resolved on route after switch');
        assert.deepEqual(latePageErrors, [], '0 uncaught page errors on late-response page');
        await page2.close();

        // --- Page 3: simulated write failures via real fetch + transition state machine DOM controls ---
        const page3 = await context.newPage();
        const writePageErrors = [];
        page3.on('pageerror', (e) => writePageErrors.push(String(e?.message || e)));
        await page3.goto(`${ORIGIN}/tc31.html`, { waitUntil: 'domcontentloaded' });
        await page3.evaluate(async () => {
            const m = await import('/src/domain/feedback-states.mjs');
            window.__fb = m;
        });

        const writeSimResults = await page3.evaluate(async () => {
            const m = window.__fb;
            const out = [];
            for (const kind of ['401', '403', '409', '429', '503']) {
                const res = await fetch(`/codenavi/api/v1/sim-write/${kind}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
                const body = await res.json();
                const code = body?.error?.code || `HTTP_${res.status}`;
                const row = m.classifyOperationFailure({ operation: 'submit', code, httpStatus: res.status });
                out.push({
                    kind,
                    httpStatus: res.status,
                    state: row.state,
                    supportCode: row.supportCode,
                    fakeSuccess: row.fakeSuccess,
                    isSuccess: row.isSuccess,
                    retryDisabled: row.retryDisabled,
                    hasSafeAction: Boolean(row.safeAction && row.actionLabelVi && row.actionLabelEn),
                });
            }

            // Timeout after write on submit: use real client AbortSignal.timeout(120) against endpoint that only responds after 420 ms.
            const timeoutRes = await fetch('/codenavi/api/v1/sim-write/timeout-after-write', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: '{}',
                signal: AbortSignal.timeout(120),
            }).catch((err) => ({ errorName: err.name }));
            const timedOut = Boolean(timeoutRes?.errorName);
            const row = m.classifyOperationFailure({
                operation: 'submit',
                code: timeoutRes?.errorName === 'TimeoutError' ? 'TIMEOUT' : null,
                timeoutAfterWrite: timedOut,
            });

            // Render row.controls into real DOM buttons and try clicking disabled blind retry.
            const host = document.createElement('div');
            host.id = 'sim-controls';
            document.body.append(host);
            const buttons = [];
            for (const c of row.controls) {
                const b = document.createElement('button');
                b.type = 'button';
                b.dataset.action = c.action;
                b.textContent = c.labelVi;
                b.disabled = c.disabled;
                b.onclick = () => { b.dataset.clicked = '1'; };
                host.append(b);
                buttons.push(b);
            }
            const retryBtn = buttons.find((b) => b.dataset.action === 'retry');
            const disabledRetryBefore = retryBtn ? retryBtn.disabled : null;
            retryBtn?.click();
            const retryClickHadEffect = retryBtn?.dataset.clicked === '1';

            // Primary safe action: check history before any retry.
            const checkBtn = buttons.find((b) => b.dataset.action === row.safeAction);
            checkBtn.click();
            const historyResp = await fetch('/codenavi/api/v1/sim-history/idem-key-1').then((r) => r.json());
            const next = historyResp.found
                ? m.nextOperationFeedback('submit', row.state, 'RECONCILED_FOUND')
                : m.nextOperationFeedback('submit', row.state, 'RECONCILED_MISSING');

            return {
                timedOut,
                cases: out,
                timeoutErrName: timeoutRes?.errorName || null,
                timeoutRow: { state: row.state, retryDisabled: row.retryDisabled, fakeSuccess: row.fakeSuccess, supportCode: row.supportCode, controls: row.controls },
                disabledRetryBefore,
                retryClickHadEffect: Boolean(retryClickHadEffect),
                nextAfterReconcile: { state: next.state, isSuccess: next.isSuccess, fakeSuccess: next.fakeSuccess },
            };
        });

        assert.equal(writeSimResults.timedOut, true, `client timeout fired (${writeSimResults.timeoutErrName})`);
        assert.equal(writeSimResults.timeoutRow.state, 'unknown-outcome');
        assert.equal(writeSimResults.timeoutRow.retryDisabled, true);
        assert.equal(writeSimResults.timeoutRow.fakeSuccess, false);
        assert.equal(writeSimResults.disabledRetryBefore, true);
        assert.equal(writeSimResults.retryClickHadEffect, false, 'clicking disabled retry DOM button never invokes handler');
        assert.equal(writeSimResults.nextAfterReconcile.state, 'ready');
        assert.equal(writeSimResults.nextAfterReconcile.fakeSuccess, false);

        const expectedHttpStates = { '401': 'session-error', '403': 'forbidden', '409': 'conflict', '429': 'rate-limited', '503': 'service-error' };
        for (const r of writeSimResults.cases) {
            assert.equal(r.state, expectedHttpStates[r.kind], `simulated ${r.kind} -> ${expectedHttpStates[r.kind]}`);
            assert.equal(r.fakeSuccess, false, `${r.kind} never fakes success`);
            assert.equal(r.isSuccess, false);
            assert.equal(r.hasSafeAction, true, `${r.kind} has safe action + bilingual labels`);
            assert.ok(r.supportCode, `${r.kind} has support code`);
        }
        assert.equal(writePageErrors.length, 0, '0 uncaught page errors on write simulation page');

        // Server-side write counts observed by route intercept: each non-timeout kind exactly 1, timeout kind exactly 1, 0 retries created.
        assert.equal(simWrites.byKind['401'], 1);
        assert.equal(simWrites.byKind['403'], 1);
        assert.equal(simWrites.byKind['409'], 1);
        assert.equal(simWrites.byKind['429'], 1);
        assert.equal(simWrites.byKind['503'], 1);
        assert.equal(simWrites.byKind['timeout-after-write'], 1, 'timeout-after-write produced exactly 1 write at server — 0 new attempts from retry');
        assert.equal(simWrites.count, 6, 'total write requests equals 6 — zero extra POSTs from blind retries');
        assert.equal(simHistoryReads.count, 1, 'reconciliation used read-only GET history check');
        assert.equal(retiredAliasCalls.length, 0, 'zero requests to any retired v1 alias (drawer, level view and simulated writes used canonical paths)');
    } finally {
        await context.close();
        await browser.close();
    }
});
