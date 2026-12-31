/**
 * TC-27 and TC-30 audit orchestration (Node + real Chromium via Playwright).
 *
 * Pure on import: launching a browser, routing requests and writing reports or
 * JSON exports happen only when exported functions are called (or when run as
 * the CLI entry point). Pages are served from the `apps/web` directory through
 * Playwright's `page.route('http://codenavi.local/**', ...)` on a virtual origin,
 * so this module never opens a TCP listen socket on the host.
 *
 * CLI:
 *   node infra/release/design-layout-audit.mjs [--write-export]
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = resolve(fileURLToPath(new URL('.', import.meta.url)));
export const REPO_ROOT = resolve(HERE, '../..');
export const GALLERY_ORIGIN = 'http://codenavi.local';
export const GALLERY_URL = `${GALLERY_ORIGIN}/design-system.html`;
export const CONTRAST_BROWSER_MODULE = '/src/domain/ui-layout/contrast.mjs';
export const ANDROID_COMPOSE_TOKENS_PATH = join(HERE, 'android-compose-tokens-v1.json');
export const REPORT_DIR = join(REPO_ROOT, 'artifacts/reports');

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.ttf': 'font/ttf',
    '.png': 'image/png',
    '.svg+xml': 'image/svg+xml',
};

export const AA_TEXT_MIN = 4.5;
export const AA_INTERACTIVE_MIN = 3.0;
export const VIEWPORTS = Object.freeze([320, 768, 1440]);

export async function resolvePlaywright() {
    const candidates = [];
    if (process.env.CODENAVI_PLAYWRIGHT_MODULE) candidates.push(process.env.CODENAVI_PLAYWRIGHT_MODULE);
    for (const pkg of ['playwright', 'playwright-core']) {
        candidates.push(pkg);
        try {
            candidates.push(pathToFileURL(require.resolve(pkg)).href);
        } catch {
            // package not installed as a bare specifier; continue
        }
    }
    for (const candidate of candidates) {
        try {
            const mod = await import(candidate);
            const pw = mod?.chromium ? mod : mod?.default?.chromium ? mod.default : null;
            if (pw) return pw;
        } catch {
            // try next candidate
        }
    }
    throw new Error('Playwright module not found. Set CODENAVI_PLAYWRIGHT_MODULE.');
}

export function detectBrowserExecutable() {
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
        candidates.push(
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
        );
    } else {
        candidates.push('/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/microsoft-edge');
    }
    return candidates.find((candidate) => candidate && existsSync(candidate)) || null;
}

export async function launchAuditBrowser() {
    const { chromium } = await resolvePlaywright();
    const executablePath = detectBrowserExecutable();
    return chromium.launch({
        ...(executablePath ? { executablePath } : {}),
        headless: true,
        args: ['--no-sandbox'],
    });
}

/**
 * Open the real gallery from `<root>/apps/web/design-system.html` over a virtual
 * origin served entirely from disk through page.route (zero listen sockets).
 */
export async function openGalleryPage({ root = REPO_ROOT, browser, viewport = { width: 1440, height: 900 } } = {}) {
    assert.ok(browser, 'a Chromium browser instance is required');
    const webRoot = join(root, 'apps/web');
    const page = await browser.newPage({ viewport });
    const servedRequests = [];
    await page.route(`${GALLERY_ORIGIN}/**`, async (route) => {
        const url = new URL(route.request().url());
        const rawPath = decodeURIComponent(url.pathname);
        if (rawPath === CONTRAST_BROWSER_MODULE) {
            const specContrast = join(root, 'tests/spec-models/domain/ui-layout/contrast.mjs');
            servedRequests.push('tests/spec-models/domain/ui-layout/contrast.mjs');
            await route.fulfill({
                status: 200,
                contentType: MIME['.mjs'],
                body: readFileSync(specContrast),
                headers: { 'Cache-Control': 'no-store' },
            });
            return;
        }
        const relative = normalize(rawPath.replace(/^\/+/, ''));
        if (relative.startsWith('..')) {
            await route.fulfill({ status: 403, body: 'forbidden' });
            return;
        }
        const file = join(webRoot, relative || 'design-system.html');
        try {
            const body = readFileSync(file);
            servedRequests.push(relative || 'design-system.html');
            await route.fulfill({
                status: 200,
                contentType: MIME[extname(file)] || 'application/octet-stream',
                body,
                headers: { 'Cache-Control': 'no-store' },
            });
        } catch {
            await route.fulfill({ status: 404, body: 'not found' });
        }
    });
    await page.goto(GALLERY_URL, { waitUntil: 'networkidle' });
    await page.waitForSelector('#ds-gallery .cn-app', { timeout: 20000 });
    return { page, servedRequests };
}

function stripCssComments(css) {
    return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function walkCssFiles(dir) {
    const out = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walkCssFiles(full));
        else if (entry.name.endsWith('.css')) out.push(full);
    }
    return out.sort();
}

/**
 * Extract every var(--token) reference (including nested var() fallbacks) using
 * balanced parenthesis scanning so `var(--a, var(--b))` sees both --a and --b
 * and never mistakes a comma inside a nested rgba() for the fallback comma.
 */
export function extractVarReferences(cssText) {
    const css = stripCssComments(cssText);
    const refs = [];
    const re = /var\(/g;
    let match;
    while ((match = re.exec(css)) !== null) {
        let depth = 1;
        let i = match.index + match[0].length;
        const startArgs = i;
        let commaIndex = -1;
        let token = null;
        while (i < css.length && depth > 0) {
            const ch = css[i];
            if (ch === '(') depth += 1;
            else if (ch === ')') depth -= 1;
            else if (ch === ',' && depth === 1 && commaIndex === -1) commaIndex = i;
            if (depth === 0) break;
            i += 1;
        }
        const inner = css.slice(startArgs, i).trim();
        const nameMatch = /^(--[a-zA-Z0-9_-]+)/.exec(inner);
        if (nameMatch) token = nameMatch[1];
        const hasFallback = commaIndex !== -1 && css.slice(commaIndex + 1, i).trim().length > 0;
        if (token) refs.push({ token, hasFallback });
        // Continue scanning INSIDE this var() so nested fallbacks like var(--a, var(--b)) see --b too.
        re.lastIndex = match.index + 4;
    }
    return refs;
}

/** Scan all CSS under apps/web/src/styles for defined tokens and var() usage. */
export function collectCssTokenInventory({ root = REPO_ROOT } = {}) {
    const stylesDir = join(root, 'apps/web/src/styles');
    const files = walkCssFiles(stylesDir);
    const defined = new Set();
    const tokenDefinitions = new Map();
    const referencedAll = new Set();
    const referencedNoFallback = new Set();
    const references = [];
    let varOccurrences = 0;

    for (const file of files) {
        const clean = stripCssComments(readFileSync(file, 'utf8'));
        for (const m of clean.matchAll(/(--[a-zA-Z0-9_-]+)\s*:\s*([^;{}]+)/g)) {
            defined.add(m[1]);
            if (!tokenDefinitions.has(m[1])) tokenDefinitions.set(m[1], new Set());
            tokenDefinitions.get(m[1]).add(m[2].trim().replace(/\s+/g, ' '));
        }
        const refs = extractVarReferences(clean);
        varOccurrences += refs.length;
        for (const r of refs) {
            references.push({ ...r, file: file.slice(stylesDir.length + 1).replace(/\\/g, '/') });
            referencedAll.add(r.token);
            if (!r.hasFallback) referencedNoFallback.add(r.token);
        }
    }

    const missingNoFallback = [...referencedNoFallback].filter((t) => !defined.has(t)).sort();
    const fallbackOnlyUndefined = [...referencedAll].filter((t) => !defined.has(t)).sort();
    const tokenDirFiles = files.filter((f) => f.includes('/tokens/') || f.includes('\\tokens\\'));
    const tokenDirDefined = new Set();
    for (const file of tokenDirFiles) {
        const clean = stripCssComments(readFileSync(file, 'utf8'));
        for (const m of clean.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) tokenDirDefined.add(m[1]);
    }

    // Cross-check reference from reports/design-system-matrix.md (Phase 05, gitignored).
    // The historical figures (130 tokens, 18 literals) are cited constants so clean
    // `git archive` trees (which never contain plans/) stay deterministic; when the
    // report file IS present we additionally verify the strings in its text.
    const matrixPath = join(root, 'artifacts/reports/design-system-matrix.md');
    const matrixExists = existsSync(matrixPath);
    const matrixText = matrixExists ? readFileSync(matrixPath, 'utf8') : '';
    const matrixVerifiedInFile = matrixExists ? /130 token/.test(matrixText) && /18 literal/.test(matrixText) : null;

    // Count literal colour occurrences outside tokens/ in the CSS files.
    let cssHardcodedOutsideTokens = 0;
    for (const file of files) {
        if (file.replace(/\\/g, '/').includes('/tokens/')) continue;
        const clean = stripCssComments(readFileSync(file, 'utf8'));
        const count = (clean.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(/g) || []).length;
        cssHardcodedOutsideTokens += count;
    }

    return {
        cssFileCount: files.length,
        definedCount: defined.size,
        tokenDefinitions: Object.fromEntries([...tokenDefinitions.entries()].map(([k, v]) => [k, [...v]])),
        tokenDirDefinedCount: tokenDirDefined.size,
        referencedCount: referencedAll.size,
        noFallbackReferencedCount: referencedNoFallback.size,
        varOccurrences,
        missingNoFallback,
        fallbackOnlyUndefined,
        definedTokens: [...defined].sort(),
        referencedTokens: [...referencedAll].sort(),
        noFallbackTokens: [...referencedNoFallback].sort(),
        matrixReference: {
            reportExists: matrixExists,
            reportPath: 'artifacts/reports/design-system-matrix.md',
            documentedUniqueTokensAtPhase05: 130,
            documentedHardcodedLiteralsAtPhase05: 18,
            matrixVerifiedInFile,
            cssHardcodedOccurrencesOutsideTokensNow: cssHardcodedOutsideTokens,
        },
    };
}

/** Apply one theme/skin/lang combination using the real data attributes. */
export async function applyCombination(page, { theme, skin, lang }) {
    await page.evaluate(
        ({ theme: t, skin: s, lang: l }) => {
            const root = document.documentElement;
            root.dataset.theme = t;
            root.dataset.skin = s;
            root.lang = l;
            root.classList.toggle('cn-theme-dark', t === 'dark');
            root.classList.toggle('cn-theme-light', t === 'light');
            root.classList.toggle('cn-skin-sketch', s === 'sketch');
            root.classList.toggle('cn-skin-soft', s === 'soft');
            root.style.colorScheme = t;
            const app = document.querySelector('.cn-app');
            app.dataset.theme = t;
            app.dataset.skin = s;
        },
        { theme, skin, lang },
    );
    // Theme tokens transition on a few surfaces unless reduced motion is active; wait past transition budget.
    await page.waitForTimeout(90);
}

/** Ensure a deterministic probe element for --game-card-edge exists in .cn-app. */
export async function ensureTokenProbeFixtures(page) {
    await page.evaluate(() => {
        if (document.getElementById('tc27-edge-card')) return;
        const app = document.querySelector('.cn-app');
        const wrap = document.createElement('div');
        wrap.id = 'tc27-edge-wrap';
        wrap.style.cssText = 'padding:8px;background:var(--panel);';
        const card = document.createElement('div');
        card.id = 'tc27-edge-card';
        card.style.cssText =
            'border:1px var(--game-border-style) var(--game-card-edge);border-radius:var(--game-card-radius);background:var(--game-surface);color:var(--game-text);padding:8px;';
        card.textContent = 'Level card edge probe';
        wrap.append(card);
        app.append(wrap);
    });
}

/**
 * Verify every referenced token without fallback (and every defined token)
 * resolves to a non-empty computed value in the live page for all 8 combos.
 */
export async function checkTokenResolutionMatrix(page, inventory) {
    const combos = [];
    for (const theme of ['light', 'dark']) {
        for (const skin of ['soft', 'sketch']) {
            for (const lang of ['vi', 'en']) combos.push({ id: `${theme}-${skin}-${lang}`, theme, skin, lang });
        }
    }
    const perCombo = [];
    for (const combo of combos) {
        await applyCombination(page, combo);
        const result = await page.evaluate(
            ({ definedTokens, noFallbackTokens }) => {
                const app = document.querySelector('.cn-app');
                const root = document.documentElement;
                const appStyle = getComputedStyle(app);
                const rootStyle = getComputedStyle(root);
                const emptyDefinedOnApp = definedTokens.filter((t) => !appStyle.getPropertyValue(t).trim());
                const emptyNoFallbackOnApp = noFallbackTokens.filter((t) => !appStyle.getPropertyValue(t).trim());
                const rootOnly = definedTokens.filter((t) => rootStyle.getPropertyValue(t).trim() && !appStyle.getPropertyValue(t).trim());
                // Scoped token hosts (.cn-game aliases, plan-card --track overrides) resolve in real scope.
                const gameHost = document.createElement('div');
                gameHost.className = 'cn-game';
                gameHost.style.cssText = 'position:fixed;left:-10000px;top:0;';
                gameHost.textContent = 'scope';
                app.append(gameHost);
                const gameStyle = getComputedStyle(gameHost);
                const gameScopedTokens = ['--accent', '--bg', '--panel', '--line-strong', '--game-card-edge'];
                const emptyGameScoped = gameScopedTokens.filter((t) => !gameStyle.getPropertyValue(t).trim());
                gameHost.remove();
                return {
                    langAttr: root.lang,
                    dataTheme: root.dataset.theme,
                    dataSkin: root.dataset.skin,
                    emptyDefinedOnApp,
                    emptyNoFallbackOnApp,
                    rootOnlyResolvedTokens: rootOnly,
                    emptyGameScoped,
                };
            },
            { definedTokens: inventory.definedTokens, noFallbackTokens: inventory.noFallbackTokens },
        );
        perCombo.push({ combination: combo.id, ...result, missingCount: result.emptyNoFallbackOnApp.length });
    }
    return perCombo;
}

export function hoverProofChanged(dBtnSample, hovSample, dPriSample, hovPri) {
    return dBtnSample.selfBgColor !== hovSample.selfBgColor && dPriSample.selfBgColor !== hovPri.selfBgColor;
}

/**
 * Measure WCAG contrast for all 8 combinations x 5 states on real gallery
 * elements with real :hover and keyboard :focus-visible activation, plus
 * interactive indicators (focus ring, selected tab border, error border,
 * --line-strong input edge and Sketch --game-card-edge dashed edge).
 */
export async function measureContrastMatrix(page) {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await ensureTokenProbeFixtures(page);

    const combos = [];
    for (const theme of ['light', 'dark']) {
        for (const skin of ['soft', 'sketch']) {
            for (const lang of ['vi', 'en']) combos.push({ id: `${theme}-${skin}-${lang}`, theme, skin, lang });
        }
    }

    const selectors = {
        defaultButton: '[data-component="button"] .cn-ds-card[data-state="default"] .cn-button:not(.primary)',
        primaryButton: '[data-component="button"] .cn-ds-card[data-state="default"] .cn-button.primary',
        hoverButton: '[data-component="button"] .cn-ds-card[data-state="hover"] .cn-button:not(.primary)',
        focusInput: '[data-component="input"] .cn-ds-card[data-state="focus"] input.cn-input',
    };

    const resetPointerAndFocus = async () => {
        await page.mouse.move(0, 0);
        await page.evaluate(() => {
            if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
        });
        await page.waitForTimeout(80);
    };

    const readSample = async (selector, extra = {}) =>
        page.locator(selector).first().evaluate(
            async (el, extraData) => {
                const C = await import('/src/domain/ui-layout/contrast.mjs');
                const cs = getComputedStyle(el);
                const parse = (s) => C.parseCssColor(s);
                const effectiveBg = (node) => {
                    const layers = [];
                    let cur = node;
                    while (cur) {
                        const c = parse(getComputedStyle(cur).backgroundColor);
                        if (c.a > 0) layers.push(c);
                        cur = cur.parentElement;
                    }
                    let acc = parse('#ffffff');
                    for (let i = layers.length - 1; i >= 0; i -= 1) acc = C.compositeColor(layers[i], acc);
                    return acc;
                };
                const ownBg = effectiveBg(el);
                const parentBg = effectiveBg(el.parentElement);
                const fg = parse(cs.color);
                const outlineColor = parse(cs.outlineColor);
                const borderColor = parse(cs.borderTopColor);
                const outlineWidthPx = parseFloat(cs.outlineWidth) || 0;
                const outlineOffsetPx = parseFloat(cs.outlineOffset) || 0;
                const outlineAdjacentBg = outlineOffsetPx < 0 ? ownBg : parentBg;
                return {
                    color: cs.color,
                    selfBgColor: cs.backgroundColor,
                    borderColor: cs.borderTopColor,
                    borderStyle: cs.borderTopStyle,
                    outlineColor: cs.outlineColor,
                    outlineStyle: cs.outlineStyle,
                    outlineWidth: cs.outlineWidth,
                    outlineOffset: cs.outlineOffset,
                    matchesFocusVisible: el.matches(':focus-visible'),
                    textRatioRaw: C.contrastRatio(fg, ownBg),
                    textRatio: C.roundRatio(C.contrastRatio(fg, ownBg)),
                    hoverBorderVsOwnBgRaw: C.contrastRatio(borderColor, ownBg),
                    hoverBorderVsParentBgRaw: C.contrastRatio(borderColor, parentBg),
                    focusOutlineVsAdjacentRaw: C.contrastRatio(outlineColor, outlineAdjacentBg),
                    focusOutlineVsOuterBgRaw: C.contrastRatio(outlineColor, parentBg),
                    borderVsOwnBgRaw: C.contrastRatio(borderColor, ownBg),
                    borderVsParentBgRaw: C.contrastRatio(borderColor, parentBg),
                    ownBgCss: cs.backgroundColor,
                    effectiveBgCss: `rgb(${Math.round(ownBg.r)}, ${Math.round(ownBg.g)}, ${Math.round(ownBg.b)})`,
                    parentBgCss: `rgb(${Math.round(parentBg.r)}, ${Math.round(parentBg.g)}, ${Math.round(parentBg.b)})`,
                    extra: extraData,
                    outlineWidthPx,
                };
            },
            extra,
        );

    const results = {};

    for (const combo of combos) {
        await applyCombination(page, combo);
        await resetPointerAndFocus();

        const states = { default: [], hover: [], selected: [], focus: [], error: [] };
        const indicators = [];

        const pushText = (state, id, sample, selector) => {
            states[state].push({
                id,
                selector,
                ratio: sample.textRatio,
                ratioRaw: Number(sample.textRatioRaw.toFixed(4)),
                color: sample.color,
                effectiveBg: sample.effectiveBgCss,
                pass: sample.textRatioRaw >= AA_TEXT_MIN,
            });
        };
        const pushIndicator = (id, label, ratioRaw, fg, bg, meta = {}) => {
            indicators.push({
                id,
                label,
                ratio: Math.round(ratioRaw * 100) / 100,
                ratioRaw: Number(ratioRaw.toFixed(4)),
                color: fg,
                background: bg,
                ...meta,
                pass: ratioRaw >= AA_INTERACTIVE_MIN,
            });
        };

        // 1. default
        const dBtnSample = await readSample(selectors.defaultButton);
        const dPriSample = await readSample(selectors.primaryButton);
        pushText('default', 'button-default-label', dBtnSample, selectors.defaultButton);
        pushText('default', 'button-primary-label', dPriSample, selectors.primaryButton);
        pushText('default', 'hero-body-copy', await readSample('.cn-ds-hero p'), '.cn-ds-hero p');
        pushText(
            'default',
            'input-default-value',
            await readSample('[data-component="input"] .cn-ds-card[data-state="default"] input.cn-input'),
            '[data-component="input"] .cn-ds-card[data-state="default"] input.cn-input',
        );
        const restingInput = await readSample('[data-component="input"] .cn-ds-card[data-state="default"] input.cn-input');
        pushIndicator(
            'input-default-border',
            'input resting --line-strong border vs input fill',
            restingInput.borderVsOwnBgRaw,
            restingInput.borderColor,
            restingInput.effectiveBgCss,
        );

        // 2. hover (real page.hover on shipped CSS)
        await page.hover(selectors.hoverButton);
        await page.waitForTimeout(100);
        const hovSample = await readSample(selectors.hoverButton);
        pushText('hover', 'button-hover-label', hovSample, selectors.hoverButton);
        pushIndicator(
            'button-hover-border',
            'default button :hover border vs button fill',
            hovSample.hoverBorderVsOwnBgRaw,
            hovSample.borderColor,
            hovSample.effectiveBgCss,
        );

        await page.hover(selectors.primaryButton);
        await page.waitForTimeout(100);
        const hovPri = await readSample(selectors.primaryButton);
        pushText('hover', 'button-primary-hover-label', hovPri, selectors.primaryButton);
        await resetPointerAndFocus();

        // 3. selected
        const tabSel = '[data-component="tab"] .cn-track-tab.active';
        const tabSample = await readSample(tabSel);
        pushText('selected', 'track-tab-selected-label', tabSample, tabSel);
        // The selected tab is edge-marked with a single visible side (2px underline in the current
        // markup), so sample the widest non-transparent side instead of assuming a 4-sided border:
        // borderTopColor of a `border-bottom`-only tab is currentColor, which measured the label
        // instead of the indicator. Zero visible edge yields ratio 0 and fails the 3.0 floor.
        const tabBorderObj = await page.locator(tabSel).first().evaluate(
            async (el) => {
                const C = await import('/src/domain/ui-layout/contrast.mjs');
                const parse = (s) => C.parseCssColor(s);
                const cs = getComputedStyle(el);
                const sides = ['Top', 'Right', 'Bottom', 'Left'].map((side) => {
                    const color = cs[`border${side}Color`];
                    return {
                        side: side.toLowerCase(),
                        width: parseFloat(cs[`border${side}Width`]) || 0,
                        style: cs[`border${side}Style`],
                        color,
                        alpha: parse(color).a,
                    };
                });
                const visibleSides = sides.filter((s) => s.width > 0 && s.style !== 'none' && s.alpha > 0);
                const edge = visibleSides.sort((a, b) => b.width - a.width)[0] ?? null;
                const layers = [];
                let n = el.parentElement;
                while (n) {
                    const c = parse(getComputedStyle(n).backgroundColor);
                    if (c.a > 0) layers.push(c);
                    n = n.parentElement;
                }
                let wrapBg = parse('#ffffff');
                for (let i = layers.length - 1; i >= 0; i -= 1) wrapBg = C.compositeColor(layers[i], wrapBg);
                let ownBg = parse('#ffffff');
                const ownLayers = [];
                for (let node = el; node; node = node.parentElement) {
                    const c = parse(getComputedStyle(node).backgroundColor);
                    if (c.a > 0) ownLayers.push(c);
                }
                for (let i = ownLayers.length - 1; i >= 0; i -= 1) ownBg = C.compositeColor(ownLayers[i], ownBg);
                return {
                    edge,
                    vsOwn: edge ? C.contrastRatio(edge.color, ownBg) : 0,
                    vsWrap: edge ? C.contrastRatio(edge.color, wrapBg) : 0,
                    ownBgCss: `rgb(${Math.round(ownBg.r)}, ${Math.round(ownBg.g)}, ${Math.round(ownBg.b)})`,
                };
            },
        );
        pushIndicator(
            'selected-tab-border-inner',
            'selected tab state edge (border-* colour) vs selected tab fill',
            tabBorderObj.vsOwn,
            tabBorderObj.edge?.color ?? 'none',
            tabBorderObj.ownBgCss,
            { edgeSide: tabBorderObj.edge?.side ?? 'none', edgeWidthPx: tabBorderObj.edge?.width ?? 0 },
        );
        pushIndicator(
            'selected-tab-border-adjacent',
            'selected tab state edge (border-* colour) vs adjacent tab strip bg',
            tabBorderObj.vsWrap,
            tabBorderObj.edge?.color ?? 'none',
            'adjacent tab strip background',
            { edgeSide: tabBorderObj.edge?.side ?? 'none', edgeWidthPx: tabBorderObj.edge?.width ?? 0 },
        );
        const treeSel = '.cn-drawer-item.is-current .cn-drawer-item-title';
        pushText('selected', 'tree-selected-label', await readSample(treeSel), treeSel);

        // 4. focus (keyboard modality + real focus)
        await page.evaluate(() => document.activeElement?.blur());
        await page.keyboard.press('Tab'); // keyboard modality -> :focus-visible
        await page.locator(selectors.defaultButton).focus();
        await page.waitForTimeout(60);
        const fDef = await readSample(selectors.defaultButton);
        pushText('focus', 'button-focus-label', fDef, selectors.defaultButton);
        pushIndicator(
            'button-default-focus-ring',
            'default button :focus-visible outline vs adjacent (inner offset) bg',
            fDef.focusOutlineVsAdjacentRaw,
            fDef.outlineColor,
            fDef.outlineOffset.startsWith('-') ? 'element interior background' : fDef.parentBgCss,
            { outlineStyle: fDef.outlineStyle, outlineWidth: fDef.outlineWidth, matchesFocusVisible: fDef.matchesFocusVisible },
        );

        await page.evaluate(() => document.activeElement?.blur());
        await page.keyboard.press('Tab');
        await page.locator(selectors.primaryButton).focus();
        await page.waitForTimeout(60);
        const fPri = await readSample(selectors.primaryButton);
        pushText('focus', 'button-primary-focus-label', fPri, selectors.primaryButton);
        pushIndicator(
            'button-primary-focus-ring',
            'primary button :focus-visible outline vs accent fill (offset -2px)',
            fPri.focusOutlineVsAdjacentRaw,
            fPri.outlineColor,
            fPri.effectiveBgCss,
            { outlineStyle: fPri.outlineStyle, outlineWidth: fPri.outlineWidth, matchesFocusVisible: fPri.matchesFocusVisible },
        );

        await page.evaluate(() => document.activeElement?.blur());
        await page.keyboard.press('Tab');
        await page.locator(selectors.focusInput).focus();
        await page.waitForTimeout(60);
        const fIn = await readSample(selectors.focusInput);
        pushText('focus', 'input-focus-value', fIn, selectors.focusInput);
        pushIndicator(
            'input-focus-ring',
            'input :focus-visible outline/border vs input fill',
            fIn.focusOutlineVsAdjacentRaw,
            fIn.outlineColor,
            fIn.effectiveBgCss,
            { outlineStyle: fIn.outlineStyle, outlineWidth: fIn.outlineWidth, matchesFocusVisible: fIn.matchesFocusVisible },
        );
        await resetPointerAndFocus();

        // 5. error
        const errFieldSel = '.cn-field-error';
        pushText('error', 'field-error-message', await readSample(errFieldSel), errFieldSel);
        const noticeSel = '.cn-notice.error .cn-notice-text';
        pushText('error', 'notice-error-message', await readSample(noticeSel), noticeSel);
        const errInputSel = '[data-component="input"] input[aria-invalid="true"]';
        pushText('error', 'input-error-value', await readSample(errInputSel), errInputSel);
        const errInput = await readSample(errInputSel);
        pushIndicator(
            'input-error-border',
            'error input aria-invalid --danger border vs input fill',
            errInput.borderVsOwnBgRaw,
            errInput.borderColor,
            errInput.effectiveBgCss,
        );

        // Sketch --game-card-edge special check (dashed line on Sketch, transparent by design on Soft)
        const edge = await readSample('#tc27-edge-card');
        let gameCardEdge;
        if (combo.skin === 'sketch') {
            pushIndicator(
                'sketch-game-card-edge-inner',
                'Sketch --game-card-edge dashed border vs card surface',
                edge.borderVsOwnBgRaw,
                edge.borderColor,
                edge.effectiveBgCss,
                { borderStyle: edge.borderStyle },
            );
            pushIndicator(
                'sketch-game-card-edge-adjacent',
                'Sketch --game-card-edge dashed border vs adjacent --panel background',
                edge.borderVsParentBgRaw,
                edge.borderColor,
                edge.parentBgCss,
                { borderStyle: edge.borderStyle },
            );
            gameCardEdge = {
                mode: 'visible-dashed-edge',
                borderStyle: edge.borderStyle,
                borderColor: edge.borderColor,
                ratioVsSurface: Math.round(edge.borderVsOwnBgRaw * 100) / 100,
                ratioVsAdjacentPanel: Math.round(edge.borderVsParentBgRaw * 100) / 100,
            };
        } else {
            gameCardEdge = {
                mode: 'transparent-by-design',
                note: 'skins.css documents --game-card-edge as transparent on Soft (surface tint carries shape); interactive boundaries on Soft are verified by input, selected-tab and focus indicators.',
                borderColor: edge.borderColor,
            };
        }

        const minTextByState = Object.fromEntries(
            Object.entries(states).map(([state, list]) => [state, Math.min(...list.map((x) => x.ratioRaw))]),
        );
        const allText = Object.values(states).flat();
        const minTextRatio = Math.min(...allText.map((x) => x.ratioRaw));
        const minIndicatorRatio = Math.min(...indicators.map((x) => x.ratioRaw));
        results[combo.id] = {
            combination: combo,
            states,
            indicators,
            gameCardEdge,
            hoverProof: {
                defaultBg: dBtnSample.selfBgColor,
                hoverBg: hovSample.selfBgColor,
                primaryDefaultBg: dPriSample.selfBgColor,
                primaryHoverBg: hovPri.selfBgColor,
                hoverChanged: dBtnSample.selfBgColor !== hovSample.selfBgColor,
                primaryHoverChanged: dPriSample.selfBgColor !== hovPri.selfBgColor,
            },
            minTextByState: Object.fromEntries(Object.entries(minTextByState).map(([k, v]) => [k, Math.round(v * 100) / 100])),
            minTextRatioRaw: minTextRatio,
            minIndicatorRatioRaw: minIndicatorRatio,
            minTextRatio: Math.round(minTextRatio * 100) / 100,
            minIndicatorRatio: Math.round(minIndicatorRatio * 100) / 100,
            pass:
                allText.every((x) => x.pass)
                && indicators.every((x) => x.pass)
                && indicators.every((x) => x.matchesFocusVisible !== false)
                && hoverProofChanged(dBtnSample, hovSample, dPriSample, hovPri),
        };
    }

    const allCombos = Object.values(results);
    return {
        thresholdText: AA_TEXT_MIN,
        thresholdInteractive: AA_INTERACTIVE_MIN,
        languageIndependence: {
            note: 'Colour tokens in themes.css/skins.css do not branch on lang; vi/en measured separately and produce identical token colours.',
            viVsEnIdenticalPerThemeSkin: combos.every((c) => {
                if (c.lang !== 'vi') return true;
                const en = results[`${c.theme}-${c.skin}-en`];
                const vi = results[c.id];
                return JSON.stringify(Object.values(vi.minTextByState)) === JSON.stringify(Object.values(en.minTextByState));
            }),
        },
        summary: {
            combinationsChecked: allCombos.length,
            minTextRatio: Math.min(...allCombos.map((c) => c.minTextRatio)),
            minIndicatorRatio: Math.min(...allCombos.map((c) => c.minIndicatorRatio)),
            allPass: allCombos.every((c) => c.pass),
        },
        combinations: results,
    };
}

/**
 * Build the static token mapping JSON for Compose CompositionLocal (Phase 76).
 * Android has no Soft/Sketch skin axis (`androidSkinAxis: "none-v1"` in the
 * committed Phase 09 lock and ADR 0017); Android's 4 combinations are
 * `light/dark x vi/en`. Colours are emitted as 8-digit #AARRGGBB strings
 * (alpha preserved, e.g. #FFRRGGBB for opaque tokens), free of var().
 */
export async function buildAndroidComposeTokens({ root = REPO_ROOT, page } = {}) {
    assert.ok(page, 'an open Chromium page is required to resolve computed token colours');
    const lock = JSON.parse(readFileSync(join(root, 'packages/contracts/version-lock-v1.json'), 'utf8'));
    const skinLock = lock.contractLockDecisions?.softSketchSkin;
    assert.ok(skinLock, 'version-lock-v1.json must declare contractLockDecisions.softSketchSkin');
    assert.equal(skinLock.androidSkinAxis, 'none-v1');
    assert.equal(skinLock.webCombinationsCount, 8);
    assert.equal(skinLock.androidCombinationsCount, 4);

    const inventory = collectCssTokenInventory({ root });

    const spacingAndType = await page.evaluate(() => {
        const rootStyle = getComputedStyle(document.documentElement);
        const pxToNum = (raw) => {
            const v = raw.trim();
            const m = /^(-?\d+(?:\.\d+)?)px$/.exec(v);
            return m ? Number(m[1]) : null;
        };
        const spacing = {};
        for (let i = 1; i <= 9; i += 1) spacing[`space${i}`] = pxToNum(rootStyle.getPropertyValue(`--space-${i}`));
        const radius = {};
        for (const key of ['xs', 'sm', 'md', 'lg', 'xl', '2xl']) {
            const n = pxToNum(rootStyle.getPropertyValue(`--radius-${key}`));
            if (n !== null) radius[key] = n;
        }
        const fontSizeSp = {};
        for (const key of ['2xs', 'xs', 'sm', 'md', 'lg', 'xl', '2xl', '3xl', '4xl', '5xl']) {
            const n = pxToNum(rootStyle.getPropertyValue(`--text-${key}`));
            if (n !== null) fontSizeSp[key] = n;
        }
        return { spacing, radius, fontSizeSp };
    });

    const androidCombos = [];
    for (const theme of ['light', 'dark']) {
        for (const lang of ['vi', 'en']) androidCombos.push({ id: `${theme}-${lang}`, theme, lang });
    }

    const combinations = {};
    for (const combo of androidCombos) {
        await applyCombination(page, { theme: combo.theme, skin: 'soft', lang: combo.lang });
        combinations[combo.id] = await page.evaluate(
            async ({ tokenDefinitions }) => {
                const C = await import('/src/domain/ui-layout/contrast.mjs');
                const app = document.querySelector('.cn-app');
                const container = document.createElement('div');
                container.style.cssText = 'position:fixed;left:-10000px;top:0;';
                app.append(container);
                const colors = {};
                for (const [token, definitions] of Object.entries(tokenDefinitions)) {
                    // Fresh element per token avoids Chromium coalescing inline var() mutations
                    // on a reused node after heavy viewport/font-size changes. background-color
                    // initial value is rgba(0,0,0,0) (not inherited), so non-colour tokens reset.
                    const probe = document.createElement('span');
                    probe.style.backgroundColor = `var(${token})`;
                    container.append(probe);
                    const computedBg = getComputedStyle(probe).backgroundColor;
                    probe.remove();
                    if (computedBg === 'rgba(0, 0, 0, 0)') {
                        const explicitlyTransparent = definitions.some((d) => /transparent|#(?:[0-9a-fA-F]{4}|[0-9a-fA-F]{8})\b/.test(d));
                        if (!explicitlyTransparent) continue;
                    }
                    try {
                        C.parseCssColor(computedBg);
                    } catch {
                        continue;
                    }
                    colors[token] = C.toComposeArgb(computedBg);
                }
                container.remove();
                return {
                    theme: document.documentElement.dataset.theme,
                    lang: document.documentElement.lang,
                    skin: 'soft',
                    colors,
                };
            },
            { tokenDefinitions: inventory.tokenDefinitions },
        );
    }

    await applyCombination(page, { theme: 'dark', skin: 'soft', lang: 'vi' });
    assert.ok(Object.keys(combinations['light-vi'].colors).length >= 50, 'color export must include the semantic palette');
    assert.ok(Object.keys(combinations['light-vi'].colors).length < inventory.definedCount, 'non-colour tokens must be excluded from color map');
    assert.notEqual(combinations['light-vi'].colors['--bg'], combinations['dark-vi'].colors['--bg'], 'light and dark --bg must differ');

    return {
        schemaVersion: 1,
        purpose: 'Phase 76 Jetpack Compose CompositionLocal static token table (ADR 0017, Phase 09 lock).',
        colorFormat: '#AARRGGBB (8 hex digits; use Color(0xFFRRGGBB) / Color(0xAARRGGBB) in Compose; --backdrop keeps its alpha)',
        sourceLock: 'packages/contracts/version-lock-v1.json#contractLockDecisions.softSketchSkin',
        adr: 'docs/adr/0017-android-native-auth-room-skin-scope.md',
        ownerSignOff: skinLock.ownerSignOff || 'pending',
        androidSkinAxis: skinLock.androidSkinAxis,
        webCombinations: skinLock.webCombinationsCount,
        androidCombinations: skinLock.androidCombinationsCount,
        sketchWebOnly: true,
        softAndroidPolicy: 'Android ships semantic light/dark palettes only (no Soft/Sketch switcher); exported from the default semantic .cn-app palette (data-skin=soft baseline).',
        androidCombinationAxes: ['light/dark', 'vi/en'],
        notes: [
            'Sketch (and the Soft/Sketch runtime skin switcher) is Web-only in v1; Android users receive light/dark themes and vi/en locales (4 combinations).',
            'Font size numbers are in sp-equivalent base px units (primitives.css --text-* px values); spacing and radius numbers are dp (1px = 1dp base).',
        ],
        spacingDp: spacingAndType.spacing,
        radiusDp: spacingAndType.radius,
        fontSizeSp: spacingAndType.fontSizeSp,
        combinations,
    };
}

/**
 * TC-30 layout audit on the real gallery page plus real-class studio/catalog
 * fixtures mounted inside .cn-app (using only shipped CSS classes).
 */
export async function auditResponsiveLayout({ root = REPO_ROOT, page } = {}) {
    assert.ok(page, 'a Chromium page on the gallery is required');

    await page.evaluate(() => {
        if (document.getElementById('tc30-shell-fixtures')) return;
        const app = document.querySelector('.cn-app');
        const host = document.createElement('section');
        host.id = 'tc30-shell-fixtures';
        const ths = Array.from({ length: 15 }, (_, i) => `<th scope="col">Column ${i + 1} header text</th>`).join('');
        const tds = Array.from({ length: 15 }, (_, i) => `<td>Value ${i + 1} extended payload</td>`).join('');
        host.innerHTML = `
            <div class="cn-catalog cn-catalog-layout" id="tc30-catalog">
                <div class="cn-catalog-main" id="tc30-cat-main"><p>Catalog main list</p></div>
                <aside class="cn-catalog-side" id="tc30-cat-side"><p>Catalog filter sidebar</p></aside>
            </div>
            <div class="cn-mobile-tabs" id="tc30-mobile-tabs"><button type="button" class="active">Đề bài</button><button type="button">Soạn code</button></div>
            <div class="cn-workspace" id="tc30-workspace">
                <div class="cn-statement" id="tc30-statement"><p>Problem statement body</p></div>
                <div class="cn-editor-column" id="tc30-editor-col">
                    <div class="cn-editor-surface"><textarea class="cn-editor" id="tc30-code-editor" aria-label="Code editor"></textarea></div>
                    <div class="cn-console" id="tc30-console"><p>Console output</p></div>
                </div>
            </div>
            <div class="cn-table-wrap" id="tc30-table-wrap"><table class="cn-table" id="tc30-wide-table"><thead><tr>${ths}</tr></thead><tbody><tr>${tds}</tr></tbody></table></div>
        `;
        app.append(host);
        document.getElementById('tc30-code-editor').value = 'const token=' + 'x'.repeat(200) + ';';
    });

    const measureCurrent = () =>
        page.evaluate(() => {
            const doc = document.documentElement;
            const byId = (id) => document.getElementById(id);
            const cs = (id) => getComputedStyle(byId(id));
            const box = (id) => {
                const r = byId(id).getBoundingClientRect();
                return { x: Math.round(r.x * 100) / 100, y: Math.round(r.y * 100) / 100, width: Math.round(r.width * 100) / 100, height: Math.round(r.height * 100) / 100 };
            };
            const stmt = box('tc30-statement');
            const edCol = box('tc30-editor-col');
            const catMain = box('tc30-cat-main');
            const catSide = box('tc30-cat-side');
            const sameRow = Math.abs(stmt.y - edCol.y) <= 4;
            const catSameRow = Math.abs(catMain.y - catSide.y) <= 4;
            const cards = [...document.querySelectorAll('[data-component="button"] .cn-ds-card')]
                .slice(0, 4)
                .map((el) => {
                    const r = el.getBoundingClientRect();
                    return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width) };
                });
            const firstCardTop = cards[0].y;
            const sameRowCards = cards.filter((c) => Math.abs(c.y - firstCardTop) <= 4).length;

            const codeEl = byId('tc30-code-editor');
            const codeStyle = getComputedStyle(codeEl);
            const tableWrap = byId('tc30-table-wrap');
            const tableStyle = getComputedStyle(tableWrap);
            const galleryTableWrap = [...document.querySelectorAll('.cn-ds-card .cn-table-wrap')].find((n) =>
                n.textContent.includes('Một tiêu đề rất dài'),
            );
            const primaryBtn = document.querySelector('[data-component="button"] .cn-button.primary');
            const pbRect = primaryBtn.getBoundingClientRect();

            return {
                viewportWidth: window.innerWidth,
                scrollWidth: doc.scrollWidth,
                clientWidth: doc.clientWidth,
                noPageHorizontalScroll:
                    doc.scrollWidth <= doc.clientWidth + 1 && doc.scrollWidth <= window.innerWidth + 1,
                workspace: {
                    display: cs('tc30-workspace').display,
                    gridTemplateColumns: cs('tc30-workspace').gridTemplateColumns,
                    statementRect: stmt,
                    editorColumnRect: edCol,
                    orientation: sameRow && edCol.x > stmt.x ? 'horizontal' : !sameRow && edCol.y > stmt.y ? 'vertical' : 'other',
                    mobileTabsDisplay: cs('tc30-mobile-tabs').display,
                    statementDisplay: cs('tc30-statement').display,
                    editorColumnDisplay: cs('tc30-editor-col').display,
                },
                catalogLayout: {
                    gridTemplateColumns: cs('tc30-catalog').gridTemplateColumns,
                    mainRect: catMain,
                    sideRect: catSide,
                    orientation: catSameRow && catSide.x > catMain.x ? 'horizontal' : !catSameRow && catSide.y > catMain.y ? 'vertical' : 'other',
                },
                galleryGrid: {
                    display: getComputedStyle(document.querySelector('[data-component="button"] .cn-ds-grid')).display,
                    flexWrap: getComputedStyle(document.querySelector('[data-component="button"] .cn-ds-grid')).flexWrap,
                    firstFourCards: cards,
                    cardsInFirstRow: sameRowCards,
                    orientation: sameRowCards >= 2 ? 'horizontal-multi-column' : 'vertical-stacked',
                },
                codeScroll: {
                    selector: 'textarea.cn-editor#tc30-code-editor',
                    overflowX: codeStyle.overflowX,
                    whiteSpace: codeStyle.whiteSpace,
                    scrollWidth: codeEl.scrollWidth,
                    clientWidth: codeEl.clientWidth,
                    scrollsHorizontally:
                        ['auto', 'scroll'].includes(codeStyle.overflowX) && codeEl.scrollWidth > codeEl.clientWidth,
                },
                tableScroll: {
                    selector: '.cn-table-wrap#tc30-table-wrap',
                    overflowX: tableStyle.overflowX,
                    scrollWidth: tableWrap.scrollWidth,
                    clientWidth: tableWrap.clientWidth,
                    scrollsHorizontally:
                        ['auto', 'scroll'].includes(tableStyle.overflowX) && tableWrap.scrollWidth > tableWrap.clientWidth,
                },
                galleryLongTableWrap: galleryTableWrap
                    ? { overflowX: getComputedStyle(galleryTableWrap).overflowX, scrollWidth: galleryTableWrap.scrollWidth, clientWidth: galleryTableWrap.clientWidth }
                    : null,
                primaryActionHorizontallyInViewport: pbRect.left >= -1 && pbRect.right <= window.innerWidth + 1,
            };
        });

    const matrix = [];
    for (const width of [1440, 768, 320]) {
        await page.setViewportSize({ width, height: 800 });
        for (const mode of ['normal', 'zoom-200', 'font-200']) {
            await page.evaluate((m) => {
                document.documentElement.style.zoom = m === 'zoom-200' ? '2' : '';
                document.documentElement.style.fontSize = m === 'font-200' ? '200%' : '';
                window.scrollTo(0, 0);
            }, mode);
            await page.waitForTimeout(90);
            matrix.push({ width, mode, ...(await measureCurrent()) });
        }
        await page.evaluate(() => {
            document.documentElement.style.zoom = '';
            document.documentElement.style.fontSize = '';
        });
    }

    // Orientation transitions (reset to normal zoom/font for layout comparison).
    await page.setViewportSize({ width: 1440, height: 800 });
    await page.waitForTimeout(60);
    const normal1440 = await measureCurrent();
    await page.setViewportSize({ width: 768, height: 800 });
    await page.waitForTimeout(60);
    const normal768 = await measureCurrent();
    await page.setViewportSize({ width: 320, height: 800 });
    await page.waitForTimeout(60);
    const normal320 = await measureCurrent();

    // Workspace pane-to-tab state preservation check at 320px: switch data-panel like mobile tabs do.
    const panelPreservation = await page.evaluate(() => {
        const ws = document.getElementById('tc30-workspace');
        const stmt = document.getElementById('tc30-statement');
        const ed = document.getElementById('tc30-editor-col');
        ws.dataset.panel = 'statement';
        const statementState = { stmtDisplay: getComputedStyle(stmt).display, edDisplay: getComputedStyle(ed).display };
        ws.dataset.panel = 'editor';
        const editorState = { stmtDisplay: getComputedStyle(stmt).display, edDisplay: getComputedStyle(ed).display };
        ws.removeAttribute('data-panel');
        return {
            statementState,
            editorState,
            statementTextPreserved: stmt.textContent.includes('Problem statement body'),
            editorModelPreserved: document.getElementById('tc30-code-editor').value.length > 200,
        };
    });
    await page.setViewportSize({ width: 1440, height: 900 });

    const passNoPageOverflow = matrix.every((m) => m.noPageHorizontalScroll);
    const passCodeAndTable = matrix
        .filter((m) => m.width === 320 || m.width === 768)
        .every((m) => m.codeScroll.scrollsHorizontally && m.tableScroll.scrollsHorizontally && m.noPageHorizontalScroll);

    const layoutTransitionsPass =
        normal1440.workspace.orientation === 'horizontal'
        && normal768.workspace.orientation === 'horizontal'
        && normal320.workspace.orientation === 'vertical'
        && normal1440.workspace.mobileTabsDisplay === 'none'
        && normal320.workspace.mobileTabsDisplay === 'flex'
        && normal1440.catalogLayout.orientation === 'horizontal'
        && normal768.catalogLayout.orientation === 'vertical'
        && normal320.catalogLayout.orientation === 'vertical'
        && normal1440.galleryGrid.orientation === 'horizontal-multi-column'
        && normal320.galleryGrid.orientation === 'vertical-stacked'
        && panelPreservation.statementState.stmtDisplay !== 'none'
        && panelPreservation.statementState.edDisplay === 'none'
        && panelPreservation.editorState.stmtDisplay === 'none'
        && panelPreservation.editorState.edDisplay !== 'none';

    return {
        viewports: VIEWPORTS,
        zoomMethodsTested: ['style.zoom = "2" (same mechanism as tests/e2e/design-system-page-browser.mjs)', 'document.documentElement.style.fontSize = "200%"'],
        pass: passNoPageOverflow && passCodeAndTable && layoutTransitionsPass,
        checks: { passNoPageOverflow, passCodeAndTable, layoutTransitionsPass },
        transitionsSummary: {
            at1440: { workspace: normal1440.workspace.orientation, catalog: normal1440.catalogLayout.orientation, gallery: normal1440.galleryGrid.orientation, mobileTabs: normal1440.workspace.mobileTabsDisplay },
            at768: { workspace: normal768.workspace.orientation, catalog: normal768.catalogLayout.orientation, gallery: normal768.galleryGrid.orientation, mobileTabs: normal768.workspace.mobileTabsDisplay },
            at320: { workspace: normal320.workspace.orientation, catalog: normal320.catalogLayout.orientation, gallery: normal320.galleryGrid.orientation, mobileTabs: normal320.workspace.mobileTabsDisplay },
            panelPreservation,
        },
        matrix,
        normalByViewport: { '1440': normal1440, '768': normal768, '320': normal320 },
    };
}

const isDirectRun = (() => {
    if (!process.argv[1]) return false;
    try {
        return resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);
    } catch {
        return false;
    }
})();

if (isDirectRun) {
    const writeExport = process.argv.includes('--write-export');
    const browser = await launchAuditBrowser();
    try {
        const inventory = collectCssTokenInventory({ root: REPO_ROOT });
        const { page } = await openGalleryPage({ root: REPO_ROOT, browser });
        const tokenResolution = await checkTokenResolutionMatrix(page, inventory);
        const contrast = await measureContrastMatrix(page);
        const layout = await auditResponsiveLayout({ root: REPO_ROOT, page });
        if (writeExport) {
            const exportJson = await buildAndroidComposeTokens({ root: REPO_ROOT, page });
            writeFileSync(ANDROID_COMPOSE_TOKENS_PATH, `${JSON.stringify(exportJson, null, 2)}\n`, 'utf8');
            console.log(`WROTE ${ANDROID_COMPOSE_TOKENS_PATH}`);
        }
        const reportDirExists = existsSync(REPORT_DIR);
        if (reportDirExists || writeExport) {
            mkdirSync(REPORT_DIR, { recursive: true });
            writeFileSync(
                join(REPORT_DIR, 'phase-27-tc27-audit.json'),
                `${JSON.stringify({ generatedAt: new Date().toISOString(), inventory: { ...inventory }, tokenResolution, contrast }, null, 2)}\n`,
                'utf8',
            );
            writeFileSync(join(REPORT_DIR, 'phase-30-tc30-audit.json'), `${JSON.stringify(layout, null, 2)}\n`, 'utf8');
        }
        const summary = {
            inventory: {
                definedCount: inventory.definedCount,
                referencedCount: inventory.referencedCount,
                noFallbackReferencedCount: inventory.noFallbackReferencedCount,
                missingNoFallback: inventory.missingNoFallback.length,
            },
            contrast: contrast.summary,
            tokenResolutionMissingTotal: tokenResolution.reduce((acc, r) => acc + r.missingCount, 0),
            layoutPass: layout.pass,
            layoutChecks: layout.checks,
        };
        console.log(JSON.stringify(summary, null, 2));
        assert.equal(inventory.missingNoFallback.length, 0, 'no missing no-fallback CSS tokens');
        assert.ok(contrast.summary.allPass, 'TC-27 contrast thresholds all pass');
        assert.ok(summary.tokenResolutionMissingTotal === 0, 'no unresolved tokens in any of 8 combinations');
        assert.ok(layout.pass, 'TC-30 layout checks all pass');
    } finally {
        await browser.close();
    }
}
