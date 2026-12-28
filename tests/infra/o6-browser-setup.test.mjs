import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
    BrowserSetupError,
    detectBrowserExecutable,
    launchBrowser,
    resolvePlaywright,
} from '../e2e/browser-setup.mjs';

const ROOT = resolve(import.meta.dirname, '../..');

test('detectBrowserExecutable honors explicit override and platform candidate order', () => {
    assert.equal(
        detectBrowserExecutable({
            env: { CODENAVI_CHROMIUM: '/custom/chromium' },
            platform: 'linux',
            exists: () => false,
        }),
        '/custom/chromium',
    );

    const winPaths = [];
    const win = detectBrowserExecutable({
        env: { PROGRAMFILES: 'C:\\PF', 'PROGRAMFILES(X86)': 'C:\\PF86', LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' },
        platform: 'win32',
        exists: (candidate) => {
            winPaths.push(candidate);
            return candidate === winPaths[1];
        },
    });
    assert.equal(win, winPaths[1]);
    assert.match(win, /Chrome[\\/]Application[\\/]chrome\.exe$/);

    const linux = detectBrowserExecutable({
        env: {},
        platform: 'linux',
        exists: (candidate) => candidate === '/usr/bin/google-chrome',
    });
    assert.equal(linux, '/usr/bin/google-chrome');
    assert.equal(detectBrowserExecutable({ env: {}, platform: 'linux', exists: () => false }), undefined);
});

test('resolvePlaywright tries env module, package and resolved path then throws NOT_RUN setup error', async () => {
    const attempts = [];
    const fakeChromium = { launch: async () => ({}) };
    const resolved = await resolvePlaywright({
        env: { CODENAVI_PLAYWRIGHT_MODULE: '/env/playwright.mjs' },
        requireResolve: (pkg) => `/resolved/${pkg}.js`,
        importImpl: async (candidate) => {
            attempts.push(candidate);
            if (candidate === '/env/playwright.mjs') throw new Error('missing env module');
            if (candidate === 'playwright-core') return { default: { chromium: fakeChromium } };
            return {};
        },
    });
    assert.deepEqual(resolved, { chromium: fakeChromium });
    assert.equal(attempts[0], '/env/playwright.mjs');
    assert.equal(attempts[1], 'playwright');
    assert.match(attempts[2], /\/resolved\/playwright\.js$/);
    assert.equal(attempts.includes('playwright-core'), true);

    await assert.rejects(
        () => resolvePlaywright({
            env: {},
            requireResolve: () => { throw new Error('not found'); },
            importImpl: async () => { throw new Error('not found'); },
        }),
        (error) => {
            assert.ok(error instanceof BrowserSetupError);
            assert.equal(error.code, 'BROWSER_SETUP_NOT_RUN');
            assert.match(error.message, /Playwright module not found/);
            return true;
        },
    );
});

test('launchBrowser passes executable and options and marks browser launch failure as NOT_RUN', async () => {
    const calls = [];
    const fakeBrowser = { id: 'browser' };
    const chromium = {
        launch: async (options) => {
            calls.push(options);
            return fakeBrowser;
        },
    };
    const launched = await launchBrowser(chromium, { executablePath: '/tmp/chrome', headless: true, args: ['--no-sandbox', '--x'] });
    assert.equal(launched, fakeBrowser);
    assert.deepEqual(calls[0], { executablePath: '/tmp/chrome', headless: true, args: ['--no-sandbox', '--x'] });

    await launchBrowser(chromium, { executablePath: null });
    assert.deepEqual(calls[1], { headless: true, args: ['--no-sandbox'] });

    const failing = { launch: async () => { throw new Error('Executable does not exist'); } };
    await assert.rejects(
        () => launchBrowser(failing, { executablePath: '/missing/chrome' }),
        (error) => {
            assert.ok(error instanceof BrowserSetupError);
            assert.equal(error.code, 'BROWSER_SETUP_NOT_RUN');
            assert.match(error.message, /NOT_RUN/);
            assert.match(error.message, /Executable does not exist/);
            return true;
        },
    );
});

test('O6.C browser suites reuse setup helpers while keeping independent expectations and artifacts', () => {
    for (const name of ['catalog-browser.mjs', 'studio-browser.mjs', 'pages-contrast.mjs']) {
        const source = readFileSync(resolve(ROOT, 'tests/e2e', name), 'utf8');
        assert.match(source, /from '\.\/browser-setup\.mjs'/, `${name} imports shared setup`);
        assert.doesNotMatch(source, /async function resolvePlaywright\s*\(/, `${name} must not duplicate Playwright lookup`);
        assert.doesNotMatch(source, /function detectBrowserExecutable\s*\(/, `${name} must not duplicate executable lookup`);
        assert.match(source, /error\?\.code === 'BROWSER_SETUP_NOT_RUN'/, `${name} reports missing browser as NOT_RUN`);
    }
    const catalog = readFileSync(resolve(ROOT, 'tests/e2e/catalog-browser.mjs'), 'utf8');
    const studio = readFileSync(resolve(ROOT, 'tests/e2e/studio-browser.mjs'), 'utf8');
    const pages = readFileSync(resolve(ROOT, 'tests/e2e/pages-contrast.mjs'), 'utf8');
    assert.match(catalog, /catalog-browser\.json/);
    assert.match(catalog, /tagFilterIds/);
    assert.match(studio, /studio-browser\.json/);
    assert.match(studio, /system_design/);
    assert.match(studio, /design_pattern/);
    assert.match(pages, /pages-contrast\.json/);
    assert.match(pages, /contest-detail/);
    assert.match(pages, /leaderboard/);
});
