/** Real-Chromium appearance, locale-lifecycle and mobile checks for the game UI. */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createApp } from '../../apps/api/src/app.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const artifacts = resolve(process.env.CODENAVI_UI_ARTIFACTS || resolve(root, 'artifacts/ui'));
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

    async function verifyDesignPatternWorldLayout(viewportLabel, isDesktop) {
        const dpLayout = await page.evaluate(({ isDesktop }) => {
            const worlds = [...document.querySelectorAll('.cn-game-world')];
            const dpWorlds = worlds.filter((node) => node.getAttribute('data-world-pillar') === 'design_pattern');
            const dpOrder = dpWorlds.map((node) => node.getAttribute('data-world-id'));
            const dpDetails = dpWorlds.map((world) => {
                const worldId = world.getAttribute('data-world-id');
                const levelsEl = world.querySelector('.cn-game-levels');
                const levelNodes = [...world.querySelectorAll('.cn-game-level-card, .cn-game-level')];
                const uniqueLevelNodes = [...new Set(levelNodes)];
                const worldRect = world.getBoundingClientRect();
                const bannerEl = world.querySelector('.cn-game-world-banner');
                const bodyEl = world.querySelector('.cn-game-world-body');
                const headEl = world.querySelector('.cn-game-world-head');
                const chaptersEl = world.querySelector('.cn-game-chapters');
                const levelsStyle = levelsEl ? getComputedStyle(levelsEl) : null;
                const worldStyle = getComputedStyle(world);
                const gridTracks = levelsStyle
                    ? levelsStyle.gridTemplateColumns.trim().split(/\s+/).filter(Boolean)
                    : [];
                const levelRects = uniqueLevelNodes.map((node) => {
                    const r = node.getBoundingClientRect();
                    return {
                        levelId: node.getAttribute('data-level-id') || node.getAttribute('href') || '',
                        left: r.left,
                        top: r.top,
                        right: r.right,
                        bottom: r.bottom,
                        width: r.width,
                        height: r.height,
                        scrollWidth: node.scrollWidth,
                        clientWidth: node.clientWidth,
                    };
                });
                const bannerRect = bannerEl ? bannerEl.getBoundingClientRect() : null;
                const bodyRect = bodyEl ? bodyEl.getBoundingClientRect() : null;
                const headRect = headEl ? headEl.getBoundingClientRect() : null;
                const chaptersRect = chaptersEl ? chaptersEl.getBoundingClientRect() : null;
                return {
                    worldId,
                    classList: [...world.classList],
                    flexDirection: worldStyle.flexDirection,
                    gridColumnsCount: gridTracks.length,
                    worldRect: {
                        left: worldRect.left,
                        top: worldRect.top,
                        right: worldRect.right,
                        bottom: worldRect.bottom,
                        width: worldRect.width,
                        height: worldRect.height,
                        scrollWidth: world.scrollWidth,
                        clientWidth: world.clientWidth,
                    },
                    bodyOverflowX: bodyEl ? bodyEl.scrollWidth - bodyEl.clientWidth : 0,
                    levelsOverflowX: levelsEl ? levelsEl.scrollWidth - levelsEl.clientWidth : 0,
                    bannerRect: bannerRect ? { left: bannerRect.left, right: bannerRect.right, top: bannerRect.top, bottom: bannerRect.bottom } : null,
                    bodyRect: bodyRect ? { left: bodyRect.left, right: bodyRect.right, top: bodyRect.top, bottom: bodyRect.bottom } : null,
                    headRect: headRect ? { left: headRect.left, right: headRect.right, top: headRect.top, bottom: headRect.bottom } : null,
                    chaptersRect: chaptersRect ? { left: chaptersRect.left, right: chaptersRect.right, top: chaptersRect.top, bottom: chaptersRect.bottom } : null,
                    levelRects,
                };
            });

            const allWorldRects = worlds.map((world) => {
                const r = world.getBoundingClientRect();
                return {
                    worldId: world.getAttribute('data-world-id'),
                    left: r.left,
                    top: r.top,
                    right: r.right,
                    bottom: r.bottom,
                    width: r.width,
                    height: r.height,
                };
            });

            const allLevelRects = [...document.querySelectorAll('.cn-game-level')].map((node) => {
                const r = node.getBoundingClientRect();
                const world = node.closest('.cn-game-world');
                return {
                    worldId: world?.getAttribute('data-world-id') || '',
                    href: node.getAttribute('href') || '',
                    left: r.left,
                    top: r.top,
                    right: r.right,
                    bottom: r.bottom,
                    width: r.width,
                    height: r.height,
                };
            });

            return {
                isDesktop,
                viewportWidth: window.innerWidth,
                docScrollWidth: document.documentElement.scrollWidth,
                docClientWidth: document.documentElement.clientWidth,
                dpOrder,
                dpDetails,
                allWorldRects,
                allLevelRects,
            };
        }, { isDesktop });

        const boxesOverlap = (a, b) =>
            !(a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5);

        assert.deepEqual(
            dpLayout.dpOrder,
            ['patterns-creational', 'patterns-structural', 'patterns-behavioral', 'patterns-resilience'],
            `${viewportLabel}: design pattern worlds must render in canonical order`,
        );

        const expectedClasses = {
            'patterns-creational': 'is-wide-cols-4',
            'patterns-structural': 'is-wide-cols-5',
            'patterns-behavioral': 'is-wide-cols-5',
            'patterns-resilience': 'is-dp-capstone',
        };
        const expectedDesktopCols = {
            'patterns-creational': 4,
            'patterns-structural': 5,
            'patterns-behavioral': 5,
            'patterns-resilience': 1,
        };

        assert.ok(
            dpLayout.docScrollWidth <= dpLayout.docClientWidth + 1,
            `${viewportLabel}: map document must not clip or overflow horizontally (${dpLayout.docScrollWidth} > ${dpLayout.docClientWidth})`,
        );

        for (const detail of dpLayout.dpDetails) {
            const expectedClass = expectedClasses[detail.worldId];
            assert.ok(
                detail.classList.includes(expectedClass),
                `${viewportLabel}: ${detail.worldId} must carry class ${expectedClass} (got ${detail.classList.join(' ')})`,
            );
            assert.ok(
                detail.worldRect.width > 0 && detail.worldRect.height > 0,
                `${viewportLabel}: ${detail.worldId} must have positive dimensions`,
            );
            assert.ok(
                detail.worldRect.left >= -1 && detail.worldRect.right <= dpLayout.viewportWidth + 1,
                `${viewportLabel}: ${detail.worldId} must stay inside viewport (${detail.worldRect.left}..${detail.worldRect.right} vs ${dpLayout.viewportWidth})`,
            );
            assert.ok(
                detail.worldRect.scrollWidth <= detail.worldRect.clientWidth + 1 &&
                    detail.bodyOverflowX <= 1 &&
                    detail.levelsOverflowX <= 1,
                `${viewportLabel}: ${detail.worldId} must not horizontally clip its internal containers`,
            );

            if (isDesktop) {
                const expectedCols = expectedDesktopCols[detail.worldId];
                assert.equal(
                    detail.gridColumnsCount,
                    expectedCols,
                    `${viewportLabel}: ${detail.worldId} must compute ${expectedCols} grid columns (got ${detail.gridColumnsCount})`,
                );
                if (detail.worldId === 'patterns-resilience') {
                    assert.equal(detail.flexDirection, 'row', `${viewportLabel}: patterns-resilience must render as a horizontal capstone strip`);
                    assert.ok(
                        detail.bannerRect && detail.bodyRect && detail.bannerRect.right <= detail.bodyRect.left + 1,
                        `${viewportLabel}: patterns-resilience banner and body must sit side-by-side`,
                    );
                    assert.ok(
                        detail.headRect && detail.chaptersRect && detail.headRect.right <= detail.chaptersRect.left + 1,
                        `${viewportLabel}: patterns-resilience level strip must sit beside the world header`,
                    );
                }
            }

            for (const levelRect of detail.levelRects) {
                assert.ok(
                    levelRect.width > 0 && levelRect.height > 0,
                    `${viewportLabel}: level ${levelRect.levelId} in ${detail.worldId} must have positive dimensions`,
                );
                assert.ok(
                    levelRect.left >= detail.worldRect.left - 1 &&
                        levelRect.right <= detail.worldRect.right + 1 &&
                        levelRect.top >= detail.worldRect.top - 1 &&
                        levelRect.bottom <= detail.worldRect.bottom + 1,
                    `${viewportLabel}: level ${levelRect.levelId} must not be clipped by ${detail.worldId}`,
                );
                assert.ok(
                    levelRect.left >= -1 && levelRect.right <= dpLayout.viewportWidth + 1,
                    `${viewportLabel}: level ${levelRect.levelId} must stay inside viewport`,
                );
            }
        }

        for (let i = 0; i < dpLayout.allWorldRects.length; i += 1) {
            for (let j = i + 1; j < dpLayout.allWorldRects.length; j += 1) {
                const a = dpLayout.allWorldRects[i];
                const b = dpLayout.allWorldRects[j];
                assert.equal(
                    boxesOverlap(a, b),
                    false,
                    `${viewportLabel}: world cards ${a.worldId} and ${b.worldId} must not overlap`,
                );
            }
        }

        for (let i = 0; i < dpLayout.allLevelRects.length; i += 1) {
            for (let j = i + 1; j < dpLayout.allLevelRects.length; j += 1) {
                const a = dpLayout.allLevelRects[i];
                const b = dpLayout.allLevelRects[j];
                assert.equal(
                    boxesOverlap(a, b),
                    false,
                    `${viewportLabel}: level nodes ${a.href} (${a.worldId}) and ${b.href} (${b.worldId}) must not overlap`,
                );
            }
        }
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
                    if (skin === 'soft' && theme === 'dark') {
                        await verifyDesignPatternWorldLayout(`desktop-1440x1000-${skin}-${theme}`, true);
                        report.checks.push('desktop 1440x1000 design pattern worlds order, classes, grid columns, non-overlap & zero clipping');
                    }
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

    // Phone layout: locked one-screen studio shell, bottom sheets, 44px targets.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${info.origin}/codenavi/game`);
    await page.locator('.cn-game-map').waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth) <= 1);
    await verifyDesignPatternWorldLayout('mobile-390x844', false);
    report.checks.push('mobile 390x844 design pattern worlds order, classes, non-overlap & zero clipping');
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
    const shell = await page.evaluate(() => {
        const doc = document.documentElement;
        const stage = document.querySelector('.cn-sd-stage').getBoundingClientRect();
        const section = document.querySelector('.cn-game-level-studio').getBoundingClientRect();
        const sheetOpen = (id) => {
            const overlay = document.getElementById(id)?.closest('.cn-phone-sheet-overlay');
            return Boolean(overlay && !overlay.hidden);
        };
        return {
            overflow: doc.scrollWidth - doc.clientWidth,
            scrollHeight: doc.scrollHeight,
            innerHeight: window.innerHeight,
            stageHeight: stage.height,
            sectionBottom: section.bottom,
            paletteSheetOpen: sheetOpen('cn-sd-phone-palette'),
            inspectorSheetOpen: sheetOpen('cn-sd-phone-inspector'),
            hintsSheetOpen: sheetOpen('cn-game-phone-hints'),
            paletteVisible: document.querySelector('.cn-sd-palette')?.checkVisibility?.() !== false,
            inspectorVisible: document.querySelector('.cn-sd-inspector')?.checkVisibility?.() !== false,
            hintsVisible: document.querySelector('.cn-game-hints')?.checkVisibility?.() !== false,
        };
    });
    assert.ok(shell.overflow <= 1, `390px shell must not overflow horizontally (${shell.overflow}px)`);
    assert.ok(shell.scrollHeight <= shell.innerHeight + 1, `phone studio must fit one screen (${shell.scrollHeight} > ${shell.innerHeight})`);
    assert.ok(shell.sectionBottom <= shell.innerHeight + 1, 'level section must end inside the viewport');
    assert.ok(shell.stageHeight >= 500, `phone canvas stage must fill the board (${shell.stageHeight}px)`);
    assert.equal(shell.paletteSheetOpen, false);
    assert.equal(shell.inspectorSheetOpen, false);
    assert.equal(shell.hintsSheetOpen, false);
    assert.equal(shell.paletteVisible, false, 'palette is closed by default on phone');
    assert.equal(shell.inspectorVisible, false, 'inspector is closed by default on phone');
    assert.equal(shell.hintsVisible, false, 'hints stay in their sheet on phone');
    for (const selector of [
        '[data-action="game-run"]',
        '[data-action="game-submit"]',
        '.cn-game-back',
        '[data-action="game-open-palette"]',
        '[data-action="game-open-hints"]',
        '.cn-sd-phone-selected',
    ]) {
        const box = await page.locator(selector).first().boundingBox();
        assert.ok(box && box.width >= 44 && box.height >= 44, `${selector} must be at least 44x44: ${JSON.stringify(box)}`);
    }

    // Palette sheet opens from Add, hosts the existing palette DOM, hides locked rows, closes.
    await page.locator('[data-action="game-open-palette"]').click();
    const paletteDialog = page.locator('#cn-sd-phone-palette');
    await paletteDialog.waitFor();
    assert.equal(await paletteDialog.getAttribute('role'), 'dialog');
    assert.equal(await paletteDialog.getAttribute('aria-modal'), 'true');
    const paletteSheet = await page.evaluate(() => {
        const dialog = document.getElementById('cn-sd-phone-palette');
        const box = dialog.getBoundingClientRect();
        const add = document.querySelector('[data-action="game-open-palette"]');
        const locked = dialog.querySelector('.cn-sd-palette-locked');
        const close = dialog.querySelector('.cn-phone-sheet-close').getBoundingClientRect();
        return {
            width: box.width,
            bottom: box.bottom,
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            paletteInside: Boolean(dialog.querySelector('.cn-sd-palette .cn-sd-comp-btn[data-component]')),
            lockedHidden: !locked || locked.checkVisibility?.() === false,
            expanded: add.getAttribute('aria-expanded'),
            closeWidth: close.width,
            closeHeight: close.height,
            searchFont: parseFloat(getComputedStyle(dialog.querySelector('.cn-sd-palette-search')).fontSize),
            columns: getComputedStyle(dialog.querySelector('.cn-sd-palette-items')).flexDirection,
        };
    });
    assert.ok(paletteSheet.width <= 390 && paletteSheet.bottom <= 844);
    assert.ok(paletteSheet.overflow <= 1);
    assert.equal(paletteSheet.paletteInside, true);
    assert.equal(paletteSheet.lockedHidden, true);
    assert.equal(paletteSheet.expanded, 'true');
    assert.ok(paletteSheet.closeWidth >= 44 && paletteSheet.closeHeight >= 44);
    assert.ok(paletteSheet.searchFont >= 16, 'palette search input must be >=16px to avoid iOS zoom');
    assert.equal(paletteSheet.columns, 'column');
    // Modal isolation: scroll lock + inert background + trapped focus while open.
    const modalState = await page.evaluate(() => ({
        bodyLocked: document.body.classList.contains('cn-modal-open'),
        headerInert: Boolean(document.querySelector('.cn-game-level-head')?.inert),
        barInert: Boolean(document.querySelector('.cn-game-phone-bar')?.inert),
        dialogInert: Boolean(document.getElementById('cn-sd-phone-palette')?.inert),
    }));
    assert.equal(modalState.bodyLocked, true, 'open sheet must lock background scroll');
    assert.equal(modalState.headerInert, true, 'open sheet must inert the page header');
    assert.equal(modalState.barInert, true, 'open sheet must inert the phone action bar');
    assert.equal(modalState.dialogInert, false, 'open sheet keeps its own dialog interactive');
    for (let i = 0; i < 24; i += 1) await page.keyboard.press('Tab');
    for (let i = 0; i < 24; i += 1) await page.keyboard.press('Shift+Tab');
    assert.equal(
        await page.evaluate(() => Boolean(document.activeElement?.closest('#cn-sd-phone-palette'))),
        true,
        'focus must stay trapped inside the palette sheet',
    );
    // Backdrop click closes and restores focus to the opener, clearing lock + inert.
    await page.locator('.cn-phone-sheet-overlay:not([hidden]) .cn-phone-sheet-backdrop').click({ position: { x: 4, y: 4 } });
    await paletteDialog.waitFor({ state: 'hidden' });
    const afterSheet = await page.evaluate(() => ({
        bodyLocked: document.body.classList.contains('cn-modal-open'),
        headerInert: Boolean(document.querySelector('.cn-game-level-head')?.inert),
        barInert: Boolean(document.querySelector('.cn-game-phone-bar')?.inert),
        focusAdd: document.activeElement?.matches?.('[data-action="game-open-palette"]') === true,
    }));
    assert.equal(afterSheet.bodyLocked, false, 'closing a sheet must release the scroll lock');
    assert.equal(afterSheet.headerInert, false, 'closing a sheet must restore inert background');
    assert.equal(afterSheet.barInert, false, 'closing a sheet must restore the action bar');
    assert.equal(afterSheet.focusAdd, true, 'closing a sheet must restore focus to its opener');
    assert.equal(await page.locator('[data-action="game-open-palette"]').getAttribute('aria-expanded'), 'false');

    // Selection strip opens the inspector sheet; Escape closes and restores focus.
    const strip = page.locator('.cn-sd-phone-selected');
    assert.equal(await strip.getAttribute('aria-haspopup'), 'dialog');
    await strip.click();
    const inspectorDialog = page.locator('#cn-sd-phone-inspector');
    await inspectorDialog.waitFor();
    assert.equal(await inspectorDialog.getAttribute('role'), 'dialog');
    const inspectorSheet = await page.evaluate(() => {
        const dialog = document.getElementById('cn-sd-phone-inspector');
        const box = dialog.getBoundingClientRect();
        const stepper = dialog.querySelector('.cn-sd-stepper .cn-button.small');
        const toggle = dialog.querySelector('.cn-sd-toggle');
        const action = [...dialog.querySelectorAll('.cn-button.small')].find((node) => node.checkVisibility());
        return {
            width: box.width,
            inside: Boolean(dialog.querySelector('.cn-sd-inspector')),
            stepper: stepper ? stepper.getBoundingClientRect().height : 0,
            toggle: toggle ? toggle.getBoundingClientRect().height : 0,
            action: action ? Math.min(action.getBoundingClientRect().width, action.getBoundingClientRect().height) : 0,
        };
    });
    assert.ok(inspectorSheet.width <= 390);
    assert.equal(inspectorSheet.inside, true);
    assert.ok(inspectorSheet.stepper >= 44, `inspector stepper must be >=44px (${inspectorSheet.stepper})`);
    assert.ok(inspectorSheet.toggle >= 44, `inspector toggle row must be >=44px (${inspectorSheet.toggle})`);
    assert.ok(inspectorSheet.action >= 44, `inspector delete/duplicate actions must be >=44px (${inspectorSheet.action})`);
    await page.keyboard.press('Escape');
    await inspectorDialog.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('cn-sd-phone-selected')), true);

    // Hints open in their sheet; rows are 44px+ touch targets.
    await page.locator('[data-action="game-open-hints"]').click();
    const hintsDialog = page.locator('#cn-game-phone-hints');
    await hintsDialog.waitFor();
    assert.equal(await hintsDialog.locator('.cn-game-hints').count(), 1);
    for (const tier of ['nudge', 'diagram', 'solution']) {
        const box = await page.locator(`[data-testid="hint-tier-${tier}"]`).boundingBox();
        assert.ok(box && box.height >= 44, `hint row ${tier} must be >=44px tall: ${JSON.stringify(box)}`);
    }
    await hintsDialog.locator('.cn-phone-sheet-close').click();
    await hintsDialog.waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.cn-game-hints').count(), 1, 'hint panel returns to its single home node after closing');
    assert.equal(await page.locator('[data-action="game-open-hints"]').getAttribute('aria-expanded'), 'false');

    // Phone locale refresh relabels the action bar and sheets without duplicating nodes.
    await page.selectOption('#cn-locale', 'en');
    await page.waitForTimeout(100);
    assert.equal((await page.locator('.cn-game-phone-bar [data-action="game-run"]').textContent()).trim(), 'Run');
    assert.match(await page.locator('[data-action="game-open-hints"]').getAttribute('aria-label'), /Hints/);
    assert.equal(await page.locator('[data-action="game-open-palette"]').getAttribute('aria-label'), 'Add component');
    await page.selectOption('#cn-locale', 'vi');
    await page.waitForTimeout(100);
    await page.screenshot({ path: resolve(artifacts, 'game-appearance-390.png'), fullPage: false });
    report.checks.push('390px studio locks to one screen with bottom sheets, 44px targets and closed-by-default panels');

    // Breakpoint round-trip: phone -> desktop -> tablet -> phone keeps one copy
    // of every control and moves quota/nav/actions to the right home slot.
    const layoutSnapshot = () => page.evaluate(() => {
        const visible = (selector) => {
            const node = document.querySelector(selector);
            return Boolean(node && node.checkVisibility?.() !== false);
        };
        const count = (selector) => document.querySelectorAll(selector).length;
        return {
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            modalLocked: document.body.classList.contains('cn-modal-open'),
            phoneBarVisible: visible('.cn-game-phone-bar'),
            runInPhoneBar: Boolean(document.querySelector('.cn-game-phone-bar [data-action="game-run"]')),
            runInHeader: Boolean(document.querySelector('.cn-game-level-head [data-action="game-run"]')),
            quotaInHud: Boolean(document.querySelector('.cn-game-hud-telemetry > .cn-game-quota-line')),
            quotaInSubbar: Boolean(document.querySelector('.cn-game-subbar > .cn-game-quota-line')),
            quotaInBrief: Boolean(document.querySelector('.cn-game-brief-body-wrap > .cn-game-quota-line')),
            navInHeader: Boolean(document.querySelector('.cn-game-level-head .cn-game-level-nav')),
            navInHeadRight: Boolean(document.querySelector('.cn-game-level-head-right .cn-game-level-nav')),
            navInBrief: Boolean(document.querySelector('.cn-game-brief-body-wrap .cn-game-level-nav')),
            paletteCount: count('.cn-sd-palette'),
            inspectorCount: count('.cn-sd-inspector'),
            hintsCount: count('.cn-game-hints'),
            paletteOpen: !document.querySelector('#cn-sd-phone-palette')?.closest('.cn-phone-sheet-overlay')?.hidden,
            paletteExpanded: document.querySelector('[data-action="game-open-palette"]')?.getAttribute('aria-expanded'),
            briefExpanded: !document.querySelector('.cn-game-brief')?.classList.contains('is-collapsed'),
        };
    });
    await page.locator('[data-action="game-open-palette"]').click();
    await paletteDialog.waitFor();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.waitForFunction(() => !document.body.classList.contains('cn-modal-open'));
    const desktopAfterResize = await layoutSnapshot();
    assert.equal(desktopAfterResize.phoneBarVisible, false, 'desktop hides the phone action bar after resize');
    assert.equal(desktopAfterResize.runInHeader, true, 'desktop returns Run/Submit to the header');
    assert.equal(desktopAfterResize.runInPhoneBar, false, 'no duplicate Run in the hidden phone bar');
    assert.equal(desktopAfterResize.quotaInHud, true, 'desktop studio HUD owns the compact quota pill');
    assert.equal(desktopAfterResize.navInHeadRight, true, 'desktop moves level nav beside the header actions');
    assert.equal(desktopAfterResize.navInBrief, false, 'level nav leaves the goals card on desktop');
    assert.equal(desktopAfterResize.briefExpanded, true, 'desktop expands the goals island');
    assert.equal(desktopAfterResize.paletteOpen, false, 'resizing to desktop closes the phone sheet');
    assert.equal(desktopAfterResize.paletteExpanded, 'false');
    assert.equal(desktopAfterResize.paletteCount, 1);
    assert.equal(desktopAfterResize.inspectorCount, 1);
    assert.equal(desktopAfterResize.hintsCount, 1);
    assert.ok(desktopAfterResize.overflow <= 1, `desktop after resize must not overflow (${desktopAfterResize.overflow}px)`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight + 1), true, 'desktop studio still fits one viewport after resize');

    await page.setViewportSize({ width: 1024, height: 768 });
    await page.waitForFunction(() => !document.querySelector('.cn-game-level-head-right .cn-game-level-nav') || document.querySelector('.cn-game-subbar > .cn-game-quota-line'));
    const tabletAfterResize = await layoutSnapshot();
    assert.equal(tabletAfterResize.phoneBarVisible, false, 'tablet hides the phone action bar');
    assert.equal(tabletAfterResize.runInHeader, true, 'tablet keeps Run/Submit in the header');
    assert.equal(tabletAfterResize.quotaInSubbar, true, 'tablet keeps the quota line in the subbar (unchanged contract)');
    assert.equal(tabletAfterResize.quotaInHud, false, 'tablet must not move quota into the telemetry slot');
    assert.equal(tabletAfterResize.navInHeader, true, 'tablet keeps level nav in the title row');
    assert.equal(tabletAfterResize.navInHeadRight, false);
    assert.equal(tabletAfterResize.briefExpanded, false, 'tablet keeps the goals card collapsed');
    assert.equal(tabletAfterResize.paletteCount, 1);
    assert.equal(tabletAfterResize.inspectorCount, 1);
    assert.equal(tabletAfterResize.hintsCount, 1);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(() => Boolean(document.querySelector('.cn-game-phone-bar [data-action="game-run"]')));
    const phoneAfterResize = await layoutSnapshot();
    assert.equal(phoneAfterResize.phoneBarVisible, true);
    assert.equal(phoneAfterResize.runInPhoneBar, true, 'phone returns Run/Submit to the action bar');
    assert.equal(phoneAfterResize.runInHeader, false);
    assert.equal(phoneAfterResize.quotaInBrief, true, 'phone nests the quota line inside the goals body');
    assert.equal(phoneAfterResize.navInBrief, true, 'phone nests level nav inside the goals body');
    assert.equal(phoneAfterResize.briefExpanded, false, 'phone collapses the goals card by default');
    assert.equal(phoneAfterResize.paletteCount, 1);
    assert.equal(phoneAfterResize.inspectorCount, 1);
    assert.equal(phoneAfterResize.hintsCount, 1);
    assert.ok(phoneAfterResize.overflow <= 1, `phone after resize must not overflow (${phoneAfterResize.overflow}px)`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight + 1), true, 'phone studio still fits one screen after resize');
    report.checks.push('breakpoint round-trip keeps single controls and moves quota/nav/actions correctly');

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
