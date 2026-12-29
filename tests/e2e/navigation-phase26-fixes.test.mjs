/**
 * Phase 26 navigation regression coverage (focused):
 * - game map ?pillar= deep link, URL sync and Back restoration
 * - catalog junk/duplicate query stripping
 * - problem workspace access revalidation on route entry/Back
 * - dynamic game-level document.title
 * - guest topbar login ?next= round-trip
 * - trailing-slash SPA canonicalization preserving query
 * - .cn-plan-launch in-place navigation focusing #cn-main
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createApp } from '../../apps/api/src/app.ts';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const WEB = join(ROOT, 'apps/web');
const require = createRequire(import.meta.url);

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
    if (process.platform !== 'win32') return undefined;
    const pf = process.env.PROGRAMFILES || 'C:\\Program Files';
    const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const local = process.env.LOCALAPPDATA || '';
    return [
        join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ].find((candidate) => candidate && existsSync(candidate));
}

let app;
let info;
let browser;
let tempFrontend;

async function buildTempFrontend() {
    const tempRoot = mkdtempSync(join(tmpdir(), 'codenavi-navfix-'));
    const front = join(tempRoot, 'front');
    mkdirSync(join(front, 'dist'), { recursive: true });
    writeFileSync(join(front, 'index.html'), readFileSync(join(WEB, 'index.html')));
    writeFileSync(join(front, 'design-system.html'), readFileSync(join(WEB, 'design-system.html')));
    symlinkSync(join(WEB, 'src'), join(front, 'src'), process.platform === 'win32' ? 'junction' : 'dir');
    const esbuild = require('esbuild');
    const bundle = await esbuild.build({
        entryPoints: [join(WEB, 'src/components/antd/index.tsx')],
        bundle: true,
        write: false,
        minify: true,
        format: 'esm',
        platform: 'browser',
        target: ['es2022'],
        jsx: 'automatic',
        define: { 'process.env.NODE_ENV': '"production"' },
        legalComments: 'none',
        logLevel: 'silent',
    });
    writeFileSync(join(front, 'dist/antd-ui.js'), bundle.outputFiles[0].text);
    return { tempRoot, front };
}

before(async () => {
    tempFrontend = await buildTempFrontend();
    // Seed the real content bank, but keep real guest/auth semantics (devLocal admin
    // would both see hidden problems and bypass the guest login link contract).
    app = createApp({
        devLocal: false,
        port: 0,
        worker: false,
        judgeRoster: false,
        seedProblems: true,
        frontendDir: tempFrontend.front,
    });
    info = await app.start();
    const { chromium } = await resolvePlaywright();
    const executablePath = detectBrowserExecutable();
    browser = await chromium.launch({
        ...(executablePath ? { executablePath } : {}),
        headless: true,
        args: ['--no-sandbox'],
    });
});

after(async () => {
    try {
        await browser?.close();
    } finally {
        await app?.close();
        if (tempFrontend) rmSync(tempFrontend.tempRoot, { recursive: true, force: true });
    }
});

async function openPage() {
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
    await context.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) =>
        route.fulfill({ status: 200, contentType: 'text/css; charset=utf-8', body: '' }),
    );
    await context.addInitScript(() => {
        try {
            localStorage.setItem('codenavi.toured', '1');
        } catch {}
    });
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    return { context, page };
}

async function waitGameMapReady(page) {
    await page.waitForFunction(() => document.querySelectorAll('.cn-game-world').length > 0, null, { timeout: 20000 });
    await page.waitForTimeout(150);
}

test('game map honors ?pillar= and restores pillar filter on Back from a level', async () => {
    const { context, page } = await openPage();
    try {
        await page.goto(`${info.origin}/codenavi/game?pillar=sql`);
        await waitGameMapReady(page);
        const deep = await page.evaluate(() => ({
            active: document.querySelector('[data-mode-filter][aria-pressed="true"]')?.dataset.modeFilter,
            visible: [...document.querySelectorAll('.cn-game-world')]
                .filter((w) => !w.hidden)
                .map((w) => w.dataset.worldPillar),
        }));
        assert.equal(deep.active, 'sql');
        assert.equal(deep.visible.length, 2);
        assert.ok(deep.visible.every((pillar) => pillar === 'sql'));

        await page.goto(`${info.origin}/codenavi/game`);
        await waitGameMapReady(page);
        await page.click('[data-mode-filter="sql"]');
        await page.waitForFunction(() => location.search === '?pillar=sql');
        await page.waitForFunction(() => {
            const worlds = [...document.querySelectorAll('.cn-game-world')].filter((w) => !w.hidden);
            return worlds.length === 2 && worlds.every((w) => w.dataset.worldPillar === 'sql');
        });

        await page.locator('.cn-game-world[data-world-pillar="sql"] a.cn-game-level-card').first().click();
        await page.waitForSelector('h1.cn-game-level-title', { timeout: 20000 });
        await page.goBack();
        await waitGameMapReady(page);
        const afterBack = await page.evaluate(() => ({
            search: location.search,
            active: document.querySelector('[data-mode-filter][aria-pressed="true"]')?.dataset.modeFilter,
            visible: [...document.querySelectorAll('.cn-game-world')].filter((w) => !w.hidden).length,
        }));
        assert.equal(afterBack.search, '?pillar=sql');
        assert.equal(afterBack.active, 'sql');
        assert.equal(afterBack.visible, 2);

        // Going Back again pops the pushState entry from clicking the SQL tab back to /codenavi/game.
        await page.goBack();
        await waitGameMapReady(page);
        const backToAll = await page.evaluate(() => ({
            search: location.search,
            active: document.querySelector('[data-mode-filter][aria-pressed="true"]')?.dataset.modeFilter,
        }));
        assert.equal(backToAll.search, '');
        assert.equal(backToAll.active, 'all');

        // Junk/duplicate query params are stripped on /codenavi/game while ?q= syncs with the search input.
        await page.goto(`${info.origin}/codenavi/game?pillar=sql&q=window&junk=drop&token=secret&q=dup`);
        await waitGameMapReady(page);
        await page.waitForFunction(() => location.search === '?pillar=sql&q=window');
        const qSnap = await page.evaluate(() => ({
            search: location.search,
            active: document.querySelector('[data-mode-filter][aria-pressed="true"]')?.dataset.modeFilter,
            inputValue: document.querySelector('.cn-game-search-input')?.value,
        }));
        assert.deepEqual(qSnap, { search: '?pillar=sql&q=window', active: 'sql', inputValue: 'window' });

        await page.fill('.cn-game-search-input', 'cohort');
        await page.waitForFunction(() => location.search === '?pillar=sql&q=cohort');
        await page.reload();
        await waitGameMapReady(page);
        assert.equal(await page.inputValue('.cn-game-search-input'), 'cohort');
    } finally {
        await context.close();
    }
});

test('catalog strips non-shareable and duplicate query params on load', async () => {
    const { context, page } = await openPage();
    try {
        await page.goto(`${info.origin}/codenavi?track=sql&junk=hello&token=secret123&track=bogus`);
        await page.waitForSelector('tr[data-problem-id]', { timeout: 20000 });
        await page.waitForFunction(() => location.search === '?track=sql');
        const state = await page.evaluate(() => ({
            search: location.search,
            params: Object.fromEntries(new URLSearchParams(location.search).entries()),
            tracks: new URLSearchParams(location.search).getAll('track'),
            rows: [...document.querySelectorAll('tr[data-problem-id]')].map((r) => r.dataset.pillar),
        }));
        assert.equal(state.search, '?track=sql');
        assert.deepEqual(state.params, { track: 'sql' });
        assert.deepEqual(state.tracks, ['sql']);
        assert.ok(state.rows.length > 0);
        assert.ok(state.rows.every((pillar) => pillar === 'sql'));
    } finally {
        await context.close();
    }
});

test('workspace revalidates problem access on Back and never leaks a hidden problem title', async () => {
    const { context, page } = await openPage();
    const problemId = 1;
    try {
        await page.goto(`${info.origin}/codenavi/problems/${problemId}`);
        await page.waitForFunction(
            (id) => document.querySelector('#cn-main h1')?.textContent?.startsWith(`${id}.`),
            problemId,
            { timeout: 20000 },
        );
        const h1Before = await page.locator('#cn-main h1').first().textContent();
        const titleNeedle = h1Before.replace(new RegExp(`^${problemId}\\.\\s*`), '').trim();
        assert.ok(titleNeedle.length > 0);

        await page.click('.cn-nav a[data-nav="game"]');
        await waitGameMapReady(page);

        const detailHits = [];
        page.on('response', (response) => {
            const url = new URL(response.url());
            if (url.pathname.endsWith(`/api/v1/problems/${problemId}`)) detailHits.push(response.status());
        });
        await app.store
            .collection('problems')
            .updateOne({ domainId: 'default', docId: problemId }, { $set: { hidden: true } });

        await page.goBack();
        await page.waitForFunction((id) => location.pathname.endsWith(`/problems/${id}`), problemId);
        await page.waitForFunction(
            () => document.querySelector('#cn-main .cn-empty h2')?.textContent === 'Không tải được đề bài',
            null,
            { timeout: 20000 },
        );
        const afterBack = await page.evaluate(() => ({
            body: document.body.innerText,
            title: document.title,
        }));
        assert.ok(detailHits.length >= 1, 'Back must re-check problem access with the server');
        assert.ok(detailHits.includes(404), 'hidden problem returns real 404 on re-check');
        assert.equal(afterBack.body.includes(titleNeedle), false, 'hidden title must not remain in DOM');
        assert.equal(afterBack.title.includes(titleNeedle), false, 'hidden title must not remain in document.title');
    } finally {
        await app.store
            .collection('problems')
            .updateOne({ domainId: 'default', docId: problemId }, { $set: { hidden: false } });
        await context.close();
    }
});

test('game level sets a dynamic per-level document.title', async () => {
    const { context, page } = await openPage();
    try {
        const titles = [];
        for (const levelId of [1, 21]) {
            await page.goto(`${info.origin}/codenavi/game/level/${levelId}`);
            await page.waitForSelector('h1.cn-game-level-title', { timeout: 20000 });
            const snap = await page.evaluate(() => ({
                h1: document.querySelector('h1.cn-game-level-title')?.textContent?.trim() || '',
                title: document.title,
            }));
            assert.ok(snap.h1.length > 0);
            assert.equal(snap.title, `${snap.h1} — CodeNavi`);
            titles.push(snap.title);
        }
        assert.notEqual(titles[0], titles[1], 'different levels get distinct document titles');
    } finally {
        await context.close();
    }
});

test('guest topbar login preserves current path/search as ?next= and returns there after auth', async () => {
    const { context, page } = await openPage();
    try {
        await page.goto(`${info.origin}/codenavi/game?pillar=sql`);
        await waitGameMapReady(page);
        const expectedNext = encodeURIComponent('/game?pillar=sql');
        const href = await page.getAttribute('#cn-account', 'href');
        assert.equal(href, `/codenavi/account?next=${expectedNext}`);

        await page.click('#cn-account');
        await page.waitForSelector('form.cn-auth-form', { timeout: 15000 });
        assert.equal(new URL(page.url()).searchParams.get('next'), '/game?pillar=sql');
        await page.locator('.cn-auth-form button[type="button"]').filter({ hasText: 'Chưa có tài khoản' }).click();
        const username = `navfix${Date.now().toString(36)}`.slice(0, 32);
        await page.locator('form.cn-auth-form input[autocomplete="username"]').fill(username);
        await page.locator('form.cn-auth-form input[autocomplete="new-password"]').fill('NavFixPass123!');
        await page.locator('form.cn-auth-form button[type="submit"]').click();
        await page.waitForFunction(
            () => location.pathname === '/codenavi/game' && location.search === '?pillar=sql',
            null,
            { timeout: 20000 },
        );
        await waitGameMapReady(page);
        const active = await page.evaluate(
            () => document.querySelector('[data-mode-filter][aria-pressed="true"]')?.dataset.modeFilter,
        );
        assert.equal(active, 'sql');
    } finally {
        await context.close();
    }
});

test('trailing-slash SPA routes redirect cleanly preserving query and API routes stay JSON', async () => {
    const { context, page } = await openPage();
    try {
        const manual = await page.request.get(`${info.origin}/codenavi/game/?pillar=sql`, { maxRedirects: 0 });
        assert.equal(manual.status(), 302);
        assert.equal(manual.headers().location, '/codenavi/game?pillar=sql');

        await page.goto(`${info.origin}/codenavi/game/?pillar=sql`);
        await waitGameMapReady(page);
        const snap = await page.evaluate(() => ({
            pathname: location.pathname,
            search: location.search,
            active: document.querySelector('[data-mode-filter][aria-pressed="true"]')?.dataset.modeFilter,
        }));
        assert.equal(snap.pathname, '/codenavi/game');
        assert.equal(snap.search, '?pillar=sql');
        assert.equal(snap.active, 'sql');

        const api = await page.request.get(`${info.origin}/codenavi/api/v1/problems/1`);
        assert.match(api.headers()['content-type'] || '', /application\/json/);
    } finally {
        await context.close();
    }
});

test('.cn-plan-launch navigates in place and focuses MAIN#cn-main', async () => {
    const { context, page } = await openPage();
    try {
        await page.goto(`${info.origin}/codenavi`);
        await page.waitForSelector('tr[data-problem-id]', { timeout: 20000 });
        await page.waitForSelector('.cn-plan-card[data-plan="system_design"] .cn-plan-launch', { timeout: 20000 });
        await page.evaluate(() => {
            window.__navPhase26Marker = 'alive';
        });
        await page.click('.cn-plan-card[data-plan="system_design"] .cn-plan-launch');
        await waitGameMapReady(page);
        const snap = await page.evaluate(() => ({
            marker: window.__navPhase26Marker,
            pathname: location.pathname,
            activeId: document.activeElement?.id || '',
        }));
        assert.equal(snap.marker, 'alive', 'navigation stays inside the SPA');
        assert.equal(snap.pathname, '/codenavi/game');
        assert.equal(snap.activeId, 'cn-main');
    } finally {
        await context.close();
    }
});

test('legacy unprefixed web links redirect 302 preserving query and never touch API routes', async () => {
    const { context, page } = await openPage();
    try {
        const cases = [
            { path: '/problems/1', location: '/codenavi/problems/1' },
            { path: '/problems/1/', location: '/codenavi/problems/1' },
            { path: '/problems/1?tab=description', location: '/codenavi/problems/1?tab=description' },
            { path: '/problems', location: '/codenavi' },
            { path: '/problems/', location: '/codenavi' },
            { path: '/codenavi/practice', location: '/codenavi' },
            { path: '/codenavi/practice/', location: '/codenavi' },
            { path: '/practice', location: '/codenavi' },
            { path: '/practice/', location: '/codenavi' },
            { path: '/codenavi/practice?page=2', location: '/codenavi?page=2' },
        ];
        for (const c of cases) {
            const resp = await page.request.get(`${info.origin}${c.path}`, { maxRedirects: 0 });
            assert.equal(resp.status(), 302, `legacy ${c.path} redirects with 302`);
            assert.equal(resp.headers().location, c.location, `legacy ${c.path} redirect location`);
            assert.equal(resp.headers()['cache-control'], 'no-store');
        }

        const unknown = await page.request.get(`${info.origin}/codenavi/profile`, { maxRedirects: 0 });
        assert.equal(unknown.status(), 404, 'unknown legacy path stays 404');

        const api = await page.request.get(`${info.origin}/codenavi/api/v1/problems/1`, { maxRedirects: 0 });
        assert.equal(api.status(), 200, 'canonical API route is not redirected');
        assert.equal(api.headers().location, undefined);
        assert.match(api.headers()['content-type'] || '', /application\/json/);

        const legacyApi = await page.request.get(`${info.origin}/codenavi/api/v1/problems`, { maxRedirects: 0 });
        assert.equal(legacyApi.status(), 200, 'legacy API alias is not hijacked by web redirects');
        assert.equal(legacyApi.headers().location, undefined);
        assert.match(legacyApi.headers()['content-type'] || '', /application\/json/);

        await page.goto(`${info.origin}/problems/1?tab=description`);
        await page.waitForSelector('#cn-main h1', { timeout: 20000 });
        await page.waitForFunction(() => location.pathname === '/codenavi/problems/1' && location.search === '?tab=description');
        const landed = await page.evaluate(() => ({ pathname: location.pathname, search: location.search }));
        assert.deepEqual(landed, { pathname: '/codenavi/problems/1', search: '?tab=description' });

        await page.goto(`${info.origin}/codenavi/practice`);
        await page.waitForSelector('tr[data-problem-id]', { timeout: 20000 });
        assert.equal(new URL(page.url()).pathname, '/codenavi', 'legacy practice link lands on catalog');
    } finally {
        await context.close();
    }
});

test('router manages manual per-route scroll restoration on Back and resets on forward navigation', async () => {
    const { context, page } = await openPage();
    try {
        await page.goto(`${info.origin}/codenavi`);
        await page.waitForSelector('tr[data-problem-id]', { timeout: 20000 });
        assert.equal(await page.evaluate(() => history.scrollRestoration), 'manual');

        await page.evaluate(() => window.scrollTo({ top: 500, behavior: 'instant' }));
        await page.waitForFunction(() => window.scrollY === 500);
        await page.evaluate(() => {
            const link = [...document.querySelectorAll('a.cn-problem-title')].find((a) => {
                const r = a.getBoundingClientRect();
                return r.width > 0 && r.height > 0 && r.top < innerHeight && r.bottom > 0 && r.left < innerWidth && r.right > 0;
            });
            if (!link) throw new Error('no visible problem link at scroll position');
            link.click();
        });
        await page.waitForSelector('button[data-action="run"]', { timeout: 20000 });
        await page.waitForFunction(() => window.scrollY === 0);
        assert.equal(await page.evaluate(() => window.scrollY), 0, 'forward navigation starts new route at top');

        await page.goBack();
        await page.waitForSelector('tr[data-problem-id]', { timeout: 20000 });
        await page.waitForFunction(() => window.scrollY === 500, null, { timeout: 10000 });
        const catalogBack = await page.evaluate(() => ({ y: window.scrollY, state: history.state, restoration: history.scrollRestoration }));
        assert.equal(catalogBack.y, 500, 'Back restores the exact catalog scroll position');
        assert.equal(catalogBack.state, null, 'history.state stays null (scroll positions live in memory)');
        assert.equal(catalogBack.restoration, 'manual');

        await page.evaluate(() => window.scrollTo({ top: 320, behavior: 'instant' }));
        await page.waitForFunction(() => window.scrollY === 320);
        await page.evaluate(() => document.querySelector('.cn-nav a[data-nav="game"]').click());
        await waitGameMapReady(page);
        await page.waitForFunction(() => window.scrollY === 0);
        assert.equal(await page.evaluate(() => window.scrollY), 0, 'topbar SPA navigation starts new route at top');

        await page.evaluate(() => window.scrollTo({ top: 1100, behavior: 'instant' }));
        await page.waitForFunction(() => window.scrollY === 1100);
        await page.evaluate(() => {
            const card = [...document.querySelectorAll('a.cn-game-level-card')].find((a) => {
                const r = a.getBoundingClientRect();
                return r.width > 0 && r.height > 0 && r.top < innerHeight && r.bottom > 0 && r.left < innerWidth && r.right > 0;
            });
            if (!card) throw new Error('no visible game level card at scroll position');
            card.click();
        });
        await page.waitForSelector('h1.cn-game-level-title', { timeout: 20000 });
        await page.waitForFunction(() => window.scrollY === 0);
        assert.equal(await page.evaluate(() => window.scrollY), 0, 'forward navigation to game level starts at top');

        await page.goBack();
        await page.waitForFunction(() => location.pathname === '/codenavi/game' && document.querySelectorAll('.cn-game-world').length > 0, null, { timeout: 20000 });
        await page.waitForFunction(() => window.scrollY === 1100, null, { timeout: 10000 });
        const gameBack = await page.evaluate(() => ({ y: window.scrollY }));
        assert.equal(gameBack.y, 1100, 'Back restores the exact game map scroll position');
    } finally {
        await context.close();
    }
});
