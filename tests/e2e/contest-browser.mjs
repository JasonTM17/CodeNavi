/**
 * Bounded Chromium pass for the contest screens against the CURRENT markup:
 * modal-based creation (details > summary opens a role=dialog), register flow,
 * tabbed detail (overview/problems/scoreboard/clarifications), back link, and the
 * replay-safe ACM projection rendered as `.cn-table` with `.cn-score-cell` cells.
 * One inserted AC submit proves the public board renders the solved cell under the
 * problem label column, and that hidden judge data never leaks into the page.
 */
import assert from 'node:assert/strict';

import { existsSync } from 'node:fs';

import { mkdir, writeFile } from 'node:fs/promises';

import { createRequire } from 'node:module';

import { dirname, join, resolve } from 'node:path';

import { fileURLToPath, pathToFileURL } from 'node:url';

import { createApp } from '../../apps/api/src/app.ts';

import { STATUS } from '../../apps/api/src/domain/constants.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

const artifacts = resolve(root, 'artifacts/ui');

const require = createRequire(import.meta.url);

const domain = require('../../apps/api/src/domain/validation.cjs');

async function resolvePlaywright() {
    for (const candidate of ['playwright', 'playwright-core']) {
        try {
            const mod = await import(candidate);
            const pw = mod?.chromium ? mod : mod?.default?.chromium ? mod.default : null;
            if (pw) return pw;
        } catch {}
        try {
            const href = pathToFileURL(require.resolve(candidate)).href;
            const mod = await import(href);
            const pw = mod?.chromium ? mod : mod?.default?.chromium ? mod.default : null;
            if (pw) return pw;
        } catch {}
    }
    throw new Error('Playwright module not found');
}

function detectBrowserExecutable() {
    if (process.env.CODENAVI_CHROMIUM) return process.env.CODENAVI_CHROMIUM;
    const pf = process.env.PROGRAMFILES || 'C:\\Program Files';
    const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const local = process.env.LOCALAPPDATA || '';
    return [
        join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ].find((path) => existsSync(path));
}

/** datetime-local input value in Vietnam wall time (the view parses it as UTC+7). */
function wallInput(date) {
    const pad = (n) => String(n).padStart(2, '0');
    const vn = new Date(date.getTime() + 7 * 60 * 60 * 1000);
    return `${vn.getUTCFullYear()}-${pad(vn.getUTCMonth() + 1)}-${pad(vn.getUTCDate())}T${pad(vn.getUTCHours())}:${pad(vn.getUTCMinutes())}`;
}

const now = new Date();
const startAt = new Date(now.getTime() - 60 * 60 * 1000);
const endAt = new Date(now.getTime() + 2 * 60 * 60 * 1000);

process.env.CODENAVI_DEV_LOCAL = '1';

const app = createApp({ devLocal: true, port: 0, worker: false, seedProblems: false });
const manifest = {
    contractVersion: 1,
    title: 'Tổng cửa sổ',
    mode: 'stdin_stdout',
    difficulty: 'easy',
    tags: ['e2e'],
    runtimes: ['python'],
    algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
    limits: { maxSourceBytes: 10000 },
    samples: [{ input: '1 2', expected: '3' }],
    testcases: [{ id: 'hidden', input: '4 5', expected: '9', hidden: true }],
};
const digest = domain.digest(manifest);
await app.store.collection('codenavi.revisions').insertOne({
    _id: 'revision-contest-browser',
    domainId: 'default',
    problemId: 7,
    status: 'published',
    manifest,
    digest,
});
await app.store.collection('codenavi.publications').insertOne({
    domainId: 'default',
    problemId: 7,
    revisionId: 'revision-contest-browser',
});
await app.store.collection('problems').insertOne({
    domainId: 'default',
    docId: 7,
    owner: 1,
    hidden: false,
    title: manifest.title,
    tag: [],
});

const info = await app.start();
const { chromium } = await resolvePlaywright();
await mkdir(artifacts, { recursive: true });
const pageErrors = [];
const httpErrors = [];

let browser;
try {
    const executablePath = detectBrowserExecutable();
    browser = await chromium.launch({
        ...(executablePath ? { executablePath } : {}),
        headless: true,
        args: ['--no-sandbox'],
    });
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
    context.setDefaultTimeout(15000);
    const page = await context.newPage();
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('response', (response) => {
        if (response.status() >= 400) {
            httpErrors.push({ path: new URL(response.url()).pathname, status: response.status() });
        }
    });

    await page.goto(`${info.origin}/codenavi/contests`);
    await page.locator('#cn-account').filter({ hasText: 'Dev Engineer' }).waitFor();
    // The server only sets the session cookie on API responses and the app boots
    // /session + /capabilities in parallel, so the first load can pin a mismatched
    // CSRF token. One reload after the cookie is stored makes the session consistent.
    await page.reload();
    await page.locator('#cn-account').filter({ hasText: 'Dev Engineer' }).waitFor();
    await page.locator('h1').filter({ hasText: 'Contest' }).waitFor();
    await page.locator('.cn-contest-create').waitFor();

    // The bare <details> keeps only the summary trigger; the form lives in a modal.
    await page.locator('.cn-contest-create summary').click();
    const dialog = page.locator('.cn-modal-backdrop .cn-modal[role="dialog"]');
    await dialog.waitFor();
    await page.getByRole('heading', { name: 'Tạo contest ACM mới', exact: true }).waitFor();

    // Client-side validation: empty submit shows the inline field error and never POSTs.
    await page.getByRole('button', { name: 'Tạo contest', exact: true }).click();
    await page.locator('.cn-field-error', { hasText: 'Tên contest không được để trống.' }).waitFor();
    assert.equal(await dialog.count(), 1, 'invalid submit must keep the modal open');
    assert.ok(!page.url().includes('/contests/'), 'invalid submit must not navigate');

    await page.getByLabel('Tên contest', { exact: true }).fill('Weekly Cup');
    await page.getByLabel('Mã bài (phân tách bằng dấu phẩy)', { exact: true }).fill('7');
    await page.getByLabel('Bắt đầu', { exact: true }).fill(wallInput(startAt));
    await page.getByLabel('Kết thúc', { exact: true }).fill(wallInput(endAt));
    await page.getByLabel('Phạt mỗi lượt sai (phút)', { exact: true }).fill('20');
    await page.getByRole('button', { name: 'Tạo contest', exact: true }).click();

    await page.waitForURL(/\/codenavi\/contests\/[a-f0-9-]{36}$/);
    await page.locator('h1').filter({ hasText: 'Weekly Cup' }).waitFor();
    assert.equal(await dialog.count(), 0, 'modal closes after successful creation');
    await page.locator('.cn-contest-state.running').filter({ hasText: 'Đang diễn ra' }).waitFor();
    // R6 back link to the contest list.
    assert.equal(await page.locator('.cn-back-link').getAttribute('href'), '/codenavi/contests');
    // Lobby tabs: 4 tabs, arrow-key navigable.
    const tabs = page.locator('.cn-contest-tabs [role="tab"]');
    assert.equal(await tabs.count(), 4);
    const tabOverview = page.locator('#cn-contest-tab-overview');
    assert.equal(await tabOverview.getAttribute('aria-selected'), 'true');
    await tabOverview.focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.locator('#cn-contest-tab-problems').getAttribute('aria-selected'), 'true');
    await page.keyboard.press('Home');
    assert.equal(await tabOverview.getAttribute('aria-selected'), 'true');

    // Register as a learner.
    await page.evaluate(async () => {
        const session = await fetch('/codenavi/api/v1/session', { credentials: 'same-origin' }).then((res) => res.json());
        const switched = await fetch('/codenavi/api/v1/dev/role', {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
                'Content-Type': 'application/json',
                'X-CodeNavi-CSRF': session.csrfToken,
            },
            body: JSON.stringify({ role: 'learner', id: 4, name: 'Học viên' }),
        });
        if (!switched.ok) throw new Error(await switched.text());
    });
    await page.reload();
    await page.locator('#cn-account').filter({ hasText: 'Học viên' }).waitFor();
    await page.getByRole('button', { name: 'Đăng ký thi', exact: true }).click();
    await page.getByText('Đã đăng ký', { exact: true }).waitFor();

    const contestId = new URL(page.url()).pathname.split('/').pop();

    // One AC submit inside the contest window (after registration) feeds the projection.
    const acceptedAt = new Date();
    await app.store.collection('records').insertOne({
        _id: crypto.randomUUID(),
        domainId: 'default',
        pid: 7,
        uid: 4,
        code: 'print(3)',
        status: STATUS.STATUS_ACCEPTED,
        time: 4.5,
        memory: 12000,
        judgeTexts: ['secret judge text'], // must never leak into the page
        testCases: [{ expected: '9', hidden: true }],
        // Full publicRecord shape so later GET /submissions listings stay 200.
        codenavi: {
            revisionId: 'revision-contest-browser',
            runtimeId: 'python',
            mode: 'stdin_stdout',
            purpose: 'submit',
            lifecycle: 'finished',
            verdict: 'AC',
            generation: 1,
            sequence: 1,
            createdAt: acceptedAt,
            updatedAt: acceptedAt,
        },
    });
    const expectedMinutes = Math.floor((acceptedAt.getTime() - startAt.getTime()) / 60000);

    await page.reload();
    assert.equal(await page.locator('#cn-contest-panel-scoreboard').isHidden(), true, 'scoreboard tabpanel starts hidden');
    await page.locator('#cn-contest-tab-scoreboard').click();
    await page.locator('.cn-contest-section .cn-table tbody tr').waitFor();

    const table = await page.locator('.cn-contest-section .cn-table').evaluate((node) => ({
        headers: [...node.querySelectorAll('thead th')].map((cell) => cell.textContent),
        cells: [...node.querySelectorAll('tbody tr')[0].children].map((cell) => cell.textContent),
    }));
    const labelIndex = table.headers.indexOf('#7');
    assert.ok(labelIndex > 3, `Problem label column missing: ${JSON.stringify(table.headers)}`);
    assert.equal(table.cells[2], '1', `Solved count was ${table.cells[2]}`);
    assert.equal(
        table.cells[3],
        String(expectedMinutes),
        `Penalty cell was ${JSON.stringify(table.cells[3])}, expected ${expectedMinutes}. Row: ${JSON.stringify(table)}`,
    );
    assert.equal(table.cells[labelIndex], 'AC/1', `Score cell was ${JSON.stringify(table.cells[labelIndex])}`);
    assert.equal(table.cells[labelIndex].includes('—'), false);
    assert.equal(await page.locator('body').textContent().then((text) => text.includes('print(3)')), false);
    assert.equal(await page.locator('body').textContent().then((text) => text.includes('secret judge text')), false);

    const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'vi-VN' });
    const narrow = await mobile.newPage();
    await narrow.goto(page.url());
    await narrow.locator('#cn-contest-tab-scoreboard').click();
    await narrow.locator('.cn-contest-section .cn-table tbody tr').waitFor();
    const overflow = await narrow.evaluate(() => ({
        viewport: innerWidth,
        scroll: document.documentElement.scrollWidth,
    }));
    assert.ok(overflow.scroll <= overflow.viewport + 1, `Document overflows: ${JSON.stringify(overflow)}`);
    await page.screenshot({ path: resolve(artifacts, '1440-contest-standings.png'), fullPage: true });
    await narrow.screenshot({ path: resolve(artifacts, '390-contest-standings.png'), fullPage: true });

    assert.deepEqual(pageErrors, []);
    assert.deepEqual(httpErrors, []);
    const report = {
        status: 'PASS',
        origin: info.origin,
        contestId,
        expectedMinutes,
        table,
        overflow,
        browser: executablePath || 'playwright-default',
    };
    await writeFile(resolve(artifacts, 'contest-browser.json'), `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify(report, null, 2));
} catch (error) {
    let pageState = null;
    try {
        const pages = browser?.contexts().flatMap((ctx) => ctx.pages()) || [];
        const open = pages[0];
        if (open) {
            await open.screenshot({ path: resolve(artifacts, 'contest-browser-fail.png'), fullPage: true });
            pageState = await open.evaluate(() => ({
                url: location.href,
                text: document.body.innerText.slice(0, 2000),
                notice: document.querySelector('#cn-notice')?.textContent || '',
            }));
        }
    } catch (dumpError) {
        pageState = { dumpError: dumpError.message };
    }
    const report = {
        status: 'FAIL',
        message: error.message,
        pageErrors,
        httpErrors,
        pageState,
    };
    await writeFile(resolve(artifacts, 'contest-browser.json'), `${JSON.stringify(report, null, 2)}\n`);
    console.error(JSON.stringify(report, null, 2));
    process.exitCode = 1;
} finally {
    await browser?.close();
    await app.close();
}
