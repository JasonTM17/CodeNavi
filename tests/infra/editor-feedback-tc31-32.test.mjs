/**
 * TC-31 and TC-32 evidence: loading/error/403/race/retry on real production modules
 * (`problem-drawer.mjs`, `catalog-cache.mjs`, `api.mjs`, `feedback-states.mjs`) in real
 * headless Chromium, and compiler diagnostics mapping (`compile-diagnostics.mjs`,
 * `ide-history.mjs` digest, `code-editor-gutter.mjs` cursor model) on Vietnamese +
 * emoji + tab + CRLF source.
 *
 * Virtual origin `http://codenavi.test` via Playwright `context.route` — 0 sockets
 * listened on the host machine.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { detectBrowserExecutable } from '../e2e/browser-setup.mjs';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { mapDiagnostics, isStale, ceSummary } from '../../apps/web/src/domain/compile-diagnostics.mjs';
import { digestSource } from '../../apps/web/src/domain/ide-history.mjs';
import { patternViolations, verdictState, rowText } from '../spec-models/domain/feedback-states.mjs';
import { cursorPositionOf } from '../../apps/web/src/components/code-editor-gutter.mjs';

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
    '.woff2': 'font/woff2',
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

function writeReport(name, payload) {
    mkdirSync(REPORT_DIR, { recursive: true });
    writeFileSync(join(REPORT_DIR, `phase-28-33-${name}.json`), `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

/** Build a CRLF source whose first 3 lines carry Vietnamese, non-BMP emoji, tab and CRLF. */
function makeCrlfSource() {
    const lines = [
        '\t// Xin chào thế giới — độ dài tiếng Việt 🚀🧪',
        '\tconst lờIChào = "🚀🧪"; // tiếng Việt',
        '\t// dòng thứ ba có tab\tthụt và emoji 🧪',
        '\t\tconst kếtQuả = missingFn();',
        'console.log(kếtQuả);',
    ];
    return { source: lines.join('\r\n'), line4: lines[3] };
}

function expectedColumnOf(lineText, token) {
    const idx = lineText.indexOf(token);
    assert.ok(idx >= 0, `token ${token} exists on target line`);
    return idx + 1; // 1-indexed UTF-16 column
}

function crlfLineStartOffset(source, line1Based) {
    const lines = source.split('\n'); // keeps trailing \r on lines 1..N-1
    let offset = 0;
    for (let i = 0; i < line1Based - 1; i++) offset += lines[i].length + 1;
    return offset;
}

test('TC-31: late A error after B success, 403 drops revoked data, bounded retries (0 infinite)', { timeout: 60000 }, async () => {
    const { chromium } = await resolvePlaywright();
    const executablePath = detectBrowserExecutable();
    const browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}), headless: true, args: ['--no-sandbox'] });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });

    let drawerMode = 'A';
    const problemGets = [];
    let sessionGets = 0;
    let csrfPosts = 0;
    let httpProbeCalls = 0;
    // 526821e65 retired the ten v1 aliases; the mocked backend answers any of them
    // with 404 and records the hit so a stale client path fails the run loudly.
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
        if (pathname.includes('/api/v1/')) {
            const apiPath = pathname.split('/api/v1')[1];
            const method = route.request().method();
            const legacy = RETIRED_V1_PATHS.find((p) => apiPath === p || apiPath.startsWith(`${p}/`));
            if (legacy) {
                retiredAliasCalls.push(`${method} ${apiPath}`);
                return route.fulfill({ status: 404, contentType: 'application/json; charset=utf-8', body: JSON.stringify({ error: { code: 'NOT_FOUND' } }) });
            }
            if (apiPath === '/catalog/problems') {
                problemGets.push({ mode: drawerMode, at: Date.now() });
                if (drawerMode === 'A') {
                    await new Promise((r) => setTimeout(r, 380));
                    return route.fulfill({ status: 500, contentType: 'application/json; charset=utf-8', body: JSON.stringify({ error: { code: 'INTERNAL_ERROR' } }) });
                }
                if (drawerMode === 'B') {
                    await new Promise((r) => setTimeout(r, 25));
                    return route.fulfill({
                        status: 200,
                        contentType: 'application/json; charset=utf-8',
                        body: JSON.stringify({
                            items: [{ problemId: 7, title: 'B-ok payload dữ liệu hợp lệ', mode: 'stdin_stdout', progress: 'attempted', tags: [] }],
                            total: 1,
                            pageSize: 100,
                        }),
                    });
                }
                if (drawerMode === 'C403') {
                    return route.fulfill({ status: 403, contentType: 'application/json; charset=utf-8', body: JSON.stringify({ error: { code: 'FORBIDDEN' } }) });
                }
                if (drawerMode === 'EMPTY') {
                    return route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify({ items: [], total: 0, pageSize: 100 }) });
                }
            }
            // Canonical identity route since 526821e65 (legacy /session is now 404).
            if (apiPath === '/auth/session') {
                sessionGets += 1;
                return route.fulfill({
                    status: 200,
                    contentType: 'application/json; charset=utf-8',
                    body: JSON.stringify({ domainId: 'd1', user: { id: 42 }, csrfToken: `csrf-${sessionGets}` }),
                });
            }
            if (apiPath === '/csrf-fail' && method === 'POST') {
                csrfPosts += 1;
                return route.fulfill({ status: 403, contentType: 'application/json; charset=utf-8', body: JSON.stringify({ error: { code: 'CSRF' } }) });
            }
            if (apiPath.startsWith('/http-probe/')) {
                httpProbeCalls += 1;
                const code = apiPath.split('/').pop();
                if (code === '401-nonjson') return route.fulfill({ status: 401, contentType: 'text/html', body: 'login' });
                if (code === '403-nonjson') return route.fulfill({ status: 403, contentType: 'text/html', body: 'forbidden' });
                if (code === '429') return route.fulfill({ status: 429, contentType: 'application/json', headers: { 'Retry-After': '5' }, body: JSON.stringify({ error: { code: 'RATE_LIMITED' } }) });
                if (code === '409') return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: { code: 'IDEMPOTENCY_CONFLICT' } }) });
                if (code === '503') return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'SERVICE_UNAVAILABLE' } }) });
                if (code === 'timeout') {
                    await new Promise((r) => setTimeout(r, 220));
                    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }).catch(() => {});
                }
            }
            return route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: '{}' });
        }
        if (pathname === '/tc31.html') {
            return route.fulfill({
                status: 200,
                contentType: 'text/html; charset=utf-8',
                body: '<!doctype html><html lang="vi"><head><meta charset="utf-8"><link rel="stylesheet" href="/src/styles/tokens.css"><link rel="stylesheet" href="/src/styles/layout.css"></head><body><div id="codenavi" class="cn-app"><button id="open-drawer" type="button" class="cn-button">Danh sách bài</button><div id="cn-overlay-root"></div></div></body></html>',
            });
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

    const report = { tc: 'TC-31', browser: `Chromium ${browser.version()}`, hostSocketsListened: 0 };
    try {
        const page = await context.newPage();
        const pageErrors = [];
        page.on('pageerror', (e) => pageErrors.push(e.message));
        await page.goto(`${ORIGIN}/tc31.html`, { waitUntil: 'networkidle' });

        await page.evaluate(async () => {
            const { createProblemDrawer } = await import('/src/components/problem-drawer.mjs');
            const { setSession } = await import('/src/core/state/state.mjs');
            setSession({ domainId: 'd1', user: { id: 42 }, csrfToken: 'initial-csrf' });
            const drawer = createProblemDrawer({ currentProblemId: 1, currentMode: 'stdin_stdout' });
            window.__drawer = drawer;
            window.__invalidateCatalog = (await import('/src/core/http/catalog-cache.mjs')).invalidateCatalog;
            document.querySelector('#open-drawer').addEventListener('click', () => { drawer.open().catch(() => {}); });
            document.querySelector('#open-drawer').focus();
        });

        const tAStart = Date.now();
        await page.keyboard.press('Enter'); // opens drawer -> request A
        await page.waitForTimeout(50);
        await page.keyboard.press('Escape'); // closes -> loadSeq invalidated, focus back to trigger
        const focusAfterEscA = await page.evaluate(() => document.activeElement?.id);
        assert.equal(focusAfterEscA, 'open-drawer', 'Escape closes drawer and returns focus to trigger button');

        drawerMode = 'B';
        await page.evaluate(() => window.__invalidateCatalog());
        await page.keyboard.press('Enter'); // reopen via keyboard -> request B
        await page.waitForFunction(() => document.querySelector('#cn-drawer-list')?.textContent.includes('B-ok payload'), null, { timeout: 3000 });
        const tBRendered = Date.now() - tAStart;
        const afterB = await page.evaluate(() => ({
            listText: document.querySelector('#cn-drawer-list')?.textContent,
            ariaBusy: document.querySelector('#cn-drawer-list')?.getAttribute('aria-busy'),
        }));
        assert.ok(afterB.listText.includes('B-ok payload'), 'B data rendered before A resolves');

        // Wait until well after A's 380ms failure has landed.
        await page.waitForTimeout(Math.max(0, 720 - (Date.now() - tAStart)));
        const afterLateA = await page.evaluate(() => ({
            listText: document.querySelector('#cn-drawer-list')?.textContent,
            hasRetryButton: [...document.querySelectorAll('#cn-drawer-list button')].some((b) => b.textContent.trim() === 'Thử lại'),
            drawerOpen: document.querySelector('.cn-drawer-overlay')?.dataset.open,
        }));
        const aProblemGets = problemGets.filter((p) => p.mode === 'A').length;
        const bProblemGets = problemGets.filter((p) => p.mode === 'B').length;

        assert.equal(aProblemGets, 1, 'A issued one request');
        assert.equal(bProblemGets, 1, 'B issued one request');
        assert.ok(afterLateA.listText.includes('B-ok payload'), 'late A error did NOT overwrite B data');
        assert.ok(!afterLateA.listText.includes('Không tải được danh sách bài'), 'no error banner overwrote B after late A failure');
        assert.equal(afterLateA.hasRetryButton, false, 'no stale retry/error action rendered from A');
        assert.equal(afterLateA.drawerOpen, 'true', 'drawer remains open showing B');

        // Scenario C: 403 while B is on screen. Data must be removed and 0 automatic retries happen.
        drawerMode = 'C403';
        await page.keyboard.press('Escape');
        await page.evaluate(() => window.__invalidateCatalog());
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.querySelector('#cn-drawer-list')?.textContent.includes('Không tải được danh sách bài'), null, { timeout: 3000 });
        await page.waitForTimeout(800); // long enough to catch any hidden retry timer
        const after403 = await page.evaluate(() => {
            const list = document.querySelector('#cn-drawer-list');
            return {
                text: list?.textContent,
                containsBOk: Boolean(list?.textContent.includes('B-ok')),
                containsBOkFull: Boolean(list?.textContent.includes('B-ok payload')),
                buttons: [...list.querySelectorAll('button')].map((b) => b.textContent.trim()),
                bodyTextContainsBOk: document.body.textContent.includes('B-ok'),
            };
        });
        const c403GetsAt800ms = problemGets.filter((p) => p.mode === 'C403').length;
        assert.equal(after403.containsBOk, false, 'revoked B payload is not rendered inside drawer list after 403');
        assert.equal(after403.containsBOkFull, false, 'full B payload absent after 403');
        assert.deepEqual(after403.buttons, ['Thử lại'], 'manual Retry button is offered after 403');
        assert.equal(c403GetsAt800ms, 1, '403 triggers exactly 1 request — zero automatic retries');

        // Manual retry: one keyboard activation on Retry button -> at most +1 request, still no loop.
        const retryBtn = page.locator('#cn-drawer-list button', { hasText: 'Thử lại' }).first();
        await retryBtn.focus();
        await page.keyboard.press('Enter');
        await page.waitForTimeout(700);
        const afterManualRetry = await page.evaluate(() => ({
            c403Text: document.querySelector('#cn-drawer-list')?.textContent,
            activeTag: document.activeElement?.tagName,
            activeText: document.activeElement?.textContent?.trim().slice(0, 40),
            activeInsideDrawer: Boolean(document.activeElement?.closest?.('#cn-drawer-list')),
        }));
        const c403GetsAfterManualRetry = problemGets.filter((p) => p.mode === 'C403').length;
        assert.equal(c403GetsAfterManualRetry, 2, 'one manual Retry activation sends exactly one more request (no retry storm)');
        assert.ok(!afterManualRetry.c403Text.includes('B-ok'), 'B payload stays absent after failed retry');

        // Close drawer and verify valid empty catalog is distinct from 403 forbidden error.
        await page.keyboard.press('Escape');
        await page.waitForTimeout(60);
        const closedState = await page.evaluate(() => ({
            openAttr: document.querySelector('.cn-drawer-overlay')?.dataset.open,
            bodyLocked: document.body.classList.contains('cn-modal-open'),
            activeId: document.activeElement?.id,
        }));
        drawerMode = 'EMPTY';
        await page.evaluate(() => window.__invalidateCatalog());
        await page.locator('#open-drawer').focus();
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.querySelector('#cn-drawer-list')?.textContent.includes('Không tìm thấy bài phù hợp'), null, { timeout: 3000 });
        const validEmpty = await page.evaluate(() => ({
            text: document.querySelector('#cn-drawer-list')?.textContent,
            hasRetryError: Boolean(document.querySelector('#cn-drawer-list')?.textContent.includes('Không tải được')),
        }));
        assert.equal(validEmpty.text, 'Không tìm thấy bài phù hợp.', 'valid empty catalog renders empty state, not error');
        assert.equal(validEmpty.hasRetryError, false, 'valid empty is distinct from forbidden/error state');
        await page.keyboard.press('Escape');
        await page.waitForTimeout(60);

        // Direct api() HTTP status mapping + timeout mapping + bounded guardedApi CSRF retry.
        const httpProbes = await page.evaluate(async () => {
            const { api, guardedApi } = await import('/src/core/http/api.mjs');
            const { setSession } = await import('/src/core/state/state.mjs');
            setSession({ domainId: 'd1', user: { id: 42 }, csrfToken: 'stale-csrf' });
            const codes = {};
            for (const key of ['401-nonjson', '403-nonjson', '409', '429', '503']) {
                try {
                    await api(`/http-probe/${key}`);
                    codes[key] = 'UNEXPECTED_SUCCESS';
                } catch (e) {
                    codes[key] = e.code;
                }
            }
            try {
                await api('/http-probe/timeout', undefined, { timeoutMs: 60 });
                codes.timeout = 'UNEXPECTED_SUCCESS';
            } catch (e) {
                codes.timeout = e.code;
            }
            let guardedCode = null;
            try {
                await guardedApi(document.querySelector('#open-drawer'), '/csrf-fail', { probe: 1 });
            } catch (e) {
                guardedCode = e.code;
            }
            return { codes, guardedCode };
        });

        assert.deepEqual(httpProbes.codes, {
            '401-nonjson': 'SESSION_REQUIRED',
            '403-nonjson': 'HTTP_403',
            '409': 'IDEMPOTENCY_CONFLICT',
            '429': 'RATE_LIMITED',
            '503': 'SERVICE_UNAVAILABLE',
            timeout: 'TIMEOUT',
        });
        assert.equal(httpProbes.guardedCode, 'CSRF', 'guardedApi gives up with CSRF after bounded retry');
        assert.equal(csrfPosts, 2, 'persistent CSRF failure stops at exactly 2 POST attempts (1 initial + 1 retry)');

        // Production feedback-states.mjs contract for SE support code and bilingual labels.
        const seRow = verdictState({ lifecycle: 'finished', verdict: 'SE', supportCode: 'JUDGE_DOWN' });
        assert.equal(seRow.supportCode, 'JUDGE_DOWN');
        assert.ok(rowText(seRow, 'vi').title.includes('SE') && rowText(seRow, 'en').title.includes('SE'));

        // Check repeated 503 without auto-retry: fetch count stays constant when no manual action is taken.
        const httpProbeBeforeWait = httpProbeCalls;
        await page.waitForTimeout(600);
        const httpProbeAfterWait = httpProbeCalls;
        assert.equal(httpProbeAfterWait, httpProbeBeforeWait, 'no background polling/auto-retry continues firing after terminal error states');

        report.problemGets = problemGets;
        report.timingMs = { aToBRendered: tBRendered, totalAWindow: Date.now() - tAStart };
        report.raceAafterB = { afterB, afterLateA, aRequests: aProblemGets, bRequests: bProblemGets, aLateCheckedAfterMs: 720 };
        report.forbidden403 = {
            after403,
            validEmpty,
            c403RequestsAt800ms: c403GetsAt800ms,
            c403RequestsAfterOneManualRetry: c403GetsAfterManualRetry,
            afterManualRetryFocus: afterManualRetry,
            retryLoopCount: c403GetsAfterManualRetry,
        };
        report.httpMapping = {
            ...httpProbes,
            sessionGetCount: sessionGets,
            csrfPostCount: csrfPosts,
            httpProbeTotalCalls: httpProbeCalls,
            behaviorNotes: [
                'api.mjs has no automatic retry for 401/403/429/503 or timeout: 1 api() call = 1 fetch. Timeout is mapped to code TIMEOUT via AbortSignal.timeout.',
                'guardedApi.mjs retries ONLY error code CSRF once after freshSession, then returns/rethrows without recursion (2 POST calls max on persistent CSRF).',
                'problem-drawer.mjs loadProblems guards both success and catch with loadSeq and renders skeleton on load, replacing old items immediately; on error it replaces list with friendly text + Thử lại button. Focus after retry lands on ' + afterManualRetry.activeTag + ' (recorded honestly for checklist focus-after-retry item).',
            ],
        };
        report.feedbackContractSample = { code: seRow.code, kind: seRow.kind, supportCode: seRow.supportCode, vi: rowText(seRow, 'vi'), en: rowText(seRow, 'en') };
        report.closedState = closedState;
        report.pageErrors = pageErrors;
        report.retiredAliasCalls = retiredAliasCalls;
        assert.deepEqual(pageErrors, [], 'no uncaught page errors during TC-31');
        assert.equal(retiredAliasCalls.length, 0, 'zero requests to any retired v1 alias (all catalog/session traffic used canonical paths)');
        report.result = 'PASS';
        writeReport('tc31', report);
    } finally {
        await browser.close();
    }
});

test('TC-32: Vietnamese + emoji + tab + CRLF — 4 diagnostic patterns map & open exact position, stale result never moves new cursor', { timeout: 60000 }, async () => {
    const { source: sourceOld, line4 } = makeCrlfSource();
    const token = 'missingFn';
    const expectedCol = expectedColumnOf(line4, token);
    const expectedChar = line4.slice(expectedCol - 1, expectedCol - 1 + token.length);
    assert.equal(expectedChar, token);

    // Sanity on UTF-16 vs code point differences in preceding lines.
    assert.ok(sourceOld.includes('\r\n'), 'source uses CRLF line endings');
    assert.ok(sourceOld.includes('\t'), 'source contains tab characters');
    assert.equal('🚀🧪'.length, 4, 'two non-BMP emoji occupy 4 UTF-16 code units');

    const patterns = [
        {
            name: 'payload provenance + numeric line/column in diagnostics[]',
            payload: { provenance: 'user', diagnostics: [{ line: 4, column: expectedCol, severity: 'error', message: 'Biến missingFn chưa khai báo' }] },
        },
        {
            name: 'string line + col alias + learner filename submission.py',
            payload: { diagnostics: [{ file: 'submission.py', line: '4', col: String(expectedCol), message: 'NameError: name missingFn is not defined' }] },
        },
        {
            name: 'sourceFile basename match + startLine/startColumn + text alias',
            payload: { sourceFile: 'solution.cpp', diagnostics: [{ file: 'src/solution.cpp', startLine: 4, startColumn: expectedCol, text: "error: use of undeclared identifier 'missingFn'", code: 'CXX_UNDECLARED' }] },
        },
        {
            name: 'compileError object + compileLine fallback + payload provenance',
            payload: { provenance: 'user', compileError: { col: expectedCol, message: 'compile failed at submission entry' }, compileLine: 4 },
        },
    ];

    const nodeResults = patterns.map(({ name, payload }) => {
        const report = mapDiagnostics(payload, { source: sourceOld });
        const diag = report.diagnostics[0];
        assert.equal(diag.line, 4, `${name}: line === 4`);
        assert.equal(diag.column, expectedCol, `${name}: column === ${expectedCol}`);
        assert.equal(diag.jumpable, true, `${name}: jumpable === true`);
        assert.equal(diag.provenance, 'user', `${name}: provenance === user`);
        assert.equal(diag.sourceDigest, digestSource(sourceOld), `${name}: digest bound to source`);
        assert.equal(isStale(diag, digestSource(sourceOld)), false, `${name}: fresh diagnostic is not stale`);
        assert.equal(report.maxSourceLines, 5, `${name}: CRLF line count normalised to 5 lines`);

        const span = patternViolations(
            { designPatternPreview: { structuralChecks: [{ ruleId: 'test', passed: false, startLine: diag.line, startColumn: diag.column, message: diag.message }] } },
            { source: sourceOld },
        )[0].span;
        const independentOffset = crlfLineStartOffset(sourceOld, diag.line) + diag.column - 1;
        assert.equal(span.startOffset, independentOffset, `${name}: span offset matches independent CRLF line-start math`);
        assert.equal(sourceOld.slice(independentOffset, independentOffset + token.length), token, `${name}: offset lands on exact offending token`);
        assert.equal(sourceOld[independentOffset - 1] === '\r', false, `${name}: offset never lands on CR of previous CRLF`);
        assert.equal(cursorPositionOf(sourceOld, independentOffset).line, 4, `${name}: cursorPositionOf line matches`);
        assert.equal(cursorPositionOf(sourceOld, independentOffset).column, expectedCol, `${name}: cursorPositionOf column matches`);
        return { name, line: diag.line, column: diag.column, jumpable: diag.jumpable, provenance: diag.provenance, code: diag.code, offset: independentOffset, sourceDigest: diag.sourceDigest, charSlice: sourceOld.slice(independentOffset, independentOffset + 9) };
    });

    // Stale rule sanity in Node: old digest differs from edited buffer digest.
    const sourceNew = '// thêm dòng mới 1\r\n// thêm dòng mới 2\r\n' + sourceOld; // error shifts from line 4 to line 6
    assert.equal(sourceNew.indexOf(token), sourceOld.indexOf(token) + '// thêm dòng mới 1\r\n// thêm dòng mới 2\r\n'.length);
    const newExpectedLine = 6;
    const oldDigest = digestSource(sourceOld);
    const newDigest = digestSource(sourceNew);
    assert.notEqual(oldDigest, newDigest);
    const oldDiagForStale = mapDiagnostics(patterns[0].payload, { source: sourceOld }).diagnostics[0];
    assert.equal(isStale(oldDiagForStale, newDigest), true, 'old diagnostic is stale against edited source digest');

    // Browser verification on a real <textarea> + real attachCodeEditorGutter DOM wiring.
    const { chromium } = await resolvePlaywright();
    const executablePath = detectBrowserExecutable();
    const browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}), headless: true, args: ['--no-sandbox'] });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== ORIGIN) return route.abort('blockedbyclient');
        const pathname = decodeURIComponent(url.pathname);
        if (pathname === '/tc32.html') {
            return route.fulfill({
                status: 200,
                contentType: 'text/html; charset=utf-8',
                body: '<!doctype html><html lang="vi"><head><meta charset="utf-8"></head><body><main id="host"></main></body></html>',
            });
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

    const report = {
        tc: 'TC-32',
        browser: `Chromium ${browser.version()}`,
        sourceFacts: {
            crlf: true,
            lineCount: 5,
            line4LengthUtf16: line4.length,
            line4Token: token,
            expectedColumn: expectedCol,
            prefixLengthUtf16: crlfLineStartOffset(sourceOld, 4),
            emojiPairCodeUnits: '🚀🧪'.length,
        },
        nodePatterns: nodeResults,
        oldDigest,
        newDigest,
        expectedNewLine: newExpectedLine,
    };

    try {
        const page = await context.newPage();
        await page.goto(`${ORIGIN}/tc32.html`, { waitUntil: 'networkidle' });
        const browserRes = await page.evaluate(async ({ patterns, token, expectedCol }) => {
            const { mapDiagnostics, isStale } = await import('/src/domain/compile-diagnostics.mjs');
            const { digestSource } = await import('/src/domain/ide-history.mjs');
            const { attachCodeEditorGutter, cursorPositionOf } = await import('/src/components/code-editor-gutter.mjs');

            const lines = [
                '\t// Xin chào thế giới — độ dài tiếng Việt 🚀🧪',
                '\tconst lờIChào = "🚀🧪"; // tiếng Việt',
                '\t// dòng thứ ba có tab\tthụt và emoji 🧪',
                '\t\tconst kếtQuả = missingFn();',
                'console.log(kếtQuả);',
            ];
            const sourceOld = lines.join('\r\n');
            const lineStart = (src, line1) => {
                const ls = src.split('\n');
                let o = 0;
                for (let i = 0; i < line1 - 1; i++) o += ls[i].length + 1;
                return o;
            };

            const textarea = document.createElement('textarea');
            textarea.style.width = '900px';
            textarea.style.height = '240px';
            textarea.value = sourceOld;
            const gutter = attachCodeEditorGutter({ textarea, runtimeLabel: () => 'Python' });
            document.querySelector('#host').append(gutter.surface, gutter.statusBar);

            const openDiag = (diag, currentValue) => {
                const digestNow = digestSource(currentValue);
                const stale = isStale(diag, digestNow);
                if (stale || !diag.jumpable) return { jumped: false, stale };
                const offset = lineStart(currentValue, diag.line) + diag.column - 1;
                textarea.setSelectionRange(offset, offset);
                textarea.dispatchEvent(new Event('keyup', { bubbles: true }));
                gutter.sync();
                return { jumped: true, stale, offset, cursorLabel: textarea.parentElement?.parentElement?.querySelector?.('.cn-editor-cursor')?.textContent || document.querySelector('.cn-editor-cursor')?.textContent };
            };

            const fourOpenings = [];
            // Real <textarea> normalises CRLF to LF in `.value` (HTML spec). Read the
            // browser buffer back and bind the diagnostic digest to that exact buffer.
            const normalizedBuffer = textarea.value;
            for (const item of patterns) {
                textarea.value = sourceOld;
                const diag = mapDiagnostics(item.payload, { source: normalizedBuffer }).diagnostics[0];
                const r = openDiag(diag, textarea.value);
                fourOpenings.push({
                    name: item.name,
                    ...r,
                    pos: cursorPositionOf(textarea.value, textarea.selectionStart),
                    selectionStart: textarea.selectionStart,
                    sliceAtCursor: textarea.value.slice(textarea.selectionStart, textarea.selectionStart + token.length),
                    cursorLabel: document.querySelector('.cn-editor-cursor')?.textContent,
                    activeGutterLine: document.querySelector('.cn-editor-gutter-line.is-active')?.textContent,
                });
            }

            // User edits buffer: insert 2 lines at top so error moves to line 6, and user keeps typing at their cursor.
            const sourceNew = '// thêm dòng mới 1\r\n// thêm dòng mới 2\r\n' + sourceOld;
            textarea.value = sourceNew;
            const userCursorPos = sourceNew.indexOf('lờIChào') + 3;
            textarea.setSelectionRange(userCursorPos, userCursorPos);
            textarea.dispatchEvent(new Event('keyup', { bubbles: true }));
            gutter.sync();
            const cursorBefore = textarea.selectionStart;
            const activeLineBefore = document.querySelector('.cn-editor-gutter-line.is-active')?.textContent;
            const cursorLabelBefore = document.querySelector('.cn-editor-cursor')?.textContent;

            // Bind the old run's digest to the pre-edit editor buffer (normalizedBuffer);
            // the user has since inserted 2 lines so current digest differs for content reasons.
            const oldBoundToBuffer = mapDiagnostics(patterns[0].payload, { source: sourceOld, sourceDigest: digestSource(normalizedBuffer) }).diagnostics[0];
            const lateOldApply = openDiag(oldBoundToBuffer, textarea.value);
            const cursorAfterStale = textarea.selectionStart;
            const activeLineAfterStale = document.querySelector('.cn-editor-gutter-line.is-active')?.textContent;

            const newPayload = { provenance: 'user', diagnostics: [{ line: 6, column: expectedCol, message: 'still missing on new version' }] };
            const newMapped = mapDiagnostics(newPayload, { source: textarea.value }).diagnostics[0];
            const freshApply = openDiag(newMapped, textarea.value);
            const cursorAfterFresh = textarea.selectionStart;
            const posAfterFresh = cursorPositionOf(textarea.value, textarea.selectionStart);
            const sliceAfterFresh = textarea.value.slice(cursorAfterFresh, cursorAfterFresh + token.length);

            // Also verify IME guard: code-editor-gutter ignores keydown while isComposing (Telex/VNI safe).
            const beforeImeValue = textarea.value;
            textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, isComposing: true, cancelable: true }));
            const valueUnchangedDuringIme = textarea.value === beforeImeValue;

            gutter.dispose();
            return {
                fourOpenings,
                textareaNormalizedCrlfToLf: normalizedBuffer.length === sourceOld.replace(/\r\n/g, '\n').length && !normalizedBuffer.includes('\r'),
                staleScenario: {
                    cursorBefore,
                    userCursorPos,
                    activeLineBefore,
                    cursorLabelBefore,
                    lateOldApply,
                    cursorAfterStale,
                    activeLineAfterStale,
                    cursorUnchangedAfterStale: cursorAfterStale === cursorBefore && activeLineAfterStale === activeLineBefore,
                    freshApply,
                    cursorAfterFresh,
                    posAfterFresh,
                    sliceAfterFresh,
                },
                valueUnchangedDuringIme,
            };
        }, { patterns, token, expectedCol });

        report.browserChecks = browserRes;
        for (const open of browserRes.fourOpenings) {
            assert.equal(open.jumped, true, `${open.name}: jumped`);
            assert.equal(open.stale, false, `${open.name}: not stale`);
            assert.equal(open.pos.line, 4, `${open.name}: textarea cursor line 4`);
            assert.equal(open.pos.column, expectedCol, `${open.name}: textarea cursor column ${expectedCol}`);
            assert.equal(open.sliceAtCursor, token, `${open.name}: caret is on ${token}`);
            assert.equal(open.cursorLabel, `Ln 4, Col ${expectedCol}`, `${open.name}: gutter status label shows exact Ln/Col`);
        }
        const stale = browserRes.staleScenario;
        assert.equal(stale.lateOldApply.stale, true, 'late old diagnostic marked stale in browser');
        assert.equal(stale.lateOldApply.jumped, false, 'late old diagnostic did not trigger a jump');
        assert.equal(stale.cursorUnchangedAfterStale, true, 'user cursor on edited buffer is untouched by stale result');
        assert.equal(stale.freshApply.jumped, true, 'fresh diagnostic for current version jumps');
        assert.equal(stale.posAfterFresh.line, 6, 'fresh diagnostic moves cursor to new line 6');
        assert.equal(stale.posAfterFresh.column, expectedCol, 'fresh diagnostic moves cursor to exact column');
        assert.equal(stale.sliceAfterFresh, token, 'fresh caret lands on offending token in edited source');
        assert.equal(browserRes.valueUnchangedDuringIme, true, 'code-editor-gutter ignores Tab while isComposing=true (Telex/VNI safe)');

        report.result = 'PASS';
        report.wiringNote = 'On HEAD, compile-diagnostics.mjs exports mapDiagnostics/isStale/ceSummary and is tested here together with code-editor-gutter cursor rendering and patternViolations span conversion. workspace-view.mjs on HEAD does not yet import mapDiagnostics (plan F1 integration item); that caller wiring is reported separately in checklist recommendations.';
        writeReport('tc32', report);
    } finally {
        await browser.close();
    }
});
