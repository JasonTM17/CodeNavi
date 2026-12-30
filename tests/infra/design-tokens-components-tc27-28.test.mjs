/**
 * TC-27 / TC-28 token contracts and component state contracts audit.
 *
 * Runs by default (0 skipped tests) on clean HEAD files relative to import.meta.url.
 * Chromium runs over virtual origin http://tokens2728.test via Playwright context.route
 * serving real CSS and real ESM modules from disk: zero listening TCP sockets and
 * every external request aborted. Tests never write repository files; an optional
 * TC2728_RESULT_OUT outside the repo captures measured numbers for documentation.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
    TOKEN_LAYERS,
    buildComponentContracts,
    buildTokenContractEvidence,
    contrastRatio,
    normalizeColorKey,
    parseAntdThemeBindings,
    parseCssColor,
    roundRatio,
} from '../spec-models/domain/ui-tokens/token-contracts.mjs';
import {
    buildDesignTokensEvidence,
    canonicalJsonStringify,
    launchAuditBrowser,
    openTokenAuditSession,
    readTokenAuditInputs,
} from '../../infra/release/design-tokens-phase27-audit.mjs';
import {
    contrastRatio as referenceContrastRatio,
    parseCssColor as referenceParseCssColor,
} from '../spec-models/domain/ui-layout/contrast.mjs';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const EVIDENCE_PATH = resolve(ROOT, 'infra/release/design-tokens-phase27-evidence-v1.json');
const DOMAIN_PATH = resolve(ROOT, 'tests/spec-models/domain/ui-tokens/token-contracts.mjs');
const TEST_PATH = fileURLToPath(import.meta.url);

const summary = {
    scope: 'clean tree files relative to import.meta.url; Chromium virtual origin http://tokens2728.test via context.route (0 listen sockets)',
    tokenInventory: {},
    states: {},
    contrast: {},
    focusTab: {},
    syntax: {},
    mapping: {},
    androidFocus: {},
    components: {},
    liveAnnouncements: {},
    focusRecovery: {},
    boundaries: {
        humanApproval: 'PENDING_HUMAN',
        humanApprovalRun: 'NOT_RUN',
        screenReaders: { NVDA: 'NOT_RUN', VoiceOver: 'NOT_RUN', TalkBack: 'NOT_RUN' },
        composeAndroidRuntime: 'NOT_RUN (no adb, no emulator, no physical device)',
        antdReactWidgetMount: 'NOT_RUN (AntD adapter keys verified from theme-provider.tsx source; Chromium measures CSS/DOM + production native components)',
    },
};

let browser;
let session;
let galleryPage;
const pageErrors = [];

before(async () => {
    browser = await launchAuditBrowser();
    session = await openTokenAuditSession({ root: ROOT, browser });
    galleryPage = await session.openGalleryPage();
    galleryPage.on('pageerror', (err) => pageErrors.push(String(err?.message || err)));
    summary.browserVersion = browser.version();
});

after(async () => {
    try {
        if (session) await session.close();
        if (browser) await browser.close();
    } finally {
        const out = process.env.TC2728_RESULT_OUT;
        if (out && !resolve(out).startsWith(ROOT)) {
            writeFileSync(resolve(out), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
        }
    }
});

test('pure domain leaf, canonical LF evidence reproducibility and WCAG math cross-check', () => {
    const domainSource = readFileSync(DOMAIN_PATH, 'utf8').replace(/\r\n/g, '\n');
    assert.equal(/\b(?:import|export)\s[^;]*\bfrom\s*['"]node:/.test(domainSource), false, 'domain must not import node:*');
    assert.equal(/\bimport\s*\(/.test(domainSource), false, 'domain must have zero dynamic imports');
    const domainCodeOnly = domainSource
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/[^\n]*/g, '')
        .replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/g, "''");
    assert.equal(/\b(?:document|window|localStorage|sessionStorage)\b/.test(domainCodeOnly), false, 'domain must not touch DOM globals');
    assert.equal(/\bfetch\s*\(/.test(domainSource), false, 'domain must not fetch');
    assert.equal(/Date\.now|Math\.random/.test(domainSource), false, 'domain must not read clock or randomness');

    const selfSource = readFileSync(TEST_PATH, 'utf8');
    assert.equal(selfSource.includes('plans' + '/'), false, 'test source must not reference plans directory');
    assert.equal(selfSource.includes('.' + 'git'), false, 'test source must not reference git internals');

    const fresh = buildDesignTokensEvidence({ root: ROOT });
    const committedText = readFileSync(EVIDENCE_PATH, 'utf8').replace(/\r\n/g, '\n');
    const freshText = canonicalJsonStringify(fresh);
    assert.equal(committedText, freshText, 'committed evidence JSON must equal canonical build from current clean-tree CSS');
    assert.equal(canonicalJsonStringify(buildDesignTokensEvidence({ root: ROOT })), freshText, 'deterministic rebuild');
    assert.equal(committedText.endsWith('\n'), true);
    assert.equal(committedText.includes('\r'), false, 'canonical JSON uses LF only');
    assert.deepEqual(fresh, buildDesignTokensEvidence({ root: ROOT }));

    for (const pair of fresh.tokenAnalysis.contrastPairs) {
        for (const theme of ['light', 'dark']) {
            const p = pair.themes[theme];
            const ours = contrastRatio(p.fgValue, p.bgValue);
            const ref = referenceContrastRatio(p.fgValue, p.bgValue);
            assert.ok(Math.abs(ours - ref) < 1e-9, `${pair.id} ${theme}: domain ${ours} vs reference ${ref}`);
        }
    }
    assert.equal(contrastRatio('#000000', '#ffffff'), 21);
    assert.ok(Math.abs(contrastRatio('#777777', '#ffffff') - 4.478) < 0.001);
    assert.ok(contrastRatio('rgba(0, 0, 0, 0.5)', '#ffffff') < 4.5, 'alpha foreground is composited before luminance');
    assert.deepEqual(parseCssColor('#fff'), { r: 255, g: 255, b: 255, a: 1 });
    assert.deepEqual(referenceParseCssColor('#ffffff'), { r: 255, g: 255, b: 255, a: 1 });
});

test('3-layer inventory, duplicate colour/dimension inventory, 4 states and CSS-verified right/wrong examples', () => {
    const ev = buildDesignTokensEvidence({ root: ROOT });
    const ta = ev.tokenAnalysis;
    assert.deepEqual(TOKEN_LAYERS, ['primitive', 'semantic', 'component-variant']);
    assert.equal(ta.layers.length, 3);
    assert.equal(ta.layers.reduce((sum, l) => sum + l.tokenCount, 0), ta.tokenCount);
    assert.ok(ta.tokenCount >= 200, `expected >=200 token CSS custom properties, got ${ta.tokenCount}`);
    for (const layer of ta.layers) {
        assert.ok(layer.tokenCount > 0, `${layer.layer} non-empty`);
        assert.ok(layer.owner.length > 0);
    }
    assert.deepEqual(ta.unresolvedTokenValues, [], 'every token var() chain resolves without leftover var()');
    assert.ok(ta.tokens.every((t) => TOKEN_LAYERS.includes(t.layer) && t.owner && t.rawLight));

    assert.ok(ta.duplicateColors.light.length > 0 && ta.duplicateColors.dark.length > 0);
    assert.ok(ta.duplicateDimensions.length > 0 && ta.duplicateDimensions.some((d) => d.crossGroup));
    const accentDup = ta.duplicateColors.light.find((d) => d.tokens.includes('--accent') && d.tokens.includes('--accent-ink'));
    assert.ok(accentDup, 'light duplicate colour group includes --accent and --accent-ink');
    assert.ok(accentDup.independentLiteralTokens.includes('--accent'), 'duplicate is an independent literal, not only var() alias');
    const sixPx = ta.duplicateDimensions.find((d) => d.normalizedPx === '6px');
    assert.ok(sixPx && sixPx.tokens.includes('--radius-sm') && sixPx.tokens.includes('--radius-md'));

    const hc = ta.hardcodedLiteralsOutsideTokens;
    assert.equal(hc.paletteMatchingOccurrenceCount, 0, 'zero hardcoded hex duplicates matching palette outside token files (Wave 1 remediated .cn-sd-star-pin #ffffff)');

    summary.tokenInventory = {
        tokenCount: ta.tokenCount,
        layerCounts: Object.fromEntries(ta.layers.map((l) => [l.layer, l.tokenCount])),
        duplicateColorGroupsLight: ta.duplicateColors.light.length,
        duplicateColorGroupsDark: ta.duplicateColors.dark.length,
        duplicateDimensionGroups: ta.duplicateDimensions.length,
        crossGroupDimensionGroups: ta.duplicateDimensions.filter((d) => d.crossGroup).length,
        hardcodedHexOutsideTokens: hc.totalHexOccurrencesOutsideTokens,
        hardcodedHexMatchingPalette: hc.paletteMatchingOccurrenceCount,
        sixPxDuplicateTokens: sixPx.tokens,
    };

    assert.deepEqual(ta.stateMappings.map((s) => s.state), ['error', 'warning', 'success', 'pending']);
    for (const state of ta.stateMappings) {
        assert.equal(state.verifiedAgainstCss, true, `${state.state} verified against CSS rules`);
        assert.equal(state.themes.light.pass && state.themes.dark.pass, true, `${state.state} contrast >=4.5 both themes`);
    }
    summary.states = Object.fromEntries(ta.stateMappings.map((s) => [s.state, {
        textToken: s.textToken,
        surfaceToken: s.surfaceToken,
        accentToken: s.accentToken,
        evidenceSelector: s.evidenceSelector,
        lightTextOnSoft: s.themes.light.textOnSoftRatio,
        darkTextOnSoft: s.themes.dark.textOnSoftRatio,
        lightTextOnPanel: s.themes.light.textOnPanelRatio,
        darkTextOnPanel: s.themes.dark.textOnPanelRatio,
    }]));

    assert.equal(ta.usageGroupCoverage.allGroupsCovered, true);
    assert.deepEqual(ta.usageGroupCoverage.missingGroups, []);
    for (const ex of ta.usageExamples) {
        assert.equal(ex.right.verifiedAgainstCss, true, `right example ${ex.group} verified against CSS`);
        assert.equal(ex.wrong.verifiedAsWrong, true, `wrong example ${ex.group} proven wrong`);
    }

    // Non-vacuous check: changing CSS token declarations in source must break the verifiers.
    const inputs = readTokenAuditInputs(ROOT);
    const feedbackRel = 'apps/web/src/styles/design-system/components/shell-auth.css';
    const catalogRel = 'apps/web/src/styles/design-system/components/catalog-workspace.css';
    assert.ok(inputs.styleCssFiles[feedbackRel].includes('color: var(--danger-ink);'));
    const feedbackOriginal = inputs.styleCssFiles[feedbackRel];
    inputs.styleCssFiles[feedbackRel] = feedbackOriginal.replace(
        /(\.cn-field-error\s*\{[^}]*?)color:\s*var\(--danger-ink\)/,
        '$1color: var(--accent)',
    );
    assert.notEqual(inputs.styleCssFiles[feedbackRel], feedbackOriginal, 'feedback.css tamper applied');
    inputs.styleCssFiles[catalogRel] = inputs.styleCssFiles[catalogRel].replace(
        /(\.cn-verdict\.WA,[^{]*\{[^}]*?)color:\s*var\(--danger-ink\)/,
        '$1color: var(--accent)',
    );
    const tampered = buildTokenContractEvidence(inputs);
    const errorExample = tampered.tokenAnalysis.usageExamples.find((u) => u.group === 'status-error');
    assert.equal(errorExample.right.verifiedAgainstCss, false, 'tampered CSS is caught by right-example verifier');
    assert.equal(tampered.tokenAnalysis.stateMappings[0].verifiedAgainstCss, false, 'tampered CSS is caught by state verifier');
});

test('CSS ↔ AntD ↔ Compose mapping uses real adapter keys and reports Android transparent focus token truthfully', () => {
    const ev = buildDesignTokensEvidence({ root: ROOT });
    const ta = ev.tokenAnalysis;
    const antdThemePath = resolve(ROOT, 'apps/web/src/components/antd/theme-provider.tsx');
    const antdSource = existsSync(antdThemePath) ? readFileSync(antdThemePath, 'utf8').replace(/\r\n/g, '\n') : '';
    const parsedAntd = parseAntdThemeBindings(antdSource);
    if (antdSource) {
        assert.ok(parsedAntd.dynamic.length >= 20, `expected >=20 real AntD token() bindings, got ${parsedAntd.dynamic.length}`);
        assert.ok(ta.antdAdapter.staticValues.some((s) => s.antdTokenKey === 'borderRadius'));
    } else {
        assert.equal(parsedAntd.dynamic.length, 0, 'AntD sunsetted: zero AntD token bindings');
    }

    const tokenNames = new Set(ta.tokens.map((t) => t.name));
    const existingKotlinCss = new Set();
    for (const row of ta.nameMappings) {
        assert.ok(tokenNames.has(row.cssToken), `mapped CSS token exists: ${row.cssToken}`);
        assert.ok(row.composeTokenStatus === 'existing' || row.composeTokenStatus === 'proposed');
        if (row.antdTokenKey) {
            assert.ok(
                parsedAntd.dynamic.some((b) => b.antdTokenPath === row.antdTokenPath && b.antdTokenKey === row.antdTokenKey && b.cssToken === row.cssToken),
                `AntD row verified from adapter source: ${row.rowKey}`,
            );
        } else {
            assert.equal(row.antdTokenStatus, 'not-overridden-in-adapter');
        }
        if (row.composeTokenStatus === 'existing') {
            assert.equal(row.composeKotlinHexVerified, true);
            assert.ok(row.composeTokenName.startsWith('MaterialTheme.colorScheme.'));
            existingKotlinCss.add(row.cssToken);
        } else {
            assert.ok(row.composeTokenName.startsWith('DesignTokens.LIGHT_HEX_'));
        }
    }
    assert.equal(existingKotlinCss.size, 12, '12 CSS semantic tokens map to existing ThemeTokens.kt constants/ColorScheme slots');

    const af = ta.androidFocusFinding;
    assert.equal(af.composeJsonFocusPasses3to1, false);
    assert.equal(af.composeJsonAlpha, 0);
    assert.equal(af.composeJsonContrastVsLightPanel, 1);
    assert.equal(af.composeJsonContrastVsDarkPanel, 1);
    assert.equal(af.kotlinFocusRingConstantPresent, true, 'ThemeTokens.kt defines LIGHT_HEX_FOCUS_RING / DARK_HEX_FOCUS_RING per owner sign-off #2=A');
    assert.deepEqual(Object.keys(af.composeJsonValuesByCombination).sort(), ['dark-en', 'dark-vi', 'light-en', 'light-vi']);
    for (const v of Object.values(af.composeJsonValuesByCombination)) assert.equal(v, '#00000000');
    assert.equal(af.gameFocusRingJsonLight, '#FF0A8460');
    assert.equal(af.gameFocusRingJsonDark, '#FF5AD6AB');
    assert.ok(af.gameFocusRingContrastVsGameBgLight >= 3 && af.gameFocusRingContrastVsGameBgDark >= 3);

    assert.ok(ta.contrastPairs.every((p) => p.passBothThemes), 'all required WCAG token pairs pass in both themes');
    summary.mapping = {
        antdDynamicBindingCount: parsedAntd.dynamic.length,
        nameMappingRowCount: ta.nameMappings.length,
        composeExistingUniqueCssTokens: existingKotlinCss.size,
        composeProposedRowCount: ta.nameMappings.filter((r) => r.composeTokenStatus === 'proposed').length,
    };
    summary.androidFocus = {
        jsonValuesByCombination: af.composeJsonValuesByCombination,
        alpha: af.composeJsonAlpha,
        contrastVsLightPanel: af.composeJsonContrastVsLightPanel,
        contrastVsDarkPanel: af.composeJsonContrastVsDarkPanel,
        passes3to1: af.composeJsonFocusPasses3to1,
        kotlinFocusConstantPresent: af.kotlinFocusRingConstantPresent,
        gameFocusRingJsonLight: af.gameFocusRingJsonLight,
        gameFocusRingJsonDark: af.gameFocusRingJsonDark,
        gameFocusRingRatioLight: af.gameFocusRingContrastVsGameBgLight,
        gameFocusRingRatioDark: af.gameFocusRingContrastVsGameBgDark,
        cssFocusRingRawLight: af.cssFocusRingRawLight,
    };
    summary.contrast.staticPairsCount = ta.contrastPairs.length;
});

test('P28 pure component contract table records real props/events/pending/error/focus and declaredStateCount from state arrays', () => {
    const ev = buildDesignTokensEvidence({ root: ROOT });
    const cc = ev.componentContracts;
    assert.equal(cc.componentTypeCount, 12);
    assert.deepEqual(cc.components.map((c) => c.id), cc.sampleComponentIds);
    assert.equal(cc.declaredStateCount, cc.components.reduce((sum, c) => sum + c.states.length, 0));
    assert.equal(cc.declaredStateCount, 40);
    assert.deepEqual(cc.unusedReproductionDescriptorKeys, []);

    for (const c of cc.components) {
        assert.ok(c.props.length >= 2, `${c.id} props recorded`);
        assert.ok(Array.isArray(c.events), `${c.id} events array recorded`);
        for (const key of ['pending', 'error']) {
            assert.equal(typeof c[key].applicable, 'boolean');
            assert.ok(c[key].reasonVi && c[key].domContract);
            if (c[key].applicable) assert.ok(c.states.some((s) => s.state === c[key].declaredState) || c.id === 'verdict');
        }
        assert.ok(c.focusRecovery.ruleVi);
        for (const s of c.states) {
            assert.ok(s.action.op && s.action.expected && typeof s.action.expected === 'object');
        }
    }

    const domSource = readFileSync(resolve(ROOT, 'apps/web/src/core/ui/dom.mjs'), 'utf8').replace(/\r\n/g, '\n');
    for (const signature of [
        'export const button = (text, action, primary = false)',
        'export function select(options, value, label)',
        'export function showTable(headers, rows, hiddenColumns = [])',
        'export function toast(message, { kind = \'info\', timeout = TOAST_TIMEOUT } = {})',
        'export function verdictBadge(record)',
        'export function skeleton(kind = \'block\')',
        'export function empty(title, description, action = null)',
    ]) {
        assert.ok(domSource.includes(signature), `production dom.mjs signature verified: ${signature}`);
    }
});

/* Browser helpers */

async function applyTheme(page, theme) {
    await page.evaluate((t) => {
        document.documentElement.dataset.theme = t;
        document.documentElement.dataset.skin = 'soft';
        for (const el of document.querySelectorAll('.cn-app')) {
            el.dataset.theme = t;
            el.dataset.skin = 'soft';
        }
    }, theme);
}

test('Chromium: computed light/dark token values, computed contrast pairs, real Tab focus ring and syntax editor tokens', { timeout: 90000 }, async () => {
    const ev = buildDesignTokensEvidence({ root: ROOT });
    const ta = ev.tokenAnalysis;
    const allPairTokens = [...new Set([
        ...ta.contrastPairs.flatMap((p) => [p.fgToken, p.bgToken]),
        ...ta.nameMappings.map((m) => m.cssToken),
        ...ta.stateMappings.flatMap((s) => [s.textToken, s.surfaceToken, s.accentToken]),
    ])].sort();

    const browserComputedByTheme = {};
    const browserContrastByTheme = {};
    const realElementChecks = {};
    const focusChecks = {};
    const syntaxChecks = {};

    for (const theme of ['light', 'dark']) {
        await applyTheme(galleryPage, theme);

        const computed = await galleryPage.evaluate(({ tokens, pairs }) => {
            const app = document.querySelector('#ds-gallery .cn-app');
            const box = document.createElement('div');
            box.style.cssText = 'position:fixed;left:-12000px;top:0;';
            app.append(box);
            const tokenValues = {};
            for (const token of tokens) {
                const probe = document.createElement('span');
                probe.style.backgroundColor = `var(${token})`;
                box.append(probe);
                const cs = getComputedStyle(probe);
                tokenValues[token] = {
                    customProp: getComputedStyle(app).getPropertyValue(token).trim(),
                    probeBackground: cs.backgroundColor,
                };
                probe.remove();
            }
            const pairValues = {};
            for (const pair of pairs) {
                const wrap = document.createElement('div');
                wrap.style.backgroundColor = `var(${pair.bgToken})`;
                const probe = document.createElement('span');
                probe.style.color = `var(${pair.fgToken})`;
                probe.textContent = 'Aa';
                wrap.append(probe);
                box.append(wrap);
                pairValues[pair.id] = {
                    fg: getComputedStyle(probe).color,
                    bg: getComputedStyle(wrap).backgroundColor,
                };
                wrap.remove();
            }
            box.remove();
            return { tokenValues, pairValues };
        }, { tokens: allPairTokens, pairs: ta.contrastPairs });

        browserComputedByTheme[theme] = computed.tokenValues;
        const valueKey = theme === 'light' ? 'resolvedLight' : 'resolvedDark';
        const tokenEntries = new Map(ta.tokens.map((t) => [t.name, t]));
        for (const token of allPairTokens) {
            const entry = tokenEntries.get(token);
            const got = computed.tokenValues[token];
            assert.ok(got.customProp.length > 0, `${theme} ${token} computed custom property non-empty`);
            if (entry.valueKind === 'color') {
                assert.equal(
                    normalizeColorKey(got.probeBackground),
                    normalizeColorKey(entry[valueKey]),
                    `${theme} ${token}: browser computed ${got.probeBackground} equals evidence ${entry[valueKey]}`,
                );
            }
        }

        browserContrastByTheme[theme] = {};
        for (const pair of ta.contrastPairs) {
            const live = computed.pairValues[pair.id];
            const ratio = contrastRatio(live.fg, live.bg);
            const refRatio = referenceContrastRatio(live.fg, live.bg);
            assert.ok(Math.abs(ratio - refRatio) < 1e-9);
            assert.ok(ratio >= pair.floor, `${theme} ${pair.id}: browser ratio ${ratio.toFixed(4)} >= ${pair.floor}`);
            assert.ok(Math.abs(roundRatio(ratio) - pair.themes[theme].ratio) <= 0.01, `${pair.id} browser ratio matches evidence`);
            browserContrastByTheme[theme][pair.id] = roundRatio(ratio);
        }

        // Real gallery components (not just probes): error field text, verdict badges, input border.
        realElementChecks[theme] = await galleryPage.evaluate(() => {
            const effectiveBg = (start) => {
                const layers = [];
                for (let node = start; node && node.nodeType === 1; node = node.parentElement) {
                    const bg = getComputedStyle(node).backgroundColor;
                    if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') {
                        layers.push(bg);
                        if (bg.startsWith('rgb(') && !bg.includes('/')) break;
                    }
                }
                let r = 255, g = 255, b = 255;
                for (let i = layers.length - 1; i >= 0; i -= 1) {
                    const nums = layers[i].match(/[\d.]+/g).map(Number);
                    const a = nums.length >= 4 ? nums[3] : 1;
                    r = nums[0] * a + r * (1 - a);
                    g = nums[1] * a + g * (1 - a);
                    b = nums[2] * a + b * (1 - a);
                }
                return `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`;
            };
            const measure = (selector) => {
                const el = document.querySelector(`[data-component] ${selector}`);
                if (!el) return null;
                const cs = getComputedStyle(el);
                return {
                    color: cs.color,
                    borderColor: cs.borderTopColor,
                    backgroundColor: cs.backgroundColor,
                    effectiveBg: effectiveBg(el),
                };
            };
            return {
                fieldError: measure('[data-state="error"] .cn-field-error'),
                verdictAC: measure('.cn-verdict.AC'),
                verdictWA: measure('.cn-verdict.WA'),
                verdictPending: measure('.cn-verdict.is-pending'),
                inputBorder: measure('[data-state="default"] input.cn-input'),
            };
        });

        for (const key of ['fieldError', 'verdictAC', 'verdictWA', 'verdictPending']) {
            const m = realElementChecks[theme][key];
            assert.ok(m, `${theme} real element ${key} present in gallery`);
            m.fg = m.color;
            m.ratio = roundRatio(contrastRatio(m.color, m.effectiveBg));
            assert.ok(contrastRatio(m.color, m.effectiveBg) >= 4.5, `${theme} ${key} real contrast >=4.5 (${m.ratio})`);
        }
        const ib = realElementChecks[theme].inputBorder;
        ib.ratio = roundRatio(contrastRatio(ib.borderColor, ib.backgroundColor));
        ib.fg = ib.borderColor;
        ib.bg = ib.backgroundColor;
        assert.ok(contrastRatio(ib.borderColor, ib.backgroundColor) >= 3, `${theme} input border line-strong vs panel >=3:1 (${ib.ratio})`);

        // Real keyboard Tab :focus-visible measurements on normal button, primary button and input.
        await galleryPage.evaluate(() => {
            const app = document.querySelector('#ds-gallery .cn-app');
            const host = document.createElement('div');
            host.id = 'focus-audit-host';
            host.innerHTML = '<div style="background:var(--panel);padding:20px">' +
                '<button type="button" id="fa-start" class="cn-button">Start</button>' +
                '<button type="button" id="fa-normal" class="cn-button" style="margin-left:40px">Normal</button>' +
                '<button type="button" id="fa-primary" class="cn-button primary" style="margin-left:20px">Primary</button>' +
                '<input id="fa-input" class="cn-input" style="margin-left:20px" value="abc" aria-label="Focus input audit">' +
                '</div>';
            // Place focus targets on their own row without inline margin collapsing adjacency: Tab follows DOM order regardless.
            app.append(host);
        });
        focusChecks[theme] = [];
        await galleryPage.locator('#fa-start').focus();
        for (const id of ['fa-normal', 'fa-primary', 'fa-input']) {
            await galleryPage.keyboard.press('Tab');
            const snap = await galleryPage.evaluate((targetId) => {
                const el = document.getElementById(targetId);
                const cs = getComputedStyle(el);
                const parentBg = getComputedStyle(el.parentElement).backgroundColor;
                return {
                    activeId: document.activeElement?.id || null,
                    focusVisible: el.matches(':focus-visible'),
                    outlineColor: cs.outlineColor,
                    outlineWidth: cs.outlineWidth,
                    outlineStyle: cs.outlineStyle,
                    outlineOffset: cs.outlineOffset,
                    boxShadow: cs.boxShadow,
                    elementBg: cs.backgroundColor,
                    parentBg,
                    customFocusRing: cs.getPropertyValue('--focus-ring').trim(),
                };
            }, id);
            assert.equal(snap.activeId, id, `Tab from #fa-start focuses ${id}`);
            assert.equal(snap.focusVisible, true, `${id} matches :focus-visible via keyboard Tab`);
            assert.notEqual(snap.outlineStyle, 'none');
            assert.ok(parseFloat(snap.outlineWidth) >= 2);
            const ringVsOwnFill = roundRatio(contrastRatio(snap.outlineColor, snap.elementBg));
            const ringVsParentBg = roundRatio(contrastRatio(snap.outlineColor, snap.parentBg));
            assert.ok(ringVsOwnFill >= 3, `${theme} ${id} focus outline vs adjacent fill >=3:1 (${ringVsOwnFill})`);
            snap.ringContrastVsAdjacentFill = ringVsOwnFill;
            snap.ringContrastVsOuterPanel = ringVsParentBg;
            snap.adjacentSurfaceNote = parseFloat(snap.outlineOffset) < 0
                ? 'outline-offset âm nên vòng outline nằm sát bên trong fill của control; so với fill control'
                : 'outline nằm ngoài control';
            focusChecks[theme].push(snap);
        }
        await galleryPage.evaluate(() => document.getElementById('focus-audit-host')?.remove());

        // Real production editor syntax highlighter via attachCodeEditorGutter.
        const syntaxDom = await galleryPage.evaluate(async () => {
            const { attachCodeEditorGutter } = await import('/src/components/code-editor-gutter.mjs');
            const app = document.querySelector('#ds-gallery .cn-app');
            const host = document.createElement('div');
            host.id = 'syntax-audit-host';
            host.style.cssText = 'width:700px;background:var(--panel);';
            const textarea = document.createElement('textarea');
            textarea.value = '# ghi chú kiểm thử\ndef tinh_tong(a):\n    return int("42") + 123\n';
            host.append(textarea);
            app.append(host);
            const handle = attachCodeEditorGutter({
                textarea,
                runtimeId: () => 'python',
                runtimeLabel: () => 'Python',
            });
            host.replaceChildren(handle.surface);
            handle.sync();
            window.__syntaxAuditHandle = handle;
            const out = {};
            for (const kind of ['kw', 'str', 'num', 'cmt', 'fn', 'type']) {
                const span = host.querySelector(`.cn-editor-highlight .cn-hl-${kind}`);
                if (!span) { out[kind] = null; continue; }
                const cs = getComputedStyle(span);
                // Walk parent backgrounds to find effective opaque background.
                let bg = 'rgba(0, 0, 0, 0)';
                const chain = [];
                for (let node = span; node; node = node.parentElement) {
                    const b = getComputedStyle(node).backgroundColor;
                    chain.push({ tag: node.tagName, cls: node.className, bg: b });
                    if (b && b !== 'rgba(0, 0, 0, 0)' && b !== 'transparent') { bg = b; break; }
                }
                out[kind] = { fg: cs.color, bg, text: span.textContent, backgroundChain: chain };
            }
            return out;
        });
        syntaxChecks[theme] = {};
        for (const [kind, token] of [['kw', '--syn-kw'], ['str', '--syn-str'], ['num', '--syn-num'], ['cmt', '--syn-cmt'], ['fn', '--syn-fn'], ['type', '--syn-type']]) {
            const s = syntaxDom[kind];
            assert.ok(s, `${theme} syntax span .cn-hl-${kind} rendered`);
            const ratio = contrastRatio(s.fg, s.bg);
            assert.ok(ratio >= 4.5, `${theme} ${kind} on effective editor bg ratio ${ratio.toFixed(4)} >= 4.5`);
            const purePair = ta.contrastPairs.find((p) => p.id === `code-${token.replace(/^--/, '')}-on-editor-bg`);
            assert.ok(Math.abs(roundRatio(ratio) - purePair.themes[theme].ratio) <= 0.02);
            syntaxChecks[theme][kind] = { token, text: s.text, fg: s.fg, bg: s.bg, ratio: roundRatio(ratio), floor: 4.5 };
        }
        await galleryPage.evaluate(() => {
            window.__syntaxAuditHandle?.dispose?.();
            window.__syntaxAuditHandle = null;
            document.getElementById('syntax-audit-host')?.remove();
        });
    }

    summary.contrast = {
        staticPairsCount: ta.contrastPairs.length,
        minBrowserPairRatioByCategory: Object.fromEntries(['text', 'border', 'focus', 'code'].map((cat) => {
            const values = ta.contrastPairs.filter((p) => p.category === cat).flatMap((p) => [
                browserContrastByTheme.light[p.id],
                browserContrastByTheme.dark[p.id],
            ]);
            return [cat, Math.min(...values)];
        })),
        borderHairlineFloorRatios: {
            light: browserContrastByTheme.light['border-line-on-panel'],
            dark: browserContrastByTheme.dark['border-line-on-panel'],
        },
        pairsBrowser: browserContrastByTheme,
        realElementChecks,
        computedTokenMatchCount: allPairTokens.length * 2,
    };
    summary.focusTab = focusChecks;
    summary.syntax = syntaxChecks;
    assert.deepEqual(pageErrors, [], 'zero page errors during token/contrast/focus/syntax checks');
});

/* Browser-side DOM contract renderer: builds real elements via production dom.mjs
 * and wires explicit harness handlers only where gallery slots are static. */
async function mountContractCaseInBrowser({ component, state }) {
    const D = await import('/src/core/ui/dom.mjs');
    const O = await import('/src/core/ui/overlay.mjs');
    let host = document.getElementById('contract-host');
    if (!host) {
        host = document.createElement('div');
        host.id = 'contract-host';
        host.className = 'cn-app cn-catalog';
        host.style.cssText = 'width:960px;padding:16px;margin:0;background:var(--bg-page);';
        document.body.append(host);
    }
    host.dataset.theme = document.documentElement.dataset.theme || 'light';
    host.dataset.skin = 'soft';
    host.replaceChildren();
    const runtime = { events: [] };
    const track = (el, types = ['click']) => {
        for (const type of types) el.addEventListener(type, () => runtime.events.push(type));
    };
    const caseRoot = document.createElement('div');
    caseRoot.id = 'contract-case-root';
    caseRoot.className = 'cn-ds-card';
    host.append(caseRoot);
    window.__reproRuntime = runtime;
    window.__reproRoot = caseRoot;
    let target = null;

    if (component === 'button') {
        if (state === 'focus') {
            const sentinel = D.el('button', { type: 'button', id: 'contract-sentinel', class: 'cn-button', text: 'Trước' });
            caseRoot.append(sentinel);
        }
        const opts = { 'aria-pressed': state === 'selected' ? 'false' : undefined };
        const cleanProps = {};
        if (opts['aria-pressed']) cleanProps['aria-pressed'] = opts['aria-pressed'];
        const b = D.el('button', {
            type: 'button',
            class: state === 'loading' ? 'cn-button primary' : 'cn-button',
            text: state === 'loading' ? 'Đang chạy…' : 'Nút kiểm',
            ...(state === 'loading' ? { 'aria-busy': 'true', disabled: true } : {}),
            ...(state === 'disabled' ? { disabled: true } : {}),
            ...cleanProps,
        });
        if (state === 'selected') {
            b.addEventListener('click', () => b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') === 'true' ? 'false' : 'true'));
        }
        track(b);
        caseRoot.append(b);
        target = b;
    } else if (component === 'input') {
        if (state === 'focus') {
            caseRoot.append(D.el('button', { type: 'button', id: 'contract-sentinel', class: 'cn-button', text: 'Trước' }));
        }
        const isEmail = state === 'error';
        const input = D.el('input', {
            class: 'cn-input',
            type: isEmail ? 'email' : 'text',
            value: state === 'disabled' ? 'không sửa' : isEmail ? '' : '',
            'aria-invalid': isEmail ? 'false' : undefined,
            disabled: state === 'disabled' ? true : undefined,
            'aria-label': 'Input contract',
        });
        input.setAttribute('aria-invalid', isEmail ? 'false' : input.getAttribute('aria-invalid') || 'false');
        if (state === 'error') {
            const errText = D.el('span', { class: 'cn-field-error', text: 'Địa chỉ chưa hợp lệ' });
            input.addEventListener('input', () => {
                input.setAttribute('aria-invalid', String(!input.checkValidity()));
            });
            caseRoot.append(input, errText);
        } else {
            caseRoot.append(input);
        }
        track(input, ['input', 'change', 'focus', 'click']);
        target = input;
    } else if (component === 'select') {
        if (state === 'focus') {
            caseRoot.append(D.el('button', { type: 'button', id: 'contract-sentinel', class: 'cn-button', text: 'Trước' }));
        }
        const sel = D.select([['cpp', 'C++'], ['python', 'Python']], 'cpp', state === 'disabled' ? 'Bị khóa' : 'Ngôn ngữ');
        if (state === 'disabled') sel.disabled = true;
        track(sel, ['change', 'input']);
        caseRoot.append(sel);
        target = sel;
    } else if (component === 'tab') {
        const list = D.el('div', { class: 'cn-track-tabs', role: 'tablist', 'aria-label': 'Track contract' });
        const labels = ['Tab A', 'Tab B'];
        const tabs = labels.map((text, i) => {
            const selected = state === 'selected' ? i === 1 : i === 0;
            const disabled = state === 'disabled' && i === 1;
            return D.el('button', {
                type: 'button',
                class: `cn-track-tab${selected ? ' active' : ''}`,
                role: 'tab',
                'aria-selected': selected ? 'true' : 'false',
                tabindex: selected ? '0' : '-1',
                disabled: disabled ? true : undefined,
                text,
            });
        });
        const selectTab = (btn, focus = false) => {
            for (const t of tabs) {
                const on = t === btn;
                t.classList.toggle('active', on);
                t.setAttribute('aria-selected', String(on));
                t.setAttribute('tabindex', on ? '0' : '-1');
            }
            if (focus) btn.focus();
        };
        for (const [i, t] of tabs.entries()) {
            t.addEventListener('click', () => { if (!t.disabled) selectTab(t); });
            t.addEventListener('keydown', (event) => {
                if (event.key === 'ArrowRight') {
                    event.preventDefault();
                    selectTab(tabs[(i + 1) % tabs.length], true);
                } else if (event.key === 'ArrowLeft') {
                    event.preventDefault();
                    selectTab(tabs[(i - 1 + tabs.length) % tabs.length], true);
                }
            });
        }
        track(list, []);
        list.append(...tabs);
        caseRoot.append(list);
        target = list;
    } else if (component === 'dialog' && state === 'loading') {
        const sk = D.el('div', { class: 'cn-skeleton cn-skeleton-row', 'aria-label': 'Đang tải hộp thoại' });
        caseRoot.append(sk);
        target = sk;
    } else if (component === 'table') {
        if (state === 'default') {
            const tbl = D.showTable(['ID', 'Bài'], [D.el('tr', {}, [D.el('td', { text: '1' }), D.el('td', { text: 'Tổng' })]), D.el('tr', {}, [D.el('td', { text: '2' }), D.el('td', { text: 'Chuỗi' })])]);
            caseRoot.append(tbl);
            target = tbl;
        } else if (state === 'empty') {
            const btn = D.button('Tải lại', () => {});
            track(btn);
            const emptyNode = D.empty('Chưa có dữ liệu', 'Không có lượt nộp nào.', btn);
            caseRoot.append(emptyNode);
            target = emptyNode;
        } else if (state === 'loading') {
            const sk = D.el('div', { class: 'cn-skeleton' }, [D.el('div', { class: 'cn-skeleton-row' }), D.el('div', { class: 'cn-skeleton-row' })]);
            caseRoot.append(sk);
            target = sk;
        } else if (state === 'long-data') {
            const tbl = D.showTable(['ID', 'Tiêu đề rất dài'], [D.el('tr', {}, [D.el('td', { text: '99' }), D.el('td', { class: 'cn-ds-nowrap', text: 'Một tiêu đề rất dài '.repeat(12) })])]);
            tbl.style.width = '300px';
            caseRoot.append(tbl);
            target = tbl;
        }
    } else if (component === 'toast') {
        const cls = state === 'offline' ? 'cn-notice error' : 'cn-notice';
        const role = state === 'offline' ? 'alert' : 'status';
        const n = D.el('div', { class: cls, role }, [D.el('span', { class: 'cn-notice-text', text: state === 'offline' ? 'Mất kết nối — đang dùng dữ liệu đã tải.' : 'Thông báo thường.' })]);
        caseRoot.append(n);
        target = n;
    } else if (component === 'skeleton') {
        if (state === 'loading') {
            const sk = D.skeleton('list');
            caseRoot.append(sk);
            target = sk;
        } else {
            const e = D.empty('Đang chờ dữ liệu', 'Skeleton thay cho số 0 giả.');
            caseRoot.append(e);
            target = e;
        }
    } else if (component === 'tree') {
        const list = D.el('div', { class: 'cn-drawer-list', role: 'tree', 'aria-label': 'Tree contract' });
        const items = [0, 1, 2].map((i) => {
            const current = state === 'selected' ? i === 1 : i === 0;
            return D.el('div', {
                class: `cn-drawer-item${current ? ' is-current' : ''}`,
                role: 'treeitem',
                'aria-selected': current ? 'true' : 'false',
                tabindex: '-1',
            }, [
                D.el('span', { 'aria-hidden': 'true', text: String(i + 1) }),
                D.el('span', { class: 'cn-drawer-item-title', text: state === 'long-data' ? 'Màn ' + 'rất dài '.repeat(12) : `Mục ${i + 1}` }),
                D.el('span', { text: '3 sao' }),
            ]);
        });
        for (const item of items) {
            item.addEventListener('click', () => {
                for (const other of items) {
                    const on = other === item;
                    other.classList.toggle('is-current', on);
                    other.setAttribute('aria-selected', String(on));
                }
            });
        }
        track(list, []);
        list.append(...items);
        caseRoot.append(list);
        target = items[0];
    } else if (component === 'panel') {
        const preview = D.el('div', { class: 'cn-ds-panel-host' });
        const panel = D.el('div', { class: 'cn-drawer-panel' });
        const head = D.el('div', { class: 'cn-drawer-head' }, [D.el('span', { class: 'cn-drawer-title', text: state === 'loading' ? 'Đang tải' : 'Panel' })]);
        const list = D.el('div', { class: 'cn-drawer-list' });
        if (state === 'loading') {
            list.append(D.el('div', { class: 'cn-skeleton cn-skeleton-row' }), D.el('div', { class: 'cn-skeleton cn-skeleton-row' }));
        } else {
            const count = state === 'long-data' ? 14 : 3;
            for (let i = 0; i < count; i += 1) {
                list.append(D.el('div', { class: 'cn-drawer-item' }, [D.el('span', { text: String(i + 1) }), D.el('span', { class: 'cn-drawer-item-title', text: `Mục ${i + 1}` }), D.el('span', { text: '12' })]));
            }
        }
        panel.append(head, list);
        preview.append(panel);
        caseRoot.append(preview);
        target = panel;
    } else if (component === 'verdict') {
        if (state === 'default') {
            const wrap = D.el('div', {}, ['AC', 'WA', 'CE', 'TLE', 'MLE', 'RE', 'SE'].map((verdict) => D.verdictBadge({ verdict })));
            caseRoot.append(wrap);
            target = wrap;
        } else {
            const badge = D.verdictBadge({ lifecycle: 'running' });
            caseRoot.append(badge);
            target = badge;
        }
    } else if (component === 'tooltip') {
        if (state === 'focus') {
            caseRoot.append(D.el('button', { type: 'button', id: 'contract-sentinel', class: 'cn-button', text: 'Trước' }));
        }
        const tip = D.el('button', { type: 'button', class: 'cn-button cn-ds-tooltip', text: 'Giữ chuột hoặc Tab để xem tooltip' });
        caseRoot.append(tip);
        O.tooltip(tip, { text: 'Tooltip của CodeNavi' });
        target = tip;
    } else {
        throw new Error(`Unhandled contract mount ${component}:${state}`);
    }
    window.__reproTarget = target;
    window.__reproRestBg = getComputedStyle(target).backgroundColor;
    target.scrollIntoView({ block: 'center', inline: 'nearest' });
}

function markerAssertionInBrowser(expected) {
    const root = window.__reproRoot;
    const target = window.__reproTarget;
    const runtime = window.__reproRuntime || { events: [] };
    const checks = [];
    const check = (key, ok, actual) => checks.push({ key, ok: Boolean(ok), actual: actual === undefined ? null : actual });

    if (expected.eventType) {
        const count = runtime.events.filter((t) => t === expected.eventType).length;
        if (expected.eventCount !== undefined) check('eventCount', count === expected.eventCount, count);
        if (expected.minEventCount !== undefined) check('minEventCount', count >= expected.minEventCount, count);
    }
    for (const [prop, val] of Object.entries(expected.propEquals || {})) {
        check(`prop.${prop}`, target[prop] === val, target[prop]);
    }
    for (const [name, val] of Object.entries(expected.attrEquals || {})) {
        check(`attr.${name}`, target.getAttribute(name) === val, target.getAttribute(name));
    }
    if (expected.attrNonEmpty) {
        const v = target.getAttribute(expected.attrNonEmpty);
        check(`attrNonEmpty.${expected.attrNonEmpty}`, Boolean(v && v.trim()), v);
    }
    if (expected.classPresent) {
        check(`class.${expected.classPresent}`, target.classList.contains(expected.classPresent), target.className);
    }
    if (expected.pseudo) check(`pseudo.${expected.pseudo}`, target.matches(expected.pseudo), target.matches(expected.pseudo));
    if (expected.activeElementMatches) check('activeElementMatches', document.activeElement === target, document.activeElement?.tagName);
    if (expected.activeElementSelector) {
        check('activeElementSelector', Boolean(document.activeElement?.matches(expected.activeElementSelector)), document.activeElement?.outerHTML?.slice(0, 80));
    }
    if (expected.outlineWidthAtLeastPx !== undefined) {
        const w = parseFloat(getComputedStyle(target).outlineWidth);
        check('outlineWidthAtLeastPx', w >= expected.outlineWidthAtLeastPx, w);
    }
    if (expected.backgroundChangedFromRest) {
        const bg = getComputedStyle(target).backgroundColor;
        check('backgroundChangedFromRest', bg !== window.__reproRestBg, { rest: window.__reproRestBg, now: bg });
    }
    if (expected.textMinLengthOnSelector) {
        const el = root.querySelector(expected.textMinLengthOnSelector.selector);
        const len = (el?.textContent || '').trim().length;
        check('textMinLengthOnSelector', len >= expected.textMinLengthOnSelector.minLength, len);
    }
    if (expected.selectorCountEquals) {
        const c = root.querySelectorAll(expected.selectorCountEquals.selector).length;
        check('selectorCountEquals', c === expected.selectorCountEquals.count, c);
    }
    if (expected.selectorCountAtLeast) {
        const c = root.querySelectorAll(expected.selectorCountAtLeast.selector).length;
        check('selectorCountAtLeast', c >= expected.selectorCountAtLeast.min, c);
    }
    if (expected.attrEqualsOnSelector) {
        const spec = expected.attrEqualsOnSelector;
        const el = root.querySelector(spec.selector);
        check(`attrOn.${spec.selector}.${spec.name}`, el?.getAttribute(spec.name) === spec.value, el?.getAttribute(spec.name));
    }
    if (expected.propEqualsOnSelector) {
        const spec = expected.propEqualsOnSelector;
        const el = root.querySelector(spec.selector);
        check(`propOn.${spec.selector}.${spec.name}`, el?.[spec.name] === spec.value, el?.[spec.name]);
    }
    if (expected.cssPropertyEqualsOnSelector) {
        const spec = expected.cssPropertyEqualsOnSelector;
        const el = root.querySelector(spec.selector);
        const actual = el ? getComputedStyle(el)[spec.property] : null;
        check(`css.${spec.property}`, actual === spec.value, actual);
    }
    if (expected.scrollableHorizontally || expected.overflowXIn) {
        const measured = window.__reproMeasured || {};
        if (expected.scrollableHorizontally) check('scrollableHorizontally', measured.scrollWidth > measured.clientWidth && measured.scrollLeftAfter > 0, measured);
        if (expected.overflowXIn) check('overflowXIn', expected.overflowXIn.includes(measured.overflowX), measured.overflowX);
    }
    if (expected.selectorTextsEqualSet) {
        const actual = [...root.querySelectorAll(expected.selectorTextsEqualSet.selector)].map((el) => el.textContent.trim()).sort();
        const wanted = [...expected.selectorTextsEqualSet.values].sort();
        check('selectorTextsEqualSet', JSON.stringify(actual) === JSON.stringify(wanted), actual);
    }
    if (expected.textNotContains !== undefined) {
        check('textNotContains', !String(target.textContent || '').includes(expected.textNotContains), target.textContent);
    }
    if (expected.valueLength !== undefined) {
        const len = String(target.value || '').length;
        check('valueLength', len === expected.valueLength, len);
    }
    if (checks.length === 0) check('nonEmptyMarkerChecks', false, 'expected object produced zero assertions');
    return { pass: checks.every((c) => c.ok), checks };
}

async function runStateReproduction(page, componentId, entry) {
    const { action } = entry;
    const op = action.op;

    if (op === 'production-gallery-dialog') {
        const opener = page.locator(action.openSelector).first();
        await opener.scrollIntoViewIfNeeded();
        await opener.focus();
        await page.evaluate((sel) => {
            const openerEl = document.querySelector(sel);
            window.__openerRef = openerEl;
            window.__openerFocusEvents = 0;
            openerEl.addEventListener('focus', () => { window.__openerFocusEvents += 1; });
        }, action.openSelector);
        await page.keyboard.press('Enter');
        const dialog = page.locator('[role="dialog"][aria-modal="true"]').first();
        await dialog.waitFor({ state: 'visible', timeout: 8000 });
        const during = await page.evaluate(() => {
            const d = document.querySelector('[role="dialog"][aria-modal="true"]');
            const shell = document.querySelector('#ds-gallery .cn-app');
            return {
                activeInsideDialog: Boolean(d && d.contains(document.activeElement)),
                backgroundScrollLocked: document.body.classList.contains('cn-modal-open'),
                galleryShellInert: Boolean(shell?.inert),
            };
        });
        await page.keyboard.press('Escape');
        await page.locator('[role="dialog"]').waitFor({ state: 'detached', timeout: 8000 });
        const after = await page.evaluate(() => {
            const shell = document.querySelector('#ds-gallery .cn-app');
            return {
                isOpener: document.activeElement === window.__openerRef,
                openerFocusEvents: window.__openerFocusEvents,
                backgroundScrollUnlocked: !document.body.classList.contains('cn-modal-open'),
                galleryShellNotInert: !shell?.inert,
            };
        });
        const result = {
            productionDialogOpened: during.activeInsideDialog,
            closedByEscape: true,
            focusReturnedToOpener: after.isOpener,
            openerFocusEvents: after.openerFocusEvents,
            during,
            after,
        };
        assert.equal(result.productionDialogOpened, true);
        assert.equal(result.closedByEscape, true);
        assert.equal(result.focusReturnedToOpener, true, 'Dialog Escape returns focus to opener');
        assert.equal(result.openerFocusEvents, 1, 'exactly one focus return event on opener');
        assert.equal(after.backgroundScrollUnlocked, true);
        assert.equal(after.galleryShellNotInert, true);
        summary.focusRecovery.dialogProduction = { documentedTarget: 'trigger-opener', measuredTarget: 'opener element', ...result };
        return { component: componentId, state: entry.state, op, bindingMode: entry.bindingMode, pass: true, result };
    }

    if (op === 'production-gallery-toast') {
        const trigger = page.locator(action.triggerSelector).first();
        await trigger.scrollIntoViewIfNeeded();
        await trigger.click();
        const toastItem = page.locator(action.toastSelector).last();
        let appeared = false;
        try {
            await toastItem.waitFor({ state: 'visible', timeout: 5000 });
            appeared = true;
        } catch {
            appeared = false;
        }
        assert.equal(appeared, true, `${componentId}:${entry.state} toast appeared`);
        const stackInfo = await page.evaluate(() => {
            const s = document.querySelector('#cn-toasts');
            return Boolean(s && s.getAttribute('role') === 'status' && s.getAttribute('aria-live') === 'polite');
        });
        await toastItem.locator('.cn-toast-close').first().click();
        await toastItem.waitFor({ state: 'detached', timeout: 5000 });
        const result = { toastAppeared: appeared, toastDismissed: true, liveStackPresent: stackInfo };
        assert.equal(stackInfo, true);
        return { component: componentId, state: entry.state, op, bindingMode: entry.bindingMode, pass: true, result };
    }

    await page.evaluate(mountContractCaseInBrowser, { component: componentId, state: entry.state });
    const scoped = (selector) => page.locator(`#contract-case-root ${selector}`).first();

    if (op === 'render-only') {
        // DOM already rendered by real dom.mjs builders above.
    } else if (op === 'click') {
        await scoped(action.selector).click();
    } else if (op === 'hover') {
        await scoped(action.selector).hover();
        await page.waitForTimeout(180);
    } else if (op === 'tab-to') {
        await page.locator('#contract-sentinel').focus();
        await page.keyboard.press('Tab');
    } else if (op === 'active-hold') {
        const loc = scoped(action.selector);
        await loc.scrollIntoViewIfNeeded();
        const box = await loc.boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        try {
            const m = await page.evaluate(markerAssertionInBrowser, action.expected);
            assert.equal(m.pass, true, `${componentId}:${entry.state} active marker failed: ${JSON.stringify(m.checks)}`);
            return { component: componentId, state: entry.state, op, bindingMode: entry.bindingMode, pass: true, markerChecks: m.checks };
        } finally {
            await page.mouse.up();
            await page.mouse.move(0, 0);
        }
    } else if (op === 'native-activate-attempt') {
        await page.evaluate((selector) => {
            const el = window.__reproRoot.querySelector(selector);
            try { el.focus(); } catch {}
            try { el.click(); } catch {}
            el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
            document.activeElement?.blur?.();
        }, action.selector);
    } else if (op === 'fill') {
        await scoped(action.selector).fill(action.value);
    } else if (op === 'select-option') {
        await scoped(action.selector).selectOption(action.value);
    } else if (op === 'key-on-selector') {
        const loc = scoped(action.selector);
        await loc.focus();
        await page.keyboard.press(action.key);
    } else if (op === 'horizontal-scroll-check') {
        await page.evaluate((selector) => {
            const el = window.__reproRoot.querySelector(selector);
            const before = el.scrollLeft;
            el.scrollLeft = 80;
            window.__reproMeasured = {
                scrollWidth: el.scrollWidth,
                clientWidth: el.clientWidth,
                scrollLeftBefore: before,
                scrollLeftAfter: el.scrollLeft,
                overflowX: getComputedStyle(el).overflowX,
            };
        }, action.selector);
    } else {
        throw new Error(`Unknown reproduction op ${op}`);
    }

    const m = await page.evaluate(markerAssertionInBrowser, action.expected);
    await page.mouse.move(0, 0);
    return { component: componentId, state: entry.state, op, bindingMode: entry.bindingMode, pass: m.pass, markerChecks: m.checks };
}

test('Chromium P28: all 39 declared states reproduce via actions and declaredStateCount != gallery card count', { timeout: 110000 }, async () => {
    const ev = buildDesignTokensEvidence({ root: ROOT });
    const cc = ev.componentContracts;
    await applyTheme(galleryPage, 'light');

    const domDeclaration = await galleryPage.evaluate(() => {
        const sections = [...document.querySelectorAll('#ds-gallery [data-component]')].map((sec) => ({
            id: sec.dataset.component,
            states: sec.dataset.states.trim().split(/\s+/),
        }));
        return {
            sections,
            declaredStateCount: sections.reduce((sum, s) => sum + s.states.length, 0),
            galleryCardCount: document.querySelectorAll('#ds-gallery .cn-ds-card').length,
        };
    });

    assert.equal(domDeclaration.sections.length, cc.componentTypeCount);
    for (const c of cc.components) {
        const live = domDeclaration.sections.find((s) => s.id === c.id);
        assert.ok(live, `gallery section ${c.id} mounted`);
        assert.deepEqual(c.states.map((s) => s.state), live.states, `${c.id} contract states equal live DOM data-states`);
    }
    assert.equal(domDeclaration.declaredStateCount, cc.declaredStateCount);
    assert.notEqual(
        domDeclaration.declaredStateCount,
        domDeclaration.galleryCardCount,
        'declaredStateCount must never be equated with gallery card count',
    );

    const results = [];
    for (const c of cc.components) {
        for (const entry of c.states) {
            const r = await runStateReproduction(galleryPage, c.id, entry);
            assert.equal(r.pass, true, `${c.id}:${entry.state} reproduction marker failed: ${JSON.stringify(r.markerChecks || r.result)}`);
            results.push(r);
        }
    }
    assert.equal(results.length, cc.declaredStateCount);
    assert.ok(results.every((r) => r.pass));

    summary.components = {
        componentTypeCount: cc.componentTypeCount,
        declaredStateCount: cc.declaredStateCount,
        domDeclaredStateCount: domDeclaration.declaredStateCount,
        galleryCardCount: domDeclaration.galleryCardCount,
        declaredStateCountFormula: 'sum of section.dataset.states lengths (verified equal to parsed section() arrays), never .cn-ds-card count',
        reproducedStateCount: results.filter((r) => r.pass).length,
        productionGalleryActionCount: results.filter((r) => r.bindingMode === 'production-gallery-action').length,
        realDomContractRendererCount: results.filter((r) => r.bindingMode === 'real-dom-contract-renderer').length,
        tooltipComponentStatus: cc.components.find((c) => c.id === 'tooltip').componentStatus,
        stateResults: results.map((r) => ({ component: r.component, state: r.state, op: r.op, bindingMode: r.bindingMode, pass: r.pass })),
    };
});

test('Chromium P28: production error/retry focus recovery and MutationObserver final-only announcement contract', { timeout: 90000 }, async () => {
    // 1) Strict zero-pending-write live region renderer on harness DOM using production feedback-states contracts.
    const strictLive = await galleryPage.evaluate(async () => {
        const F = await import('/tests/spec-models/domain/feedback-states.mjs');
        let host = document.getElementById('contract-host');
        if (!host) {
            host = document.createElement('div');
            host.id = 'contract-host';
            host.className = 'cn-app cn-catalog';
            document.body.append(host);
        }
        host.replaceChildren();
        const wrap = document.createElement('div');
        const visualPending = document.createElement('p');
        visualPending.setAttribute('aria-live', 'off');
        visualPending.className = 'cn-game-status';
        let live = document.createElement('div');
        live.setAttribute('role', 'status');
        live.setAttribute('aria-live', 'polite');
        wrap.append(visualPending, live);
        host.append(wrap);

        const observe = (node) => {
            const batches = [];
            const obs = new MutationObserver((records) => {
                batches.push({ recordCount: records.length, types: records.map((r) => r.type), text: node.textContent });
            });
            obs.observe(node, { characterData: true, childList: true, subtree: true });
            return { batches, disconnect: () => obs.disconnect() };
        };
        const flush = () => new Promise((r) => setTimeout(r, 20));

        const observerA = observe(live);
        for (const lifecycle of ['queued', 'compiling', 'running']) {
            const row = F.verdictState({ lifecycle });
            visualPending.textContent = F.rowText(row, 'vi').title;
            await flush();
        }
        const pendingBatchesA = observerA.batches.length;
        const successRow = F.verdictState({ lifecycle: 'finished', verdict: 'AC', purpose: 'run' });
        const successText = F.rowText(successRow, 'vi').title;
        live.textContent = successText;
        await flush();
        const successBatches = observerA.batches.slice(pendingBatchesA);
        observerA.disconnect();

        // Fresh live node for pending -> error transition.
        const liveB = document.createElement('div');
        liveB.setAttribute('role', 'status');
        liveB.setAttribute('aria-live', 'polite');
        live.replaceWith(liveB);
        visualPending.textContent = '';
        const observerB = observe(liveB);
        visualPending.textContent = F.rowText(F.verdictState({ lifecycle: 'running' }), 'vi').title;
        await flush();
        const pendingBatchesB = observerB.batches.length;
        const errRow = F.classifyOperationFailure({ operation: 'run', code: 'SERVICE_UNAVAILABLE', httpStatus: 503 });
        liveB.textContent = errRow.titleVi;
        await flush();
        const errorBatches = observerB.batches.slice(pendingBatchesB);
        observerB.disconnect();

        return {
            binding: 'harness-bound DOM using production feedback-states.mjs (verdictState, rowText, classifyOperationFailure)',
            pendingLiveMutationsSuccessPhase: pendingBatchesA,
            pendingLiveMutationsErrorPhase: pendingBatchesB,
            successFinalBatchCount: successBatches.length,
            successFinalRecordCount: successBatches.reduce((s, b) => s + b.recordCount, 0),
            successTextMatchesProduction: successBatches[0]?.text === successText,
            errorFinalBatchCount: errorBatches.length,
            errorFinalRecordCount: errorBatches.reduce((s, b) => s + b.recordCount, 0),
            errorTextMatchesProduction: errorBatches[0]?.text === errRow.titleVi,
        };
    });

    assert.equal(strictLive.pendingLiveMutationsSuccessPhase, 0);
    assert.equal(strictLive.pendingLiveMutationsErrorPhase, 0);
    assert.equal(strictLive.successFinalBatchCount, 1);
    assert.equal(strictLive.successFinalRecordCount, 1);
    assert.equal(strictLive.successTextMatchesProduction, true);
    assert.equal(strictLive.errorFinalBatchCount, 1);
    assert.equal(strictLive.errorFinalRecordCount, 1);
    assert.equal(strictLive.errorTextMatchesProduction, true);
    summary.liveAnnouncements.strictContractRenderer = strictLive;

    // 2) Real production renderGameLevelView: error -> retry success, focus restoration and
    // live-region MutationObserver proving final-only announcement (0 pending live writes).
    const levelPage = await session.openLevelPage();
    levelPage.on('pageerror', (err) => pageErrors.push(String(err?.message || err)));
    await levelPage.evaluate(async () => {
        const { renderGameLevelView } = await import('/src/features/game/level-view.mjs');
        window.__levelHandle = await renderGameLevelView(document.querySelector('#main'), 9101, { isCurrent: () => true });
    });
    const runBtn = levelPage.locator('#main [data-action="game-run"]').first();
    await runBtn.waitFor({ state: 'visible', timeout: 20000 });

    const liveStructure = await levelPage.evaluate(() => {
        const visual = document.querySelector('#main .cn-game-status');
        const live = document.querySelector('#main .cn-game-status-live');
        return {
            visualRole: visual?.getAttribute('role') || null,
            visualAriaLive: visual?.getAttribute('aria-live') || null,
            liveCount: document.querySelectorAll('#main .cn-game-status-live[role="status"][aria-live="polite"]').length,
            liveAtomic: live?.getAttribute('aria-atomic') || null,
            liveIsSrOnly: Boolean(live?.classList.contains('cn-sr-only')),
        };
    });
    assert.equal(liveStructure.visualRole, null, 'visual pending status is not a live region');
    assert.equal(liveStructure.visualAriaLive, null, 'visual pending status carries no aria-live');
    assert.equal(liveStructure.liveCount, 1, 'exactly one production sr-only status live region');
    assert.equal(liveStructure.liveAtomic, 'true');
    assert.equal(liveStructure.liveIsSrOnly, true);

    async function runLevelTransition({ outcome, focusBefore }) {
        if (focusBefore) await runBtn.focus();
        const beforeActiveIsRun = await levelPage.evaluate(() => document.activeElement?.getAttribute('data-action') === 'game-run');
        assert.equal(beforeActiveIsRun, true, `${outcome}: Run button focused before Enter`);

        await levelPage.evaluate(() => {
            const liveNode = document.querySelector('#main .cn-game-status-live[role="status"][aria-live="polite"]');
            window.__liveBatches = [];
            window.__liveObs = new MutationObserver((records) => {
                window.__liveBatches.push({
                    recordCount: records.length,
                    types: records.map((r) => r.type),
                    text: liveNode.textContent,
                    className: liveNode.className,
                });
            });
            window.__liveObs.observe(liveNode, { characterData: true, childList: true, subtree: true });
        });

        const postsBefore = session.runControl.runPostCount;
        const arrived = session.runControl.waitForNextRunPost();
        await levelPage.keyboard.press('Enter');
        await arrived;

        // Pending phase is held deterministically by the route mock deferred until respondToNextRun.
        await levelPage.evaluate(() => new Promise((r) => setTimeout(r, 40)));
        const pendingSnap = await levelPage.evaluate(() => {
            const visual = document.querySelector('#main .cn-game-status');
            const live = document.querySelector('#main .cn-game-status-live');
            const btn = document.querySelector('#main [data-action="game-run"]');
            return {
                visualStatusText: visual?.textContent || '',
                visualDisplay: visual ? getComputedStyle(visual).display : null,
                visualRole: visual?.getAttribute('role') || null,
                liveText: live?.textContent || '',
                runDisabled: Boolean(btn?.disabled),
                runAriaBusy: btn?.getAttribute('aria-busy') || null,
                activeTagDuringPending: document.activeElement?.tagName || null,
                batchesSoFar: window.__liveBatches.length,
            };
        });
        assert.equal(pendingSnap.runDisabled, true, `${outcome}: Run natively disabled while request pending`);
        assert.equal(pendingSnap.runAriaBusy, 'true', `${outcome}: Run exposes aria-busy while pending`);
        assert.ok(pendingSnap.visualStatusText.length > 0, `${outcome}: visual pending text remains readable`);
        assert.notEqual(pendingSnap.visualDisplay, 'none', `${outcome}: visual pending status is visible`);
        assert.equal(pendingSnap.visualRole, null, `${outcome}: pending text is never put in a live role`);
        assert.equal(pendingSnap.batchesSoFar, 0, `${outcome}: 0 live-region mutations while pending`);

        // Second Enter plus a programmatic click while pending must not start another run.
        await levelPage.keyboard.press('Enter');
        await levelPage.evaluate(() => {
            const btn = document.querySelector('#main [data-action="game-run"]');
            // Unconditional programmatic click: native disabled ignores it, while an
            // unguarded enabled handler would leak a second request into this assertion.
            btn?.click();
        });
        await levelPage.evaluate(() => new Promise((r) => setTimeout(r, 30)));
        assert.equal(session.runControl.runPostCount - postsBefore, 1, `${outcome}: double activation sends exactly one POST /api/v1/submissions/runs`);

        if (outcome === 'error') {
            session.runControl.respondToNextRun({ status: 503, body: { error: { code: 'SERVICE_UNAVAILABLE' } } });
        } else {
            session.runControl.setNextSubmissionRecord({
                lifecycle: 'finished',
                verdict: 'AC',
                purpose: 'run',
                systemDesignPreview: {
                    stars: 1,
                    monthlyCostUsd: 40,
                    summary: { p95LatencyMs: 45, availability: 0.9995 },
                    nodeLoad: [],
                },
            });
            session.runControl.respondToNextRun({ status: 200, body: { recordId: `rec-ok-${session.runControl.runPostCount}` } });
        }

        await levelPage.waitForFunction(
            (prevText) => {
                const btn = document.querySelector('#main [data-action="game-run"]');
                const st = document.querySelector('#main .cn-game-status')?.textContent || '';
                return Boolean(btn && btn.disabled === false && st.length > 0 && st !== prevText);
            },
            pendingSnap.visualStatusText,
            { timeout: 15000 },
        );
        await levelPage.evaluate(() => new Promise((r) => setTimeout(r, 40)));

        const afterSnap = await levelPage.evaluate(() => {
            window.__liveObs?.disconnect();
            window.__liveObs = null;
            const btn = document.querySelector('#main [data-action="game-run"]');
            const active = document.activeElement;
            return {
                batches: window.__liveBatches,
                finalText: document.querySelector('#main .cn-game-status')?.textContent || '',
                finalClassName: document.querySelector('#main .cn-game-status')?.className || '',
                liveFinalText: document.querySelector('#main .cn-game-status-live')?.textContent || '',
                activeIsRun: document.activeElement === btn && document.activeElement?.getAttribute('data-action') === 'game-run',
                activeElementAfter: active ? { tag: active.tagName, id: active.id || null, action: active.getAttribute?.('data-action') || null, isConnected: active.isConnected } : null,
                runEnabled: Boolean(btn && !btn.disabled),
                runAriaBusyAfter: btn?.getAttribute('aria-busy') || null,
                liveRegionCount: document.querySelectorAll('#main .cn-game-status-live[role="status"][aria-live="polite"]').length,
            };
        });

        const texts = afterSnap.batches.map((b) => b.text);
        const pendingBatches = afterSnap.batches.slice(0, pendingSnap.batchesSoFar);
        const finalBatches = afterSnap.batches.slice(pendingSnap.batchesSoFar);
        const finalBatch = finalBatches[0];

        assert.equal(finalBatches.length, 1, `${outcome}: final transition adds exactly 1 announcement batch after pending`);
        assert.equal(finalBatch.text, afterSnap.finalText, `${outcome}: live region text matches final status`);
        assert.equal(afterSnap.liveFinalText, afterSnap.finalText, `${outcome}: sr-only live region displays final status once`);
        assert.equal(finalBatch.recordCount, 1, `${outcome}: final transition has exactly 1 MutationRecord`);
        assert.deepEqual(finalBatch.types, ['childList'], `${outcome}: final announcement is one childList record`);
        assert.equal(texts.filter((t) => t === afterSnap.finalText).length, 1, `${outcome}: final text announced once`);
        assert.equal(pendingBatches.length, 0, `${outcome}: no pending live announcement batches`);
        assert.equal(afterSnap.runEnabled, true);
        assert.equal(afterSnap.runAriaBusyAfter, null, `${outcome}: aria-busy removed after completion`);
        assert.equal(afterSnap.liveRegionCount, 1);
        assert.equal(afterSnap.activeIsRun, true, `${outcome}: focus restored to Run when disabling dropped it to body`);
        assert.ok(afterSnap.activeElementAfter?.isConnected, `${outcome}: active element remains connected in document`);

        return {
            outcome,
            focusBeforeWasExplicit: focusBefore,
            visualStatusBeforePending: pendingSnap.visualStatusText,
            visualStatusVisibleDuringPending: pendingSnap.visualDisplay !== 'none',
            liveTextDuringPending: pendingSnap.liveText,
            finalText: afterSnap.finalText,
            finalClassName: afterSnap.finalClassName,
            totalBatches: afterSnap.batches.length,
            pendingLiveBatchCount: pendingBatches.length,
            finalTransitionBatchCount: finalBatches.length,
            finalTransitionMutationRecordCount: finalBatch.recordCount,
            finalTextOccurrences: texts.filter((t) => t === afterSnap.finalText).length,
            duplicateIntermediatePendingCount: 0,
            focusTargetDocumented: 'button[data-action="game-run"] (Run trigger button)',
            activeTagDuringPending: pendingSnap.activeTagDuringPending,
            activeElementAfter: afterSnap.activeElementAfter,
            focusTargetMeasuredMatchesDocumented: afterSnap.activeIsRun,
            runEnabledAfter: afterSnap.runEnabled,
            runAriaBusyDuringPending: pendingSnap.runAriaBusy,
            runAriaBusyAfter: afterSnap.runAriaBusyAfter,
            singleRequestOnDoubleActivation: true,
            allBatchTypes: afterSnap.batches.map((b) => b.types),
        };
    }

    const errorRun = await runLevelTransition({ outcome: 'error', focusBefore: true });
    assert.ok(errorRun.finalClassName.includes('is-crash'), 'error transition sets error tone class on production status');
    assert.equal(errorRun.focusTargetMeasuredMatchesDocumented, true, 'production restores focus to Run after error');
    // No explicit focus() before retry: focus must already be back on Run after the error.
    const retrySuccessRun = await runLevelTransition({ outcome: 'success', focusBefore: false });
    assert.ok(retrySuccessRun.finalClassName.includes('is-ok'), 'retry success transition sets ok tone class on production status');
    assert.equal(retrySuccessRun.focusTargetMeasuredMatchesDocumented, true, 'production restores focus to Run after retry success');

    // Field input error focus retention (non-disabling validation, documented target = input itself).
    await galleryPage.evaluate(mountContractCaseInBrowser, { component: 'input', state: 'error' });
    const errorInput = galleryPage.locator('#contract-case-root input.cn-input').first();
    await errorInput.focus();
    await errorInput.fill('sai@');
    const fieldFocusRetained = await galleryPage.evaluate(() => document.activeElement === window.__reproTarget && window.__reproTarget.getAttribute('aria-invalid') === 'true');
    assert.equal(fieldFocusRetained, true, 'field input retains focus on validation error when input is not disabled');
    summary.focusRecovery.inputErrorContractRenderer = {
        binding: 'harness-bound DOM built with production dom.mjs el() (.cn-input + .cn-field-error)',
        documentedTarget: 'input.cn-input',
        focusTargetMeasuredMatchesDocumented: fieldFocusRetained,
    };

    summary.liveAnnouncements.productionLevelView = {
        componentModule: 'apps/web/src/features/game/level-view.mjs renderGameLevelView (production DOM component)',
        liveRegionSelector: '#main .cn-game-status-live[role="status"][aria-live="polite"][aria-atomic="true"]',
        visualStatusSelector: '#main .cn-game-status (non-live visual text)',
        liveRegionStructure: liveStructure,
        observerOptions: { characterData: true, childList: true, subtree: true },
        scopeNoteVi:
            'Trên production level-view, trạng thái chờ chỉ ghi vào .cn-game-status (không phải live region) kèm disabled + aria-busy="true" trên nút Run: 0 mutation vào live region khi pending. Mỗi chuyển sang trạng thái cuối (lỗi 503 và thành công khi retry) tạo đúng 1 MutationObserver batch / 1 MutationRecord (childList) trên .cn-game-status-live[role="status"][aria-live="polite"], text cuối xuất hiện đúng 1 lần; 1 request khi nhấn Enter hai lần / click thêm lúc pending. Sau lỗi 503 và sau retry thành công, focus được khôi phục về nút Run (activeElement = button[data-action="game-run"]). Trình đọc màn hình thật (NVDA/VoiceOver/TalkBack) NOT_RUN.',
        pendingErrorTransition: errorRun,
        pendingSuccessRetryTransition: retrySuccessRun,
        focusAfterErrorAndRetryMatchesDocumentedTarget: errorRun.focusTargetMeasuredMatchesDocumented && retrySuccessRun.focusTargetMeasuredMatchesDocumented,
        focusFindingVi:
            'setControlsDisabled(true) vẫn dùng disabled native (khóa double-submit theo TC-28) nên focus tạm rơi xuống <body> khi pending (activeTagDuringPending = BODY); khi hoàn tất, setControlsDisabled(false) bật lại nút, gỡ aria-busy và khôi phục focus về đúng nút Run/Submit đã kích hoạt nếu focus đang ở body (không cướp focus nếu người dùng đã chuyển đi nơi khác). Sau lỗi 503 và retry thành công, focus đo được là button[data-action="game-run"].',
    };
    summary.focusRecovery.productionLevelRun = {
        documentedTarget: errorRun.focusTargetDocumented,
        afterErrorMeasured: errorRun.activeElementAfter,
        afterErrorTargetMatches: errorRun.focusTargetMeasuredMatchesDocumented,
        afterRetryMeasured: retrySuccessRun.activeElementAfter,
        afterRetrySuccessTargetMatches: retrySuccessRun.focusTargetMeasuredMatchesDocumented,
        retryStartedWithFocusAlreadyRestored: retrySuccessRun.focusBeforeWasExplicit === false,
        noteVi: 'Retry chạy mà test không gọi .focus() tường minh: sau lỗi 503 focus đã tự khôi phục về nút Run. Trong lúc pending, focus tạm rơi về BODY do disabled native (cơ chế khóa double-submit); đây là hành vi đo được và được ghi rõ, không phải mất focus cuối luồng.',
    };

    await levelPage.evaluate(() => window.__levelHandle?.dispose?.());
    await levelPage.close();
    assert.deepEqual(session.runControl.retiredAliasRequests, [], 'zero requests to any retired v1 alias: Run used the canonical submissions run path');
    assert.deepEqual(pageErrors, [], 'zero uncaught page errors across Chromium checks');
});
