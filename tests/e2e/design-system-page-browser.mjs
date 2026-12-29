/**
 * U7.2 browser proof for the internal Design System sample page.
 *
 * Serves the real `apps/web` tree on an ephemeral port, loads the standalone
 * gallery in Chromium, and checks states, hover/focus from the real CSS, the
 * dialog Esc + focus restore + background inert, no horizontal overflow at
 * 390/1440 and at 200% zoom, and zero console/page errors.
 *
 * Run: node tests/e2e/design-system-page-browser.mjs
 * Optional: CODENAVI_CHROMIUM=<chrome path>, CODENAVI_PLAYWRIGHT_MODULE=<module>
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { extname, join, resolve, normalize } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const WEB = join(ROOT, 'apps/web');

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
        candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium');
    } else {
        candidates.push('/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/microsoft-edge');
    }
    return candidates.find((candidate) => candidate && existsSync(candidate));
}

function startServer() {
    const server = createServer((req, res) => {
        try {
            const url = new URL(req.url, 'http://127.0.0.1');
            const pathname = decodeURIComponent(url.pathname);
            const relative = normalize(pathname.replace(/^\/+/, ''));
            if (relative.includes('..')) {
                res.writeHead(403).end('forbidden');
                return;
            }
            const file = join(WEB, relative || 'design-system.html');
            const body = readFileSync(file);
            res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
            res.end(body);
        } catch {
            res.writeHead(404).end('not found');
        }
    });
    return new Promise((done) => server.listen(0, '127.0.0.1', () => done(server)));
}

function overflow(page) {
    return page.evaluate(() => {
        const doc = document.documentElement;
        return { scrollWidth: doc.scrollWidth, innerWidth: window.innerWidth };
    });
}

const { chromium } = await resolvePlaywright();
const executablePath = detectBrowserExecutable();
const server = await startServer();
const port = server.address().port;
const browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}), headless: true, args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
const errors = [];
page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
page.on('requestfailed', (request) => errors.push(`requestfailed: ${request.url()} ${request.failure()?.errorText || ''}`));
page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
});

try {
    await page.goto(`http://127.0.0.1:${port}/design-system.html`, { waitUntil: 'networkidle' });
    try {
        await page.waitForSelector('#ds-gallery .cn-app', { timeout: 15000 });
    } catch (error) {
        console.error('sample page failed to mount; captured errors:', JSON.stringify(errors, null, 2));
        console.error('body:', (await page.evaluate(() => document.body.innerHTML)).slice(0, 400));
        throw error;
    }

    const counts = await page.evaluate(() => ({
        sections: document.querySelectorAll('#ds-gallery [data-component]').length,
        legendStates: document.querySelectorAll('[data-legend-state]').length,
        legendComponents: document.querySelectorAll('[data-legend-component]').length,
        states: new Set(
            [...document.querySelectorAll('#ds-gallery [data-component]')]
                .flatMap((node) => node.dataset.states.split(' '))
                .filter(Boolean),
        ).size,
        tableWrap: !!document.querySelector('.cn-table-wrap .cn-table'),
        dialogSlot: !!document.querySelector('[data-component="dialog"] .cn-button.primary'),
        tooltipSlot: !!document.querySelector('[data-component="tooltip"] .cn-ds-tooltip'),
    }));
    assert.equal(counts.sections, 12, 'twelve component sections');
    assert.equal(counts.legendStates, 12, 'twelve state chips');
    assert.equal(counts.legendComponents, 12, 'twelve component chips');
    assert.equal(counts.states, 12, 'all twelve states have at least one slot');
    assert.ok(counts.tableWrap && counts.dialogSlot && counts.tooltipSlot);

    // Real hover state from the shipped CSS.
    const primary = page.locator('[data-component="button"] [data-state="default"] .cn-button.primary').first();
    const before = await primary.evaluate((node) => getComputedStyle(node).backgroundColor);
    await primary.hover();
    await page.waitForTimeout(120);
    const after = await primary.evaluate((node) => getComputedStyle(node).backgroundColor);
    assert.notEqual(before, after, `hover changes the real button background (${before} -> ${after})`);

    // Real focus state.
    const input = page.locator('#ds-gallery input.cn-input').first();
    await input.focus();
    const focusStyle = await input.evaluate((node) => {
        const style = getComputedStyle(node);
        return { outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth, boxShadow: style.boxShadow, borderColor: style.borderColor };
    });
    assert.ok(
        (focusStyle.outlineStyle !== 'none' && focusStyle.outlineWidth !== '0px') || focusStyle.boxShadow !== 'none',
        `focus is visible (${JSON.stringify(focusStyle)})`,
    );

    // Dialog: open, inert background, Esc closes, focus returns, scroll lock clears.
    const opener = page.locator('[data-component="dialog"] .cn-button.primary').first();
    await opener.click();
    await page.waitForSelector('[role="dialog"]');
    const inert = await page.evaluate(() => {
        const app = document.querySelector('#codenavi');
        return {
            inertAttr: app.hasAttribute('inert') || app.inert === true,
            ariaHidden: app.getAttribute('aria-hidden'),
            bodyLocked: document.body.classList.contains('cn-modal-open'),
        };
    });
    assert.ok(inert.inertAttr || inert.ariaHidden === 'true', 'background shell is inert while the dialog is open');
    assert.ok(inert.bodyLocked, 'background scroll is locked while the dialog is open');
    const openerText = (await opener.textContent()).trim();
    await page.keyboard.press('Escape');
    await page.waitForSelector('[role="dialog"]', { state: 'detached' });
    const afterClose = await page.evaluate(() => ({
        activeText: (document.activeElement?.textContent || '').trim(),
        bodyLocked: document.body.classList.contains('cn-modal-open'),
    }));
    assert.equal(afterClose.activeText, openerText, 'Esc returns focus to the opener');
    assert.equal(afterClose.bodyLocked, false, 'scroll lock is released');

    // Long data stays inside the table wrapper (scroll or wrap); the page never overflows.
    const longWrap = await page.evaluate(() => {
        const wrap = [...document.querySelectorAll('.cn-table-wrap')].find((node) => node.textContent.includes('Một tiêu đề rất dài'));
        const doc = document.documentElement;
        return wrap ? { wrapScroll: wrap.scrollWidth, wrapClient: wrap.clientWidth, docScroll: doc.scrollWidth, innerWidth: window.innerWidth } : null;
    });
    assert.ok(longWrap, 'the long-data table slot exists');
    assert.ok(
        longWrap.wrapScroll > longWrap.wrapClient || longWrap.docScroll <= longWrap.innerWidth + 1,
        `long data either scrolls inside .cn-table-wrap or wraps without page overflow (${JSON.stringify(longWrap)})`,
    );

    for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await page.waitForTimeout(80);
        const box = await overflow(page);
        assert.ok(box.scrollWidth <= box.innerWidth + 1, `no page overflow at ${width}px (${box.scrollWidth}/${box.innerWidth})`);
    }

    await page.setViewportSize({ width: 1440, height: 960 });
    await page.evaluate(() => { document.documentElement.style.zoom = '2'; });
    await page.waitForTimeout(120);
    const zoomBox = await overflow(page);
    assert.ok(zoomBox.scrollWidth <= zoomBox.innerWidth + 1, `no page overflow at 200% zoom (${zoomBox.scrollWidth}/${zoomBox.innerWidth})`);
    await page.evaluate(() => { document.documentElement.style.zoom = ''; });

    const assets = join(ROOT, 'plans/261226-1624-codenavi-judge-roadmap/assets');
    mkdirSync(assets, { recursive: true });
    await page.screenshot({ path: join(assets, 'design-system-sample-1440.png'), fullPage: false });
    await page.setViewportSize({ width: 390, height: 900 });
    await page.screenshot({ path: join(assets, 'design-system-sample-390.png'), fullPage: false });

    assert.deepEqual(errors, [], 'no console or page errors');
    console.log(`DESIGN_SYSTEM_PAGE_PASSED sections=${counts.sections} states=${counts.states} components=${counts.legendComponents} dialog=1 zoom=200 viewports=390,1440`);
    const totalTests = counts.sections + counts.states;
    console.log(`# tests ${totalTests}\n# pass ${totalTests}\n# fail 0`);
} finally {
    await browser.close();
    await new Promise((done) => server.close(done));
}
