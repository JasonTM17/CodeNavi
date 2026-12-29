import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const problemDirectory = fileURLToPath(new URL('../../../content/problems/', import.meta.url));
const apiPrefix = '/codenavi/api/v1';
const historyPath = apiPrefix + '/submissions';
const judgeTimeout = 160_000;
export const practiceCases = [
    [1, 'stdin_stdout', 'javascript', 'algorithms/01-warehouse-totals/problem.json'],
    [33, 'sql_query', 'postgresql', 'sql/01-paid-orders/manifest.json'],
    [65, 'design_pattern', 'javascript', 'design-patterns/01-factory-method-logistics/problem.json'],
    [80, 'system_design', 'sysdesign_sim', 'system-design/01-viral-blog-launch/problem.json'],
];
const submitPaths = {
    run: new Set([apiPrefix + '/runs', apiPrefix + '/submissions/runs']),
    submit: new Set([historyPath]),
};
const privateFields = new Set(['jobPayload', 'leaseHash', 'manifestDigest', 'privateResult', 'sourceCode']);

function localOrigin(value) {
    const parsed = new URL(value);
    assert.ok(parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1' && parsed.port &&
        !parsed.username && !parsed.password, 'browser proof requires an explicit loopback-only HTTP port');
    return parsed.origin;
}

function responseMatches(page, method, paths) {
    const origin = localOrigin(page.url());
    return (response) => {
        const url = new URL(response.url());
        return url.origin === origin && paths.has(url.pathname) && response.request().method() === method;
    };
}

function recordSelector(recordId) {
    assert.ok(typeof recordId === 'string' && /^[0-9a-f-]{36}$/i.test(recordId), 'Spring did not return a record UUID');
    return `[data-record-id="${recordId}"]`;
}

function assertNoWorkerData(value) {
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
        assert.ok(!privateFields.has(key), 'public Spring response contains worker-only data');
        assertNoWorkerData(child);
    }
}

export async function readPracticeFixtures(root = problemDirectory, includeMysql = false) {
    const directory = root instanceof URL ? fileURLToPath(root) : root;
    const cases = [...practiceCases];
    if (includeMysql) {
        const [id, mode, , path] = cases.find(([, mode]) => mode === 'sql_query');
        cases.push([id, mode, 'mysql', path]);
    }
    return Promise.all(cases.map(async ([problemId, mode, runtimeId, relativePath]) => {
        const manifest = JSON.parse(await readFile(join(directory, relativePath), 'utf8'));
        const reference = manifest.referenceSolutions?.[runtimeId];
        const mutant = manifest.mutantSolutions?.[runtimeId]?.[0];
        assert.ok(manifest.mode === mode && typeof reference === 'string' && typeof mutant === 'string',
            `missing approved browser fixtures for ${mode}`);
        return { problemId, mode, runtimeId, reference, mutant };
    }));
}

export async function withPracticeBrowser({
    url, playwrightEntry = process.env.CN_PLAYWRIGHT_ENTRY, chromePath = process.env.CN_CHROME,
}, callback) {
    const origin = localOrigin(url);
    assert.ok(playwrightEntry && isAbsolute(playwrightEntry), 'CN_PLAYWRIGHT_ENTRY must point to the installed Playwright entry');
    assert.ok(chromePath && isAbsolute(chromePath), 'CN_CHROME must point to the installed Chromium executable');
    const module = await import(pathToFileURL(playwrightEntry).href);
    const chromium = module.chromium ?? module.default?.chromium;
    assert.ok(chromium, 'Chromium automation is unavailable');
    const browser = await chromium.launch({ executablePath: chromePath, headless: true });
    try {
        const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
        let pageErrors = 0;
        page.on('pageerror', () => { pageErrors += 1; });
        await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
        const navigation = await page.goto(origin + '/codenavi/spring-local.html', { waitUntil: 'domcontentloaded' });
        assert.equal(navigation?.status(), 200, 'could not load the local Spring practice page');
        try {
            await page.locator('#spring-username').fill('browser-' + randomUUID().slice(0, 12));
            await page.locator('#spring-password').fill('Test1-' + randomUUID());
            const [registration] = await Promise.all([
                page.waitForResponse(responseMatches(page, 'POST', new Set([apiPrefix + '/auth/register']))),
                page.locator('#spring-register').click(),
            ]);
            assert.equal(registration.status(), 201, 'Spring fixture registration failed');
            const session = await registration.json();
            assert.equal(session.authenticated, true);
            assert.ok(!session.token, 'browser login unexpectedly issued a native bearer token');
        } catch (error) {
            // Playwright action errors can include the value typed into a failed field.
            const status = Number.isInteger(error?.actual) ? ` (HTTP ${error.actual})` : '';
            throw new Error('Could not register the synthetic browser account with Spring' + status);
        }
        const result = await callback(page, { chromium: browser.version() });
        assert.equal(pageErrors, 0, 'uncaught errors in the Spring practice page');
        return result;
    } finally {
        await browser.close();
    }
}

export async function createBrowserAttempt(page, fixture, intent, source) {
    assert.ok(Object.hasOwn(submitPaths, intent), 'invalid browser action');
    await page.locator('#spring-problem').selectOption(String(fixture.problemId));
    await page.locator('#spring-source').fill(source);
    const [accepted] = await Promise.all([
        page.waitForResponse(responseMatches(page, 'POST', submitPaths[intent])),
        page.locator('#spring-' + intent).click(),
    ]);
    assert.equal(accepted.status(), 202, `Spring did not accept ${fixture.mode} ${intent}`);
    const record = await accepted.json();
    assertNoWorkerData(record);
    recordSelector(record.recordId);
    return record.recordId;
}

export async function verifyBrowserAttempt(page, recordId, expectedVerdict) {
    const selector = recordSelector(recordId);
    const latest = page.locator('#spring-latest' + selector + '[data-lifecycle="finished"]');
    await latest.waitFor({ state: 'visible', timeout: judgeTimeout });
    assert.equal(await latest.getAttribute('data-verdict'), expectedVerdict, 'live UI verdict differs');

    const [history, reload] = await Promise.all([
        page.waitForResponse(responseMatches(page, 'GET', new Set([historyPath]))),
        page.reload({ waitUntil: 'domcontentloaded' }),
    ]);
    assert.equal(reload?.status(), 200, 'browser reload failed');
    assert.equal(history.status(), 200, 'Spring history could not be read using the browser session');
    const data = await history.json();
    assertNoWorkerData(data);
    assert.ok(Array.isArray(data), 'Spring history should be a list');
    const matches = data.filter((record) => record.recordId === recordId);
    assert.equal(matches.length, 1, 'reloaded Spring history should contain the record exactly once');
    assert.equal(matches[0].verdict, expectedVerdict, 'reloaded Spring verdict differs');
    assert.equal(matches[0].lifecycle, 'finished', 'reloaded Spring record is not settled');
    const row = page.locator('#spring-history ' + selector);
    await row.waitFor({ state: 'visible' });
    assert.equal(await row.getAttribute('data-verdict'), expectedVerdict, 'reloaded UI verdict differs');
    assert.equal(await row.getAttribute('data-lifecycle'), 'finished', 'reloaded UI record is not settled');
    return { recordId, verdict: expectedVerdict, reload: 'PASS' };
}

export async function runBrowserSmoke({ url, startWorker, fixtureRoot, playwrightEntry, chromePath }) {
    assert.equal(typeof startWorker, 'function', 'startWorker callback is required');
    const fixtures = await readPracticeFixtures(fixtureRoot);
    return withPracticeBrowser({ url, playwrightEntry, chromePath }, async (page, environment) => {
        const results = [];
        for (const fixture of fixtures) {
            const stop = await startWorker(fixture.mode, fixture.runtimeId);
            assert.equal(typeof stop, 'function', 'worker must provide a stop callback');
            try {
                for (const [intent, source, verdict] of [
                    ['run', fixture.reference, 'AC'],
                    ['submit', fixture.reference, 'AC'],
                    ['submit', fixture.mutant, 'WA'],
                ]) {
                    const recordId = await createBrowserAttempt(page, fixture, intent, source);
                    await verifyBrowserAttempt(page, recordId, verdict);
                    const result = { mode: fixture.mode, runtimeId: fixture.runtimeId, intent, verdict, reload: 'PASS' };
                    results.push(result);
                    console.log(JSON.stringify(result));
                }
            } finally {
                await stop();
            }
        }
        const count = await page.locator('#spring-history [data-record-id]').count();
        assert.equal(count, results.length, 'browser history should include every attempt exactly once');
        console.log(JSON.stringify({ ...environment, browser: 'PASS', attempts: results.length }));
        return { ...environment, results };
    });
}
