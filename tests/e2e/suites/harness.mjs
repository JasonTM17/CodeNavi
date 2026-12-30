/**
 * Shared E2E harness for modular browser suites (`tests/e2e/suites/{auth,catalog,ide,game,contest}.mjs`).
 * Manages the in-process standalone backend instances, Chromium launch, route interceptor,
 * fault-injection state, and `browser-report.json` serialization.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createApp } from '../../../apps/api/src/app.ts';
import { customInputDraftKey, draftKey, stringifyJson } from '../../../apps/web/src/core/state/state.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const artifacts = resolve(process.env.CODENAVI_UI_ARTIFACTS || resolve(root, 'artifacts/ui'));
const require = createRequire(import.meta.url);

export async function resolvePlaywright() {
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

export function detectBrowserExecutable() {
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

export async function createE2EHarness({ continueOnFail = false, onlyFilter = '' } = {}) {
    const { chromium } = await resolvePlaywright();

    // Start REAL standalone server with devLocal: true (seeds all 99 problems)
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
    let filteredChecks = 0;
    let failure;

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

    const desktop = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
    desktop.setDefaultTimeout(10000);
    await attachInterceptor(desktop);

    function assertCleanRun() {
        assert.deepEqual(errors, [], 'Browser application must not throw uncaught errors');
        assert(
            httpErrors.every((item) => item.expected),
            `Unexpected HTTP failures: ${JSON.stringify(httpErrors.filter((item) => !item.expected))}`,
        );
    }

    async function finalize(caughtError) {
        if (caughtError) failure = caughtError;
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
        await desktop.close().catch(() => {});
        if (browser) await browser.close();
        await app.close();
        await authApp.close();

        let exitCode = 0;
        if (failure || results.some((r) => r.status === 'fail')) exitCode = 1;
        if (onlyFilter) {
            console.log(
                `BLOCKED: filtered run (CODENAVI_E2E_ONLY=${onlyFilter}) executed ${results.length} of ${results.length + filteredChecks} scenarios; this is not the full E2E gate.`,
            );
            if (!exitCode) exitCode = 2;
        }
        return exitCode;
    }

    return {
        assert,
        app,
        authInfo,
        origin,
        base,
        browser,
        desktop,
        state,
        errors,
        resetTokens,
        emailTokens,
        algoManifest,
        sdManifest,
        dpManifest,
        dpFactoryManifest,
        ragManifest,
        customStdout,
        customResult,
        mockRevisions,
        customInputDraftKey,
        draftKey,
        stringifyJson,
        responseDelay,
        attachInterceptor,
        check,
        snapshot,
        noOverflow,
        observePage,
        openPage,
        settleFrontend,
        waitForFixture,
        assertCleanRun,
        finalize,
    };
}
