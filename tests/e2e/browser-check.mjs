/**
 * End-to-End Chromium QA against the real standalone CodeNavi backend + modular frontend.
 * Uses real 67 seeded problems, real System Design simulator, real Design Pattern AST/runner,
 * and deterministic Playwright route overrides ONLY for fault injection, XSS canaries, timing delays,
 * and uncertified local SQL/21-revision fixtures.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createApp } from '../../backend/src/app.ts';
import { customInputDraftKey, draftKey } from '../../frontend/src/core/state.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const artifacts = resolve(process.env.CODENAVI_UI_ARTIFACTS || resolve(root, 'artifacts/ui'));
const require = createRequire(import.meta.url);

// One failing scenario must not hide the rest: --continue-on-fail (or CODENAVI_E2E_CONTINUE_ON_FAIL=1)
// keeps running and the JSON report lists per-scenario pass/fail.
const continueOnFail =
    process.argv.includes('--continue-on-fail') ||
    ['1', 'true', 'yes'].includes(String(process.env.CODENAVI_E2E_CONTINUE_ON_FAIL || '').toLowerCase());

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
    throw new Error('Playwright module not found. Set CODENAVI_PLAYWRIGHT_MODULE or install playwright-core.');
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
        candidates.push(
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
        );
    } else {
        candidates.push('/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/microsoft-edge');
    }
    return candidates.find((p) => p && existsSync(p)) || undefined;
}

const { chromium } = await resolvePlaywright();

// Start REAL standalone server with devLocal: true (seeds all 67 problems)
process.env.CODENAVI_DEV_LOCAL = '1';
const app = createApp({ devLocal: true, port: 0, worker: true });
const info = await app.start();
const origin = info.origin;
const base = '/codenavi';
assert.equal(info.seeded?.total, 67, 'Standalone server must seed all 67 problems');

const algoManifest = JSON.parse(await readFile(resolve(root, 'problems/algorithms/08-first-threshold/problem.json'), 'utf8'));
const sdManifest = JSON.parse(await readFile(resolve(root, 'problems/system-design/01-viral-blog-launch/problem.json'), 'utf8'));
const dpManifest = JSON.parse(await readFile(resolve(root, 'problems/design-patterns/10-strategy-dynamic-pricing/problem.json'), 'utf8'));

const customStdout = '<img src=x onerror="window.__customInjected=true">\nfixture stdout\n';
const customResult = '[{"$int64":"9007199254740993"},-0.0,null,"<script>window.__customInjected=true</script>"]';

const mockRevisions = Array.from({ length: 21 }, (_, index) => ({
    revisionId: `00000000-0000-4000-8000-${String(21 - index).padStart(12, '0')}`,
    status: ['draft', 'validated', 'published', 'archived'][index % 4],
    digest: `sha256:${String(21 - index).padStart(64, '0')}`,
    createdAt: new Date(Date.UTC(2026, 10, 27, 9, 30) - index * 1000).toISOString(),
    createdBy: 1,
}));
const revisionCursor = Buffer.from(
    JSON.stringify({
        version: 1,
        domainId: 'default',
        problemId: 8,
        createdAt: mockRevisions[19].createdAt,
        revisionId: mockRevisions[19].revisionId,
    }),
).toString('base64url');

// Scoped fault/fixture state (default = completely passthrough to REAL backend)
const state = {
    sessionOverride: null,
    sessionFailure: false,
    capabilityAvailable: true,
    customRunAvailable: true,
    sqlCapabilityOverride: false,
    catalogFailure: false,
    revisionFailure: false,
    revisionPaginationMock: false,
    sqlFixtureMode: false,
    customXssFixtureMode: false,
    markdownXssInjection: null,
    algoSuccessMockMode: false,
    pendingMode: false,
    sessionDelay: null,
    revisionDelay: null,
    cancelDelay: null,
    historyMockMode: false,
    problem8RevisionOverride: null,
    posts: [],
    polls: 0,
    revisionRequests: [],
    storedMockRecords: new Map(),
};
const activeDelays = new Set();

function responseDelay() {
    let arrive, unblock;
    const delayObj = {
        entered: new Promise((resolveDone) => {
            arrive = resolveDone;
        }),
        released: new Promise((resolveDone) => {
            unblock = resolveDone;
        }),
        arrive: (v) => arrive(v),
        release: () => {
            activeDelays.delete(delayObj);
            unblock();
        },
    };
    activeDelays.add(delayObj);
    return delayObj;
}

async function attachInterceptor(context) {
    // Deterministic offline stub for the Google Fonts stylesheet so page `load` never hangs on the network.
    await context.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) =>
        route.fulfill({ status: 200, contentType: 'text/css; charset=utf-8', body: '/* codenavi e2e offline font stub */' }),
    );
    await context.route(`${origin}${base}/api/v1/**`, async (route, request) => {
        const url = new URL(request.url());
        const path = url.pathname.slice(`${base}/api/v1`.length);
        const method = request.method();

        if (method === 'POST') {
            const raw = request.postData() || '{}';
            let body = {};
            try {
                body = JSON.parse(raw);
            } catch {}
            state.posts.push({ path, body, raw, csrf: request.headers()['x-codenavi-csrf'] });
        }

        if (path === '/session') {
            if (state.sessionFailure) {
                return route.fulfill({ status: 503, contentType: 'application/json; charset=utf-8', body: JSON.stringify({ error: { code: 'FIXTURE_SESSION_UNAVAILABLE' } }) });
            }
            if (state.sessionDelay) {
                const d = state.sessionDelay;
                state.sessionDelay = null;
                d.arrive({ path });
                await d.released;
            }
            if (state.sessionOverride) {
                return route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify(state.sessionOverride) });
            }
            return route.continue();
        }

        if (path === '/capabilities') {
            if (!state.capabilityAvailable || !state.customRunAvailable || state.sqlCapabilityOverride) {
                const realRes = await route.fetch();
                const data = await realRes.json();
                if (state.sqlCapabilityOverride) {
                    for (const dialect of ['postgresql', 'mysql']) {
                        if (!data.capabilities.some((c) => c.mode === 'sql_query' && c.runtimeId === dialect)) {
                            data.capabilities.push({
                                mode: 'sql_query',
                                runtimeId: dialect,
                                available: true,
                                customRunAvailable: false,
                                version: 'codenavi-sql/1',
                                runtimeDigest: `sha256:${'0'.repeat(64)}`,
                            });
                        }
                    }
                }
                for (const item of data.capabilities) {
                    if (!state.capabilityAvailable) item.available = false;
                    if (!state.customRunAvailable) item.customRunAvailable = false;
                    if (state.sqlCapabilityOverride && item.mode === 'sql_query') item.available = true;
                }
                return route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify(data) });
            }
            return route.continue();
        }

        if (path === '/problems' && state.catalogFailure) {
            return route.fulfill({ status: 503, contentType: 'application/json; charset=utf-8', body: JSON.stringify({ error: { code: 'FIXTURE_UNAVAILABLE' } }) });
        }

        if (path === '/problems/8' && state.problem8RevisionOverride) {
            const realRes = await route.fetch();
            const data = await realRes.json();
            data.revisionId = state.problem8RevisionOverride;
            return route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify(data) });
        }

        if (path === '/problems/21' && state.markdownXssInjection) {
            const realRes = await route.fetch();
            const data = await realRes.json();
            data.statement.vi = state.markdownXssInjection;
            return route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify(data) });
        }

        if (path === '/submissions' && method === 'GET' && state.historyMockMode) {
            return route.fulfill({
                status: 200,
                contentType: 'application/json; charset=utf-8',
                body: JSON.stringify({
                    items: [
                        {
                            recordId: 'fixture-history-1',
                            problemId: 8,
                            revisionId: 'rev-8',
                            runtimeId: 'python',
                            purpose: 'submit',
                            generation: 1,
                            sequence: 2,
                            lifecycle: 'finished',
                            verdict: 'AC',
                            timeMs: 4.5,
                            memoryKiB: 12000,
                            createdAt: '2026-11-27T09:30:00.000Z',
                            source: '# Fixture submission\n',
                        },
                    ],
                }),
            });
        }

        if ((path === '/runs' || (path === '/submissions' && method === 'POST')) && (state.pendingMode || state.sqlFixtureMode || state.customXssFixtureMode || state.algoSuccessMockMode)) {
            const body = JSON.parse(request.postData() || '{}');
            const recordId = `fixture-record-${state.posts.length}`;
            const isCustom = path === '/runs' && Object.hasOwn(body, 'input');
            const rec = {
                recordId,
                problemId: body.problemId,
                revisionId: body.revisionId,
                runtimeId: body.runtimeId,
                purpose: path === '/runs' ? 'run' : 'submit',
                ...(path === '/runs' ? { runKind: isCustom ? 'custom' : 'samples' } : {}),
                ...(isCustom ? { customInput: body.input } : {}),
                generation: 1,
                sequence: 0,
                lifecycle: 'queued',
                verdict: null,
                createdAt: '2026-11-27T09:30:00.000Z',
                source: body.source,
            };
            state.storedMockRecords.set(recordId, rec);
            return route.fulfill({ status: 202, contentType: 'application/json; charset=utf-8', body: JSON.stringify(rec) });
        }

        if (state.historyMockMode && path === '/submissions/fixture-history-1') {
            return route.fulfill({
                status: 200,
                contentType: 'application/json; charset=utf-8',
                body: JSON.stringify({
                    recordId: 'fixture-history-1',
                    problemId: 8,
                    revisionId: 'rev-8',
                    runtimeId: 'python',
                    purpose: 'submit',
                    lifecycle: 'finished',
                    verdict: 'AC',
                    createdAt: '2026-11-27T09:30:00.000Z',
                    source: '# Fixture submission\n',
                }),
            });
        }

        if (/^\/submissions\/fixture-record-/.test(path)) {
            if (path.endsWith('/cancel')) {
                const id = path.split('/')[2];
                if (state.cancelDelay) {
                    const d = state.cancelDelay;
                    state.cancelDelay = null;
                    d.arrive({ path, recordId: id });
                    await d.released;
                }
                const old = state.storedMockRecords.get(id) || { recordId: id };
                return route.fulfill({
                    status: 200,
                    contentType: 'application/json; charset=utf-8',
                    body: JSON.stringify({ ...old, sequence: 2, lifecycle: 'canceled', verdict: 'SE', reasonCode: 'CANCELED' }),
                });
            }
            state.polls++;
            const id = path.split('/')[2];
            const old = state.storedMockRecords.get(id) || { recordId: id };
            const custom = old.purpose === 'run' && old.runKind === 'custom';
            const preview =
                old.runtimeId === 'postgresql'
                    ? {
                          columns: [{ name: 'value' }, { name: 'note' }],
                          rows: [
                              [
                                  { type: 'integer', value: '9007199254740993' },
                                  { type: 'text', value: ' <script>window.__injected=true</script> ' },
                              ],
                              [null, { type: 'text', value: '' }],
                          ],
                          truncated: false,
                      }
                    : undefined;
            const out = {
                ...old,
                sequence: 1,
                lifecycle: state.pendingMode ? 'running' : 'finished',
                verdict: state.pendingMode || custom ? null : 'AC',
                timeMs: 4.5,
                memoryKiB: 12000,
                ...(!state.pendingMode && custom
                    ? {
                          executionStatus: 'completed',
                          reasonCode: 'CUSTOM_RUN_COMPLETED',
                          runOutput: {
                              stdout: { text: customStdout, bytes: Buffer.byteLength(customStdout), truncated: false },
                              result: { text: customResult, bytes: Buffer.byteLength(customResult), truncated: false },
                          },
                      }
                    : {}),
                ...(preview ? { preview } : {}),
            };
            return route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify(out) });
        }

        if (state.revisionPaginationMock && path === '/authoring/problems/8/revisions' && method === 'GET') {
            assert.equal(url.searchParams.get('pageSize'), '20');
            assert.equal(url.searchParams.has('page'), false, 'Revision navigation must use cursor');
            const cursor = url.searchParams.get('cursor');
            assert(cursor === null || cursor === revisionCursor);
            state.revisionRequests.push({ pageSize: 20, cursor });
            if (state.revisionFailure) {
                return route.fulfill({ status: 503, contentType: 'application/json; charset=utf-8', body: JSON.stringify({ error: { code: 'FIXTURE_REVISION_UNAVAILABLE' } }) });
            }
            const resBody = { items: cursor ? mockRevisions.slice(20) : mockRevisions.slice(0, 20), pageSize: 20, hasMore: !cursor, nextCursor: cursor ? null : revisionCursor };
            if (state.revisionDelay) {
                const d = state.revisionDelay;
                state.revisionDelay = null;
                d.arrive({ path, result: resBody });
                await d.released;
            }
            return route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify(resBody) });
        }

        if (state.revisionPaginationMock && /^\/authoring\/problems\/8\/revisions\/[^/]+$/.test(path) && method === 'GET') {
            const rev = mockRevisions.find((r) => r.revisionId === path.split('/').at(-1));
            assert(rev);
            return route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify({ ...rev, manifest: algoManifest }) });
        }

        return route.continue();
    });
}

await mkdir(artifacts, { recursive: true });
let browser;
try {
    const execPath = detectBrowserExecutable();
    browser = await chromium.launch({ ...(execPath ? { executablePath: execPath } : {}), headless: true, args: ['--no-sandbox'] });
} catch (error) {
    await writeFile(
        resolve(artifacts, 'browser-report.json'),
        `${JSON.stringify({ gate: 'P05_E2E_BROWSER_QA', status: 'blocked', continueOnFail, timestamp: new Date().toISOString(), reason: 'BROWSER_LAUNCH_UNAVAILABLE', detail: error.message }, null, 2)}\n`,
    );
    await app.close();
    console.error('BLOCKED: Chromium could not launch.');
    process.exit(2);
}

const results = [];
const errors = [];
const httpErrors = [];
const screenshots = [];

async function check(name, action) {
    const started = Date.now();
    try {
        await action();
        results.push({ name, status: 'pass', durationMs: Date.now() - started });
        console.log(`PASS ${name}`);
    } catch (error) {
        results.push({ name, status: 'fail', error: error.message, durationMs: Date.now() - started });
        console.error(`FAIL ${name}: ${error.message}`);
        failure = failure || error;
        if (!continueOnFail) throw error;
    }
}
async function snapshot(page, name) {
    const file = `${name}.png`;
    await page.screenshot({ path: resolve(artifacts, file), fullPage: true });
    screenshots.push(file);
}
async function noOverflow(page) {
    const width = await page.evaluate(() => ({ viewport: innerWidth, scroll: document.documentElement.scrollWidth }));
    assert(width.scroll <= width.viewport + 1, `Document overflows: ${JSON.stringify(width)}`);
}
function observePage(page) {
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('response', (response) => {
        const path = new URL(response.url()).pathname;
        if (response.status() >= 400) {
            httpErrors.push({
                path,
                status: response.status(),
                expected:
                    response.status() === 503 &&
                    ((state.catalogFailure && path === `${base}/api/v1/problems`) ||
                        (state.revisionFailure && path === `${base}/api/v1/authoring/problems/8/revisions`) ||
                        (state.sessionFailure && path === `${base}/api/v1/session`)),
            });
        }
    });
}
async function openPage(context, route, expectedName = 'Dev Engineer') {
    const page = await context.newPage();
    observePage(page);
    await page.goto(`${origin}${base}${route}`);
    await page.locator('#cn-account').filter({ hasText: expectedName }).waitFor();
    return page;
}
async function settleFrontend(page) {
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}
async function waitForFixture(promise, name) {
    let timer;
    try {
        return await Promise.race([
            promise,
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error(`Fixture request did not arrive: ${name}`)), 10000);
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}

let failure;
try {
    const desktop = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
    desktop.setDefaultTimeout(10000);
    await attachInterceptor(desktop);

    let catalog;
    await check('1440px real 67-problem catalog, filters, empty state and track tabs', async () => {
        catalog = await openPage(desktop, '');
        await catalog.locator('.cn-kpi-card strong').filter({ hasText: /^67$/ }).waitFor();
        assert.equal(await catalog.locator('.cn-table tbody tr').count(), 20);
        assert.equal(await catalog.locator('[data-nav=practice]').getAttribute('href'), base);
        await noOverflow(catalog);
        await snapshot(catalog, '1440-catalog-light');

        await catalog.getByRole('combobox', { name: 'Dạng bài', exact: true }).selectOption('sql_query');
        await catalog.getByRole('button', { name: 'Lọc', exact: true }).click();
        await catalog.waitForFunction(() => document.querySelectorAll('.cn-table tbody tr').length === 20);
        await catalog.locator('.cn-table tbody tr[data-mode="sql_query"]').first().waitFor();

        await catalog.getByRole('textbox', { name: 'Tìm bài', exact: true }).fill('missing-e2e-title');
        await catalog.getByRole('button', { name: 'Lọc', exact: true }).click();
        await catalog.getByRole('heading', { name: 'Chưa có bài phù hợp' }).waitFor();
        await catalog.close();
    });

    await check('4-pillar track tabs (20 Algo, 20 SQL, 12 SysDesign, 15 Patterns), KPI cards & dark theme', async () => {
        const page = await openPage(desktop, '');
        await page.locator('.cn-track-tab[data-track="algorithm"]').click();
        await page.locator('.cn-kpi-card strong').filter({ hasText: /^20$/ }).waitFor();
        await page.locator('.cn-track-tab[data-track="sql"]').click();
        await page.locator('.cn-kpi-card strong').filter({ hasText: /^20$/ }).waitFor();
        await page.locator('.cn-track-tab[data-track="system_design"]').click();
        await page.locator('.cn-kpi-card strong').filter({ hasText: /^12$/ }).waitFor();
        await page.locator('.cn-track-tab[data-track="design_pattern"]').click();
        await page.locator('.cn-kpi-card strong').filter({ hasText: /^15$/ }).waitFor();
        await page.locator('.cn-track-tab[data-track="all"]').click();
        await page.locator('.cn-kpi-card strong').filter({ hasText: /^67$/ }).waitFor();
        assert.equal(await page.locator('.cn-kpi-card').count(), 4);

        await page.locator('#cn-theme').click();
        assert.equal(await page.locator('#codenavi').getAttribute('data-theme'), 'dark');
        await noOverflow(page);
        await snapshot(page, '1440-catalog-dark');
        await page.locator('#cn-theme').click();
        await page.close();
    });

    // === PHASE 09-A: persistence / empty-state / keyboard / tablet / pagination / boot-failure scenarios ===
    await check('theme choice persists across reload (#codenavi[data-theme=dark])', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        try {
            const page = await openPage(context, '');
            // Set dark, reload, and assert the persisted dark theme on the app shell.
            await page.evaluate(() => localStorage.setItem('codenavi.theme', 'dark'));
            await page.reload();
            await page.locator('#cn-account').filter({ hasText: 'Dev Engineer' }).waitFor();
            assert.equal(await page.locator('#codenavi[data-theme="dark"]').count(), 1);
            assert.equal(await page.locator('#codenavi').getAttribute('data-theme'), 'dark');
            assert.equal(await page.evaluate(() => localStorage.getItem('codenavi.theme')), 'dark');
            await noOverflow(page);
            // The topbar toggle flips the theme and that flip survives a reload too.
            await page.locator('#cn-theme').click();
            assert.equal(await page.locator('#codenavi').getAttribute('data-theme'), 'light');
            assert.equal(await page.evaluate(() => localStorage.getItem('codenavi.theme')), 'light');
            await page.reload();
            await page.locator('#cn-account').filter({ hasText: 'Dev Engineer' }).waitFor();
            assert.equal(await page.locator('#codenavi').getAttribute('data-theme'), 'light');
            assert.equal(await page.locator('#codenavi[data-theme="light"]').count(), 1);
            await page.close();
        } finally {
            await context.close();
        }
    });

    await check('locale choice persists across reload (EN shell labels + codenavi.locale + html lang)', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        try {
            const page = await openPage(context, '');
            await page.getByRole('link', { name: 'Luyện tập', exact: true }).waitFor();
            await page.locator('#cn-locale').selectOption('en');
            await page.getByRole('link', { name: 'Practice', exact: true }).waitFor();
            assert.equal(await page.evaluate(() => localStorage.getItem('codenavi.locale')), 'en');
            assert.equal(await page.evaluate(() => document.documentElement.lang), 'en');
            assert.equal(await page.locator('[data-nav=contests]').textContent(), 'Contests');
            assert.equal(await page.locator('[data-nav=history]').textContent(), 'Submissions');
            await page.reload();
            await page.locator('#cn-account').filter({ hasText: 'Dev Engineer' }).waitFor();
            await page.getByRole('link', { name: 'Practice', exact: true }).waitFor();
            assert.equal(await page.evaluate(() => localStorage.getItem('codenavi.locale')), 'en');
            assert.equal(await page.evaluate(() => document.documentElement.lang), 'en');
            assert.equal(await page.locator('[data-nav=leaderboard]').textContent(), 'Leaderboard');
            assert.equal(await page.locator('[data-nav=author]').textContent(), 'Authoring');
            await noOverflow(page);
            await page.locator('#cn-locale').selectOption('vi');
            await page.getByRole('link', { name: 'Luyện tập', exact: true }).waitFor();
            assert.equal(await page.evaluate(() => localStorage.getItem('codenavi.locale')), 'vi');
            await page.reload();
            await page.locator('#cn-account').filter({ hasText: 'Dev Engineer' }).waitFor();
            await page.getByRole('link', { name: 'Luyện tập', exact: true }).waitFor();
            assert.equal(await page.evaluate(() => localStorage.getItem('codenavi.locale')), 'vi');
            assert.equal(await page.evaluate(() => document.documentElement.lang), 'vi');
            await page.close();
        } finally {
            await context.close();
        }
    });

    await check('fresh learner session sees empty states on /history, /leaderboard and /contests', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        try {
            const page = await openPage(context, '');
            await page.evaluate(async () => {
                const s = await fetch('/codenavi/api/v1/session').then((r) => r.json());
                await fetch('/codenavi/api/v1/dev/role', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'X-CodeNavi-CSRF': s.csrfToken },
                    body: JSON.stringify({ role: 'learner', id: 29, name: 'Học viên Mới' }),
                });
            });
            await page.close();

            const history = await openPage(context, '/history', 'Học viên Mới');
            await history.getByRole('heading', { name: 'Bạn chưa có bài nộp', exact: true }).waitFor();
            await noOverflow(history);
            await history.close();

            const leaderboard = await openPage(context, '/leaderboard', 'Học viên Mới');
            await leaderboard.getByRole('heading', { name: 'Chưa có dữ liệu xếp hạng', exact: true }).waitFor();
            await noOverflow(leaderboard);
            await leaderboard.close();

            const contests = await openPage(context, '/contests', 'Học viên Mới');
            await contests.getByRole('heading', { name: 'Chưa có contest nào', exact: true }).waitFor();
            assert.equal(await contests.locator('.cn-contest-create').count(), 0, 'Learner must not see the contest creation panel');
            await noOverflow(contests);
            await contests.close();
        } finally {
            await context.close();
        }
    });

    await check('keyboard Tab from body reaches skip link, topbar brand, all nav links, then actions in DOM order', async () => {
        const page = await openPage(desktop, '');
        try {
            await page.locator('.cn-table tbody tr').first().waitFor();
            // Reset focus to <body> so Tab walks the document from the very top.
            await page.evaluate(() => {
                const body = document.body;
                body.setAttribute('tabindex', '-1');
                body.focus();
                body.removeAttribute('tabindex');
            });
            const trail = [];
            for (let i = 0; i < 10; i++) {
                await page.keyboard.press('Tab');
                trail.push(
                    await page.evaluate(() => {
                        const node = document.activeElement;
                        return {
                            tag: node ? node.tagName.toLowerCase() : 'none',
                            nav: node?.getAttribute('data-nav') || '',
                            id: node?.id || '',
                            cls: node ? String(node.className || '').split(' ')[0] : '',
                        };
                    }),
                );
            }
            assert.deepEqual(
                trail.map((f) => f.cls || f.nav || f.id),
                ['cn-skip', 'cn-brand', 'practice', 'contests', 'leaderboard', 'history', 'author', 'cn-locale', 'cn-theme', 'cn-account'],
            );
            assert.deepEqual(
                trail.map((f) => f.tag),
                ['a', 'a', 'a', 'a', 'a', 'a', 'a', 'select', 'button', 'a'],
            );
            await page.close();
        } finally {
            await page.close().catch(() => {});
        }
    });

    await check('768x1024 context sweeps all 8 routes with no horizontal overflow', async () => {
        const tablet = await browser.newContext({ viewport: { width: 768, height: 1024 }, locale: 'vi-VN' });
        tablet.setDefaultTimeout(10000);
        await attachInterceptor(tablet);
        const routes = [
            ['', '.cn-catalog'],
            ['/problems/8', '.cn-workspace'],
            ['/history', '.cn-history-section'],
            ['/leaderboard', '.cn-leaderboard-section'],
            ['/contests', '.cn-contest-section'],
            ['/author', 'form.cn-form'],
            ['/problems/41', '.cn-sd-workbench'],
            ['/problems/62', '.cn-workspace'],
        ];
        try {
            for (const [route, selector] of routes) {
                const page = await openPage(tablet, route);
                await page.locator(selector).first().waitFor();
                await settleFrontend(page);
                await noOverflow(page);
                await page.close();
            }
        } finally {
            await tablet.close();
        }
    });

    await check('catalog pagination ?page=2 round-trip keeps URL, rows and KPI consistent', async () => {
        const page = await openPage(desktop, '?page=2');
        try {
            await page.locator('.cn-kpi-card strong').filter({ hasText: /^67$/ }).waitFor();
            await page.locator('.cn-pagination').getByText(/Trang 2\/4/).waitFor();
            assert.match(await page.evaluate(() => location.search), /[?&]page=2\b/);
            assert.equal(await page.locator('.cn-table tbody tr').count(), 20);
            const pageTwoFirst = await page.locator('.cn-table tbody tr').first().getAttribute('data-problem-id');
            const controls = page.locator('.cn-pagination-controls button');
            assert.equal(await controls.count(), 2);
            await controls.first().click();
            await page.locator('.cn-pagination').getByText(/Trang 1\/4/).waitFor();
            assert.match(await page.evaluate(() => location.search), /[?&]page=1\b/);
            assert.equal(await page.locator('.cn-table tbody tr').count(), 20);
            const pageOneFirst = await page.locator('.cn-table tbody tr').first().getAttribute('data-problem-id');
            assert.notEqual(pageOneFirst, pageTwoFirst);
            await controls.last().click();
            await page.locator('.cn-pagination').getByText(/Trang 2\/4/).waitFor();
            assert.match(await page.evaluate(() => location.search), /[?&]page=2\b/);
            assert.equal(await page.locator('.cn-table tbody tr').first().getAttribute('data-problem-id'), pageTwoFirst);
            await noOverflow(page);
            await page.close();
        } finally {
            await page.close().catch(() => {});
        }
    });

    await check('boot failure with mocked /session 503 renders the generic error UI with zero pageerror', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        state.sessionFailure = true;
        try {
            const page = await context.newPage();
            observePage(page);
            const errorsBefore = errors.length;
            const session503 = page.waitForResponse((response) => response.url().endsWith('/api/v1/session') && response.status() === 503);
            await page.goto(`${origin}${base}`);
            await (await session503).finished();
            await page.getByRole('heading', { name: 'Không mở được không gian học tập', exact: true }).waitFor();
            await page.getByRole('button', { name: 'Thử lại', exact: true }).waitFor();
            assert.equal(await page.locator('#cn-main .cn-empty').count(), 1);
            assert.match(await page.locator('#cn-main .cn-empty p').textContent(), /FIXTURE_SESSION_UNAVAILABLE/);
            assert.equal(errors.length, errorsBefore, 'Boot failure must not produce uncaught page errors');
            await page.close();
        } finally {
            state.sessionFailure = false;
            await context.close();
        }
    });

    let workspace;
    await check('desktop editor preserves runtime drafts and runs real JS solution against backend', async () => {
        workspace = await openPage(desktop, '/problems/8');
        const editor = workspace.getByRole('textbox', { name: 'Mã nguồn lời giải' });
        assert.match(await editor.evaluate((node) => getComputedStyle(node).fontFamily), /monospace/i);
        workspace.on('dialog', (dialog) => dialog.accept());
        await workspace.getByRole('combobox', { name: 'Ngôn ngữ hoặc hệ SQL' }).selectOption('python');
        await editor.fill('# independent Python draft\n');
        await workspace.getByRole('combobox', { name: 'Ngôn ngữ hoặc hệ SQL' }).selectOption('javascript');
        await editor.fill(algoManifest.referenceSolutions.javascript);
        await workspace.getByRole('combobox', { name: 'Ngôn ngữ hoặc hệ SQL' }).selectOption('python');
        assert.equal(await editor.inputValue(), '# independent Python draft\n');
        await workspace.getByRole('combobox', { name: 'Ngôn ngữ hoặc hệ SQL' }).selectOption('javascript');

        const before = state.posts.length;
        await workspace.getByRole('button', { name: '▷ Chạy mẫu', exact: true }).click();
        await workspace.locator('.cn-verdict').filter({ hasText: /^AC$/ }).waitFor();
        assert.equal(state.posts.length, before + 1);
        assert.equal(state.posts.at(-1).body.source, algoManifest.referenceSolutions.javascript);
        assert.match(state.posts.at(-1).body.idempotencyKey, /^[a-f0-9-]{36}$/);
        await noOverflow(workspace);
        await snapshot(workspace, '1440-workspace-vi');
    });

    await check('SQL Run preview renders integer, null, empty string and HTML as text', async () => {
        state.sqlCapabilityOverride = true;
        state.sqlFixtureMode = true;
        try {
            const page = await openPage(desktop, '/problems/21');
            assert.equal(await page.getByRole('combobox', { name: 'Dữ liệu để chạy', exact: true }).count(), 0);
            assert.equal(await page.getByRole('textbox', { name: 'Dữ liệu tùy chọn', exact: true }).count(), 0);
            await page.getByRole('button', { name: '▷ Chạy mẫu', exact: true }).click();
            const table = page.locator('.cn-results table');
            await table.waitFor();
            const cells = await table.locator('tbody td').allTextContents();
            assert.deepEqual(cells, ['9007199254740993', ' <script>window.__injected=true</script> ', 'NULL', '']);
            assert.equal(await page.evaluate(() => window.__injected), undefined);
            await noOverflow(page);
            await snapshot(page, '1440-sql-run-vi');
            await page.close();
        } finally {
            state.sqlCapabilityOverride = false;
            state.sqlFixtureMode = false;
        }
    });

    await check('statement Markdown renders semantic text without executable HTML or links', async () => {
        state.markdownXssInjection =
            '## An toàn\n\n**Quan trọng** và `SELECT`.\n\n<script>window.__statementInjected=true</script>\n\n- Một\n- Hai\n\n```sql\nSELECT \'<img src=x onerror=alert(1)>\';\n```\n\n[liên kết](javascript:alert(1))';
        try {
            const page = await openPage(desktop, '/problems/21');
            await page.getByRole('heading', { name: 'An toàn', exact: true }).waitFor();
            assert.equal(await page.locator('.cn-markdown strong').textContent(), 'Quan trọng');
            assert.equal(await page.locator('.cn-markdown li').count(), 2);
            assert((await page.locator('.cn-markdown').textContent()).includes('<script>window.__statementInjected=true</script>'));
            assert.equal(await page.locator('.cn-markdown script,.cn-markdown img,.cn-markdown svg,.cn-markdown a').count(), 0);
            assert.equal(await page.evaluate(() => window.__statementInjected), undefined);
            await page.close();
        } finally {
            state.markdownXssInjection = null;
        }
    });

    await check('history source details and author permission empty state (real learner role)', async () => {
        state.historyMockMode = true;
        try {
            const page = await openPage(desktop, '/history');
            await page.getByRole('button', { name: 'Chi tiết', exact: true }).first().click();
            await page.getByRole('heading', { name: 'Mã nguồn đã nộp' }).waitFor();
            assert.equal(await page.locator('.cn-history-section pre').textContent(), '# Fixture submission\n');
            await noOverflow(page);
            await snapshot(page, '1440-history-vi');

            // Switch role to learner via real /dev/role API, then verify /author denies author form
            await page.evaluate(async () => {
                const s = await fetch('/codenavi/api/v1/session').then((r) => r.json());
                await fetch('/codenavi/api/v1/dev/role', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'X-CodeNavi-CSRF': s.csrfToken },
                    body: JSON.stringify({ role: 'learner' }),
                });
            });
            await page.goto(`${origin}${base}/author`);
            await page.getByRole('heading', { name: 'Cần quyền biên soạn đề' }).waitFor();
            await page.evaluate(async () => {
                const s = await fetch('/codenavi/api/v1/session').then((r) => r.json());
                await fetch('/codenavi/api/v1/dev/role', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'X-CodeNavi-CSRF': s.csrfToken },
                    body: JSON.stringify({ role: 'admin' }),
                });
            });
            await page.close();
        } finally {
            state.historyMockMode = false;
        }
    });

    await check('account switch clears visible source without overwriting either account draft', async () => {
        const s1 = { domainId: 'default', user: { id: 1, name: 'Dev Engineer' } };
        const s2 = { domainId: 'default', user: { id: 29, name: 'Học viên Bình' }, csrfToken: 'switch-csrf', permissions: { author: false, publish: false } };
        const p8 = { problemId: 8, revisionId: '00000000-0000-4000-8000-000000000008', mode: algoManifest.mode };
        const oldKey = draftKey(s1, p8, 'python');
        const newKey = draftKey(s2, p8, 'python');
        await workspace.getByRole('combobox', { name: 'Ngôn ngữ hoặc hệ SQL' }).selectOption('python');
        await workspace.evaluate(({ key, value }) => localStorage.setItem(key, value), { key: newKey, value: '# prior Bình draft\n' });
        state.sessionOverride = s2;
        const before = state.posts.length;
        try {
            await workspace.getByRole('button', { name: '▷ Chạy mẫu', exact: true }).click();
            await workspace.getByRole('heading', { name: 'Tài khoản đã thay đổi' }).waitFor();
            assert.equal(state.posts.length, before, 'Must never POST as new account');
            assert.equal(await workspace.locator('.cn-editor').count(), 0);
            const drafts = await workspace.evaluate((keys) => keys.map((k) => localStorage.getItem(k)), [oldKey, newKey]);
            assert.deepEqual(drafts, ['# independent Python draft\n', '# prior Bình draft\n']);
            await snapshot(workspace, '1440-account-switch');
            await workspace.reload();
            await workspace.locator('#cn-account').filter({ hasText: 'Học viên Bình' }).waitFor();
            await workspace.getByRole('combobox', { name: 'Ngôn ngữ hoặc hệ SQL' }).selectOption('python');
            assert.equal(await workspace.getByRole('textbox', { name: 'Mã nguồn lời giải' }).inputValue(), '# prior Bình draft\n');
        } finally {
            state.sessionOverride = null;
            await workspace.close();
        }
    });

    await check('polling account switch stops stale records and preserves the draft', async () => {
        state.pendingMode = true;
        const page = await openPage(desktop, '/problems/8');
        try {
            await page.getByRole('textbox', { name: 'Mã nguồn lời giải' }).fill('# polling draft\n');
            await page.getByRole('button', { name: '▷ Chạy mẫu', exact: true }).click();
            await page.locator('.cn-verdict').filter({ hasText: /^running$/ }).waitFor();
            state.sessionOverride = { domainId: 'default', user: { id: 29, name: 'Bình' }, csrfToken: 'c2', permissions: { author: false } };
            await page.getByRole('heading', { name: 'Tài khoản đã thay đổi' }).waitFor();
            const afterSwitch = state.polls;
            await page.waitForTimeout(1000);
            assert.equal(state.polls, afterSwitch);
            assert.equal(await page.locator('.cn-verdict').count(), 0);
        } finally {
            state.pendingMode = false;
            state.sessionOverride = null;
            await page.close();
        }
    });

    await check('390px catalog and tabbed dark editor have no horizontal page overflow', async () => {
        const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, deviceScaleFactor: 1, locale: 'vi-VN' });
        await attachInterceptor(mobile);
        const page = await openPage(mobile, '');
        await page.locator('.cn-table').waitFor();
        assert.equal(await page.locator('.cn-table th').nth(3).isVisible(), false);
        await noOverflow(page);
        await snapshot(page, '390-catalog-vi');
        await page.goto(`${origin}${base}/problems/8`);
        await page.getByRole('button', { name: 'Soạn lời giải', exact: true }).click();
        assert.equal(await page.locator('.cn-statement').isVisible(), false);
        assert.equal(await page.locator('.cn-editor-column').isVisible(), true);
        await page.locator('#cn-theme').click();
        assert.equal(await page.locator('#codenavi').getAttribute('data-theme'), 'dark');
        await noOverflow(page);
        await snapshot(page, '390-editor-dark-vi');
        await page.getByRole('combobox', { name: 'Ngôn ngữ', exact: true }).selectOption('en');
        await page.getByRole('button', { name: 'Code', exact: true }).waitFor();
        assert.equal(await page.locator('#codenavi').getAttribute('data-theme'), 'dark');
        await mobile.close();
    });

    await check('unavailable capabilities disable execution and API errors render safely', async () => {
        state.capabilityAvailable = false;
        const page = await openPage(desktop, '/problems/8');
        try {
            assert.equal(await page.getByRole('button', { name: '▷ Chạy mẫu', exact: true }).isDisabled(), true);
            assert.equal(await page.getByRole('button', { name: 'Nộp bài →', exact: true }).isDisabled(), true);
            state.capabilityAvailable = true;
            state.catalogFailure = true;
            await page.goto(`${origin}${base}`);
            await page.getByRole('heading', { name: 'Không tải được danh sách' }).waitFor();
        } finally {
            state.capabilityAvailable = true;
            state.catalogFailure = false;
            await page.close();
        }
    });

    await check('custom function Run preserves int64, negative zero and null and renders ungraded text safely', async () => {
        state.customXssFixtureMode = true;
        const page = await openPage(desktop, '/problems/8');
        try {
            await page.getByRole('combobox', { name: 'Dữ liệu để chạy', exact: true }).selectOption('custom');
            const input = '[{"$int64":"9007199254740993"},-0.0,null]';
            await page.getByRole('textbox', { name: 'Dữ liệu tùy chọn', exact: true }).fill(input);
            const before = state.posts.length;
            await page.getByRole('button', { name: '▷ Chạy tùy chọn', exact: true }).click();
            await page.locator('.cn-verdict').filter({ hasText: /^Đã chạy — chưa kiểm tra đúng\/sai$/ }).waitFor();
            assert.equal(state.posts.length, before + 1);
            const request = state.posts.at(-1);
            assert.equal(request.path, '/runs');
            assert.deepEqual(request.body.input[0], { $int64: '9007199254740993' });
            assert.equal(Object.is(request.body.input[1], -0), true);
            assert(request.raw.includes(`"input":${input}`), 'Wire JSON must preserve exact negative zero');
            assert.deepEqual(await page.locator('.cn-results pre').allTextContents(), [customStdout, customResult]);
            assert.equal(await page.locator('.cn-results .AC').count(), 0);
            assert.equal(await page.locator('.cn-results script,.cn-results img,.cn-results svg').count(), 0);
            assert.equal(await page.evaluate(() => window.__customInjected), undefined);
            await noOverflow(page);
            await snapshot(page, '1440-custom-run-ungraded');
        } finally {
            state.customXssFixtureMode = false;
            await page.close();
        }
    });

    await check('invalid custom JSON blocks Run POST and Submit omits input even with custom selected', async () => {
        state.algoSuccessMockMode = true;
        const page = await openPage(desktop, '/problems/8');
        try {
            await page.getByRole('combobox', { name: 'Dữ liệu để chạy', exact: true }).selectOption('custom');
            await page.getByRole('textbox', { name: 'Dữ liệu tùy chọn', exact: true }).fill('[{"$int64":"1"},]');
            const before = state.posts.length;
            await page.getByRole('button', { name: '▷ Chạy tùy chọn', exact: true }).click();
            await page.locator('#cn-notice').filter({ hasText: 'Dữ liệu tùy chọn chưa đúng cú pháp JSON.' }).waitFor();
            assert.equal(state.posts.length, before);
            await page.getByRole('button', { name: 'Nộp bài →', exact: true }).click();
            await page.locator('.cn-verdict').filter({ hasText: /^AC$/ }).waitFor();
            assert.equal(state.posts.length, before + 1);
            assert.equal(state.posts.at(-1).path, '/submissions');
            assert.equal(Object.hasOwn(state.posts.at(-1).body, 'input'), false);
        } finally {
            state.algoSuccessMockMode = false;
            await page.close();
        }
    });

    await check('uncertified custom Run stays disabled while sample Run and Submit remain usable', async () => {
        state.customRunAvailable = false;
        state.algoSuccessMockMode = true;
        try {
            const page = await openPage(desktop, '/problems/8');
            const choice = page.getByRole('combobox', { name: 'Dữ liệu để chạy', exact: true });
            await choice.selectOption('custom');
            assert.equal(await page.getByRole('button', { name: '▷ Chạy tùy chọn', exact: true }).isDisabled(), true);
            assert.equal(await page.getByRole('button', { name: 'Nộp bài →', exact: true }).isDisabled(), false);
            await page.getByText('Máy chấm chưa sẵn sàng cho dữ liệu tùy chọn. Bạn vẫn có thể lưu bản nháp.', { exact: true }).waitFor();
            await choice.selectOption('samples');
            const before = state.posts.length;
            await page.getByRole('button', { name: '▷ Chạy mẫu', exact: true }).click();
            await page.locator('.cn-verdict').filter({ hasText: /^AC$/ }).waitFor();
            assert.equal(state.posts.length, before + 1);
            await choice.selectOption('custom');
            await page.getByRole('button', { name: 'Nộp bài →', exact: true }).click();
            await page.locator('.cn-result-title .cn-result-meta').filter({ hasText: /Submit/ }).waitFor();
            assert.equal(state.posts.length, before + 2);
            await page.close();
        } finally {
            state.customRunAvailable = true;
            state.algoSuccessMockMode = false;
        }
    });

    await check('custom input drafts isolate runtime, revision and account and account changes clear visible input/output', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        state.customXssFixtureMode = true;
        const p1 = { problemId: 8, revisionId: '00000000-0000-4000-8000-000000000008', mode: algoManifest.mode };
        const p2 = { problemId: 8, revisionId: 'fixture-revision-algorithm-v2', mode: algoManifest.mode };
        const accountA = { domainId: 'default', user: { id: 1, name: 'Dev Engineer' } };
        const accountB = { domainId: 'default', user: { id: 29, name: 'Học viên Bình' }, csrfToken: 'c-b', permissions: { author: false } };
        const pythonDraft = '[{"$int64":"9007199254740993"},-0.0,null]\n';
        const cppDraft = '["C++ input draft",null]\n';
        const nextRevisionDraft = '["revision two",-0.0]\n';
        const accountBDraft = '["Bình prior input",null]\n';
        try {
            const page = await openPage(context, '/problems/8');
            const choice = page.getByRole('combobox', { name: 'Dữ liệu để chạy', exact: true });
            const input = page.getByRole('textbox', { name: 'Dữ liệu tùy chọn', exact: true });
            const runtime = page.getByRole('combobox', { name: 'Ngôn ngữ hoặc hệ SQL' });
            await runtime.selectOption('python');
            await choice.selectOption('custom');
            await input.fill(pythonDraft);
            const pythonKey = customInputDraftKey(accountA, p1, 'python');
            const cppKey = customInputDraftKey(accountA, p1, 'javascript');
            await runtime.selectOption('javascript');
            assert.notEqual(await input.inputValue(), pythonDraft);
            await input.fill(cppDraft);
            await runtime.selectOption('python');
            assert.equal(await input.inputValue(), pythonDraft);
            state.problem8RevisionOverride = p2.revisionId;
            const nextRevisionKey = customInputDraftKey(accountA, p2, 'python');
            await page.reload();
            await runtime.selectOption('python');
            await choice.selectOption('custom');
            assert.notEqual(await input.inputValue(), pythonDraft);
            await input.fill(nextRevisionDraft);
            state.problem8RevisionOverride = null;
            await page.reload();
            await runtime.selectOption('python');
            await choice.selectOption('custom');
            assert.equal(await input.inputValue(), pythonDraft);
            const accountBKey = customInputDraftKey(accountB, p1, 'python');
            await page.evaluate(({ key, value }) => localStorage.setItem(key, value), { key: accountBKey, value: accountBDraft });
            await page.getByRole('button', { name: '▷ Chạy tùy chọn', exact: true }).click();
            await page.locator('.cn-verdict').filter({ hasText: /^Đã chạy — chưa kiểm tra đúng\/sai$/ }).waitFor();
            const before = state.posts.length;
            state.sessionOverride = accountB;
            await page.getByRole('button', { name: '▷ Chạy tùy chọn', exact: true }).click();
            await page.getByRole('heading', { name: 'Tài khoản đã thay đổi' }).waitFor();
            assert.equal(state.posts.length, before);
            assert.equal(await page.locator('.cn-custom-input,.cn-results,.cn-editor').count(), 0);
            assert.deepEqual(
                await page.evaluate((keys) => keys.map((k) => localStorage.getItem(k)), [pythonKey, cppKey, nextRevisionKey, accountBKey]),
                [pythonDraft, cppDraft, nextRevisionDraft, accountBDraft],
            );
            await snapshot(page, '1440-custom-account-switch');
            await page.reload();
            await page.locator('#cn-account').filter({ hasText: 'Học viên Bình' }).waitFor();
            await runtime.selectOption('python');
            await choice.selectOption('custom');
            assert.equal(await input.inputValue(), accountBDraft);
        } finally {
            state.customXssFixtureMode = false;
            state.problem8RevisionOverride = null;
            state.sessionOverride = null;
            await context.close();
        }
    });

    await check('delayed cancel captures record A and cannot replace the newer record B result', async () => {
        state.pendingMode = true;
        const page = await openPage(desktop, '/problems/8');
        page.on('dialog', (dialog) => dialog.accept());
        let sessionHold, cancelHold;
        try {
            await page.getByRole('textbox', { name: 'Mã nguồn lời giải' }).fill('# first pending record A\n');
            await page.getByRole('button', { name: '▷ Chạy mẫu', exact: true }).click();
            await page.locator('.cn-verdict').filter({ hasText: /^running$/ }).waitFor();
            const recordA = [...state.storedMockRecords.keys()].at(-1);
            sessionHold = state.sessionDelay = responseDelay();
            cancelHold = state.cancelDelay = responseDelay();
            await page.getByRole('button', { name: 'Hủy chấm', exact: true }).click();
            await waitForFixture(sessionHold.entered, 'cancel preflight session');
            await page.getByRole('combobox', { name: 'Ngôn ngữ hoặc hệ SQL' }).selectOption('javascript');
            await page.getByRole('textbox', { name: 'Mã nguồn lời giải' }).fill('// newer record B\n');
            await page.getByRole('button', { name: '▷ Chạy mẫu', exact: true }).click();
            await page.locator('.cn-result-title .cn-result-meta').filter({ hasText: /^JavaScript · Run$/ }).waitFor();
            const recordB = [...state.storedMockRecords.keys()].at(-1);
            assert.notEqual(recordA, recordB);
            sessionHold.release();
            const canceledRequest = await waitForFixture(cancelHold.entered, 'cancel record A');
            assert.equal(canceledRequest.recordId, recordA);
            state.pendingMode = false;
            await page.locator('.cn-verdict').filter({ hasText: /^AC$/ }).waitFor();
            const delayedResponse = page.waitForResponse((response) => response.url().endsWith(`/submissions/${recordA}/cancel`));
            cancelHold.release();
            await (await delayedResponse).finished();
            await settleFrontend(page);
            assert.equal(await page.locator('.cn-verdict').textContent(), 'AC');
            assert.equal(await page.locator('.cn-result-title .cn-result-meta').textContent(), 'JavaScript · Run');
            await snapshot(page, '1440-cancel-response-fence');
        } finally {
            sessionHold?.release();
            cancelHold?.release();
            state.pendingMode = false;
            state.sessionDelay = state.cancelDelay = null;
            await page.close();
        }
    });

    await check('author revision history traverses all 21 metadata rows with 20+1 cursor pages', async () => {
        state.revisionPaginationMock = true;
        const page = await openPage(desktop, '/author?problemId=8');
        try {
            const section = page.getByRole('region', { name: 'Lịch sử phiên bản đề', exact: true });
            await section.getByText('Trang 1 · 20 phiên bản', { exact: true }).waitFor();
            const previous = section.getByRole('button', { name: '← Trang trước', exact: true });
            const next = section.getByRole('button', { name: 'Trang sau →', exact: true });
            const first = await section.locator('tbody .cn-revision-id').allTextContents();
            assert.deepEqual(first, mockRevisions.slice(0, 20).map((item) => item.revisionId));
            assert.equal(await previous.isDisabled(), true);
            assert.equal(await next.isDisabled(), false);
            await next.click();
            await section.getByText('Trang 2 · 1 phiên bản', { exact: true }).waitFor();
            const last = await section.locator('tbody .cn-revision-id').allTextContents();
            assert.deepEqual([...first, ...last], mockRevisions.map((item) => item.revisionId));
            await previous.click();
            await section.getByText('Trang 1 · 20 phiên bản', { exact: true }).waitFor();
            await noOverflow(page);
            await snapshot(page, '1440-author-revision-history');

            // Test error recovery & form preservation
            const title = page.getByRole('textbox', { name: 'Tên bài', exact: true });
            const statement = page.getByRole('textbox', { name: 'Mô tả tiếng Việt', exact: true });
            await title.fill('Bản biên soạn chưa lưu');
            await statement.fill('Nội dung chưa lưu giữ nguyên.');
            state.revisionFailure = true;
            await next.click();
            await section.getByText(/FIXTURE_REVISION_UNAVAILABLE/).waitFor();
            state.revisionFailure = false;
            await next.click();
            await section.getByText('Trang 2 · 1 phiên bản', { exact: true }).waitFor();
            assert.equal(await title.inputValue(), 'Bản biên soạn chưa lưu');

            // New tab preserves edits
            const link = section.getByRole('link', { name: 'Mở trong tab mới', exact: true }).first();
            const tabPromise = desktop.waitForEvent('page');
            await link.click();
            const revisionTab = await tabPromise;
            observePage(revisionTab);
            await revisionTab.getByRole('textbox', { name: 'Tên bài', exact: true }).waitFor();
            assert.equal(await revisionTab.evaluate(() => window.opener), null);
            await revisionTab.close();
            await page.bringToFront();
            assert.equal(await title.inputValue(), 'Bản biên soạn chưa lưu');
        } finally {
            state.revisionPaginationMock = false;
            state.revisionFailure = false;
            await page.close();
        }
    });

    // === REAL FULL-STACK INTERACTIVE PILLAR TESTS ===
    await check('System Design Canvas (#41) adds nodes, wires ports, configures replicas/toggles and updates budget live', async () => {
        const page = await openPage(desktop, '/problems/41');
        await page.locator('.cn-sd-workbench').waitFor();
        const initialBudget = await page.locator('.cn-sd-budget-text').textContent();
        assert(initialBudget.includes('$70 / $350'), `Expected $70 / $350, got ${initialBudget}`);

        await page.locator('.cn-sd-comp-btn[data-component="dns_cdn"]').click();
        await page.locator('.cn-sd-node[data-node-id="dns_1"]').waitFor();
        await page.locator('.cn-sd-comp-btn[data-component="redis_cache"]').click();
        await page.locator('.cn-sd-node[data-node-id="redis_1"]').waitFor();
        const afterAddBudget = await page.locator('.cn-sd-budget-text').textContent();
        assert(afterAddBudget.includes('$115 / $350'), `Expected $115 / $350, got ${afterAddBudget}`);

        await page.locator('.cn-sd-node[data-node-id="app"] .cn-sd-port.out').click();
        await page.locator('.cn-sd-wiring-hint').waitFor();
        await page.locator('.cn-sd-node[data-node-id="redis_1"] .cn-sd-port.in').click();
        await page.locator('path[data-edge="app->redis_1"]').waitFor();

        await page.locator('.cn-sd-node[data-node-id="app"]').click();
        await page.getByRole('combobox', { name: 'Cấu hình tier' }).selectOption('t2_standard');
        await page.getByRole('button', { name: 'Tăng replica' }).click();
        assert.equal(await page.locator('[data-testid="replica-count"]').textContent(), '2');

        await page.locator('.cn-sd-node[data-node-id="redis_1"]').click();
        await page.getByRole('checkbox', { name: /singleflightLock/i }).check();

        await page.locator('button[data-action="toggle-json"]').click();
        const parsed = JSON.parse(await page.getByRole('textbox', { name: 'Topology JSON' }).inputValue());
        assert(parsed.nodes.some((n) => n.id === 'redis_1' && n.config?.singleflightLock === true));
        assert(parsed.edges.some((e) => e.from === 'app' && e.to === 'redis_1'));
        await noOverflow(page);
        await page.close();
    });

    await check('REAL System Design Run (#41) renders live timeline scrubber & SVG sparklines', async () => {
        const page = await openPage(desktop, '/problems/41');
        await page.getByRole('button', { name: '▷ Chạy mô phỏng', exact: true }).click();
        await page.locator('.cn-sd-player').waitFor();
        assert.equal(await page.locator('.cn-sd-spark').count(), 3);
        const scrubber = page.getByRole('slider', { name: /thời gian mô phỏng/i });
        await scrubber.fill('2');
        await scrubber.dispatchEvent('input');
        assert((await page.locator('.cn-sd-tick-readout').textContent()).includes('Tick 2'));
        await page.close();
    });

    await check('REAL System Design Submit (#41) shows CRASHED stamp and First-Failing Node on undersized starter', async () => {
        const page = await openPage(desktop, '/problems/41');
        page.on('dialog', (d) => d.accept());
        await page.getByRole('button', { name: 'Đặt lại', exact: true }).click();
        await page.getByRole('button', { name: 'Nộp bài →', exact: true }).click();
        await page.locator('.cn-sd-stamp.crashed').waitFor();
        await page.locator('.cn-sd-node.bottleneck[data-node-id="app"]').waitFor();
        await page.getByRole('button', { name: /Nút sập đầu tiên: app/i }).waitFor();
        await noOverflow(page);
        await page.close();
    });

    await check('REAL System Design Submit (#41) awards 3-star SURVIVED badge on reference topology (Light & Dark)', async () => {
        const page = await openPage(desktop, '/problems/41');
        await page.locator('button[data-action="toggle-json"]').click();
        await page.getByRole('textbox', { name: 'Topology JSON' }).fill(sdManifest.referenceSolutions.sysdesign_sim);
        await page.getByRole('button', { name: 'Áp dụng JSON', exact: true }).click();
        await page.getByRole('button', { name: 'Nộp bài →', exact: true }).click();
        await page.locator('.cn-sd-stamp.survived').filter({ hasText: 'SURVIVED · ★★★' }).waitFor();
        await noOverflow(page);
        await snapshot(page, '1440-sysdesign-canvas-light');
        await page.locator('#cn-theme').click();
        assert.equal(await page.locator('#codenavi').getAttribute('data-theme'), 'dark');
        await snapshot(page, '1440-sysdesign-canvas-dark');
        await page.locator('#cn-theme').click();
        await page.close();
    });

    await check('Design Pattern Studio (#62) explores UML diagram and interactive Call-Flow Sequence Stepper', async () => {
        const page = await openPage(desktop, '/problems/62');
        await page.locator('button[data-left-tab="arch"]').click();
        await page.locator('.cn-ps-uml-svg').waitFor();
        assert.equal(await page.locator('.cn-ps-uml-node').count(), 5);
        await page.locator('.cn-ps-uml-node[data-uml-node="PricingStrategy"]').click();
        assert((await page.locator('.cn-ps-uml-detail').textContent()).includes('PricingStrategy'));
        await page.getByRole('button', { name: 'Bước sau →', exact: true }).click();
        assert((await page.locator('.cn-ps-seq-readout').textContent()).includes('Bước 2/3'));
        await page.getByRole('button', { name: '← Bước trước', exact: true }).click();
        assert((await page.locator('.cn-ps-seq-readout').textContent()).includes('Bước 1/3'));
        await noOverflow(page);
        await page.close();
    });

    await check('REAL Design Pattern Studio (#62) runs JS AST check on starter and real 3-Phase AC on Submit', async () => {
        const page = await openPage(desktop, '/problems/62');
        page.on('dialog', (d) => d.accept());
        await page.getByRole('combobox', { name: 'Ngôn ngữ hoặc hệ SQL' }).selectOption('javascript');
        await page.getByRole('button', { name: '▷ Chạy kiểm tra', exact: true }).click();
        await page.locator('.cn-ps-rule.fail[data-rule-id="no-tier-switch"]').waitFor();

        await page.getByRole('textbox', { name: 'Mã nguồn lời giải' }).fill(dpManifest.referenceSolutions.javascript);
        await page.getByRole('button', { name: '▷ Chạy kiểm tra', exact: true }).click();
        await page.locator('.cn-ps-phase-card.pass[data-phase="phaseA"]').waitFor();
        await page.locator('.cn-ps-phase-card.pass[data-phase="phaseB"]').waitFor();
        assert.equal(await page.locator('.cn-ps-phase-card[data-phase="phaseC"]').count(), 0, 'Phase C must NOT appear on Run');

        await page.getByRole('button', { name: 'Nộp bài →', exact: true }).click();
        await page.locator('.cn-ps-phase-card.pass[data-phase="phaseC"]').waitFor();
        await page.locator('button[data-left-tab="arch"]').click();
        await noOverflow(page);
        await snapshot(page, '1440-pattern-studio-light');
        await page.locator('#cn-theme').click();
        await snapshot(page, '1440-pattern-studio-dark');
        await page.locator('#cn-theme').click();
        await page.close();
    });

    await check('REAL ACM contest creation, registration, algorithm scoring and scoreboard UI', async () => {
        const page = await openPage(desktop, '/contests');
        const inputValue = (offsetMs) => {
            const d = new Date(Date.now() + offsetMs);
            const pad = (n) => String(n).padStart(2, '0');
            return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
        };
        const title = `E2E ACM Cup ${Date.now()}`;
        await page.locator('.cn-contest-create summary').click();
        await page.getByLabel('Tên contest', { exact: true }).fill(title);
        await page.getByLabel('Mã bài (phân tách bằng dấu phẩy)', { exact: true }).fill('8');
        await page.getByLabel('Bắt đầu', { exact: true }).fill(inputValue(-60 * 60000));
        await page.getByLabel('Kết thúc', { exact: true }).fill(inputValue(120 * 60000));
        await page.getByLabel('Phạt mỗi lượt sai (phút)', { exact: true }).fill('20');
        await page.getByRole('button', { name: 'Tạo contest', exact: true }).click();
        await page.getByRole('heading', { name: title, exact: true }).waitFor();
        const contestUrl = page.url();

        await page.getByRole('button', { name: 'Đăng ký thi', exact: true }).click();
        await page.getByText('Đã đăng ký', { exact: true }).waitFor();

        await page.goto(`${origin}${base}/problems/8`);
        page.on('dialog', (d) => d.accept());
        await page.getByRole('combobox', { name: 'Ngôn ngữ hoặc hệ SQL' }).selectOption('javascript');
        await page.getByRole('textbox', { name: 'Mã nguồn lời giải' }).fill(algoManifest.referenceSolutions.javascript);
        await page.getByRole('button', { name: 'Nộp bài →', exact: true }).click();
        await page.locator('.cn-verdict').filter({ hasText: /^AC$/ }).waitFor();

        await page.goto(contestUrl);
        await page.locator('.cn-score-cell.solved').filter({ hasText: 'AC/1' }).waitFor();
        await page.getByText('Projection replay-safe', { exact: false }).waitFor();
        await page.locator('.cn-countdown').first().waitFor();

        await page.getByPlaceholder('Đặt câu hỏi công khai cho ban tổ chức…').fill('Test hidden có thay đổi không?');
        await page.getByRole('button', { name: 'Gửi clarification', exact: true }).click();
        await page.getByText('Test hidden có thay đổi không?', { exact: true }).waitFor();
        await page.getByPlaceholder('Trả lời công khai…').fill('Không, test giữ nguyên trong suốt contest.');
        await page.getByRole('button', { name: 'Trả lời', exact: true }).click();
        await page.getByText('Không, test giữ nguyên trong suốt contest.', { exact: true }).waitFor();

        await noOverflow(page);
        await snapshot(page, '1440-contest-scoreboard-light');

        await page.goto(`${origin}${base}/leaderboard`);
        await page.getByRole('heading', { name: 'Bảng xếp hạng luyện tập', exact: true }).waitFor();
        await page.getByText('Dev Engineer', { exact: true }).first().waitFor();
        await page.getByText('Projection replay-safe', { exact: false }).waitFor();
        await noOverflow(page);
        await snapshot(page, '1440-leaderboard-light');
        await page.close();
    });

    await check('EN locale toggle & 390px mobile responsiveness across System Design and Pattern Studio', async () => {
        const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, deviceScaleFactor: 1, locale: 'en-US' });
        await attachInterceptor(mobile);
        const page = await openPage(mobile, '/problems/41');
        await page.getByRole('combobox', { name: 'Ngôn ngữ', exact: true }).selectOption('en');
        await page.getByRole('button', { name: 'Architecture Canvas', exact: true }).waitFor();
        await page.getByRole('button', { name: 'Architecture Canvas', exact: true }).click();
        await page.locator('.cn-sd-workbench').waitFor();
        await noOverflow(page);
        await page.goto(`${origin}${base}/problems/62`);
        await page.getByRole('tab', { name: 'Architecture / UML', exact: true }).click();
        await page.locator('.cn-ps-uml-svg').waitFor();
        await noOverflow(page);
        await mobile.close();
    });

    await check('REAL Algorithm Submit (#8) records AC in /history and marks solved in catalog', async () => {
        const page = await openPage(desktop, '/problems/8');
        page.on('dialog', (d) => d.accept());
        await page.getByRole('combobox', { name: 'Ngôn ngữ hoặc hệ SQL' }).selectOption('javascript');
        await page.getByRole('textbox', { name: 'Mã nguồn lời giải' }).fill(algoManifest.referenceSolutions.javascript);
        await page.getByRole('button', { name: 'Nộp bài →', exact: true }).click();
        await page.locator('.cn-verdict').filter({ hasText: /^AC$/ }).waitFor();
        await page.getByText('Dữ liệu của bộ test ẩn được bảo vệ.', { exact: true }).waitFor();

        await page.goto(`${origin}${base}/history?problemId=8`);
        await page.locator('.cn-table tbody tr').first().waitFor();
        await page.getByRole('button', { name: 'Chi tiết', exact: true }).first().click();
        await page.getByRole('heading', { name: 'Mã nguồn đã nộp' }).waitFor();
        assert.equal(await page.locator('.cn-history-section pre').textContent(), algoManifest.referenceSolutions.javascript);

        await page.goto(`${origin}${base}?q=${encodeURIComponent(algoManifest.title)}`);
        await page.locator('.cn-table tbody tr[data-problem-id="8"]').waitFor();
        const solvedCell = await page.locator('.cn-table tbody tr[data-problem-id="8"] td').first().textContent();
        assert.equal(solvedCell, '✓');
        await page.close();
    });

    await check('REAL Bookmark persistence and /author real revision list without mocks', async () => {
        const page = await openPage(desktop, '/problems/8');
        const starBtn = page.getByRole('button', { name: 'Lưu bài tập', exact: true });
        await starBtn.click();
        await page.locator('button[aria-label="Lưu bài tập"]').filter({ hasText: '★' }).waitFor();
        await page.reload();
        await page.locator('button[aria-label="Lưu bài tập"]').filter({ hasText: '★' }).waitFor();

        await page.goto(`${origin}${base}/author?problemId=41`);
        const section = page.getByRole('region', { name: 'Lịch sử phiên bản đề', exact: true });
        await section.getByText('Trang 1 · 1 phiên bản', { exact: true }).waitFor();
        await section.locator('tbody .cn-revision-id').first().waitFor();
        await noOverflow(page);
        await page.close();
    });

    assert.deepEqual(errors, [], 'Browser application must not throw uncaught errors');
    assert(httpErrors.every((item) => item.expected), `Unexpected HTTP failures: ${JSON.stringify(httpErrors.filter((item) => !item.expected))}`);
    await desktop.close();
} catch (error) {
    failure = error;
    console.error(error);
} finally {
    for (const delayObj of activeDelays) delayObj.release();
    const failedResults = results.filter((r) => r.status === 'fail');
    const report = {
        gate: 'P05_E2E_BROWSER_QA',
        scope: 'Real standalone backend + modular frontend (67 seeded problems, real SysDesign + JS Pattern/Algo judges) in Chromium',
        status: failure || failedResults.length ? 'fail' : 'pass',
        continueOnFail,
        summary: {
            total: results.length,
            passed: results.length - failedResults.length,
            failed: failedResults.length,
            failures: failedResults.map((r) => ({ name: r.name, error: r.error })),
        },
        timestamp: new Date().toISOString(),
        browser: browser ? await browser.version() : null,
        viewports: [
            { width: 1440, height: 1000 },
            { width: 390, height: 844 },
            { width: 768, height: 1024 },
        ],
        results,
        screenshots,
        consoleErrors: errors,
        mutationCount: state.posts.length,
        httpErrors,
    };
    await writeFile(resolve(artifacts, 'browser-report.json'), `${JSON.stringify(report, null, 2)}\n`);
    if (browser) await browser.close();
    await app.close();
}
if (failure || results.some((r) => r.status === 'fail')) process.exitCode = 1;
