/** Real-Chromium appearance, locale-lifecycle and mobile checks for the game UI. */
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
    for (const candidate of ['playwright', 'playwright-core', pathToFileURL(require.resolve('playwright-core')).href]) {
        try {
            const mod = await import(candidate);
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
const app = createApp({ devLocal: true, port: 0, worker: true, seedProblems: true });
const info = await app.start();
const { chromium } = await resolvePlaywright();
await mkdir(artifacts, { recursive: true });
const report = { status: 'PASS', combinations: [], checks: [], pageErrors: [], httpErrors: [], failures: [] };
let browser;

try {
    const executablePath = detectBrowserExecutable();
    browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}), headless: true, args: ['--no-sandbox'] });
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
    context.setDefaultTimeout(25000);
    const page = await context.newPage();
    const appOrigin = new URL(info.origin).origin;
    page.on('pageerror', (error) => report.pageErrors.push(error.message));
    page.on('response', (response) => {
        if (response.status() >= 400 && new URL(response.url()).origin === appOrigin) {
            report.httpErrors.push(`${response.status()} ${response.url().slice(appOrigin.length)}`);
        }
    });

    async function setAppearance(skin, theme) {
        await page.selectOption('#cn-skin', skin);
        const current = await page.locator('#codenavi').getAttribute('data-theme');
        if (current !== theme) await page.locator('#cn-theme').click();
        // Border/color transitions are 150ms; probe final computed values only.
        await page.waitForTimeout(220);
        assert.equal(await page.locator('#codenavi').getAttribute('data-skin'), skin);
        assert.equal(await page.locator('#codenavi').getAttribute('data-theme'), theme);
        assert.equal(await page.locator('html').getAttribute('data-skin'), skin);
    }

    async function measure(label, route) {
        const sample = await page.evaluate(({ label, route }) => {
            const parse = (value) => {
                const match = String(value || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([0-9.]+))?\)/);
                return match ? [Number(match[1]), Number(match[2]), Number(match[3]), match[4] ? Number(match[4]) : 1] : null;
            };
            const lum = (rgb) => {
                const channels = rgb.map((value) => {
                    const channel = value / 255;
                    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
                });
                return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
            };
            const ratio = (fg, bg) => {
                const a = lum(fg);
                const b = lum(bg);
                return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
            };
            const composite = (fg, bg) => {
                const alpha = fg[3] ?? 1;
                return [0, 1, 2].map((index) => fg[index] * alpha + bg[index] * (1 - alpha));
            };
            const solidBase = (node) => {
                let current = node;
                while (current) {
                    const color = parse(getComputedStyle(current).backgroundColor);
                    if (color && color[3] > 0.9) return color.slice(0, 3);
                    current = current.parentElement;
                }
                return [255, 255, 255];
            };
            const backgrounds = (node) => {
                const style = getComputedStyle(node);
                const own = parse(style.backgroundColor);
                const base = own && own[3] > 0.9 ? own.slice(0, 3) : solidBase(node.parentElement);
                const stops = [...(style.backgroundImage || '').matchAll(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([0-9.]+))?\)/g)].map((match) => [
                    Number(match[1]), Number(match[2]), Number(match[3]), match[4] === undefined ? 1 : Number(match[4]),
                ]);
                // Composite translucent gradient stops over the real solid base;
                // treating their RGB channels as opaque invents dark backgrounds.
                return stops.length ? [...stops.map((stop) => composite(stop, base)), base] : [base];
            };
            const probe = (selector) => {
                const node = [...document.querySelectorAll(selector)].find((item) => item.checkVisibility?.() !== false);
                if (!node) return { selector, missing: true };
                const style = getComputedStyle(node);
                const fg = parse(style.color);
                if (!fg) return { selector, missing: true };
                const bgs = backgrounds(node);
                const contrast = Math.min(...bgs.map((bg) => ratio(fg.slice(0, 3), bg)));
                return { selector, text: (node.textContent || '').trim().slice(0, 50), contrast: Number(contrast.toFixed(2)), color: style.color, backgrounds: bgs };
            };
            const nonText = (selector) => {
                const node = document.querySelector(selector);
                if (!node) return { selector, missing: true };
                const style = getComputedStyle(node);
                const edge = parse(style.borderTopColor);
                const parent = node.parentElement ? backgrounds(node.parentElement)[0] : [255, 255, 255];
                if (!edge) return { selector, missing: true };
                const visibleEdge = composite(edge, parent);
                return { selector, nonText: true, contrast: Number(ratio(visibleEdge, parent).toFixed(2)), color: style.borderTopColor, backgrounds: [parent] };
            };
            const selectors = route === 'map'
                ? ['.cn-game-title', '.cn-game-sub', '.cn-game-stat-label', '.cn-game-stat-value', '.cn-game-world-title', '.cn-game-world-meta', '.cn-game-map .cn-game-level-title', '.cn-game-level-footer', '.cn-game-badge', '.cn-game-world-status', '.cn-game-level-cta']
                : ['.cn-game-level-title', '.cn-game-quota-line', '.cn-game-control-hint', '.cn-game-hints-subtitle', '.cn-game-hint-title', '.cn-game-hint-meta', '.cn-game-note', '.cn-sd-node-title', '.cn-sd-inspector', '.cn-button.primary'];
            const card = document.querySelector('.cn-game-level-card');
            const cardStyle = card ? getComputedStyle(card) : null;
            return {
                label,
                route,
                skin: document.querySelector('#codenavi')?.dataset.skin,
                theme: document.querySelector('#codenavi')?.dataset.theme,
                overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
                card: cardStyle ? { radius: cardStyle.borderTopLeftRadius, borderStyle: cardStyle.borderTopStyle } : null,
                samples: [...selectors.map(probe), nonText(route === 'map' ? '.cn-game-level-card.is-here' : '.cn-sd-port')],
            };
        }, { label, route });
        for (const item of sample.samples) {
            if (item.missing || item.contrast == null) continue;
            const floor = item.nonText ? 3 : 4.5;
            if (item.contrast < floor) report.failures.push(`${label} ${item.selector} contrast ${item.contrast} < ${floor}`);
        }
        if (sample.overflow > 1) report.failures.push(`${label} overflows by ${sample.overflow}px`);
        return sample;
    }

    for (const skin of ['soft', 'sketch']) {
        for (const theme of ['light', 'dark']) {
            for (const route of ['map', 'level']) {
                await page.setViewportSize({ width: 1440, height: 1000 });
                await page.goto(`${info.origin}/codenavi/game${route === 'level' ? '/level/41' : ''}`);
                await page.locator(route === 'map' ? '.cn-game-map' : '.cn-game-level').waitFor();
                await setAppearance(skin, theme);
                const label = `${route}-${skin}-${theme}`;
                const sample = await measure(label, route);
                if (route === 'map') {
                    assert.equal(sample.card.borderStyle, skin === 'sketch' ? 'dashed' : 'solid');
                    assert.equal(sample.card.radius, skin === 'sketch' ? '3px' : '12px');
                }
                report.combinations.push(sample);
                if (route === 'map') {
                    await page.screenshot({ path: resolve(artifacts, `game-${skin}-${theme}-map.png`), fullPage: true });
                }
            }
        }
    }

    // Reload restores both axes and the computed skin style, not only storage.
    await page.goto(`${info.origin}/codenavi/game`);
    await page.locator('.cn-game-map').waitFor();
    await setAppearance('sketch', 'dark');
    await page.reload();
    await page.locator('.cn-game-map').waitFor();
    assert.equal(await page.locator('#cn-skin').inputValue(), 'sketch');
    assert.equal(await page.locator('#codenavi').getAttribute('data-theme'), 'dark');
    assert.equal(await page.locator('.cn-game-level-card').first().evaluate((node) => getComputedStyle(node).borderTopStyle), 'dashed');
    report.checks.push('reload persists skin + theme and computed style');

    // Locale refresh keeps the exact workbench instance and its JSON draft.
    await page.goto(`${info.origin}/codenavi/game/level/41`);
    await page.locator('.cn-sd-workbench').waitFor();
    await page.locator('[data-action="toggle-json"]').click();
    const before = await page.locator('.cn-sd-json-area').inputValue();
    await page.evaluate(() => { window.__gameBoardIdentity = document.querySelector('.cn-sd-workbench'); });
    await page.selectOption('#cn-locale', 'en');
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => window.__gameBoardIdentity === document.querySelector('.cn-sd-workbench')), true);
    assert.equal(await page.locator('.cn-sd-json-area').inputValue(), before);
    assert.equal((await page.locator('[data-action="game-run"]').textContent()).trim(), 'Run');
    assert.match(await page.locator('.cn-game-hints-title').textContent(), /Hints/);
    await page.selectOption('#cn-locale', 'vi');
    report.checks.push('locale refresh preserves board instance and topology draft');

    // The warning is visible before native confirmation; dismiss leaves it unopened.
    const solution = page.locator('[data-testid="hint-tier-solution"]');
    page.once('dialog', (dialog) => dialog.dismiss());
    await solution.click();
    await page.waitForTimeout(80);
    assert.equal(await solution.getAttribute('aria-pressed'), 'false');
    assert.ok((await page.locator('[data-testid="hint-cap-warning"]').textContent()).trim().length > 0);
    page.once('dialog', (dialog) => dialog.accept());
    await Promise.all([
        page.waitForResponse((response) => response.url().includes('/game/hints') && response.status() === 200),
        solution.click(),
    ]);
    assert.equal(await solution.getAttribute('aria-pressed'), 'true');
    report.checks.push('hint warning precedes confirmation and opened state follows server response');

    // Phone layout: no overflow, 44px targets, horizontal palette and bottom-sheet inspector.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${info.origin}/codenavi/game`);
    await page.locator('.cn-game-map').waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth) <= 1);
    const mobileMapSkin = await page.evaluate(() => {
        const style = getComputedStyle(document.querySelector('.cn-game-world'));
        return { radius: style.borderTopLeftRadius, borderStyle: style.borderTopStyle };
    });
    assert.equal(mobileMapSkin.radius, '3px');
    assert.equal(mobileMapSkin.borderStyle, 'dashed');
    await page.goto(`${info.origin}/codenavi/game/level/41`);
    await page.locator('.cn-sd-workbench').waitFor();
    const mobileLevelSkin = await page.evaluate(() => {
        const style = getComputedStyle(document.querySelector('.cn-game-level-head'));
        return { radius: style.borderTopLeftRadius, borderStyle: style.borderTopStyle };
    });
    assert.equal(mobileLevelSkin.radius, '3px');
    assert.equal(mobileLevelSkin.borderStyle, 'dashed');
    for (const selector of ['[data-action="game-run"]', '[data-action="game-submit"]', '.cn-game-back', '.cn-game-hint']) {
        const box = await page.locator(selector).first().boundingBox();
        assert.ok(box && box.width >= 44 && box.height >= 44, `${selector} must be at least 44x44: ${JSON.stringify(box)}`);
    }
    const geometry = await page.evaluate(() => {
        const stage = document.querySelector('.cn-sd-stage').getBoundingClientRect();
        const inspector = document.querySelector('.cn-sd-inspector').getBoundingClientRect();
        const palette = document.querySelector('.cn-sd-palette-items');
        return {
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            inspectorBelowStage: inspector.top >= stage.bottom - 2,
            inspectorWidth: inspector.width,
            paletteWrap: getComputedStyle(palette).flexWrap,
            paletteScrollable: palette.scrollWidth >= palette.clientWidth,
        };
    });
    assert.ok(geometry.overflow <= 1);
    assert.equal(geometry.inspectorBelowStage, true);
    assert.ok(geometry.inspectorWidth <= 390);
    assert.equal(geometry.paletteWrap, 'nowrap');
    assert.equal(geometry.paletteScrollable, true);
    await page.screenshot({ path: resolve(artifacts, 'game-appearance-390.png'), fullPage: true });
    report.checks.push('390px layout has no overflow, 44px targets, scrolling palette and bottom-sheet inspector');

    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.httpErrors, []);
    assert.deepEqual(report.failures, []);
} catch (error) {
    report.status = 'FAIL';
    report.failures.push(error.stack || error.message);
    process.exitCode = 1;
} finally {
    await writeFile(resolve(artifacts, 'game-appearance.json'), `${JSON.stringify(report, null, 2)}\n`);
    if (browser) await browser.close();
    await app.close();
}

if (report.status === 'PASS') {
    console.log(`GAME_APPEARANCE_PASSED combinations=${report.combinations.length} checks=${report.checks.length} contrastFailures=0`);
} else {
    console.error(JSON.stringify(report, null, 2));
}
