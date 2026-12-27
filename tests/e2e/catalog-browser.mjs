/**
 * Chromium check for the Stitch catalog and one problem workspace
 * after the global token, font, and topbar change.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { createApp } from '../../apps/api/src/app.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const artifacts = resolve(root, 'artifacts/ui');
const require = createRequire(import.meta.url);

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
    const local = process.env.LOCALAPPDATA || '';
    return [
        join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ].find((path) => existsSync(path));
}

process.env.CODENAVI_DEV_LOCAL = '1';
const app = createApp({ devLocal: true, port: 0, worker: false, seedProblems: true });
const info = await app.start();
const { chromium } = await resolvePlaywright();
await mkdir(artifacts, { recursive: true });
const pageErrors = [];
const tagFilterIds = { uppercase: [], padded: [] };
let browser;
try {
    const executablePath = detectBrowserExecutable();
    browser = await chromium.launch({
        ...(executablePath ? { executablePath } : {}),
        headless: true,
        args: ['--no-sandbox'],
    });

    async function open(width, height) {
        const context = await browser.newContext({ viewport: { width, height }, locale: 'vi-VN' });
        context.setDefaultTimeout(20000);
        const page = await context.newPage();
        page.on('pageerror', (error) => pageErrors.push(`${width}: ${error.message}`));
        return page;
    }

    async function sample(page) {
        return page.evaluate(() => {
            const lum = (rgb) => {
                const ch = rgb.map((v) => {
                    const s = v / 255;
                    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
                });
                return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
            };
            const parse = (value) => {
                const match = value.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([0-9.]+))?\)/);
                return match ? [Number(match[1]), Number(match[2]), Number(match[3]), match[4] ? Number(match[4]) : 1] : null;
            };
            const ratio = (fg, bg) => {
                const a = lum(fg);
                const b = lum(bg);
                const [hi, lo] = a > b ? [a, b] : [b, a];
                return (hi + 0.05) / (lo + 0.05);
            };
            const probe = (selector, label) => {
                const node = document.querySelector(selector);
                if (!node) return { label, missing: true };
                const style = getComputedStyle(node);
                const fg = parse(style.color);
                let current = node;
                let bg = null;
                while (current && !bg) {
                    const parsed = parse(getComputedStyle(current).backgroundColor);
                    if (parsed && parsed[3] > 0.9) bg = parsed.slice(0, 3);
                    current = current.parentElement;
                }
                return {
                    label,
                    text: (node.textContent || '').trim().slice(0, 40),
                    color: style.color,
                    background: bg,
                    contrast: fg && bg ? Number(ratio(fg, bg).toFixed(2)) : null,
                };
            };
            return {
                overflow: {
                    viewport: innerWidth,
                    scroll: document.documentElement.scrollWidth,
                },
                samples: [
                    probe('.cn-app', 'app text'),
                    probe('.cn-side-title', 'catalog label'),
                    probe('.cn-kpi-card span', 'kpi label'),
                    probe('.cn-kpi-card strong', 'kpi value'),
                    probe('.cn-track-tab.active', 'active track'),
                    probe('.cn-problem-title', 'problem title'),
                    probe('.cn-statement h1, .cn-workspace h1, h1', 'heading'),
                    probe('.cn-editor', 'editor'),
                    probe('.cn-button.primary', 'primary button'),
                ],
            };
        });
    }

    const desktop = await open(1440, 1000);
    await desktop.goto(`${info.origin}/codenavi`);
    await desktop.locator('.cn-kpi-card strong').filter({ hasText: /^99$/ }).waitFor();
    await desktop.locator('.cn-track-tab.active').waitFor();
    await desktop.locator('.cn-table tbody tr').first().waitFor();
    // Dark-first Obsidian Arena default on clean visit.
    assert.equal(await desktop.locator('#codenavi').getAttribute('data-theme'), 'dark');
    await desktop.waitForTimeout(250);
    const catalogDark = await sample(desktop);
    await desktop.screenshot({ path: resolve(artifacts, '1440-catalog-dark-stitch.png'), fullPage: true });

    // Wave-4 (phase 09-B): the same probes in the light theme (AA both themes).
    await desktop.locator('#cn-theme').click();
    assert.equal(await desktop.locator('#codenavi').getAttribute('data-theme'), 'light');
    // .cn-track-tab animates color/background for 150ms after a theme toggle; settle first.
    await desktop.waitForTimeout(250);
    const catalog = await sample(desktop);
    await desktop.screenshot({ path: resolve(artifacts, '1440-catalog-stitch.png'), fullPage: true });

    const narrow = await open(390, 844);
    await narrow.goto(`${info.origin}/codenavi`);
    await narrow.locator('.cn-table tbody tr').first().waitFor();
    const catalogNarrow = await sample(narrow);
    await narrow.screenshot({ path: resolve(artifacts, '390-catalog-stitch.png'), fullPage: true });

    // Tag filtering is a public catalog contract, not only a client-side helper:
    // mixed case and surrounding whitespace must return the same real rows.
    const tagPage = await open(1440, 1000);
    await tagPage.goto(`${info.origin}/codenavi?tag=ARRAY`);
    await tagPage.locator('.cn-table tbody tr').first().waitFor();
    tagFilterIds.uppercase = await tagPage.locator('.cn-table tbody tr').evaluateAll((rows) =>
        rows.map((row) => row.getAttribute('data-problem-id')),
    );
    assert.deepEqual(tagFilterIds.uppercase, ['1', '5', '7']);
    await tagPage.goto(`${info.origin}/codenavi?tag=${encodeURIComponent(' array ')}`);
    await tagPage.locator('.cn-table tbody tr').first().waitFor();
    tagFilterIds.padded = await tagPage.locator('.cn-table tbody tr').evaluateAll((rows) =>
        rows.map((row) => row.getAttribute('data-problem-id')),
    );
    assert.deepEqual(tagFilterIds.padded, ['1', '5', '7']);
    await tagPage.close();

    await desktop.locator('.cn-problem-title').first().click();
    await desktop.locator('.cn-editor, .cn-monaco, .cn-sd-canvas, .cn-ps-studio').first().waitFor();
    if ((await desktop.locator('#codenavi').getAttribute('data-theme')) !== 'light') {
        await desktop.locator('#cn-theme').click();
        await desktop.waitForTimeout(250);
    }
    const workspace = await sample(desktop);
    await desktop.screenshot({ path: resolve(artifacts, '1440-workspace-stitch.png'), fullPage: true });
    await desktop.locator('#cn-theme').click();
    await desktop.waitForTimeout(250); // settle the 150ms theme transition before probing contrast
    const workspaceDark = await sample(desktop);
    await desktop.screenshot({ path: resolve(artifacts, '1440-workspace-dark-stitch.png'), fullPage: true });

    const failures = [];
    for (const shot of [
        ['catalog', catalog],
        ['catalog-dark', catalogDark],
        ['catalog-390', catalogNarrow],
        ['workspace', workspace],
        ['workspace-dark', workspaceDark],
    ]) {
        const [name, data] = shot;
        if (data.overflow.scroll > data.overflow.viewport + 1) {
            failures.push(`${name} overflows ${JSON.stringify(data.overflow)}`);
        }
        for (const item of data.samples) {
            if (item.missing || item.contrast == null) continue;
            const floor = item.label === 'heading' || item.label === 'kpi value' ? 3 : 4.5;
            if (item.contrast < floor) failures.push(`${name} ${item.label} contrast ${item.contrast} < ${floor} (${item.color})`);
        }
    }
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(failures, [], failures.join('\n'));
    const report = {
        status: 'PASS',
        catalog,
        catalogNarrow,
        workspace,
        tagFilterIds,
        pageErrors,
    };
    await writeFile(resolve(artifacts, 'catalog-browser.json'), `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify({ status: 'PASS', failures, catalog: catalog.samples, workspace: workspace.samples, overflow: { catalog: catalog.overflow, narrow: catalogNarrow.overflow, workspace: workspace.overflow } }, null, 2));
} catch (error) {
    console.error(JSON.stringify({ status: 'FAIL', message: error.message, pageErrors }, null, 2));
    process.exitCode = 1;
} finally {
    await browser?.close();
    await app.close();
}
