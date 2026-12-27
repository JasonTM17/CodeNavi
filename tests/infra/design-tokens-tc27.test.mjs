/**
 * TC-27 — Token colour/type/spacing/theme completeness and WCAG 2.2 contrast.
 *
 * Runs by default (zero skipped tests):
 *  - Pure WCAG math and nested var() extraction unit checks.
 *  - Static CSS token inventory across apps/web/src/styles (0 missing non-fallback tokens).
 *  - Real Chromium matrix: 8 combinations (light/dark x soft/sketch x vi/en) x 5 states
 *    (default, hover, selected, focus, error) with real :hover and :focus-visible.
 *  - Interactive indicators >= 3:1, Sketch --game-card-edge dashed edge, and Compose
 *    CompositionLocal JSON export verified against live Chromium computed colours.
 *
 * Tests never write into plans/ or modify repository files (clean-tree safe).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import {
    AA_INTERACTIVE_MIN,
    AA_TEXT_MIN,
    applyCombination,
    buildAndroidComposeTokens,
    checkTokenResolutionMatrix,
    collectCssTokenInventory,
    extractVarReferences,
    launchAuditBrowser,
    measureContrastMatrix,
    openGalleryPage,
} from '../../infra/release/design-layout-audit.mjs';
import {
    contrastRatio,
    compositeColor,
    parseComposeArgb,
    parseCssColor,
    relativeLuminance,
    toComposeArgb,
    webCombinations,
} from '../../apps/web/src/domain/ui-layout/contrast.mjs';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const ANDROID_JSON_PATH = join(ROOT, 'infra/release/android-compose-tokens-v1.json');

let browser;
let inventory;

before(async () => {
    browser = await launchAuditBrowser();
    inventory = collectCssTokenInventory({ root: ROOT });
});

after(async () => {
    if (browser) await browser.close();
});

test('WCAG relative luminance, contrast ratio and alpha compositing follow exact sRGB math', () => {
    assert.equal(Number(relativeLuminance('#ffffff').toFixed(6)), 1);
    assert.equal(relativeLuminance('#000000'), 0);
    assert.equal(contrastRatio('#000000', '#ffffff'), 21);
    assert.ok(Math.abs(contrastRatio('#777777', '#ffffff') - 4.478) < 0.001);
    // Threshold oracle is non-vacuous: 4.478 fails 4.5, 4.6 passes 4.5; 2.99 fails 3.0.
    assert.ok(contrastRatio('#777777', '#ffffff') < AA_TEXT_MIN);
    assert.ok(contrastRatio('#707070', '#ffffff') > AA_TEXT_MIN);
    assert.ok(2.99 < AA_INTERACTIVE_MIN);

    // Alpha compositing: 50% black over white -> grey ~127.5.
    const mixed = compositeColor('rgba(0, 0, 0, 0.5)', '#ffffff');
    assert.ok(Math.abs(mixed.r - 127.5) < 0.001 && mixed.a === 1);
    assert.ok(contrastRatio('rgba(0, 0, 0, 0.5)', '#ffffff') < AA_TEXT_MIN);

    // Computed Chromium formats parse cleanly.
    assert.deepEqual(parseCssColor('#047857'), { r: 4, g: 120, b: 87, a: 1 });
    assert.equal(toComposeArgb('#047857'), '#FF047857');
    assert.equal(toComposeArgb('rgba(20, 27, 24, 0.46)'), '#75141B18');
    const csSrgb = parseCssColor('color(srgb 0.0232157 0.426824 0.311529)');
    assert.ok(Math.abs(csSrgb.r - 5.92) < 0.05 && Math.abs(csSrgb.g - 108.84) < 0.05);
});

test('var() extractor handles nested fallbacks and fallback-less references', () => {
    const refs = extractVarReferences('a { x: var(--a, var(--b)); y: var(--c); z: var(--d, rgba(0,0,0,0.5)); }');
    const byToken = Object.fromEntries(refs.map((r) => [r.token, r.hasFallback]));
    assert.deepEqual(byToken, { '--a': true, '--b': false, '--c': false, '--d': true });
    // A nested no-fallback reference inside a fallback is still an unconditional dependency.
    const inv = extractVarReferences('a { x: var(--outer, var(--inner-needed)); }').filter((r) => !r.hasFallback).map((r) => r.token);
    assert.deepEqual(inv, ['--inner-needed']);
});

test('Static CSS inventory defines 203 tokens and leaves 0 non-fallback var() references unresolved', () => {
    assert.equal(inventory.missingNoFallback.length, 0, `missing no-fallback tokens: ${inventory.missingNoFallback}`);
    assert.ok(inventory.definedCount >= 130, `expected >=130 defined tokens, got ${inventory.definedCount}`);
    assert.ok(inventory.referencedCount >= 120, `expected >=120 referenced tokens, got ${inventory.referencedCount}`);
    assert.equal(inventory.definedCount, 203);
    assert.equal(inventory.referencedCount, 197);
    assert.equal(inventory.noFallbackReferencedCount, 188);
    // Only 5 fallback-only gallery helper vars are undefined globally, and every usage supplies a fallback.
    assert.deepEqual(inventory.fallbackOnlyUndefined, ['--border-width', '--text-caption', '--text-h2', '--text-h3', '--text-label'].sort());
    assert.ok(inventory.tokenDefinitions['--bg'].includes('#f4f6f7'));
    // Historical matrix reference (read-only when the gitignored report is present).
    assert.equal(inventory.matrixReference.documentedUniqueTokensAtPhase05, 130);
    assert.equal(inventory.matrixReference.documentedHardcodedLiteralsAtPhase05, 18);
    if (inventory.matrixReference.reportExists) assert.equal(inventory.matrixReference.matrixVerifiedInFile, true);
});

test('Android Compose token JSON obeys androidSkinAxis lock and has only 8-hex ARGB values, no var()', () => {
    const raw = readFileSync(ANDROID_JSON_PATH, 'utf8');
    const json = JSON.parse(raw);
    const lock = JSON.parse(readFileSync(join(ROOT, 'packages/contracts/version-lock-v1.json'), 'utf8'));
    const skinLock = lock.contractLockDecisions.softSketchSkin;

    assert.equal(json.androidSkinAxis, 'none-v1');
    assert.equal(json.androidSkinAxis, skinLock.androidSkinAxis);
    assert.equal(json.webCombinations, 8);
    assert.equal(json.webCombinations, skinLock.webCombinationsCount);
    assert.equal(json.androidCombinations, 4);
    assert.equal(json.androidCombinations, skinLock.androidCombinationsCount);
    assert.equal(json.sketchWebOnly, true);
    assert.deepEqual(Object.keys(json.combinations).sort(), ['dark-en', 'dark-vi', 'light-en', 'light-vi']);
    assert.ok(!raw.includes('var('), 'JSON export must not contain unresolved var()');
    assert.equal(Object.prototype.hasOwnProperty.call(json.combinations, 'sketch'), false);

    for (const [comboId, entry] of Object.entries(json.combinations)) {
        assert.ok(Object.keys(entry.colors).length >= 100, `${comboId} exports the full semantic palette`);
        for (const [token, value] of Object.entries(entry.colors)) {
            assert.match(value, /^#[0-9A-F]{8}$/, `${comboId} ${token} must be 8-digit #AARRGGBB`);
        }
        // Exported JSON palette itself is AA-legible for core semantic text pairs.
        assert.ok(contrastRatio(parseComposeArgb(entry.colors['--text']), parseComposeArgb(entry.colors['--bg'])) >= AA_TEXT_MIN);
        assert.ok(contrastRatio(parseComposeArgb(entry.colors['--muted']), parseComposeArgb(entry.colors['--panel'])) >= AA_TEXT_MIN);
        assert.ok(contrastRatio(parseComposeArgb(entry.colors['--accent-ink']), parseComposeArgb(entry.colors['--panel'])) >= AA_TEXT_MIN);
        assert.ok(contrastRatio(parseComposeArgb(entry.colors['--danger-ink']), parseComposeArgb(entry.colors['--danger-soft'])) >= AA_TEXT_MIN);
    }
    for (const value of Object.values(json.spacingDp)) assert.ok(Number.isFinite(value) && value > 0);
    for (const value of Object.values(json.fontSizeSp)) assert.ok(Number.isFinite(value) && value >= 11);
});

test('TC-27 Chromium: all tokens resolve non-empty across the 8 combinations (vi/en independent)', { timeout: 90000 }, async () => {
    const { page } = await openGalleryPage({ root: ROOT, browser });
    try {
        const resolution = await checkTokenResolutionMatrix(page, inventory);
        assert.equal(resolution.length, 8);
        for (const row of resolution) {
            assert.equal(row.missingCount, 0, `${row.combination} missing no-fallback tokens: ${row.emptyNoFallbackOnApp}`);
            assert.deepEqual(row.emptyDefinedOnApp, [], `${row.combination} has defined tokens resolving empty`);
            assert.deepEqual(row.emptyGameScoped, []);
            assert.equal(row.dataTheme.length > 0, true);
            assert.equal(row.langAttr.length, 2);
        }
        // Sketch overrides --game-card-edge with --line-strong via the real skins.css selector.
        await applyCombination(page, { theme: 'dark', skin: 'sketch', lang: 'vi' });
        const edgeValue = await page.locator('.cn-app').evaluate((el) => getComputedStyle(el).getPropertyValue('--game-card-edge').trim());
        const lineStrong = await page.locator('.cn-app').evaluate((el) => getComputedStyle(el).getPropertyValue('--line-strong').trim());
        assert.ok(edgeValue.length > 0 && edgeValue === lineStrong);

        // Regression for --canvas-grid: declared on .cn-app (where --line exists) so consumer gradients resolve.
        const canvasConsumer = await page.evaluate(() => {
            const app = document.querySelector('.cn-app');
            const probe = document.createElement('div');
            probe.style.cssText = 'background: radial-gradient(circle, var(--canvas-grid) 1px, transparent 1px) 0 0 / 22px 22px, var(--code); width:80px; height:80px;';
            app.append(probe);
            const out = { bgImage: getComputedStyle(probe).backgroundImage, tokenValue: getComputedStyle(app).getPropertyValue('--canvas-grid').trim() };
            probe.remove();
            return out;
        });
        assert.ok(canvasConsumer.tokenValue.length > 0, '--canvas-grid computed token value is non-empty');
        assert.ok(canvasConsumer.bgImage.includes('radial-gradient'), `--canvas-grid consumer gradient renders (got ${canvasConsumer.bgImage})`);
    } finally {
        await page.close();
    }
});

test('TC-27 Chromium: 8 combinations x 5 states contrast >= 4.5 text / >= 3 indicator', { timeout: 120000 }, async () => {
    const { page } = await openGalleryPage({ root: ROOT, browser });
    try {
        const result = await measureContrastMatrix(page);
        const expectedIds = webCombinations().map((c) => c.id).sort();
        assert.deepEqual(Object.keys(result.combinations).sort(), expectedIds);
        assert.equal(result.thresholdText, 4.5);
        assert.equal(result.thresholdInteractive, 3);

        for (const id of expectedIds) {
            const entry = result.combinations[id];
            assert.deepEqual(Object.keys(entry.states).sort(), ['default', 'error', 'focus', 'hover', 'selected']);
            for (const state of Object.values(entry.states)) assert.ok(state.length >= 2);
            assert.ok(entry.pass, `${id} failed contrast check`);
            assert.ok(entry.minTextRatioRaw >= 4.5, `${id} min text ratio ${entry.minTextRatio} < 4.5`);
            assert.ok(entry.minIndicatorRatioRaw >= 3.0, `${id} min indicator ratio ${entry.minIndicatorRatio} < 3.0`);
            assert.ok(entry.hoverProof.hoverChanged, `${id} default button :hover changed computed background`);
            assert.ok(entry.hoverProof.primaryHoverChanged, `${id} primary button :hover changed computed background`);
            const focusIndicators = entry.indicators.filter((i) => i.id.includes('focus'));
            for (const f of focusIndicators) {
                assert.equal(f.matchesFocusVisible, true, `${id} ${f.id} activated real :focus-visible`);
                assert.notEqual(f.outlineStyle, 'none');
            }
            if (id.includes('-sketch-')) {
                assert.equal(entry.gameCardEdge.mode, 'visible-dashed-edge');
                assert.equal(entry.gameCardEdge.borderStyle, 'dashed');
                assert.ok(entry.gameCardEdge.ratioVsSurface >= 3.0);
                assert.ok(entry.gameCardEdge.ratioVsAdjacentPanel >= 3.0);
            } else {
                assert.equal(entry.gameCardEdge.mode, 'transparent-by-design');
            }
        }
        assert.equal(result.languageIndependence.viVsEnIdenticalPerThemeSkin, true);
        assert.ok(result.summary.minTextRatio >= 4.5);
        assert.ok(result.summary.minIndicatorRatio >= 3.0);

        // Cross-check every JSON-exported colour against live Chromium computed style.
        const json = JSON.parse(readFileSync(ANDROID_JSON_PATH, 'utf8'));
        for (const [comboId, entry] of Object.entries(json.combinations)) {
            await applyCombination(page, { theme: entry.theme, skin: 'soft', lang: entry.lang });
            const liveColors = await page.evaluate(async (tokens) => {
                const C = await import('/src/domain/ui-layout/contrast.mjs');
                const app = document.querySelector('.cn-app');
                const holder = document.createElement('div');
                holder.style.cssText = 'position:fixed;left:-10000px;top:0;';
                app.append(holder);
                const out = {};
                for (const token of tokens) {
                    const probe = document.createElement('span');
                    probe.style.backgroundColor = `var(${token})`;
                    holder.append(probe);
                    out[token] = C.toComposeArgb(getComputedStyle(probe).backgroundColor);
                    probe.remove();
                }
                holder.remove();
                return out;
            }, Object.keys(entry.colors));
            assert.deepEqual(entry.colors, liveColors, `${comboId} exported colours match Chromium computed colours`);
        }

        // buildAndroidComposeTokens also reproduces the committed JSON (deterministic export).
        const rebuilt = await buildAndroidComposeTokens({ root: ROOT, page });
        assert.equal(rebuilt.androidSkinAxis, 'none-v1');
        assert.deepEqual(rebuilt.combinations['dark-en'].colors, json.combinations['dark-en'].colors);
    } finally {
        await page.close();
    }
});
