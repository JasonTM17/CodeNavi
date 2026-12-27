/**
 * Contrast and overflow for the pages restyled after the Stitch token change.
 * Live contest, leaderboard, history, and author. No invented metrics.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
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
// Wave-4 (phase 09-B): one published contest so the detail route (tabs, scoreboard,
// freeze-free state) is contrast-sampled in both themes too.
const contrastContestId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
await app.store.collection('codenavi.contests').insertOne({
    _id: contrastContestId,
    domainId: 'default',
    title: 'Contrast Cup',
    description: '',
    problemIds: [8],
    startAt: new Date(Date.now() - 3600e3),
    endAt: new Date(Date.now() + 2 * 3600e3),
    freezeAt: null,
    penaltyMinutes: 20,
    scoring: 'acm',
    status: 'published',
    createdBy: 1,
    createdAt: new Date(),
    updatedAt: new Date(),
});
const info = await app.start();
const { chromium } = await resolvePlaywright();
await mkdir(artifacts, { recursive: true });
const pageErrors = [];
let browser;
try {
    const executablePath = detectBrowserExecutable();
    browser = await chromium.launch({
        ...(executablePath ? { executablePath } : {}),
        headless: true,
        args: ['--no-sandbox'],
    });
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
    context.setDefaultTimeout(20000);
    const page = await context.newPage();
    page.on('pageerror', (error) => pageErrors.push(error.message));

    async function measure(label) {
        return page.evaluate((name) => {
            const lum = (rgb) => {
                const ch = rgb.map((v) => {
                    const s = v / 255;
                    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
                });
                return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
            };
            const parse = (value) => {
                const match = String(value || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([0-9.]+))?\)/);
                return match ? [Number(match[1]), Number(match[2]), Number(match[3]), match[4] ? Number(match[4]) : 1] : null;
            };
            const ratio = (fg, bg) => {
                const a = lum(fg);
                const b = lum(bg);
                const [hi, lo] = a > b ? [a, b] : [b, a];
                return (hi + 0.05) / (lo + 0.05);
            };
            const opaque = (node) => {
                const style = getComputedStyle(node);
                const ownStops = [...(style.backgroundImage || '').matchAll(/rgba?\((\d+),\s*(\d+),\s*(\d+)/g)].map((match) => [
                    Number(match[1]),
                    Number(match[2]),
                    Number(match[3]),
                ]);
                if (ownStops.length) return ownStops;
                const parsed = parse(style.backgroundColor);
                if (parsed && parsed[3] > 0.9) return [parsed.slice(0, 3)];
                return null;
            };
            const bgOf = (node) => {
                let current = node;
                while (current) {
                    const found = opaque(current);
                    if (found) return found;
                    current = current.parentElement;
                }
                return [[255, 255, 255]];
            };
            const probe = (selector) => {
                const node = [...document.querySelectorAll(selector)].find((item) => item.checkVisibility?.() !== false && !item.disabled);
                if (!node) return { selector, missing: true };
                const style = getComputedStyle(node);
                const fg = parse(style.color);
                const backgrounds = bgOf(node);
                const contrast = fg
                    ? Math.min(...backgrounds.map((bg) => ratio(fg.slice(0, 3), bg)))
                    : null;
                return {
                    selector,
                    text: (node.textContent || '').trim().slice(0, 40),
                    contrast: contrast == null ? null : Number(contrast.toFixed(2)),
                    color: style.color,
                    background: style.backgroundColor,
                };
            };
            // Non-text UI components (component boundaries) need >= 3:1 (WCAG 1.4.11).
            // The boundary is the element's visible edge (border when it differs from
            // its own background, else the background itself) vs the parent background.
            const probeNonText = (selector) => {
                const node = [...document.querySelectorAll(selector)].find((item) => item.checkVisibility?.() !== false && !item.disabled);
                if (!node) return { selector, nonText: true, missing: true };
                const style = getComputedStyle(node);
                const ownBg = parse(style.backgroundColor);
                const border = parse(style.borderTopColor);
                const borderVisible =
                    parseFloat(style.borderTopWidth) > 0 &&
                    border &&
                    border[3] > 0.9 && // transparent borders compute as rgba(0,0,0,0)
                    ownBg &&
                    ownBg[3] > 0.9 &&
                    !(border[0] === ownBg[0] && border[1] === ownBg[1] && border[2] === ownBg[2]);
                const edge = borderVisible ? border : ownBg && ownBg[3] > 0.9 ? ownBg : null;
                if (!edge) return { selector, nonText: true, missing: true };
                let p = node.parentElement;
                let pbg = null;
                while (p && !pbg) {
                    const parsed = parse(getComputedStyle(p).backgroundColor);
                    if (parsed && parsed[3] > 0.9) pbg = parsed.slice(0, 3);
                    p = p.parentElement;
                }
                if (!pbg) pbg = [255, 255, 255];
                return {
                    selector,
                    nonText: true,
                    text: (node.textContent || '').trim().slice(0, 40),
                    contrast: Number(ratio(edge.slice(0, 3), pbg).toFixed(2)),
                    color: style.borderTopColor,
                    background: style.backgroundColor,
                };
            };
            return {
                label: name,
                theme: document.querySelector('#codenavi')?.dataset.theme || 'light',
                overflow: { viewport: innerWidth, scroll: document.documentElement.scrollWidth },
                samples: [
                    probe('h1'),
                    probe('.cn-nav a[aria-current="page"]'),
                    probe('.cn-button.primary'),
                    probe('.cn-contest-state'),
                    probe('.cn-avatar'),
                    probe('.cn-result-meta'),
                    probe('#cn-run-submit-hint'),
                    probe('.cn-track-tab.active'),
                    probe('.cn-kpi-card span'),
                    probe('.cn-kpi-card strong'),
                    probe('.cn-problem-title'),
                    probe('.cn-table tbody td'),
                    probe('.cn-left-tab.active'),
                    probe('.cn-score-cell'),
                    probe('.cn-contest-freeze'),
                    probe('.cn-auth-sub'),
                    probe('.cn-auth-status'),
                    probe('.cn-auth-pillar-copy span'),
                    probe('.cn-auth-hint'),
                    probeNonText('.cn-button.primary'),
                    probeNonText('.cn-track-tab.active'),
                    probeNonText('.cn-input'),
                    probeNonText('.cn-select'),
                ],
            };
        }, label);
    }

    const shots = [];
    const routes = [
        ['catalog', '/codenavi'],
        ['contests', '/codenavi/contests'],
        ['contest-detail', `/codenavi/contests/${contrastContestId}`],
        ['leaderboard', '/codenavi/leaderboard'],
        ['history', '/codenavi/history'],
        ['author', '/codenavi/author'],
        ['account', '/codenavi/account'],
    ];
    for (const [name, path] of routes) {
        await page.setViewportSize({ width: 1440, height: 1000 });
        await page.goto(`${info.origin}${path}`);
        await page.locator('h1').waitFor();
        if ((await page.locator('#codenavi').getAttribute('data-theme')) !== 'light') {
            await page.locator('#cn-theme').click();
        }
        await page.waitForTimeout(550);
        shots.push(await measure(`${name}-light`));
        await page.screenshot({ path: resolve(artifacts, `1440-${name}-pages.png`), fullPage: true });
        await page.setViewportSize({ width: 390, height: 844 });
        shots.push(await measure(`${name}-390`));
        await page.setViewportSize({ width: 1440, height: 1000 });
        if ((await page.locator('#codenavi').getAttribute('data-theme')) !== 'dark') {
            await page.locator('#cn-theme').click();
        }
        await page.waitForTimeout(550);
        shots.push(await measure(`${name}-dark`));
        await page.screenshot({ path: resolve(artifacts, `1440-${name}-dark-pages.png`), fullPage: true });
    }

    const failures = [];
    for (const shot of shots) {
        if (shot.overflow.scroll > shot.overflow.viewport + 1) {
            failures.push(`${shot.label} overflows ${JSON.stringify(shot.overflow)}`);
        }
        for (const item of shot.samples) {
            if (item.missing || item.contrast == null) continue;
            const floor = item.nonText ? 3 : 4.5; // WCAG AA: 4.5:1 text, 3:1 non-text
            if (item.contrast < floor) {
                failures.push(`${shot.label} ${item.selector} "${item.text}" contrast ${item.contrast} < ${floor}`);
            }
        }
    }
    const report = { status: failures.length || pageErrors.length ? 'FAIL' : 'PASS', failures, pageErrors, shots };
    await writeFile(resolve(artifacts, 'pages-contrast.json'), `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify({
        status: report.status,
        failures,
        pageErrors,
        summary: shots.map((shot) => ({
            label: shot.label,
            overflow: shot.overflow,
            low: shot.samples.filter((item) => item.contrast != null && item.contrast < 4.5),
        })),
    }, null, 2));
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(failures, [], failures.join('\n'));
} catch (error) {
    console.error(JSON.stringify({ status: 'FAIL', message: error.message, pageErrors }, null, 2));
    process.exitCode = 1;
} finally {
    await browser?.close();
    await app.close();
}
