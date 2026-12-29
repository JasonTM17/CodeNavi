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
import { createApp } from '../../apps/api/src/app.ts';
import { customInputDraftKey, draftKey, stringifyJson } from '../../apps/web/src/core/state/state.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const artifacts = resolve(process.env.CODENAVI_UI_ARTIFACTS || resolve(root, 'artifacts/ui'));
const require = createRequire(import.meta.url);

// One failing scenario must not hide the rest: --continue-on-fail (or CODENAVI_E2E_CONTINUE_ON_FAIL=1)
// keeps running and the JSON report lists per-scenario pass/fail.
const continueOnFail =
    process.argv.includes('--continue-on-fail') ||
    ['1', 'true', 'yes'].includes(String(process.env.CODENAVI_E2E_CONTINUE_ON_FAIL || '').toLowerCase());

// Debug-only selector: CODENAVI_E2E_ONLY=<substring> runs just the matching scenarios and
// reports the run as BLOCKED (exit 2) when it filtered, so a filtered pass can never be
// mistaken for the full-suite gate.
const onlyFilter = (process.env.CODENAVI_E2E_ONLY || '').trim();
let filteredChecks = 0;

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
const resetTokens = [];
const emailTokens = [];
const authApp = createApp({
    devLocal: false, port: 0, worker: false, seedProblems: false,
    passwordResetDelivery: async (_domain, username, _email, token) => { resetTokens.push({ username, token }); },
    emailVerificationDelivery: async (_domain, username, email, token) => { emailTokens.push({ username, email, token }); },
});
const authInfo = await authApp.start();
const origin = info.origin;
const base = '/codenavi';
assert.equal(info.seeded?.total, 99, 'Standalone server must seed all 99 problems');

const algoManifest = JSON.parse(await readFile(resolve(root, 'content/problems/algorithms/08-first-threshold/problem.json'), 'utf8'));

// Wave-4 (phase 09-B): custom-run fixture whose result matches public sample #1 of
// problem 8 (function mode compares the {"value":…} envelope), so the diff viewer
// renders a passing chip + two-pane diff. Computed with the same codec the view uses.
const sampleDiffResult = stringifyJson({ value: algoManifest.samples[0].expected });
const sdManifest = JSON.parse(await readFile(resolve(root, 'content/problems/system-design/01-viral-blog-launch/problem.json'), 'utf8'));
const dpManifest = JSON.parse(await readFile(resolve(root, 'content/problems/design-patterns/10-strategy-dynamic-pricing/problem.json'), 'utf8'));
const dpFactoryManifest = JSON.parse(await readFile(resolve(root, 'content/problems/design-patterns/01-factory-method-logistics/problem.json'), 'utf8'));
const ragManifest = JSON.parse(await readFile(resolve(root, 'content/problems/system-design/10-rag-support-copilot/problem.json'), 'utf8'));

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
    failedLoginExpected: false,
    capabilityAvailable: true,
    customRunAvailable: true,
    sqlCapabilityOverride: false,
    catalogFailure: false,
    revisionFailure: false,
    resetReplayExpected: false,
    verifyReplayExpected: false,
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
    resumeMockMode: false,
    customDiffFixtureMode: false,
    stepperHold: null,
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

        // Wave-4: resume-after-reload fixture — the workspace's resume lookup
        // (GET /submissions?problemId=…) lists the in-flight mock records.
        if (path === '/submissions' && method === 'GET' && state.resumeMockMode) {
            const items = [...state.storedMockRecords.values()].map((rec) => ({
                ...rec,
                lifecycle: state.pendingMode ? 'running' : 'finished',
                verdict: state.pendingMode ? null : 'AC',
            }));
            return route.fulfill({
                status: 200,
                contentType: 'application/json; charset=utf-8',
                body: JSON.stringify({ items, total: items.length, page: 1, pageSize: 20 }),
            });
        }

        if ((path === '/runs' || (path === '/submissions' && method === 'POST')) && (state.pendingMode || state.sqlFixtureMode || state.customXssFixtureMode || state.algoSuccessMockMode || state.customDiffFixtureMode)) {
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
            // Wave-4: hold the FIRST poll of a fixture record so the queued step of
            // the judging stepper is observable deterministically (no fixed sleeps).
            if (state.stepperHold) {
                const d = state.stepperHold;
                state.stepperHold = null;
                d.arrive({ path });
                await d.released;
            }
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
                              result: {
                                  text: state.customDiffFixtureMode ? sampleDiffResult : customResult,
                                  bytes: Buffer.byteLength(state.customDiffFixtureMode ? sampleDiffResult : customResult),
                                  truncated: false,
                              },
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
    await authApp.close();
    console.error('BLOCKED: Chromium could not launch.');
    process.exit(2);
}

const results = [];
const errors = [];
const httpErrors = [];
const screenshots = [];

async function check(name, action) {
    if (onlyFilter && !name.includes(onlyFilter)) {
        filteredChecks++;
        console.log(`SKIP ${name}`);
        return;
    }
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
                    (response.status() === 401 && state.failedLoginExpected && path === `${base}/api/v1/auth/login`) ||
                    (response.status() === 503 &&
                    ((state.catalogFailure && path === `${base}/api/v1/problems`) ||
                        (state.revisionFailure && path === `${base}/api/v1/authoring/problems/8/revisions`) ||
                        (state.sessionFailure && path === `${base}/api/v1/session`))) ||
                    (response.status() === 400 && state.resetReplayExpected && path === `${base}/api/v1/auth/password/reset`) ||
                    (response.status() === 400 && state.verifyReplayExpected && path === `${base}/api/v1/auth/email/verify`),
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
    await check('1440px real 99-problem catalog, filters, empty state and track tabs', async () => {
        catalog = await openPage(desktop, '');
        await catalog.locator('.cn-kpi-card strong').filter({ hasText: /^99$/ }).waitFor();
        assert.equal(await catalog.locator('.cn-table tbody tr').count(), 20);
        assert.equal(await catalog.locator('[data-nav=practice]').getAttribute('href'), base);
        await noOverflow(catalog);
        await snapshot(catalog, '1440-catalog-light');

        await catalog.getByRole('combobox', { name: 'Dạng bài', exact: true }).selectOption('sql_query');
        await catalog.getByRole('button', { name: 'Áp dụng', exact: true }).click();
        await catalog.waitForFunction(() => document.querySelectorAll('.cn-table tbody tr').length === 20);
        await catalog.locator('.cn-table tbody tr[data-mode="sql_query"]').first().waitFor();

        await catalog.getByRole('textbox', { name: 'Tìm bài', exact: true }).fill('missing-e2e-title');
        await catalog.getByRole('button', { name: 'Áp dụng', exact: true }).click();
        await catalog.getByRole('heading', { name: 'Chưa có bài phù hợp' }).waitFor();
        await catalog.close();
    });

    await check('catalog "Recommended for you" shows explainable distinct cards and navigates to the chosen problem', async () => {
        const page = await openPage(desktop, '');
        try {
            await page.locator('.cn-table tbody tr').first().waitFor();
            const section = page.locator('.cn-rec-section:not([hidden])');
            await section.waitFor();
            assert.equal(await section.getAttribute('aria-labelledby'), 'cn-rec-title');
            assert.equal(await page.locator('#cn-rec-title').textContent(), 'Đề xuất cho bạn');
            assert.ok(((await page.locator('.cn-rec-sub').textContent()) || '').length > 10);
            const cards = section.locator('.cn-rec-card');
            const count = await cards.count();
            assert.ok(count >= 1 && count <= 3, `expected 1..3 recommendation cards, got ${count}`);
            const ids = await cards.evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-rec-problem')));
            assert.equal(new Set(ids).size, ids.length, 'recommendation cards must be distinct problems');
            for (let i = 0; i < count; i += 1) {
                const card = cards.nth(i);
                const id = await card.getAttribute('data-rec-problem');
                assert.equal(await card.getAttribute('href'), `${base}/problems/${id}`);
                assert.equal(await card.locator('.cn-rec-arrow').getAttribute('aria-hidden'), 'true');
                assert.match(await card.locator('.cn-rec-title').textContent(), new RegExp(`^${id}\\. `));
                assert.ok(((await card.locator('.cn-rec-reason').textContent()) || '').trim().length > 5);
            }
            await noOverflow(page);
            await cards.first().click();
            await page.waitForURL(new RegExp(`/codenavi/problems/${ids[0]}$`));
            await page.locator('.cn-workspace').waitFor();
        } finally {
            await page.close().catch(() => {});
        }
    });

    await check('catalog uses one shared bounded snapshot; filter/sort/pagination/track tabs issue no extra /problems requests', async () => {
        const page = await desktop.newPage();
        observePage(page);
        const problemRequests = [];
        page.on('request', (request) => {
            const url = new URL(request.url());
            if (url.pathname === `${base}/api/v1/problems`) problemRequests.push(url.search);
        });
        await page.goto(`${origin}${base}`);
        await page.locator('#cn-account').filter({ hasText: 'Dev Engineer' }).waitFor();
        await page.locator('.cn-table tbody tr').first().waitFor();
        await page.locator('.cn-kpi-card strong').filter({ hasText: /^99$/ }).waitFor();
        const initialRequests = problemRequests.length;
        assert.ok(initialRequests >= 1 && initialRequests <= 10, `snapshot fetch must stay bounded (10 pages max), got ${initialRequests}`);
        const initialRow = await page.locator('.cn-table tbody tr').first().getAttribute('data-problem-id');

        // Search is computed from the shared snapshot (multi-field, no refetch).
        await page.getByRole('textbox', { name: 'Tìm bài', exact: true }).fill('Tìm ngưỡng đầu tiên');
        await page.getByRole('button', { name: 'Áp dụng', exact: true }).click();
        await page.waitForFunction(() => {
            const rows = [...document.querySelectorAll('.cn-table tbody tr')];
            return rows.length === 1 && rows[0].getAttribute('data-problem-id') === '8';
        });
        await page.getByRole('textbox', { name: 'Tìm bài', exact: true }).fill('');
        await page.getByRole('button', { name: 'Áp dụng', exact: true }).click();
        await page.waitForFunction(() => document.querySelectorAll('.cn-table tbody tr').length === 20);

        // Sort toggles aria-sort and row order without a network round-trip.
        const sortBtn = page.locator('.cn-sort-btn').first();
        await sortBtn.click();
        assert.equal(await page.locator('.cn-table thead th').nth(1).getAttribute('aria-sort'), 'ascending');
        await sortBtn.click();
        assert.equal(await page.locator('.cn-table thead th').nth(1).getAttribute('aria-sort'), 'descending');
        const sortedFirst = await page.locator('.cn-table tbody tr').first().getAttribute('data-problem-id');
        assert.notEqual(sortedFirst, initialRow, 'sorting changes the first row');

        // Pagination + track tabs reuse the same snapshot.
        await page.locator('.cn-page-btn', { hasText: /^2$/ }).click();
        await page.waitForFunction((prev) => document.querySelector('.cn-table tbody tr')?.getAttribute('data-problem-id') !== prev, sortedFirst);
        assert.equal(new URL(page.url()).searchParams.get('page'), '2');
        await page.locator('.cn-track-tab[data-track="system_design"]').click();
        await page.locator('.cn-kpi-card strong').filter({ hasText: /^20$/ }).waitFor();
        const activeTab = page.locator('.cn-track-tab[aria-selected="true"]');
        assert.equal(await activeTab.getAttribute('tabindex'), '0', 'active track is the roving tab stop');
        await activeTab.focus();
        await page.keyboard.press('ArrowRight');
        assert.equal(await page.locator('.cn-track-tab[aria-selected="true"]').getAttribute('data-track'), 'design_pattern');
        assert.equal(
            await page.locator('#cn-catalog-results').getAttribute('aria-labelledby'),
            'cn-catalog-tab-design_pattern',
            'results tabpanel follows the selected track tab',
        );
        assert.equal(
            problemRequests.length,
            initialRequests,
            `filters/sort/pagination/tabs must not refetch /problems, saw ${problemRequests.slice(initialRequests).join(', ')}`,
        );
        await page.close();
    });

    await check('4-pillar track tabs (32 Algo, 32 SQL, 20 SysDesign, 15 Patterns), KPI cards & dark theme', async () => {
        const page = await openPage(desktop, '');
        await page.locator('.cn-track-tab[data-track="algorithm"]').click();
        await page.locator('.cn-kpi-card strong').filter({ hasText: /^32$/ }).waitFor();
        await page.locator('.cn-track-tab[data-track="sql"]').click();
        await page.locator('.cn-kpi-card strong').filter({ hasText: /^32$/ }).waitFor();
        await page.locator('.cn-track-tab[data-track="system_design"]').click();
        await page.locator('.cn-kpi-card strong').filter({ hasText: /^20$/ }).waitFor();
        await page.locator('.cn-track-tab[data-track="design_pattern"]').click();
        await page.locator('.cn-kpi-card strong').filter({ hasText: /^15$/ }).waitFor();
        await page.locator('.cn-track-tab[data-track="all"]').click();
        await page.locator('.cn-kpi-card strong').filter({ hasText: /^99$/ }).waitFor();
        assert.equal(await page.locator('.cn-kpi-card').count(), 4);

        assert.equal(await page.locator('#codenavi').getAttribute('data-theme'), 'dark');
        await noOverflow(page);
        await snapshot(page, '1440-catalog-dark');
        await page.locator('#cn-theme').click();
        assert.equal(await page.locator('#codenavi').getAttribute('data-theme'), 'light');
        await noOverflow(page);
        await page.locator('#cn-theme').click();
        assert.equal(await page.locator('#codenavi').getAttribute('data-theme'), 'dark');
        await page.close();
    });

    // === PHASE 09-A: persistence / empty-state / keyboard / tablet / pagination / boot-failure scenarios ===
    await check('theme choice persists across reload (#codenavi[data-theme=dark])', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        try {
            const page = await openPage(context, '');
            // Default is dark-first; verify explicit light persists across reload, then flip back to dark.
            await page.evaluate(() => localStorage.setItem('codenavi.theme', 'light'));
            await page.reload();
            await page.locator('#cn-account').filter({ hasText: 'Dev Engineer' }).waitFor();
            assert.equal(await page.locator('#codenavi[data-theme="light"]').count(), 1);
            assert.equal(await page.locator('#codenavi').getAttribute('data-theme'), 'light');
            assert.equal(await page.evaluate(() => localStorage.getItem('codenavi.theme')), 'light');
            await noOverflow(page);
            // The topbar toggle flips the theme and that flip survives a reload too.
            await page.locator('#cn-theme').click();
            assert.equal(await page.locator('#codenavi').getAttribute('data-theme'), 'dark');
            assert.equal(await page.evaluate(() => localStorage.getItem('codenavi.theme')), 'dark');
            await page.reload();
            await page.locator('#cn-account').filter({ hasText: 'Dev Engineer' }).waitFor();
            assert.equal(await page.locator('#codenavi').getAttribute('data-theme'), 'dark');
            assert.equal(await page.locator('#codenavi[data-theme="dark"]').count(), 1);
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

    await check('in-place locale switch refreshes workspace markdown and board chrome while preserving board state', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        try {
            const page = await openPage(context, '/problems/41');
            const viStatement = await page.locator('.cn-statement .cn-markdown').first().innerText();
            await page.locator('.cn-sd-comp-btn[data-component="redis_cache"]').click();
            await page.locator('.cn-sd-node[data-node-id="redis_1"]').waitFor();
            await page.locator('#cn-locale').selectOption('en');
            await page.getByRole('heading', { name: 'Description', exact: true }).waitFor();
            await page.getByRole('button', { name: 'Auto layout', exact: true }).waitFor();
            assert.equal(await page.locator('.cn-sd-node[data-node-id="redis_1"]').count(), 1, 'topology node survives locale refresh');
            assert.notEqual(await page.locator('.cn-statement .cn-markdown').first().textContent(), viStatement, 'statement markdown must re-render in English');
            await page.locator('#cn-locale').selectOption('vi');
            await page.getByRole('heading', { name: 'Mô tả', exact: true }).waitFor();
            await page.getByRole('button', { name: 'Sắp xếp tự động', exact: true }).waitFor();
            assert.equal(await page.locator('.cn-sd-node[data-node-id="redis_1"]').count(), 1, 'topology node survives switching back');
            await page.close();
        } finally {
            await context.close();
        }
    });

    await check('Pattern Studio blueprint refresh preserves draft and active call-flow step across locale switch', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        try {
            const page = await openPage(context, '/problems/62');
            await page.getByRole('combobox', { name: 'Ngôn ngữ hoặc hệ SQL' }).selectOption('javascript');
            const draft = '// locale refresh keeps this pattern draft\nclass Strategy { choose() { return 0; } }';
            await page.getByRole('textbox', { name: 'Mã nguồn lời giải' }).fill(draft);
            const viStatement = await page.locator('.cn-statement .cn-markdown').first().innerText();
            await page.getByRole('tab', { name: 'Kiến trúc / UML', exact: true }).click();
            await page.locator('.cn-ps-uml-svg').waitFor();
            const blueprint = page.locator('.cn-ps-explorer');
            assert.match(await blueprint.locator('.cn-ps-card.smell').textContent(), /Rẽ nhánh bảng giá hardcode/);
            assert.match(await blueprint.locator('.cn-ps-card.smell').textContent(), /CartPricer/);
            assert.match(await blueprint.locator('.cn-ps-card.clean').textContent(), /Khi lớp cần hoán đổi thuật toán lúc chạy/);
            await page.getByRole('button', { name: 'Bước sau →', exact: true }).click();
            assert.equal(await page.locator('.cn-ps-seq-step.active').getAttribute('data-seq-step'), '2');
            await page.locator('#cn-locale').selectOption('en');
            await page.getByRole('heading', { name: 'UML Collaborator Diagram', exact: true }).waitFor();
            await page.getByRole('heading', { name: 'Call-Flow Sequence Stepper', exact: true }).waitFor();
            assert.match(await blueprint.locator('.cn-ps-card.smell').textContent(), /Hardcoded Pricing Branch/);
            assert.match(await blueprint.locator('.cn-ps-card.clean').textContent(), /When a class needs interchangeable algorithms/);
            assert.equal(await page.locator('.cn-ps-seq-step.active').getAttribute('data-seq-step'), '2');
            assert.equal(await page.getByRole('textbox', { name: 'Solution source' }).inputValue(), draft, 'draft must survive locale refresh');
            assert.notEqual(await page.locator('.cn-statement .cn-markdown').first().textContent(), viStatement, 'bilingual statement markdown must re-render in English');
            await page.locator('#cn-locale').selectOption('vi');
            await page.getByRole('heading', { name: 'Sơ đồ cộng tác UML', exact: true }).waitFor();
            assert.match(await blueprint.locator('.cn-ps-card.smell').textContent(), /Rẽ nhánh bảng giá hardcode/);
            assert.equal(await page.locator('.cn-ps-seq-step.active').getAttribute('data-seq-step'), '2');
            assert.equal(await page.getByRole('textbox', { name: 'Mã nguồn lời giải' }).inputValue(), draft);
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

    await check('/account real register, logout, password rotation and login flow works on desktop and 390px', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        try {
            const page = await context.newPage();
            observePage(page);
            await page.goto(`${authInfo.origin}${base}/account?next=${encodeURIComponent('/leaderboard')}`);
            await page.getByRole('heading', { name: 'Đăng nhập hoặc tạo tài khoản', exact: true }).waitFor();
            await page.locator('.cn-auth-intro').waitFor();
            assert.equal(await page.locator('.cn-auth-points li').count(), 4, 'auth intro presents the four pillars');
            await noOverflow(page);
            await page.setViewportSize({ width: 390, height: 844 });
            await settleFrontend(page);
            await noOverflow(page);
            assert.equal(await page.locator('.cn-auth-title').isVisible(), true, 'auth h1 stays visible on mobile');
            await page.setViewportSize({ width: 1440, height: 1000 });

            const username = `e2e-user-${Date.now().toString(36)}`;
            const password = 'e2e first password long enough';
            const replacement = 'e2e replacement password long enough';
            await page.getByRole('button', { name: 'Chưa có tài khoản? Đăng ký', exact: true }).click();
            await page.getByLabel('Tên đăng nhập').fill(username);
            await page.getByLabel('Tên hiển thị').fill('E2E Learner');
            await page.getByLabel(/Mật khẩu mới/).fill(password);
            await page.getByRole('button', { name: 'Tạo tài khoản', exact: true }).click();
            await page.waitForURL(new RegExp(`${base}/leaderboard$`));
            await page.locator('#cn-account').filter({ hasText: 'E2E Learner' }).waitFor();

            await page.goto(`${authInfo.origin}${base}/account?next=${encodeURIComponent('/problems/1')}`);
            await page.getByRole('heading', { name: 'E2E Learner', exact: true }).waitFor();
            await page.getByLabel('Mật khẩu hiện tại').fill(password);
            await page.getByLabel(/Mật khẩu mới/).fill(replacement);
            await page.getByRole('button', { name: 'Đổi mật khẩu', exact: true }).click();
            await page.getByRole('heading', { name: 'Đăng nhập hoặc tạo tài khoản', exact: true }).waitFor();

            await page.getByLabel('Tên đăng nhập').fill(username);
            await page.getByLabel(/^Mật khẩu/).fill('e2e wrong password');
            state.failedLoginExpected = true;
            try {
                await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
                await page.locator('#cn-notice:not([hidden])').filter({ hasText: 'Tên đăng nhập hoặc mật khẩu không đúng.' }).waitFor();
            } finally {
                state.failedLoginExpected = false;
            }
            assert.equal(await page.locator('#cn-notice').evaluate((node) => node.classList.contains('error')), true);
            const failedPassword = page.getByLabel(/^Mật khẩu/);
            assert.equal(await failedPassword.getAttribute('aria-invalid'), 'true', 'failed login marks the password field invalid');
            const errorId = await failedPassword.getAttribute('aria-describedby');
            assert.ok(errorId, 'failed login associates the field with its error message');
            const fieldError = page.locator(`#${errorId}`);
            await fieldError.waitFor();
            assert.match(await fieldError.textContent(), /Tên đăng nhập hoặc mật khẩu không đúng\./);
            assert.equal(await failedPassword.evaluate((node) => document.activeElement === node), true, 'focus moves to the invalid field');
            assert.equal(await page.getByRole('button', { name: 'Đăng nhập', exact: true }).isEnabled(), true);
            assert.equal(new URL(page.url()).pathname, `${base}/account`);

            await failedPassword.fill(replacement);
            assert.equal(await failedPassword.getAttribute('aria-invalid'), null, 'editing clears the field error state');
            await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
            await page.waitForURL(new RegExp(`${base}/problems/1$`));
            await page.locator('#cn-account').filter({ hasText: 'E2E Learner' }).waitFor();

            await page.goto(`${authInfo.origin}${base}/account`);
            await page.getByRole('button', { name: 'Đăng xuất', exact: true }).click();
            await page.getByRole('heading', { name: 'Đăng nhập hoặc tạo tài khoản', exact: true }).waitFor();

            await page.goto(`${authInfo.origin}${base}/account?next=${encodeURIComponent('//evil.example')}`);
            await page.getByLabel('Tên đăng nhập').fill(username);
            await page.getByLabel(/^Mật khẩu/).fill(replacement);
            await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
            await page.waitForURL(new RegExp(`${base}/history$`));
            await page.close();
        } finally {
            await context.close();
        }
    });

    await check('/account forgot/reset browser flow uses single-use token end-to-end', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        try {
            const page = await context.newPage();
            observePage(page);
            const username = `e2e-reset-${Date.now().toString(36)}`;
            const password = 'e2e reset original password';
            const replacement = 'e2e reset replacement password';
            await page.goto(`${authInfo.origin}${base}/account`);
            await page.getByRole('button', { name: 'Chưa có tài khoản? Đăng ký', exact: true }).click();
            await page.getByLabel('Tên đăng nhập').fill(username);
            await page.getByLabel('Tên hiển thị').fill('Reset Learner');
            await page.getByLabel(/Mật khẩu mới/).fill(password);
            await page.getByRole('button', { name: 'Tạo tài khoản', exact: true }).click();
            await page.waitForURL(new RegExp(`${base}/history$`));

            await page.goto(`${authInfo.origin}${base}/account`);
            await page.getByRole('button', { name: 'Đăng xuất', exact: true }).click();
            await page.getByRole('heading', { name: 'Đăng nhập hoặc tạo tài khoản', exact: true }).waitFor();

            // Forgot mode hides the password field and returns a uniform anti-enumeration notice.
            await page.getByRole('button', { name: 'Quên mật khẩu?', exact: true }).click();
            assert.equal(await page.getByLabel(/^Mật khẩu/).count(), 0, 'forgot mode must not render a password field');
            await page.getByLabel('Tên đăng nhập').fill(username);
            await page.getByRole('button', { name: 'Gửi hướng dẫn đặt lại', exact: true }).click();
            await page.getByText('Nếu tài khoản tồn tại, hướng dẫn đặt lại mật khẩu đã được gửi.', { exact: true }).waitFor();
            assert.equal(resetTokens.filter((entry) => entry.username === username).length, 1, 'exactly one reset token delivered');
            const { token } = resetTokens.find((entry) => entry.username === username);

            // Reset form is driven by the token URL parameter; success returns to the sign-in view.
            await page.goto(`${authInfo.origin}${base}/account?reset=${token}`);
            await page.getByRole('heading', { name: 'Đặt lại mật khẩu', exact: true }).waitFor();
            await page.getByLabel(/Mật khẩu mới/).fill(replacement);
            await page.getByRole('button', { name: 'Đặt lại mật khẩu', exact: true }).click();
            await page.getByText('Mật khẩu đã được đặt lại. Hãy đăng nhập bằng mật khẩu mới.', { exact: true }).waitFor();
            await page.waitForURL(new RegExp(`${base}/account$`), { timeout: 15000 });

            await page.getByLabel('Tên đăng nhập').fill(username);
            await page.getByLabel(/^Mật khẩu/).fill(replacement);
            await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
            await page.waitForURL(new RegExp(`${base}/history$`));
            await page.locator('#cn-account').filter({ hasText: 'Reset Learner' }).waitFor();

            // Replaying the same reset link is single-use fenced at the server.
            await page.goto(`${authInfo.origin}${base}/account?reset=${token}`);
            await page.getByLabel(/Mật khẩu mới/).fill('e2e third password long enough');
            state.resetReplayExpected = true;
            await page.getByRole('button', { name: 'Đặt lại mật khẩu', exact: true }).click();
            await page.getByText(/INVALID_RESET_TOKEN|invalid|không hợp lệ/i).waitFor();
            await page.close();
        } finally {
            await context.close();
        }
    });

    await check('/account email verification browser flow end-to-end', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        try {
            const page = await context.newPage();
            observePage(page);
            const username = `e2e-verify-${Date.now().toString(36)}`;
            await page.goto(`${authInfo.origin}${base}/account`);
            await page.getByRole('button', { name: 'Chưa có tài khoản? Đăng ký', exact: true }).click();
            await page.getByLabel('Tên đăng nhập').fill(username);
            await page.getByLabel(/Mật khẩu mới/).fill('e2e verify password long');
            await page.getByRole('button', { name: 'Tạo tài khoản', exact: true }).click();
            await page.waitForURL(new RegExp(`${base}/history$`));

            await page.goto(`${authInfo.origin}${base}/account`);
            await page.getByText('Chưa có email nào cho tài khoản này.', { exact: true }).waitFor();
            await page.getByLabel('Email khôi phục').fill('verify@example.com');
            await page.getByRole('button', { name: 'Lưu email', exact: true }).click();
            await page.getByText('Email chưa được xác nhận.', { exact: true }).waitFor();

            await page.getByRole('button', { name: 'Gửi email xác nhận', exact: true }).click();
            await page.getByText('Liên kết xác nhận đã được gửi tới email của bạn.', { exact: true }).waitFor();
            assert.equal(emailTokens.filter((entry) => entry.username === username).length, 1, 'exactly one verification token delivered');
            const { token } = emailTokens.find((entry) => entry.username === username);

            await page.goto(`${authInfo.origin}${base}/account?verify=${token}`);
            await page.getByText('Email đã được xác nhận thành công.', { exact: true }).waitFor();
            await page.getByRole('button', { name: 'Về trang tài khoản', exact: true }).click();
            await page.getByText('Email đã được xác nhận.', { exact: true }).waitFor();
            await page.goto(`${authInfo.origin}${base}/account`);
            await page.getByText('Email đã được xác nhận.', { exact: true }).waitFor();
            assert.equal(await page.getByLabel('Email khôi phục').inputValue(), 'verify@example.com');

            // Replaying the verification link surfaces the invalid-token message.
            state.verifyReplayExpected = true;
            await page.goto(`${authInfo.origin}${base}/account?verify=${token}`);
            await page.getByText(/không hợp lệ|invalid/i).waitFor();
            await page.close();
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
            for (let i = 0; i < 12; i++) {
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
                ['cn-skip', 'cn-brand', 'practice', 'game', 'contests', 'leaderboard', 'history', 'author', 'cn-locale', 'cn-skin', 'cn-theme', 'cn-account'],
            );
            assert.deepEqual(
                trail.map((f) => f.tag),
                ['a', 'a', 'a', 'a', 'a', 'a', 'a', 'a', 'select', 'select', 'button', 'a'],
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
            ['/account', '.cn-auth-shell'],
            ['/problems/41', '.cn-sd-workbench'],
            ['/problems/62', '.cn-workspace'],
        ];
        try {
            for (const [route, selector] of routes) {
                const page = await openPage(tablet, route);
                await page.locator(selector).first().waitFor();
                await settleFrontend(page);
                await noOverflow(page);
                const topbar = await page.evaluate(() => {
                    const bar = document.querySelector('.cn-topbar').getBoundingClientRect();
                    const offenders = [];
                    for (const node of document.querySelectorAll('.cn-topbar .cn-brand, .cn-topbar .cn-actions > *')) {
                        const rect = node.getBoundingClientRect();
                        if (rect.width > 0 && (rect.left < -1 || rect.right > innerWidth + 1)) {
                            offenders.push((node.textContent || '').trim().slice(0, 20));
                        }
                    }
                    return { left: bar.left, right: bar.right, offenders };
                });
                assert.ok(topbar.left >= -1 && topbar.right <= 769, `topbar overflows viewport at 768px: ${JSON.stringify(topbar)}`);
                assert.deepEqual(topbar.offenders, [], `topbar controls clipped at 768px: ${topbar.offenders.join(', ')}`);
                await page.close();
            }
        } finally {
            await tablet.close();
        }
    });

    await check('catalog pagination ?page=2 round-trip keeps URL, rows and KPI consistent', async () => {
        const page = await openPage(desktop, '?page=2');
        try {
            await page.locator('.cn-kpi-card strong').filter({ hasText: /^99$/ }).waitFor();
            await page.locator('.cn-pagination').getByText(/Trang 2\/5/).waitFor();
            assert.match(await page.evaluate(() => location.search), /[?&]page=2\b/);
            assert.equal(await page.locator('.cn-table tbody tr').count(), 20);
            const pageTwoFirst = await page.locator('.cn-table tbody tr').first().getAttribute('data-problem-id');
            const pageButtons = page.locator('.cn-pagination-controls .cn-page-btn');
            assert.equal(await pageButtons.count(), 5, 'numbered page buttons cover all five pages');
            assert.equal(await page.locator('.cn-pagination-controls .cn-page-btn.is-current').textContent(), '2');
            await page.getByRole('button', { name: 'Trang trước', exact: true }).click();
            await page.locator('.cn-pagination').getByText(/Trang 1\/5/).waitFor();
            assert.match(await page.evaluate(() => location.search), /[?&]page=1\b/);
            assert.equal(await page.locator('.cn-table tbody tr').count(), 20);
            const pageOneFirst = await page.locator('.cn-table tbody tr').first().getAttribute('data-problem-id');
            assert.notEqual(pageOneFirst, pageTwoFirst);
            await pageButtons.nth(1).click();
            await page.locator('.cn-pagination').getByText(/Trang 2\/5/).waitFor();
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
            const bootErrorText = await page.locator('#cn-main .cn-empty p').textContent();
            assert.match(bootErrorText, /Không thể hoàn tất thao tác/);
            assert.doesNotMatch(bootErrorText, /FIXTURE_SESSION_UNAVAILABLE/, 'raw internal error codes must not leak to the UI');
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
        await page.locator('.cn-mobile-tabs').getByRole('tab', { name: 'Trình soạn', exact: true }).click();
        assert.equal(await page.locator('.cn-statement').isVisible(), false);
        assert.equal(await page.locator('.cn-editor-column').isVisible(), true);
        if ((await page.locator('#codenavi').getAttribute('data-theme')) !== 'dark') {
            await page.locator('#cn-theme').click();
        }
        assert.equal(await page.locator('#codenavi').getAttribute('data-theme'), 'dark');
        await noOverflow(page);
        await snapshot(page, '390-editor-dark-vi');
        await page.getByRole('combobox', { name: 'Ngôn ngữ', exact: true }).selectOption('en');
        await page.locator('.cn-mobile-tabs').getByRole('tab', { name: 'Editor', exact: true }).waitFor();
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
            await section.getByText(/Không thể hoàn tất thao tác/).waitFor();
            assert.doesNotMatch(await section.textContent(), /FIXTURE_REVISION_UNAVAILABLE/, 'raw internal error codes must not leak to the UI');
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
        if ((await page.locator('#codenavi').getAttribute('data-theme')) !== 'light') {
            await page.locator('#cn-theme').click();
        }
        await snapshot(page, '1440-sysdesign-canvas-light');
        await page.locator('#cn-theme').click();
        assert.equal(await page.locator('#codenavi').getAttribute('data-theme'), 'dark');
        await snapshot(page, '1440-sysdesign-canvas-dark');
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
        if ((await page.locator('#codenavi').getAttribute('data-theme')) !== 'light') {
            await page.locator('#cn-theme').click();
        }
        await snapshot(page, '1440-pattern-studio-light');
        await page.locator('#cn-theme').click();
        await snapshot(page, '1440-pattern-studio-dark');
        await page.close();
    });

    await check('AI/RAG System Design: readiness quick-add, context-cap failure, localized crash and RAG insights on submit', async () => {
        const page = await openPage(desktop, '/problems/50');
        try {
            await page.locator('.cn-sd-workbench').waitFor();
            const ragPanel = page.locator('.cn-sd-rag-panel');
            await ragPanel.waitFor();
            assert.equal(await ragPanel.locator('.cn-sd-rag-check[data-check="vector_db"]').evaluate((n) => n.classList.contains('warn')), true);
            assert.equal(await ragPanel.locator('.cn-sd-rag-check[data-check="semantic_cache"]').evaluate((n) => n.classList.contains('warn')), true);
            assert.equal(await ragPanel.locator('.cn-sd-rag-check[data-check="tiered_routing"]').evaluate((n) => n.classList.contains('warn')), true);
            assert.match(await ragPanel.locator('.cn-sd-rag-metrics').textContent(), /153 RPS/);

            // Quick-add inserts and auto-wires the missing AI component from app_server.
            await ragPanel.locator('[data-rag-add="vector_db"]').click();
            await page.locator('.cn-sd-node[data-node-type="vector_db"]').waitFor();
            assert.equal(
                await ragPanel.locator('.cn-sd-rag-check[data-check="vector_db"]').evaluate((n) => n.classList.contains('ok')),
                true,
                'quick-added vector_db is auto-wired and satisfies readiness',
            );
            await ragPanel.locator('[data-rag-add="redis_cache"]').click();
            await page.locator('.cn-sd-node[data-node-type="redis_cache"]').waitFor();
            assert.equal(
                await ragPanel.locator('.cn-sd-rag-check[data-check="semantic_cache"]').evaluate((n) => n.classList.contains('ok')),
                true,
                'quick-added Redis starts with semanticCache enabled and wired',
            );

            // Context cap lower than the 1,200-token RAG wave is rejected, not priced as a discount.
            const contextTopology = JSON.parse(ragManifest.referenceSolutions.sysdesign_sim);
            contextTopology.nodes.find((n) => n.type === 'llm_router').config.maxTokensPerReq = 1000;
            await page.locator('[data-action="toggle-json"]').click();
            await page.locator('.cn-sd-json-area').fill(JSON.stringify(contextTopology));
            await page.getByRole('button', { name: 'Áp dụng JSON', exact: true }).click();
            await page.locator('.cn-runbar button[data-action="run"]').click();
            await page.locator('.cn-sd-verdict-banner.crashed').waitFor({ timeout: 20000 });
            assert.match(await page.locator('.cn-sd-verdict-banner.crashed .cn-sd-reason-code').textContent(), /CONTEXT_BUDGET_TRUNCATED/);
            assert.equal(await page.locator('.cn-sd-verdict-banner.crashed').getAttribute('role'), 'alert');
            const ragInsights = page.locator('.cn-sd-rag-insights');
            await ragInsights.waitFor();
            assert.match(await ragInsights.textContent(), /AI \/ RAG & Token/);
            assert.match(await ragInsights.locator('.cn-sd-next-steps').textContent(), /ngữ cảnh|context/i);
            assert.match(await page.locator('#cn-console-result .cn-sd-waves').textContent(), /Vượt|Ngữ cảnh|context/i, 'wave table shows localized reason instead of raw enum');

            // Apply the 3-star reference and submit: RAG cost split + AI node load are visible.
            await page.locator('.cn-sd-json-area').fill(ragManifest.referenceSolutions.sysdesign_sim);
            await page.getByRole('button', { name: 'Áp dụng JSON', exact: true }).click();
            await page.locator('.cn-runbar button[data-action="submit"]').click();
            await page.locator('.cn-sd-verdict-banner.survived').waitFor({ timeout: 30000 });
            assert.match(await page.locator('.cn-sd-verdict-banner.survived').textContent(), /Gold Budget/);
            const costText = await ragInsights.locator('.cn-sd-rag-costs').textContent();
            assert.match(costText, /529\.072/);
            assert.match(costText, /250/);
            assert.match(costText, /279\.072/);
            assert.match(await ragInsights.locator('.cn-sd-rag-config').textContent(), /semanticCache: BẬT|semanticCache: ON/);
            assert.match(await ragInsights.locator('.cn-sd-rag-config').textContent(), /tieredRouting: BẬT|tieredRouting: ON/);
            assert.equal(await ragInsights.locator('.cn-sd-next-steps').count(), 0, 'successful submit has no failure next steps');
            assert.equal(await page.locator('.cn-sd-rag-load-row').first().isVisible(), true);

            // Editorial tab now exposes the authored RAG editorial.
            await page.locator('button[data-left-tab="editorial"]').click();
            const editorial = page.locator('#cn-left-panel-editorial .cn-markdown');
            await editorial.waitFor();
            assert.match(await editorial.textContent(), /semanticCache/);
            assert.match(await editorial.textContent(), /tieredRouting/);
            await noOverflow(page);
            await snapshot(page, '1440-rag-copilot-submit');
            await page.close();
        } finally {
            await page.close().catch(() => {});
        }
    });

    await check('game World 4 labels, real hint content/disclosures and playable pattern levels with stars', async () => {
        const page = await openPage(desktop, '/game');
        page.on('dialog', (dialog) => dialog.accept());
        try {
            const world4 = page.locator('.cn-game-world[data-world-id="world-4-ai"]');
            await world4.waitFor();
            assert.match(await world4.locator('.cn-game-world-title').textContent(), /AI \/ RAG/);
            assert.match(await world4.locator('.cn-game-world-desc').textContent(), /vector DB|semantic cache|token/i);
            assert.equal(await world4.locator('.cn-game-level').count(), 5);
            const world3 = page.locator('.cn-game-world[data-world-id="world-3-chaos"]');
            assert.match(await world3.locator('.cn-game-world-title').textContent(), /Chaos/);
            assert.doesNotMatch(await world4.textContent(), /agent-loop-cost/, 'raw topic slugs are localized on cards');
            const upNext = page.locator('.cn-game-next-rec');
            await upNext.waitFor();
            assert.equal(await upNext.getAttribute('role'), 'region');
            const upNextId = await upNext.getAttribute('data-level-id');
            assert.match(upNextId || '', /^\d+$/);
            assert.equal(await upNext.locator('.cn-game-next-rec-link').getAttribute('href'), `${base}/game/level/${upNextId}`);
            assert.ok(((await upNext.locator('.cn-game-next-rec-reason').textContent()) || '').trim().length > 5);
            assert.match(await upNext.locator('.cn-game-next-rec-title').textContent(), new RegExp(`^${upNextId} · `));
            await noOverflow(page);

            await page.goto(`${origin}${base}/game/level/50`);
            await page.locator('.cn-game-level').waitFor();
            const waitHint = async (locator, pattern) => {
                const id = await locator.getAttribute('aria-controls');
                await page.waitForFunction(
                    ([contentId, reSource]) =>
                        (document.getElementById(contentId)?.textContent || '').trim().length > 20 &&
                        new RegExp(reSource).test(document.getElementById(contentId)?.textContent || ''),
                    [id, pattern.source],
                );
            };
            const nudge = page.locator('[data-testid="hint-tier-nudge"]');
            await nudge.click();
            await waitHint(nudge, /Bối cảnh/);
            const nudgeContent = page.locator(`#${await nudge.getAttribute('aria-controls')}`);
            await nudgeContent.waitFor({ state: 'visible' });
            assert.match(await nudgeContent.textContent(), /vector_db/);
            assert.equal(await nudge.getAttribute('aria-expanded'), 'true');
            const diagram = page.locator('[data-testid="hint-tier-diagram"]');
            await diagram.click();
            await waitHint(diagram, /Thành phần được phép|Allowed components/);
            const diagramContent = page.locator(`#${await diagram.getAttribute('aria-controls')}`);
            await diagramContent.waitFor({ state: 'visible' });
            assert.match(await diagramContent.textContent(), /vector_db|CSDL Vector/i);
            const solution = page.locator('[data-testid="hint-tier-solution"]');
            await solution.click();
            await waitHint(solution, /semanticCache/);
            const solutionContent = page.locator(`#${await solution.getAttribute('aria-controls')}`);
            await solutionContent.waitFor({ state: 'visible' });
            assert.match(await solutionContent.textContent(), /tieredRouting/);
            assert.match(await page.locator('[data-testid="hint-cap-warning"]').textContent(), /1 sao|1 star/i);
            await noOverflow(page);

            await page.goto(`${origin}${base}/game/level/53`);
            await page.locator('.cn-game-level-pattern').waitFor();
            assert.equal(await page.locator('.cn-sd-workbench').count(), 0, 'pattern level must not render the topology workbench');
            await page.locator('.cn-game-pattern-panel').waitFor();
            assert.match(await page.locator('.cn-game-pattern-statement').textContent(), /Factory Method/);
            assert.equal(await page.locator('.cn-game-pattern-cta').count(), 0, 'pattern levels are playable in-game');
            assert.match(await page.locator('.cn-game-pattern-editorial-note').textContent(), /Lời giải|Solution/i);
            const runtimeSelect = page.locator('.cn-game-pattern-runtime');
            await runtimeSelect.waitFor();
            const runtimeOptions = await runtimeSelect.locator('option').evaluateAll((nodes) => nodes.map((node) => node.value));
            assert.ok(runtimeOptions.includes('javascript'), 'dev-local pattern capability includes javascript');
            await runtimeSelect.selectOption('javascript');
            const editor = page.getByRole('textbox', { name: 'Mã nguồn lời giải' });
            await editor.waitFor();
            assert.ok((await editor.inputValue()).length > 20, 'pattern starter code is loaded');
            assert.equal(await page.locator('.cn-game-pattern-blueprint').count(), 1);
            await editor.fill(dpFactoryManifest.referenceSolutions.javascript);
            await page.locator('[data-action="game-run"]').click();
            await page.locator('.cn-game-pattern-result .cn-ps-verdict-section').waitFor();
            await page.locator('[data-action="game-submit"]').click();
            await page.locator('.cn-game-status').filter({ hasText: 'Kiểm tra đạt.' }).waitFor();
            assert.equal(await page.locator('.cn-game-stars').getAttribute('aria-label'), 'Tổng sao: 3/3');
            await noOverflow(page);
            await snapshot(page, '1440-game-pattern-playable');
            await page.locator('[data-testid="hint-tier-nudge"]').click();
            await page.locator('.cn-game-hint-content:visible').waitFor();
            await noOverflow(page);
            await page.close();
        } finally {
            await page.close().catch(() => {});
        }
    });

    await check('REAL ACM contest creation, registration, algorithm scoring and scoreboard UI', async () => {
        const page = await openPage(desktop, '/contests');
        const inputValue = (offsetMs) => {
            // Contest datetime-local inputs are explicitly Vietnam time (UTC+7).
            const d = new Date(Date.now() + offsetMs + 7 * 60 * 60 * 1000);
            const pad = (n) => String(n).padStart(2, '0');
            return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
        };
        const title = `E2E ACM Cup ${Date.now()}`;
        await page.locator('.cn-contest-create summary').click();
        await page.locator('#cn-overlay-root .cn-modal-backdrop').waitFor();
        assert.equal(await page.locator('#cn-overlay-root .cn-modal-backdrop').count(), 1, 'contest modal mounts in token-scoped overlay root');
        assert.equal(await page.locator('#cn-main').getAttribute('inert'), '', 'contest modal makes the background main inert');
        assert.equal(await page.evaluate(() => document.body.classList.contains('cn-modal-open')), true, 'contest modal locks background scroll');
        const modalBg = await page.locator('#cn-overlay-root .cn-contest-modal').evaluate((node) => getComputedStyle(node).backgroundColor);
        assert.notEqual(modalBg, 'rgba(0, 0, 0, 0)', 'contest modal inherits design-system panel background');
        assert.equal(await page.locator('.cn-contest-modal').getAttribute('aria-labelledby'), 'cn-contest-modal-title');
        assert.match(await page.locator('.cn-contest-time-hint').textContent(), /UTC\+7/);
        assert.match(await page.getByLabel('Bắt đầu', { exact: true }).getAttribute('aria-describedby'), /cn-contest-time-hint/);
        await page.getByLabel('Tên contest', { exact: true }).fill(title);
        await page.getByLabel('Mã bài (phân tách bằng dấu phẩy)', { exact: true }).fill('8');
        const startWall = inputValue(-60 * 60000);
        const endWall = inputValue(120 * 60000);
        await page.getByLabel('Bắt đầu', { exact: true }).fill(startWall);
        await page.getByLabel('Kết thúc', { exact: true }).fill(endWall);
        await page.getByLabel('Phạt mỗi lượt sai (phút)', { exact: true }).fill('20');
        const contestPosts = () => state.posts.filter((post) => post.path === '/contests').length;
        const beforeInvalid = contestPosts();
        // Client validation matches server rules: freeze must be strictly before end.
        await page.getByLabel('Đóng bảng điểm (tuỳ chọn)', { exact: true }).fill(endWall);
        await page.getByRole('button', { name: 'Tạo contest', exact: true }).click();
        await page.locator('.cn-field-error').filter({ hasText: 'trước khi kết thúc' }).waitFor();
        assert.equal(await page.locator('.cn-contest-modal').count(), 1, 'invalid freeze keeps modal open');
        assert.equal(contestPosts(), beforeInvalid, 'invalid freeze must not POST');
        await page.getByLabel('Đóng bảng điểm (tuỳ chọn)', { exact: true }).fill('');
        // Minimum duration is 5 minutes.
        await page.getByLabel('Kết thúc', { exact: true }).fill(inputValue(-58 * 60000));
        await page.getByRole('button', { name: 'Tạo contest', exact: true }).click();
        await page.locator('.cn-field-error').filter({ hasText: '5 phút' }).waitFor();
        assert.equal(contestPosts(), beforeInvalid, 'too-short window must not POST');
        await page.getByLabel('Kết thúc', { exact: true }).fill(endWall);
        await page.getByRole('button', { name: 'Tạo contest', exact: true }).click();
        await page.getByRole('heading', { name: title, exact: true }).waitFor();
        const createdPost = state.posts.filter((post) => post.path === '/contests').at(-1);
        assert.equal(createdPost.body.startAt, new Date(`${startWall}:00+07:00`).toISOString(), 'wall time is parsed as UTC+7');
        assert.equal(createdPost.body.endAt, new Date(`${endWall}:00+07:00`).toISOString());
        const contestUrl = page.url();

        await page.goto(`${origin}${base}/contests`);
        await page.locator('.cn-contest-section > .cn-kpi-grid .cn-kpi-card').first().waitFor();
        assert.equal(await page.locator('.cn-contest-section > .cn-kpi-grid .cn-kpi-card').count(), 4, 'contest list shows overview KPI cards');
        await page.goto(contestUrl);
        await page.getByRole('heading', { name: title, exact: true }).waitFor();
        assert.equal(await page.locator('.cn-contest-tabs [role="tab"][aria-selected="true"]').getAttribute('tabindex'), '0');
        assert.equal(await page.locator('.cn-contest-tabs [role="tab"][aria-selected="false"]').first().getAttribute('tabindex'), '-1');

        await page.getByRole('button', { name: 'Đăng ký thi', exact: true }).click();
        await page.getByText('Đã đăng ký', { exact: true }).waitFor();

        await page.goto(`${origin}${base}/problems/8`);
        page.on('dialog', (d) => d.accept());
        await page.getByRole('combobox', { name: 'Ngôn ngữ hoặc hệ SQL' }).selectOption('javascript');
        await page.getByRole('textbox', { name: 'Mã nguồn lời giải' }).fill(algoManifest.referenceSolutions.javascript);
        await page.getByRole('button', { name: 'Nộp bài →', exact: true }).click();
        await page.locator('.cn-verdict').filter({ hasText: /^AC$/ }).waitFor();

        await page.goto(contestUrl);
        await page.locator('.cn-countdown').first().waitFor();
        await page.locator('#cn-contest-tab-scoreboard').click();
        await page.locator('.cn-score-cell.solved').filter({ hasText: 'AC/1' }).waitFor();
        await page.getByText(/được tính lại từ \d+ bài nộp/).waitFor();

        await page.locator('#cn-contest-tab-clarifications').click();
        assert.equal(await page.locator('#cn-contest-panel-overview').isHidden(), true, 'inactive contest panels are hidden');
        await page.getByPlaceholder('Nhập câu hỏi công khai cho ban tổ chức…').fill('Test hidden có thay đổi không?');
        await page.getByRole('button', { name: 'Gửi giải đáp', exact: true }).click();
        await page.getByText('Test hidden có thay đổi không?', { exact: true }).waitFor();
        await page.getByPlaceholder('Trả lời công khai…').fill('Không, test giữ nguyên trong suốt contest.');
        await page.getByRole('button', { name: 'Trả lời', exact: true }).click();
        await page.getByText('Không, test giữ nguyên trong suốt contest.', { exact: true }).waitFor();

        await noOverflow(page);
        await snapshot(page, '1440-contest-scoreboard-light');

        await page.goto(`${origin}${base}/leaderboard`);
        await page.getByRole('heading', { name: 'Bảng xếp hạng luyện tập', exact: true }).waitFor();
        await page.getByText('Dev Engineer', { exact: true }).first().waitFor();
        await page.getByText(/được tính lại từ \d+ bài nộp/).waitFor();
        await page.locator('.cn-leader-podium .cn-podium-card').first().waitFor();
        assert.ok(await page.locator('.cn-leader-podium .cn-podium-card').count() >= 1, 'leaderboard shows a top-contestant podium');
        assert.ok(await page.locator('.cn-rank-badge.is-top').count() >= 1, 'leaderboard ranks use badge styling');
        await noOverflow(page);
        await snapshot(page, '1440-leaderboard-light');
        await page.close();
    });

    await check('EN locale toggle & 390px mobile responsiveness across System Design and Pattern Studio', async () => {
        const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, deviceScaleFactor: 1, locale: 'en-US' });
        await attachInterceptor(mobile);
        const page = await openPage(mobile, '/problems/41');
        await page.getByRole('combobox', { name: 'Ngôn ngữ', exact: true }).selectOption('en');
        await page.locator('.cn-mobile-tabs').getByRole('tab', { name: 'Architecture Canvas', exact: true }).waitFor();
        await page.locator('.cn-mobile-tabs').getByRole('tab', { name: 'Architecture Canvas', exact: true }).click();
        await page.locator('.cn-sd-workbench').waitFor();
        await noOverflow(page);
        await page.goto(`${origin}${base}/problems/62`);
        await page.getByRole('tab', { name: 'Architecture / UML', exact: true }).click();
        await page.locator('.cn-ps-uml-svg').waitFor();
        await noOverflow(page);
        await page.goto(`${origin}${base}/game/level/53`);
        await page.locator('.cn-game-pattern-panel').waitFor();
        await page.locator('.cn-game-pattern-editor').waitFor();
        assert.equal(await page.locator('.cn-game-pattern-runtime').isVisible(), true);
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
        const nextRec = page.locator('.cn-results .cn-next-rec');
        await nextRec.waitFor();
        const nextRecLink = nextRec.locator('.cn-next-rec-link');
        const nextHref = await nextRecLink.getAttribute('href');
        assert.match(nextHref || '', /\/codenavi\/problems\/\d+$/);
        assert.notEqual(nextHref, `${base}/problems/8`, 'next-problem recommendation must not point back to the solved problem');
        assert.ok(((await nextRec.locator('.cn-next-rec-reason').textContent()) || '').trim().length > 5);
        await noOverflow(page);

        await page.goto(`${origin}${base}/history?problemId=8`);
        await page.locator('.cn-table tbody tr').first().waitFor();
        assert.match(
            await page.locator('.cn-history-section tbody input[type=checkbox]').first().getAttribute('aria-label'),
            /Chọn bài nộp .+ \(bài #8\)/,
            'compare checkbox names carry record/problem context',
        );
        await page.getByRole('button', { name: 'Chi tiết', exact: true }).first().click();
        await page.getByRole('heading', { name: 'Mã nguồn đã nộp' }).waitFor();
        assert.equal(
            await page.evaluate(() => document.activeElement?.tagName === 'H2' && document.activeElement.textContent.includes('Mã nguồn đã nộp')),
            true,
            'history detail moves focus to its heading',
        );
        assert.equal(await page.locator('.cn-history-section pre').textContent(), algoManifest.referenceSolutions.javascript);

        await page.goto(`${origin}${base}?q=${encodeURIComponent(algoManifest.title)}`);
        await page.locator('.cn-table tbody tr[data-problem-id="8"]').waitFor();
        const solvedCell = await page.locator('.cn-table tbody tr[data-problem-id="8"] td').first().textContent();
        assert.equal(solvedCell, '✓');
        await page.close();
    });

    await check('REAL Bookmark persistence and /author real revision list without mocks', async () => {
        const page = await openPage(desktop, '/problems/8');
        const starBtn = page.locator('.cn-work-header button[aria-label="Lưu bài tập"]');
        await starBtn.click();
        await page.locator('.cn-work-header button[aria-label="Bỏ lưu bài tập"][aria-pressed="true"]').filter({ hasText: '★' }).waitFor();
        await page.reload();
        await page.locator('.cn-work-header button[aria-label="Bỏ lưu bài tập"][aria-pressed="true"]').filter({ hasText: '★' }).waitFor();

        await page.goto(`${origin}${base}/author?problemId=41`);
        const section = page.getByRole('region', { name: 'Lịch sử phiên bản đề', exact: true });
        await section.getByText('Trang 1 · 1 phiên bản', { exact: true }).waitFor();
        await section.locator('tbody .cn-revision-id').first().waitFor();
        await noOverflow(page);
        await page.close();
    });

    // === PHASE 09-B/C (wave 4): guards for the wave-2/3 UI — split pane, diff viewer,
    // judging stepper + resume, markdown pipe tables/links, toasts, canvas zoom/drag/
    // keyboard, pattern play/pause + UML keys, contest freeze/tabs/back link, palette,
    // shortcut overlay, tour, profile strip, author preview, full-width palette sweep ===

    await check('markdown pipe tables render ONE table with thead+tbody; only https links survive; javascript: stays literal text', async () => {
        state.markdownXssInjection =
            '## Bảng mẫu\n\n| Cột A | Cột B |\n| --- | ---: |\n| 1 | 2 |\n| 3 | 4 |\n| 5 | 6 |\n\nXem [tài liệu](https://example.com/docs) và [độc](javascript:alert(1)).\n\n<script>window.__tableInjected=true</script>';
        try {
            const page = await openPage(desktop, '/problems/21');
            await page.getByRole('heading', { name: 'Bảng mẫu', exact: true }).waitFor();
            const md = page.locator('.cn-markdown');
            await md.locator('table.cn-table').waitFor();
            assert.equal(await md.locator('table.cn-table').count(), 1, 'regression 3612b5e: one pipe block must render exactly one table');
            assert.equal(await md.locator('table.cn-table thead th').count(), 2);
            assert.equal(await md.locator('table.cn-table tbody tr').count(), 3, 'all pipe rows accumulate into the same tbody');
            assert.deepEqual(await md.locator('table.cn-table tbody tr').first().locator('td').allTextContents(), ['1', '2']);
            const link = md.locator('a');
            assert.equal(await link.count(), 1, 'only the https:// link becomes an anchor');
            assert.equal(await link.getAttribute('href'), 'https://example.com/docs');
            assert.match(await link.getAttribute('rel') || '', /noopener/);
            assert.equal(await link.getAttribute('target'), '_blank');
            assert((await md.textContent()).includes('[độc](javascript:alert(1))'), 'javascript: URL must remain literal text');
            assert.equal(await md.locator('script,img,svg,iframe').count(), 0);
            const onAttrs = await md.evaluate((node) => [...node.querySelectorAll('*')].flatMap((n) => [...n.attributes].map((a) => a.name)).filter((n) => n.startsWith('on')));
            assert.deepEqual(onAttrs, []);
            assert.equal(await page.evaluate(() => window.__tableInjected), undefined);
            await noOverflow(page);
            await page.close();
        } finally {
            state.markdownXssInjection = null;
        }
    });

    await check('success action fires a toast and #cn-toasts is mounted inside #codenavi', async () => {
        state.historyMockMode = true;
        state.algoSuccessMockMode = true;
        const page = await openPage(desktop, '/history');
        try {
            await page.getByRole('button', { name: 'Chi tiết', exact: true }).first().click();
            await page.getByRole('heading', { name: 'Mã nguồn đã nộp' }).waitFor();
            await page.getByRole('button', { name: 'Chạy lại', exact: true }).click();
            const toast = page.locator('#cn-toasts .cn-toast').filter({ hasText: 'Đã gửi lại bài này' });
            await toast.first().waitFor();
            assert.equal(
                await page.evaluate(() => document.querySelector('#cn-toasts')?.parentElement?.id),
                'codenavi',
                '#cn-toasts must live inside the #codenavi app shell (theme token scope, fix 3612b5e)',
            );
            assert.equal(await page.evaluate(() => document.querySelector('#cn-toasts').getAttribute('aria-live')), 'polite');
            await noOverflow(page);
            await page.close();
        } finally {
            state.historyMockMode = false;
            state.algoSuccessMockMode = false;
            await page.close().catch(() => {});
        }
    });

    await check('split pane: drag persists codenavi.split + restores after reload, arrows resize, double-click resets', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        await context.addInitScript(() => localStorage.setItem('codenavi.toured', '1'));
        try {
            const page = await openPage(context, '/problems/8');
            const sep = page.locator('.cn-workspace .cn-split-separator');
            await sep.waitFor();
            assert.equal(await sep.getAttribute('role'), 'separator');
            assert.equal(await sep.getAttribute('aria-orientation'), 'vertical');
            assert.equal(await page.evaluate(() => localStorage.getItem('codenavi.split')), null);
            const box = await sep.boundingBox();
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await page.mouse.down();
            for (let i = 1; i <= 10; i++) await page.mouse.move(box.x + box.width / 2 + i * 14, box.y + box.height / 2);
            await page.mouse.up();
            const persisted = await page.evaluate(() => localStorage.getItem('codenavi.split'));
            assert(persisted, 'drag must persist codenavi.split');
            assert.notEqual(Number.parseFloat(persisted), 0.42, 'drag must change the default 0.42 ratio');
            assert.equal(await sep.getAttribute('aria-valuenow'), String(Math.round(Number.parseFloat(persisted) * 100)));
            await page.reload();
            await page.locator('#cn-account').filter({ hasText: 'Dev Engineer' }).waitFor();
            await sep.waitFor();
            assert.equal(await sep.getAttribute('aria-valuenow'), String(Math.round(Number.parseFloat(persisted) * 100)), 'ratio restored after reload');
            const before = Number(await sep.getAttribute('aria-valuenow'));
            await sep.focus();
            await page.keyboard.press('ArrowRight');
            const afterRight = Number(await sep.getAttribute('aria-valuenow'));
            assert(Math.abs(afterRight - before - 2) <= 1, `ArrowRight should grow aria-valuenow by ~2 (${before} -> ${afterRight})`);
            await page.keyboard.press('ArrowLeft');
            const afterLeft = Number(await sep.getAttribute('aria-valuenow'));
            assert(Math.abs(afterLeft - before) <= 1, `ArrowLeft should shrink back (${afterRight} -> ${afterLeft})`);
            await sep.dblclick();
            assert.equal(await page.evaluate(() => localStorage.getItem('codenavi.split')), '0.42');
            assert.equal(await sep.getAttribute('aria-valuenow'), '42', 'double-click resets to the default ratio');
            await noOverflow(page);
            await page.close();
        } finally {
            await context.close();
        }
    });

    await check('390px workspace hides the split separator and keeps the data-panel tabs with noOverflow', async () => {
        const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, deviceScaleFactor: 1, locale: 'vi-VN' });
        mobile.setDefaultTimeout(10000);
        await attachInterceptor(mobile);
        await mobile.addInitScript(() => localStorage.setItem('codenavi.toured', '1'));
        try {
            const page = await openPage(mobile, '/problems/8');
            await page.locator('.cn-mobile-tabs button').first().waitFor();
            assert.equal(await page.locator('.cn-split-separator').count(), 1);
            assert.equal(await page.evaluate(() => document.querySelector('.cn-split-separator').hidden), true, 'separator hidden at <=740px');
            assert.equal(await page.locator('.cn-mobile-tabs button').count(), 2);
            await page.locator('.cn-mobile-tabs').getByRole('tab', { name: 'Trình soạn', exact: true }).click();
            assert.equal(await page.locator('.cn-workspace').getAttribute('data-panel'), 'editor');
            assert.equal(await page.locator('.cn-statement').isVisible(), false);
            assert.equal(await page.locator('.cn-editor-column').isVisible(), true);
            await noOverflow(page);
            await page.locator('.cn-mobile-tabs').getByRole('tab', { name: 'Nội dung', exact: true }).click();
            assert.equal(await page.locator('.cn-workspace').getAttribute('data-panel'), 'statement');
            assert.equal(await page.locator('.cn-statement').isVisible(), true);
            await noOverflow(page);
            await page.close();
        } finally {
            await mobile.close();
        }
    });

    await check('workspace IDE: run result history link, console tabs and problem drawer keyboard/inert/focus', async () => {
        const page = await openPage(desktop, '/problems/8');
        try {
            await page.locator('.cn-runbar button[data-action="run"]').click();
            await page.locator('.cn-results .cn-verdict').waitFor({ timeout: 20000 });
            const historyAnchor = page.locator('.cn-results .cn-back');
            await historyAnchor.waitFor();
            assert.equal(await historyAnchor.isVisible(), true, 'result-panel history link must be visible');
            const runBtn = page.locator('.cn-runbar button[data-action="run"]');
            assert.match(
                (await runBtn.getAttribute('aria-describedby')) || '',
                /(^|\s)cn-run-submit-hint(\s|$)/,
                'run button keeps describing itself via the stable hint id',
            );
            assert.equal(await page.locator('#cn-run-submit-hint').count(), 1, 'hint survives result rendering/polling');
            assert.equal(await page.locator('#cn-run-submit-hint').isVisible(), true);
            assert.equal(await page.locator('#cn-result-status').getAttribute('role'), 'status');
            await page.waitForFunction(() => (document.querySelector('#cn-result-status')?.textContent || '').trim().length > 0);
            assert.equal(await page.locator('#cn-console-result').getAttribute('role'), 'tabpanel');
            assert.equal(await page.locator('#cn-console-result').getAttribute('aria-labelledby'), 'cn-console-tab-result');

            const resultTab = page.locator('#cn-console-tab-result');
            const testcaseTab = page.locator('#cn-console-tab-testcase');
            await resultTab.waitFor();
            assert.equal(await resultTab.getAttribute('aria-selected'), 'true');
            assert.equal(await testcaseTab.getAttribute('role'), 'tab');
            assert.equal(await page.locator('#cn-console-testcase').getAttribute('role'), 'tabpanel');
            assert.equal(await page.locator('#cn-console-testcase').getAttribute('aria-labelledby'), 'cn-console-tab-testcase');
            assert.equal(await page.locator('.cn-results').isVisible(), true);
            await testcaseTab.click();
            assert.equal(await testcaseTab.getAttribute('aria-selected'), 'true');
            assert.equal(await page.locator('.cn-results').isVisible(), false, 'result panel hides on Testcase tab');
            assert.equal(await page.locator('.cn-custom-panel').isVisible(), true, 'custom panel shows on Testcase tab');
            await testcaseTab.focus();
            await page.keyboard.press('ArrowRight');
            assert.equal(await resultTab.getAttribute('aria-selected'), 'true', 'arrow keys move console tab selection');
            assert.equal(await page.locator('.cn-results').isVisible(), true);

            const drawerBtn = page.locator('[data-action="open-problem-drawer"]');
            await drawerBtn.click();
            const overlay = page.locator('.cn-drawer-overlay');
            await overlay.waitFor({ state: 'visible' });
            const search = page.locator('.cn-drawer-panel input[type=search]');
            assert.equal(await search.evaluate((node) => document.activeElement === node), true, 'drawer focuses search input');
            assert.equal(await page.locator('#cn-main').getAttribute('inert'), '', 'workspace background is inert while drawer open');
            assert.equal(await page.evaluate(() => document.body.classList.contains('cn-modal-open')), true, 'drawer locks background scroll');
            assert.equal(await page.locator('.cn-drawer-panel').getAttribute('aria-labelledby'), 'cn-drawer-title', 'drawer dialog is labelled by its visible heading');
            assert.equal(await page.locator('#cn-drawer-list').getAttribute('role'), 'tabpanel');
            const activeTrack = page.locator('.cn-drawer-track[aria-selected="true"]');
            const beforeTrack = await activeTrack.textContent();
            await activeTrack.focus();
            await page.keyboard.press('ArrowRight');
            assert.notEqual(await page.locator('.cn-drawer-track[aria-selected="true"]').textContent(), beforeTrack);
            assert.equal(await page.locator('.cn-drawer-track[tabindex="0"]').count(), 1, 'single roving tab stop in drawer tracks');
            assert.equal(
                await page.locator('#cn-drawer-list').getAttribute('aria-labelledby'),
                await page.locator('.cn-drawer-track[aria-selected="true"]').getAttribute('id'),
                'drawer tabpanel is labelled by the active tab',
            );
            await page.locator('.cn-drawer-track').first().click();
            await search.fill('Tìm ngưỡng đầu tiên');
            const firstItem = page.locator('.cn-drawer-item').first();
            await firstItem.waitFor();
            assert.equal(await firstItem.getAttribute('data-drawer-problem'), '8');
            assert.match(await firstItem.textContent(), /Đã giải|Đã thử|Chưa làm/);
            await page.keyboard.press('Escape');
            await overlay.waitFor({ state: 'hidden' });
            assert.equal(await page.locator('#cn-main').getAttribute('inert'), null, 'background inert restored after drawer close');
            assert.equal(await page.evaluate(() => document.body.classList.contains('cn-modal-open')), false, 'drawer releases background scroll lock');
            assert.equal(await drawerBtn.evaluate((node) => document.activeElement === node), true, 'focus returns to drawer trigger');
        } finally {
            await page.close();
        }
    });

    await check('custom run matching a public sample renders two-pane diff + pass chip; submit keeps hidden-test protection', async () => {
        state.customDiffFixtureMode = true;
        const page = await openPage(desktop, '/problems/8');
        try {
            await page.getByRole('combobox', { name: 'Dữ liệu để chạy', exact: true }).selectOption('custom');
            const input = page.getByRole('textbox', { name: 'Dữ liệu tùy chọn', exact: true });
            await input.fill(stringifyJson(algoManifest.samples[0].input));
            await page.getByRole('button', { name: '▷ Chạy tùy chọn', exact: true }).click();
            const diff = page.locator('.cn-diff');
            await diff.waitFor();
            assert.equal(await diff.locator('.cn-diff-pane').count(), 2, 'two-pane expected/actual diff');
            assert((await diff.locator('.cn-diff-pane').first().textContent()).includes('Kỳ vọng'));
            assert.ok((await diff.locator('.cn-diff-pane').first().locator('div').count()) >= 1, 'diff rows rendered');
            const chip = page.locator('.cn-sample-chips span');
            assert.equal(await chip.count(), 1);
            const chipText = await chip.textContent();
            assert(chipText.includes('Ví dụ 1') && chipText.includes('✓'), `sample chip must pass, got "${chipText}"`);
            // Submit path never leaks hidden test data.
            state.algoSuccessMockMode = true;
            await page.getByRole('button', { name: 'Nộp bài →', exact: true }).click();
            await page.locator('.cn-verdict').filter({ hasText: /^AC$/ }).waitFor();
            await page.getByText('Dữ liệu của bộ test ẩn được bảo vệ.', { exact: true }).waitFor();
            assert.equal(await page.locator('.cn-diff').count(), 0, 'diff viewer only for run records, never submit');
            await noOverflow(page);
            await page.close();
        } finally {
            state.customDiffFixtureMode = false;
            state.algoSuccessMockMode = false;
            await page.close().catch(() => {});
        }
    });

    await check('judging stepper walks Queued -> Running -> Finished on a fixture-gated submission', async () => {
        state.pendingMode = true;
        const hold = (state.stepperHold = responseDelay());
        const page = await openPage(desktop, '/problems/8');
        try {
            await page.getByRole('textbox', { name: 'Mã nguồn lời giải' }).fill('# stepper draft' + String.fromCharCode(10));
            await page.getByRole('button', { name: '▷ Chạy mẫu', exact: true }).click();
            const stepper = page.locator('ol.cn-stepper');
            await stepper.waitFor();
            // The first poll is held, so the Queued step is observable deterministically.
            await waitForFixture(hold.entered, 'first poll hold');
            await stepper.locator('li[data-step="active"]').filter({ hasText: '1. Chờ chấm' }).waitFor();
            assert.equal(await stepper.locator('li').count(), 3);
            hold.release();
            await stepper.locator('li[data-step="active"]').filter({ hasText: '2. Đang chấm' }).waitFor();
            assert.equal(await page.locator('.cn-verdict').textContent(), 'running');
            state.pendingMode = false;
            await page.locator('.cn-verdict').filter({ hasText: /^AC$/ }).waitFor();
            const steps = stepper.locator('li');
            assert.deepEqual(await steps.allTextContents(), ['1. Chờ chấm', '2. Đang chấm', '3. Hoàn tất']);
            assert.deepEqual(await steps.evaluateAll((lis) => lis.map((li) => li.dataset.step)), ['done', 'done', 'active']);
            await page.close();
        } finally {
            state.stepperHold?.release();
            state.stepperHold = null;
            state.pendingMode = false;
            await page.close().catch(() => {});
        }
    });
    await check('resume-after-reload re-attaches a running submission and lands the final verdict', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        await context.addInitScript(() => localStorage.setItem('codenavi.toured', '1'));
        state.resumeMockMode = true;
        state.pendingMode = true;
        try {
            const page = await openPage(context, '/problems/8');
            await page.getByRole('textbox', { name: 'Mã nguồn lời giải' }).fill('# resume draft\n');
            await page.getByRole('button', { name: '▷ Chạy mẫu', exact: true }).click();
            await page.locator('.cn-verdict').filter({ hasText: /^running$/ }).waitFor();
            const pollsBefore = state.polls;
            await page.reload();
            await page.locator('#cn-account').filter({ hasText: 'Dev Engineer' }).waitFor();
            await page.locator('ol.cn-stepper li[data-step="active"]').filter({ hasText: '2. Đang chấm' }).waitFor();
            const deadline = Date.now() + 8000;
            while (state.polls <= pollsBefore && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
            assert(state.polls > pollsBefore, 'polling must resume after reload');
            state.pendingMode = false;
            await page.locator('.cn-verdict').filter({ hasText: /^AC$/ }).waitFor();
            await page.locator('ol.cn-stepper li[data-step="active"]').filter({ hasText: '3. Hoàn tất' }).waitFor();
            await page.close();
        } finally {
            state.pendingMode = false;
            state.resumeMockMode = false;
            await context.close();
        }
    });

    await check('canvas: drag persists layout + restores after reload, unwire removes edge, wheel zoom changes zoom%, minimap, keyboard select+nudge', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        await context.addInitScript(() => localStorage.setItem('codenavi.toured', '1'));
        try {
            const page = await openPage(context, '/problems/41');
            await page.locator('.cn-sd-workbench').waitFor();
            const layoutKeyOf = () => page.evaluate(() => Object.keys(localStorage).find((k) => k.endsWith(':layout')) || null);
            const readApp = async () => {
                const k = await layoutKeyOf();
                return k ? page.evaluate((key) => JSON.parse(localStorage.getItem(key))?.app ?? null, k) : null;
            };
            assert.equal(await page.locator('.cn-sd-minimap').count(), 1, 'minimap exists');
            await page.locator('.cn-sd-minimap rect').first().waitFor();
            // Wheel zoom changes the zoom% indicator and persists the view transform.
            const stage = page.locator('.cn-sd-stage');
            await stage.scrollIntoViewIfNeeded();
            const zoomLbl = page.locator('.cn-sd-zoom-label');
            assert.equal((await zoomLbl.textContent()).trim(), '100%');
            const stageBox = await stage.boundingBox();
            await page.mouse.move(stageBox.x + stageBox.width / 2, stageBox.y + Math.min(stageBox.height / 2, 980 - stageBox.y));
            await page.mouse.wheel(0, -300);
            await page.waitForFunction(() => document.querySelector('.cn-sd-zoom-label').textContent.trim() !== '100%');
            assert(Number.parseInt(await zoomLbl.textContent(), 10) > 100, 'wheel up zooms in past 100%');
            const viewKey = await page.evaluate(() => Object.keys(localStorage).find((k) => k.endsWith(':layout:view')));
            assert(viewKey, 'view transform persisted under <draft>:layout:view');
            assert(JSON.parse(await page.evaluate((k) => localStorage.getItem(k), viewKey)).scale > 1);
            // Mouse drag of a node changes its position and persists to the layout key.
            const app = page.locator('.cn-sd-node[data-node-id="app"]');
            await app.scrollIntoViewIfNeeded();
            await app.waitFor();
            const before = await readApp();
            const nb = await app.boundingBox();
            assert(nb.y >= 0 && nb.y + nb.height <= 1000, 'node card must be inside the viewport after scroll: ' + JSON.stringify(nb));
            await page.mouse.move(nb.x + nb.width / 2, nb.y + nb.height / 2);
            await page.mouse.down();
            for (let i = 1; i <= 8; i++) await page.mouse.move(nb.x + nb.width / 2 + i * 12, nb.y + nb.height / 2 + i * 8);
            await page.mouse.up();
            const afterDrag = await readApp();
            assert(afterDrag, 'layout key persisted after drag');
            assert(before == null || afterDrag.x !== before.x || afterDrag.y !== before.y, 'mouse drag must move the node');
            await page.reload();
            await page.locator('#cn-account').filter({ hasText: 'Dev Engineer' }).waitFor();
            await page.locator('.cn-sd-workbench').waitFor();
            assert.deepEqual(await readApp(), afterDrag, 'node position restored from the layout key after reload');
            const leftPct = Number.parseFloat(await page.locator('.cn-sd-node[data-node-id="app"]').evaluate((n) => n.style.left));
            assert(Math.abs(leftPct - (afterDrag.x / 860) * 100) < 0.001, 'card left% matches the persisted layout position');
            // Wire app -> dns_1, then unwire via the inspector button.
            await page.locator('.cn-sd-comp-btn[data-component="dns_cdn"]').click();
            await page.locator('.cn-sd-node[data-node-id="dns_1"]').waitFor();
            await page.locator('.cn-sd-node[data-node-id="app"] .cn-sd-port.out').click();
            await page.locator('.cn-sd-wiring-hint').waitFor();
            // Auto-layout may park the new node at the stage edge where Playwright's
            // actionability check sees the workspace container; the port is a plain
            // onclick target, so dispatch the click on the element itself.
            await page.locator('.cn-sd-node[data-node-id="dns_1"] .cn-sd-port.in').dispatchEvent('click');
            await page.locator('path[data-edge="app->dns_1"]').waitFor();
            await page.locator('.cn-sd-node[data-node-id="app"]').click();
            await page.getByRole('button', { name: 'Ngắt nối app → dns_1', exact: true }).click();
            await page.waitForFunction(() => document.querySelectorAll('path[data-edge="app->dns_1"]').length === 0);
            // Keyboard: focus node, Enter selects, ArrowRight nudges (+8px, persisted).
            const app2 = page.locator('.cn-sd-node[data-node-id="app"]');
            await app2.focus();
            await page.keyboard.press('Enter');
            await page.waitForFunction(() => document.querySelector('.cn-sd-node[data-node-id="app"]')?.classList.contains('selected'));
            const x0 = (await readApp()).x;
            await page.keyboard.press('ArrowRight');
            await page.waitForFunction((x) => {
                const k = Object.keys(localStorage).find((kk) => kk.endsWith(':layout'));
                return JSON.parse(localStorage.getItem(k)).app.x === x + 8;
            }, x0);
            await noOverflow(page);
            await page.close();
        } finally {
            await context.close();
        }
    });
    await check('canvas wire studio: Wire Tool, 6 wire kinds, Wire Inspector retype/reverse/DAG guard, clone node & Undo/Redo', async () => {
        const page = await openPage(desktop, '/problems/41');
        try {
            await page.locator('.cn-sd-workbench').waitFor();
            // Add Redis cache and switch to Wire Tool + Fallback wire kind.
            await page.locator('.cn-sd-comp-btn[data-component="redis_cache"]').click();
            await page.locator('.cn-sd-node[data-node-id="redis_1"]').waitFor();
            await page.locator('button[data-tool="wire"]').click();
            assert.equal(await page.locator('button[data-tool="wire"]').getAttribute('aria-pressed'), 'true');
            await page.locator('select[data-action="wire-kind"]').selectOption('fallback');

            // Click app -> redis_1 to create a fallback failover wire.
            await page.locator('.cn-sd-node[data-node-id="app"]').dispatchEvent('pointerdown', { button: 0 });
            await page.locator('.cn-sd-node[data-node-id="redis_1"]').dispatchEvent('pointerdown', { button: 0 });
            await page.locator('path.cn-sd-edge[data-edge="app->redis_1"][data-edge-kind="fallback"]').waitFor();
            // Verify midpoint SVG pill text AND Wire Inspector SVG swatch lines actually render!
            assert.equal(
                (await page.locator('.cn-sd-edge-label.is-kind-fallback text').first().textContent())?.trim(),
                'Failover',
            );
            assert.ok(
                await page.locator('[data-edge-kind-option="async"] svg line').count() === 1,
                'Wire Inspector SVG swatches must render their stroke line',
            );
            // Wire Inspector opens automatically for the new edge.
            await page.locator('[data-edge-kind-option="async"]').click();
            await page.locator('path.cn-sd-edge[data-edge="app->redis_1"][data-edge-kind="async"]').waitFor();
            assert.equal(
                (await page.locator('.cn-sd-edge-label.is-kind-async text').first().textContent())?.trim(),
                'Async',
            );

            // Reverse wire flips app->redis_1 to redis_1->app, then reverse back!
            await page.locator('button[data-action="reverse-edge"]').click();
            await page.locator('path.cn-sd-edge[data-edge="redis_1->app"][data-edge-kind="async"]').waitFor();
            await page.locator('button[data-action="reverse-edge"]').click();
            await page.locator('path.cn-sd-edge[data-edge="app->redis_1"][data-edge-kind="async"]').waitFor();

            // Verify Topology JSON encodes kind: "async".
            await page.locator('button[data-action="toggle-json"]').click();
            const parsed1 = JSON.parse(await page.getByRole('textbox', { name: 'Topology JSON' }).inputValue());
            assert.ok(parsed1.edges.some((e) => e.from === 'app' && e.to === 'redis_1' && e.kind === 'async'));

            // Delete wire -> Undo restores it -> Redo removes it.
            await page.locator('button[data-action="delete-edge"]').click();
            await page.waitForFunction(() => document.querySelectorAll('path[data-edge="app->redis_1"]').length === 0);
            await page.locator('button[data-action="undo"]').click();
            await page.locator('path.cn-sd-edge[data-edge="app->redis_1"][data-edge-kind="async"]').waitFor();
            await page.locator('button[data-action="redo"]').click();
            await page.waitForFunction(() => document.querySelectorAll('path[data-edge="app->redis_1"]').length === 0);

            // Switch back to Select mode and verify Node Clone creates redis_2 and updates budget.
            await page.locator('button[data-tool="select"]').click();
            await page.locator('.cn-sd-node[data-node-id="redis_1"]').click();
            await page.locator('button[data-action="duplicate-node"]').click();
            await page.locator('.cn-sd-node[data-node-id="redis_2"]').waitFor();

            // DAG cycle guard blocks db -> ingress on starter topology.
            await page.locator('button[data-tool="wire"]').click();
            await page.locator('.cn-sd-node[data-node-id="db"]').dispatchEvent('pointerdown', { button: 0 });
            await page.locator('.cn-sd-node[data-node-id="ingress"]').dispatchEvent('pointerdown', { button: 0 });
            await page.locator('.cn-sd-feedback').filter({ hasText: /vòng lặp|cycle/i }).waitFor();
            await noOverflow(page);
            await page.close();
        } finally {
            await page.close().catch(() => {});
        }
    });
    await check('game level 95: Mission Brief, Prev/Next nav, Preflight Coach, Live Tick HUD, Node Health & Draft Persistence', async () => {
        const page = await openPage(desktop, '/game/level/95');
        try {
            await page.locator('.cn-game-brief').waitFor();
            assert.match(await page.locator('.cn-game-brief-body').textContent(), /webhook/i);
            assert.ok((await page.locator('.cn-game-level-nav a').count()) >= 1, 'campaign prev/next nav links must render');
            // Starter topology for #95 has immediate retry + DB pool risk.
            assert.ok((await page.locator('[data-preflight-id="IMMEDIATE_RETRY_RISK"]').count()) === 1, 'preflight must flag immediate retry');
            assert.ok((await page.locator('[data-preflight-id="DB_POOL_RISK"]').count()) === 1, 'preflight must flag DB pool risk');

            // Add an unconnected Redis cache -> orphan badge + preflight pill.
            await page.locator('.cn-sd-comp-btn[data-component="redis_cache"]').click();
            await page.locator('.cn-sd-node[data-node-id="redis_1"].is-orphan').waitFor();
            assert.ok((await page.locator('[data-preflight-id="ORPHAN_NODES"]').count()) === 1, 'preflight must flag orphan nodes');

            // Reload preserves the draft topology, then Reset Starter clears it.
            await page.reload();
            await page.locator('.cn-sd-node[data-node-id="redis_1"]').waitFor();
            await page.getByRole('button', { name: /Khôi phục mẫu đầu|Reset starter/ }).click();
            await page.waitForFunction(() => !document.querySelector('.cn-sd-node[data-node-id="redis_1"]'));

            // Run simulation -> live HUD, SLA pass/fail pills, Node Health breakdown, scrubber sync & node focus.
            await page.locator('[data-action="game-run"]').click();
            await page.locator('.cn-sd-stamp').first().waitFor({ timeout: 25000 });
            await page.locator('.cn-sd-live-hud').waitFor();
            await page.locator('.cn-sd-node-health').waitFor();
            assert.ok(
                (await page.locator('.cn-sd-sla-pill.is-pass, .cn-sd-sla-pill.is-fail').count()) >= 4,
                'SLA scorecard pills must show live pass/fail state after run',
            );
            const scrubber = page.locator('.cn-sd-scrubber');
            await scrubber.fill('0');
            await scrubber.dispatchEvent('input');
            assert.match(await page.locator('.cn-sd-live-hud-text').textContent(), /Tick 1\//);
            const firstHealthRow = page.locator('.cn-sd-health-row').first();
            const targetNodeId = await firstHealthRow.getAttribute('data-health-node');
            await firstHealthRow.click();
            await page.waitForFunction(
                (id) => document.querySelector(`.cn-sd-node[data-node-id="${id}"]`)?.classList.contains('selected'),
                targetNodeId,
            );
            await noOverflow(page);
            await page.close();
        } finally {
            await page.close().catch(() => {});
        }
    });
    await check('pattern studio: Play auto-advances the stepper then pause freezes it; UML node Enter activates', async () => {
        const page = await openPage(desktop, '/problems/62');
        try {
            await page.locator('button[data-left-tab="arch"]').click();
            await page.locator('.cn-ps-uml-svg').waitFor();
            const umlNode = page.locator('.cn-ps-uml-node[data-uml-node="PricingStrategy"]');
            await umlNode.focus();
            await page.keyboard.press('Enter');
            await page.waitForFunction(() => document.querySelector('.cn-ps-uml-node[data-uml-node="PricingStrategy"]')?.classList.contains('selected'));
            assert((await page.locator('.cn-ps-uml-detail').textContent()).includes('PricingStrategy'));
            const readout = page.locator('.cn-ps-seq-readout');
            assert((await readout.textContent()).includes('Bước 1/3'));
            // prev/play/next controls; the middle button toggles and relabels itself.
            const playBtn = page.locator('.cn-ps-seq-controls .cn-button').nth(1);
            assert.equal(await playBtn.textContent(), '▶ Phát');
            await playBtn.click();
            await readout.filter({ hasText: 'Bước 2/3' }).waitFor();
            assert.equal(await playBtn.getAttribute('aria-pressed'), 'true');
            assert.equal(await playBtn.textContent(), '⏸ Tạm dừng');
            await playBtn.click();
            assert.equal(await playBtn.getAttribute('aria-pressed'), 'false');
            const frozen = await readout.textContent();
            await page.waitForTimeout(1300); // bounded: one play interval is 1100ms
            assert.equal(await readout.textContent(), frozen, 'pause must freeze auto-advance');
            await noOverflow(page);
            await page.close();
        } finally {
            await page.close().catch(() => {});
        }
    });
    await check('contest freeze banner + post-freeze submit leaves the public score cell unchanged; detail tabs arrow-navigable; back link', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        await context.addInitScript(() => localStorage.setItem('codenavi.toured', '1'));
        try {
            const page = await openPage(context, '');
            const now = Date.now();
            const iso = (ms) => new Date(ms).toISOString();
            const title = 'E2E Freeze ' + now;
            const created = await page.evaluate(async (payload) => {
                const s = await fetch('/codenavi/api/v1/session').then((r) => r.json());
                const res = await fetch('/codenavi/api/v1/contests', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'X-CodeNavi-CSRF': s.csrfToken },
                    body: JSON.stringify(payload),
                });
                return { status: res.status, body: await res.json() };
            }, {
                title,
                problemIds: [8, 9],
                startAt: iso(now - 2 * 3600e3),
                endAt: iso(now + 2 * 3600e3),
                freezeAt: iso(now - 60e3),
                penaltyMinutes: 20,
            });
            assert.equal(created.status, 201);
            const contestId = created.body.contestId;
            await app.store.collection('codenavi.contest.registrations').insertOne({
                domainId: 'default',
                contestId,
                uid: 1,
                displayName: 'Dev Engineer',
                joinedAt: new Date(now - 2 * 3600e3),
            });
            // Full record shape (publicRecord DTO requires revisionId/runtimeId/mode/
            // generation/sequence) so later GET /submissions listings stay 200.
            const recordBase = {
                domainId: 'default',
                uid: 1,
                code: 'fixture',
                status: 1,
                time: 4.5,
                memory: 12000,
            };
            const codenaviBase = (pid, createdAt) => ({
                revisionId: '00000000-0000-4000-8000-' + String(pid).padStart(12, '0'),
                runtimeId: 'javascript',
                mode: 'function',
                purpose: 'submit',
                lifecycle: 'finished',
                verdict: 'AC',
                generation: 1,
                sequence: 1,
                createdAt,
                updatedAt: createdAt,
            });
            await app.store.collection('records').insertOne({
                _id: crypto.randomUUID(),
                ...recordBase,
                pid: 8,
                codenavi: codenaviBase(8, new Date(now - 2 * 3600e3 + 30 * 60e3)), // pre-freeze AC
            });
            await app.store.collection('records').insertOne({
                _id: crypto.randomUUID(),
                ...recordBase,
                pid: 9, // second contest problem: a post-freeze AC is frozen OUT of the public cell
                codenavi: codenaviBase(9, new Date(now - 30e3)), // after freezeAt
            });
            await page.goto(origin + base + '/contests/' + contestId);
            await page.getByRole('heading', { name: title, exact: true }).waitFor();
            assert.equal(await page.locator('#cn-contest-panel-scoreboard').isHidden(), true, 'scoreboard starts hidden behind its tab');
            await page.locator('#cn-contest-tab-scoreboard').click();
            const banner = page.locator('.cn-contest-freeze');
            await banner.waitFor();
            assert((await banner.textContent()).includes('đang đóng'), 'freeze banner visible with fixture freezeAt');
            assert.equal(await page.locator('.cn-back-link').getAttribute('href'), base + '/contests', 'back link to the contest list');
            const tabOverview = page.locator('#cn-contest-tab-overview');
            await tabOverview.click();
            await tabOverview.focus();
            await page.keyboard.press('ArrowRight');
            assert.equal(await page.locator('#cn-contest-tab-problems').getAttribute('aria-selected'), 'true');
            await page.keyboard.press('End');
            assert.equal(await page.locator('#cn-contest-tab-clarifications').getAttribute('aria-selected'), 'true');
            await page.keyboard.press('Home');
            assert.equal(await tabOverview.getAttribute('aria-selected'), 'true');
            assert.equal(await page.locator('#cn-contest-panel-overview').isVisible(), true);
            assert.equal(await page.locator('#cn-contest-panel-scoreboard').isHidden(), true, 'inactive tabpanel hidden from a11y tree');
            await page.locator('#cn-contest-tab-scoreboard').click();
            assert.equal(await page.locator('#cn-contest-panel-scoreboard').isVisible(), true, 'scoreboard tabpanel activates on click');
            await page.locator('.cn-score-cell.solved').filter({ hasText: 'AC/1' }).waitFor();
            const cells = page.locator('.cn-score-cell');
            assert.equal(await cells.count(), 2, 'one score cell per contest problem');
            assert.equal(await cells.nth(0).textContent(), 'AC/1', 'pre-freeze AC counts');
            assert.equal(await cells.nth(1).textContent(), '—', 'post-freeze submit must not change the public #9 cell');
            const full = await page.evaluate(async (id) => {
                const res = await fetch('/codenavi/api/v1/contests/' + id + '/scoreboard?full=true');
                return res.json();
            }, contestId);
            assert.equal(full.frozen, false);
            assert.equal(full.rows[0].solved, 2, 'full staff projection includes the post-freeze AC');
            assert.equal(full.rows[0].problems['9'].solved, true, 'full view sees the post-freeze AC on #9');
            assert.equal(full.rows[0].problems['9'].attempts, 1);
            await noOverflow(page);
            await page.close();
        } finally {
            await context.close();
        }
    });
    await check('workspace Editorial + History left tabs switch with aria-selected', async () => {
        state.historyMockMode = true;
        const page = await openPage(desktop, '/problems/8');
        try {
            const tabs = page.locator('.cn-left-tabs [data-left-tab]');
            await tabs.first().waitFor();
            assert.equal(await tabs.count(), 3, 'Algorithm problem #8 hides the Architecture / UML tab');
            const problem = page.locator('button[data-left-tab="problem"]');
            const editorial = page.locator('button[data-left-tab="editorial"]');
            const history = page.locator('button[data-left-tab="history"]');
            assert.equal(await page.locator('button[data-left-tab="arch"]').count(), 0);
            assert.equal(await page.locator('.cn-left-tabs').getAttribute('role'), 'tablist');
            assert.ok(await page.locator('.cn-left-tabs').getAttribute('aria-label'), 'left tablist has an accessible name');
            assert.equal(await problem.getAttribute('aria-selected'), 'true');
            assert.equal(await problem.getAttribute('tabindex'), '0');
            assert.equal(await editorial.getAttribute('tabindex'), '-1');
            assert.equal(await problem.getAttribute('aria-controls'), 'cn-left-panel-problem');
            assert.equal(await page.locator('#cn-left-panel-problem').getAttribute('role'), 'tabpanel');
            assert.equal(await page.locator('#cn-left-panel-problem').getAttribute('aria-labelledby'), 'cn-left-tab-problem');
            await problem.focus();
            await page.keyboard.press('ArrowRight');
            assert.equal(await editorial.getAttribute('aria-selected'), 'true', 'ArrowRight skips hidden arch tab and moves to editorial');
            assert.equal(await page.locator('#cn-left-panel-editorial').getAttribute('role'), 'tabpanel');
            assert.equal(await page.locator('#cn-left-panel-editorial').getAttribute('aria-labelledby'), 'cn-left-tab-editorial');
            await page.keyboard.press('Home');
            assert.equal(await problem.getAttribute('aria-selected'), 'true');
            await editorial.click();
            assert.equal(await editorial.getAttribute('aria-selected'), 'true');
            assert.equal(await problem.getAttribute('aria-selected'), 'false');
            assert.equal(await page.locator('.cn-statement .cn-left-tab-pane:visible').count(), 1);
            const editorialMarkdown = page.locator('#cn-left-panel-editorial .cn-markdown');
            await editorialMarkdown.waitFor();
            assert.ok(((await editorialMarkdown.textContent()) || '').trim().length > 20, 'publicProblem must expose sanitized editorial content to the Editorial tab');
            await history.click();
            assert.equal(await history.getAttribute('aria-selected'), 'true');
            assert.equal(await page.locator('#cn-left-panel-history').getAttribute('aria-labelledby'), 'cn-left-tab-history');
            await page.locator('.cn-statement .cn-table tbody tr').first().waitFor();
            assert.equal(await page.locator('.cn-statement .cn-left-tab-pane:visible').count(), 1);
            await problem.click();
            assert.equal(await problem.getAttribute('aria-selected'), 'true');
            await page.locator('#cn-left-panel-problem .cn-markdown:visible').waitFor();
            await noOverflow(page);
            await page.close();

            const archPage = await openPage(desktop, '/problems/62');
            try {
                const archTabs = archPage.locator('.cn-left-tabs [data-left-tab]');
                await archTabs.first().waitFor();
                assert.equal(await archTabs.count(), 4, 'Design Pattern problem #62 shows the Architecture / UML tab');
                const archProblem = archPage.locator('button[data-left-tab="problem"]');
                const arch = archPage.locator('button[data-left-tab="arch"]');
                await archProblem.focus();
                await archPage.keyboard.press('ArrowRight');
                assert.equal(await arch.getAttribute('aria-selected'), 'true', 'ArrowRight moves to arch tab on #62');
                assert.equal(await archPage.locator('#cn-left-panel-arch').getAttribute('role'), 'tabpanel');
                assert.equal(await archPage.locator('#cn-left-panel-arch').getAttribute('aria-labelledby'), 'cn-left-tab-arch');
                await noOverflow(archPage);
            } finally {
                await archPage.close().catch(() => {});
            }
        } finally {
            state.historyMockMode = false;
            await page.close().catch(() => {});
        }
    });

    await check('Ctrl+K palette opens on catalog + workspace, inert in text inputs, fuzzy "#8" ranks problem 8 first, Enter navigates, recents recorded', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        await context.addInitScript(() => localStorage.setItem('codenavi.toured', '1'));
        try {
            const page = await openPage(context, '');
            await page.locator('.cn-table tbody tr').first().waitFor();
            await page.keyboard.press('Control+k');
            const palette = page.locator('#cn-palette');
            await palette.waitFor({ state: 'visible' });
            assert.equal(await palette.getAttribute('data-open'), 'true');
            assert.equal(await page.evaluate(() => document.activeElement.classList.contains('cn-palette-input')), true, 'palette input focused');
            assert.equal(await page.locator('#cn-main').getAttribute('inert'), '', 'palette makes the app shell inert');
            assert.equal(await page.evaluate(() => document.body.classList.contains('cn-modal-open')), true, 'palette locks background scroll');
            assert.equal(await palette.locator('.cn-modal').getAttribute('aria-labelledby'), 'cn-palette-title', 'palette dialog is labelled');
            await page.keyboard.type('#8');
            await page.waitForFunction(() => (document.querySelector('.cn-palette-item .cn-palette-label')?.textContent || '').trim().startsWith('#8'));
            const firstLabel = await page.locator('.cn-palette-item.active .cn-palette-label').textContent();
            assert(firstLabel.trim().startsWith('#8'), `fuzzy "#8" must rank #8 first, got "${firstLabel}"`);
            await page.keyboard.press('Enter');
            await page.waitForURL(/\/codenavi\/problems\/8$/);
            await page.locator('.cn-workspace').waitFor();
            assert.equal(await palette.getAttribute('data-open'), 'false');
            assert.equal(await page.locator('#cn-main').getAttribute('inert'), null, 'palette clears inert after navigation');
            assert.equal(await page.evaluate(() => document.body.classList.contains('cn-modal-open')), false, 'palette releases scroll lock');
            const recents = await page.evaluate(() => JSON.parse(localStorage.getItem('codenavi.recents') || '[]'));
            assert(recents.some((r) => r.kind === 'problem' && r.id === 8), 'codenavi.recents must record the visited problem');
            await page.keyboard.press('Control+k');
            await palette.waitFor({ state: 'visible' });
            assert.equal(await page.locator('#cn-main').getAttribute('inert'), '', 'palette re-locks the workspace');
            await page.keyboard.press('Escape');
            await palette.waitFor({ state: 'hidden' });
            assert.equal(await page.locator('#cn-main').getAttribute('inert'), null, 'palette Escape restores workspace');
            assert.equal(await page.evaluate(() => document.body.classList.contains('cn-modal-open')), false, 'palette Escape releases scroll lock');
            await page.getByRole('textbox', { name: 'Mã nguồn lời giải' }).focus();
            await page.keyboard.press('Control+k');
            assert.equal(await palette.getAttribute('data-open'), 'false', 'palette must not open from the editor');
            await page.getByRole('combobox', { name: 'Dữ liệu để chạy', exact: true }).selectOption('custom');
            await page.getByRole('textbox', { name: 'Dữ liệu tùy chọn', exact: true }).focus();
            await page.keyboard.press('Control+k');
            assert.equal(await palette.getAttribute('data-open'), 'false', 'palette must not open from the custom input');
            await page.locator('#cn-cmdk').click();
            await palette.waitFor({ state: 'visible' });
            assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#cn-palette')).position), 'fixed');
            await noOverflow(page);
            await page.keyboard.press('Escape');
            await palette.waitFor({ state: 'hidden' });
            // Recommended-problem command navigates away from the current problem.
            await page.keyboard.press('Control+k');
            await palette.waitFor({ state: 'visible' });
            await page.keyboard.type('đề xuất');
            await page.waitForFunction(() =>
                (document.querySelector('.cn-palette-item.active .cn-palette-label')?.textContent || '').includes('Mở bài tập được đề xuất'),
            );
            await page.keyboard.press('Enter');
            await page.waitForFunction(() => /\/codenavi\/problems\/\d+$/.test(location.pathname) && !/\/codenavi\/problems\/8$/.test(location.pathname));
            await page.locator('.cn-workspace').waitFor();
            await page.close();
        } finally {
            await context.close();
        }
    });

    await check('"?" opens the shortcut overlay and Esc closes it', async () => {
        const page = await openPage(desktop, '');
        try {
            await page.locator('.cn-table tbody tr').first().waitFor();
            await page.keyboard.press('?');
            const overlay = page.locator('#cn-shortcuts');
            await overlay.waitFor({ state: 'visible' });
            assert.equal(await overlay.getAttribute('data-open'), 'true');
            await page.getByRole('heading', { name: 'Phím tắt', exact: true }).waitFor();
            assert((await page.locator('.cn-shortcut-row').count()) >= 5, 'shortcut rows listed');
            assert.equal(await page.locator('#cn-main').getAttribute('inert'), '', 'shortcut map makes app shell inert');
            assert.equal(await page.evaluate(() => document.body.classList.contains('cn-modal-open')), true, 'shortcut map locks background scroll');
            assert.equal(await overlay.locator('.cn-modal').getAttribute('aria-labelledby'), 'cn-shortcuts-title');
            assert.equal(await page.locator('.cn-shortcut-keys').first().getAttribute('aria-hidden'), null, 'shortcut keys are exposed to assistive tech');
            await page.keyboard.press('Escape');
            await overlay.waitFor({ state: 'hidden' });
            assert.equal(await overlay.getAttribute('data-open'), 'false');
            assert.equal(await page.locator('#cn-main').getAttribute('inert'), null, 'shortcut map restores app shell');
            assert.equal(await page.evaluate(() => document.body.classList.contains('cn-modal-open')), false, 'shortcut map releases scroll lock');
            await page.close();
        } finally {
            await page.close().catch(() => {});
        }
    });

    await check('onboarding tour starts for a zero-submission account, sets codenavi.toured and never returns', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        try {
            let page = await openPage(context, '');
            await page.evaluate(async () => {
                const s = await fetch('/codenavi/api/v1/session').then((r) => r.json());
                await fetch('/codenavi/api/v1/dev/role', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'X-CodeNavi-CSRF': s.csrfToken },
                    body: JSON.stringify({ role: 'learner', id: 29, name: 'Học viên Mới' }),
                });
            });
            await page.close();
            page = await openPage(context, '', 'Học viên Mới');
            // The pre-switch load ran as Dev Engineer (who has real submissions), which
            // silently sets codenavi.toured — clear it so the learner boot can start the tour.
            await page.evaluate(() => localStorage.removeItem('codenavi.toured'));
            await page.reload();
            await page.locator('#cn-account').filter({ hasText: 'Học viên Mới' }).waitFor();
            await page.locator('.cn-table tbody tr').first().waitFor();
            const card = page.locator('#cn-tour .cn-tour-card');
            await card.waitFor({ state: 'visible' });
            assert.equal(await page.locator('.cn-tour-progress').textContent(), '1/4');
            assert.equal(await page.locator('#cn-tour-title').textContent(), 'Bắt đầu nhanh với CodeNavi');
            assert.equal(await card.evaluate((node) => node.contains(document.activeElement)), true, 'tour moves keyboard focus into its dialog card');
            assert.equal(await page.evaluate(() => localStorage.getItem('codenavi.toured')), null, 'not set until dismissed');
            await page.getByRole('button', { name: 'Bỏ qua', exact: true }).click();
            await card.waitFor({ state: 'hidden' });
            assert.equal(await page.evaluate(() => localStorage.getItem('codenavi.toured')), '1');
            await page.reload();
            await page.locator('#cn-account').filter({ hasText: 'Học viên Mới' }).waitFor();
            await page.locator('.cn-table tbody tr').first().waitFor();
            assert.equal(await page.locator('#cn-tour').count(), 0, 'tour must never return once toured');
            await page.close();
        } finally {
            await context.close();
        }
    });

    await check('profile strip renders streak + badges on /history and /leaderboard', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        await context.addInitScript(() => localStorage.setItem('codenavi.toured', '1'));
        state.historyMockMode = true;
        try {
            const page = await openPage(context, '/history');
            const strip = page.locator('.cn-profile-strip');
            await strip.waitFor();
            assert.equal(await strip.locator('.cn-strip-stat').count(), 5);
            assert.equal(await strip.locator('.cn-badge').count(), 4);
            assert.equal(await strip.locator('.cn-badge[data-badge="first-ac"]').getAttribute('data-earned'), 'true');
            assert.match((await strip.locator('.cn-strip-stat strong').first().textContent()) || '', /🔥 \d+/);
            await noOverflow(page);
            const stripRequests = [];
            page.on('request', (request) => {
                const url = new URL(request.url());
                if (
                    url.pathname === `${base}/api/v1/submissions` ||
                    url.pathname === `${base}/api/v1/problems` ||
                    (url.pathname === `${base}/api/v1/leaderboard` && url.searchParams.get('limit') === '100')
                ) {
                    stripRequests.push(`${url.pathname}${url.search}`);
                }
            });
            // In-place navigation keeps the page module/cache alive (a full reload would reset it).
            await page.locator('.cn-nav a[data-nav="leaderboard"]').click();
            await page.locator('.cn-leaderboard-section .cn-strip-stat').first().waitFor();
            assert.equal(await strip.locator('.cn-badge').count(), 4);
            assert.deepEqual(
                stripRequests,
                [],
                `profile strip must reuse its session cache across History/Leaderboard, got ${stripRequests.join(', ')}`,
            );
            await noOverflow(page);
            await page.close();
        } finally {
            state.historyMockMode = false;
            await context.close();
        }
    });

    await check('author split preview renders markdown safely (one table, https-only link, zero script/img/svg/on*)', async () => {
        const page = await openPage(desktop, '/author');
        await page.locator('.cn-file-picker').waitFor();
        assert.equal(await page.locator('.cn-file-picker input[type=file]').count(), 1, 'accessible file input stays in the DOM');
        assert.equal(await page.locator('.cn-author-page .cn-author-toolbar').count(), 1, 'authoring toolbar card is present');
        try {
            await page.locator('form.cn-form').waitFor();
            const viTab = page.locator('#cn-author-tab-vi');
            const enTab = page.locator('#cn-author-tab-en');
            await viTab.waitFor();
            assert.equal(await viTab.getAttribute('aria-controls'), 'cn-author-panel-vi');
            assert.equal(await enTab.getAttribute('aria-controls'), 'cn-author-panel-en');
            await viTab.focus();
            await page.keyboard.press('ArrowRight');
            assert.equal(await enTab.getAttribute('aria-selected'), 'true');
            assert.equal(await page.locator('#cn-author-panel-en').isVisible(), true);
            assert.equal(await page.evaluate(() => document.activeElement?.id), 'cn-author-tab-en');
            await page.keyboard.press('Home');
            assert.equal(await viTab.getAttribute('aria-selected'), 'true');
            assert.equal(await page.locator('#cn-author-panel-vi').isVisible(), true);
            const stmt = page.getByRole('textbox', { name: 'Mô tả tiếng Việt', exact: true });
            await stmt.fill(
                '# Xem trước\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n[an toàn](https://example.com/x) và [độc](javascript:alert(1))\n\n<script>window.__authorInjected=true</script>',
            );
            const preview = page.locator('.cn-author-preview');
            await preview.locator('table.cn-table').waitFor();
            assert.equal(await preview.locator('table.cn-table').count(), 1);
            assert.equal(await preview.locator('table.cn-table thead th').count(), 2);
            assert.equal(await preview.locator('table.cn-table tbody tr').count(), 1);
            const link = preview.locator('a');
            assert.equal(await link.count(), 1);
            assert.equal(await link.getAttribute('href'), 'https://example.com/x');
            assert.match(await link.getAttribute('rel') || '', /noopener/);
            assert.equal(await link.getAttribute('target'), '_blank');
            assert((await preview.textContent()).includes('[độc](javascript:alert(1))'));
            assert.equal(await preview.locator('script,img,svg,iframe').count(), 0);
            const onAttrs = await preview.evaluate((node) => [...node.querySelectorAll('*')].flatMap((n) => [...n.attributes].map((a) => a.name)).filter((n) => n.startsWith('on')));
            assert.deepEqual(onAttrs, []);
            assert.equal(await page.evaluate(() => window.__authorInjected), undefined);
            assert.equal(await page.locator('.cn-author-split .cn-split-separator').count(), 1, 'author split pane separator present');
            await noOverflow(page);
            await page.close();
        } finally {
            await page.close().catch(() => {});
        }
    });

    await check('author unsaved draft restores after reload and discard clears local storage', async () => {
        const page = await openPage(desktop, '/author');
        try {
            await page.locator('form.cn-form').waitFor();
            await page.evaluate(() => {
                for (const key of Object.keys(localStorage)) {
                    if (key.startsWith('codenavi:author:draft:')) localStorage.removeItem(key);
                }
            });
            await page.reload();
            await page.locator('form.cn-form').waitFor();
            const title = page.getByRole('textbox', { name: 'Tên bài', exact: true });
            const statement = page.getByRole('textbox', { name: 'Mô tả tiếng Việt', exact: true });
            const draftTitle = `Bản nháp chưa lưu ${Date.now()}`;
            const draftStatement = 'Nội dung nháp sẽ khôi phục sau khi tải lại trang.';
            await title.fill(draftTitle);
            await statement.fill(draftStatement);
            await page.waitForTimeout(700);
            const stored = await page.evaluate(() =>
                Object.keys(localStorage).filter((key) => key.startsWith('codenavi:author:draft:')),
            );
            assert.ok(stored.length >= 1, 'draft is persisted under the author draft namespace');
            await page.reload();
            await page.locator('form.cn-form').waitFor();
            const banner = page.locator('.cn-author-draft-status:not([hidden])');
            await banner.waitFor();
            assert.match(await banner.locator('.cn-author-draft-message').textContent(), /khôi phục|restored/i);
            assert.equal(await page.getByRole('textbox', { name: 'Tên bài', exact: true }).inputValue(), draftTitle);
            assert.equal(await page.getByRole('textbox', { name: 'Mô tả tiếng Việt', exact: true }).inputValue(), draftStatement);
            await banner.locator('.cn-author-draft-discard').click();
            await page.waitForFunction(() => {
                const node = document.querySelector('.cn-author-draft-status');
                return !node || node.hidden;
            });
            assert.equal(await page.getByRole('textbox', { name: 'Tên bài', exact: true }).inputValue(), '');
            assert.equal(await page.getByRole('textbox', { name: 'Mô tả tiếng Việt', exact: true }).inputValue(), '');
            assert.equal(
                await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('codenavi:author:draft:')).length),
                0,
                'discard removes the stored draft',
            );
            await noOverflow(page);
        } finally {
            await page.close().catch(() => {});
        }
    });

    await check('390/768/1440 sweep over all routes with the palette open (fixed overlay, no layout push)', async () => {
        const routes = [
            ['', '.cn-catalog'],
            ['/problems/8', '.cn-workspace'],
            ['/history', '.cn-history-section'],
            ['/leaderboard', '.cn-leaderboard-section'],
            ['/contests', '.cn-contest-section'],
            ['/author', 'form.cn-form'],
            ['/problems/41', '.cn-workspace'],
            ['/problems/62', '.cn-workspace'],
        ];
        for (const [width, height] of [[390, 844], [768, 1024], [1440, 1000]]) {
            const context = await browser.newContext({
                viewport: { width, height },
                locale: 'vi-VN',
                ...(width === 390 ? { isMobile: true, deviceScaleFactor: 1 } : {}),
            });
            context.setDefaultTimeout(10000);
            await attachInterceptor(context);
            await context.addInitScript(() => localStorage.setItem('codenavi.toured', '1'));
            try {
                for (const [route, marker] of routes) {
                    const page = await openPage(context, route);
                    await page.locator(marker).first().waitFor();
                    await settleFrontend(page);
                    await page.keyboard.press('Control+k');
                    const palette = page.locator('#cn-palette');
                    await palette.waitFor({ state: 'visible' });
                    assert.equal(await palette.getAttribute('data-open'), 'true', `palette open at ${width}px on ${route || '/'}`);
                    assert.equal(
                        await page.evaluate(() => getComputedStyle(document.querySelector('#cn-palette')).position),
                        'fixed',
                        'palette must be a fixed overlay, not layout',
                    );
                    await noOverflow(page);
                    await page.keyboard.press('Escape');
                    await palette.waitFor({ state: 'hidden' });
                    await page.close();
                }
            } finally {
                await context.close();
            }
        }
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
        scope: 'Real standalone backend + modular frontend (99 seeded problems, real SysDesign + JS Pattern/Algo judges) in Chromium',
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
    await authApp.close();
}
if (failure || results.some((r) => r.status === 'fail')) process.exitCode = 1;
if (onlyFilter) {
    console.log(
        `BLOCKED: filtered run (CODENAVI_E2E_ONLY=${onlyFilter}) executed ${results.length} of ${results.length + filteredChecks} scenarios; this is not the full E2E gate.`,
    );
    if (!process.exitCode) process.exitCode = 2;
}
