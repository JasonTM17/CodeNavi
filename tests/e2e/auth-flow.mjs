import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { createApp } from '../../backend/src/app.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const artifacts = resolve(process.env.CODENAVI_UI_ARTIFACTS || resolve(root, 'artifacts/ui'));
const require = createRequire(import.meta.url);

async function resolvePlaywright() {
    for (const pkg of ['playwright', 'playwright-core']) {
        try {
            const mod = await import(pkg);
            if (mod?.chromium) return mod;
        } catch {}
        try {
            const mod = await import(pathToFileURL(require.resolve(pkg)).href);
            if (mod?.chromium) return mod;
        } catch {}
    }
    throw new Error('Playwright module not found');
}

function detectBrowserExecutable() {
    if (process.env.CODENAVI_CHROMIUM) return process.env.CODENAVI_CHROMIUM;
    if (process.platform !== 'win32') return undefined;
    const pf = process.env.PROGRAMFILES || 'C:\\Program Files';
    const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    return [
        join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ].find((p) => existsSync(p));
}

const { chromium } = await resolvePlaywright();
const app = createApp({ port: 0, worker: false, devLocal: false, seedProblems: false });
const info = await app.start();
await mkdir(artifacts, { recursive: true });
let browser;
const errors = [];
let failure;
try {
    browser = await chromium.launch({
        ...(detectBrowserExecutable() ? { executablePath: detectBrowserExecutable() } : {}),
        headless: true,
        args: ['--no-sandbox'],
    });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'vi-VN' });
    context.setDefaultTimeout(10000);
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));

    await page.goto(`${info.origin}/codenavi/signin`);
    await page.getByRole('heading', { name: 'Đăng nhập', exact: true }).waitFor();
    assert.equal(await page.locator('input[name="email"]').count(), 3, 'sign-in, register and reset forms are visible');

    const registerCard = page.locator('.cn-auth-card').filter({ hasText: 'Tạo tài khoản' });
    await registerCard.locator('input[name="name"]').fill('E2E Learner');
    await registerCard.locator('input[name="email"]').fill('e2e@example.com');
    await registerCard.locator('input[name="password"]').fill('Correct-Horse-42!');
    await registerCard.getByRole('button', { name: 'Tạo tài khoản', exact: true }).click();
    await page.getByRole('heading', { name: 'Tài khoản', exact: true }).waitFor();
    await page.locator('#cn-account').filter({ hasText: 'E2E Learner' }).waitFor();
    assert.match(await page.locator('.cn-auth-card').first().textContent(), /E2E Learner/);

    await page.reload();
    await page.getByRole('heading', { name: 'Tài khoản', exact: true }).waitFor();
    await page.locator('#cn-account').filter({ hasText: 'E2E Learner' }).waitFor();

    await page.getByRole('button', { name: 'Đăng xuất', exact: true }).click();
    await page.getByRole('heading', { name: 'Đăng nhập', exact: true }).waitFor();

    const loginCard = page.locator('.cn-auth-card').filter({ hasText: 'Đăng nhập' }).first();
    await loginCard.locator('input[name="email"]').fill('e2e@example.com');
    await loginCard.locator('input[name="password"]').fill('wrong-password');
    await loginCard.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
    await page.locator('.cn-form-error').filter({ hasText: /không đúng|incorrect/ }).waitFor();

    await loginCard.locator('input[name="password"]').fill('Correct-Horse-42!');
    await loginCard.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
    await page.getByRole('heading', { name: 'Tài khoản', exact: true }).waitFor();
    await page.locator('#cn-account').filter({ hasText: 'E2E Learner' }).waitFor();

    await page.setViewportSize({ width: 390, height: 844 });
    const width = await page.evaluate(() => ({ viewport: innerWidth, scroll: document.documentElement.scrollWidth }));
    assert(width.scroll <= width.viewport + 1, `Auth page overflows: ${JSON.stringify(width)}`);
    await page.screenshot({ path: resolve(artifacts, 'auth-flow-mobile.png'), fullPage: true });

    assert.deepEqual(errors, [], 'Auth page must not throw uncaught browser errors');
    await context.close();
    console.log('PASS auth register, persistence, logout, failed login, login and mobile layout');
} catch (error) {
    failure = error;
    console.error(error);
} finally {
    await writeFile(
        resolve(artifacts, 'auth-flow-report.json'),
        `${JSON.stringify({ gate: 'P01_AUTH_E2E', status: failure ? 'fail' : 'pass', error: failure?.message || null, consoleErrors: errors }, null, 2)}\n`,
    );
    if (browser) await browser.close();
    await app.close();
    if (failure) process.exit(1);
}
