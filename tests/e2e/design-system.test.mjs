import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { test } from 'node:test';

const root = resolve(import.meta.dirname, '../..');
const stylesRoot = resolve(root, 'apps/web/src/styles');
const designSystemRoot = resolve(stylesRoot, 'design-system');
const tokensRoot = resolve(designSystemRoot, 'tokens');

const FACADES = {
    'tokens.css': [
        './design-system/tokens/primitives.css',
        './design-system/tokens/themes.css',
        './design-system/tokens/skins.css',
        './design-system/tokens/base.css',
    ],
    'layout.css': [
        './design-system/components/shell.css',
        './design-system/components/catalog.css',
        './design-system/components/workspace.css',
        './design-system/responsive/layout.css',
        './design-system/components/overlays.css',
        './design-system/components/command-palette.css',
        './design-system/components/shortcuts.css',
        './design-system/components/onboarding.css',
        './design-system/components/feedback.css',
        './design-system/responsive/overlays.css',
        './design-system/components/auth.css',
    ],
    'studios.css': [
        './design-system/features/system-design.css',
        './design-system/features/pattern-studio.css',
        './design-system/responsive/studios.css',
    ],
    'contests.css': [
        './design-system/features/contests.css',
        './design-system/features/leaderboard.css',
        './design-system/features/game.css',
        './design-system/responsive/contests.css',
        './design-system/responsive/game.css',
    ],
};

// Tokens stamped by runtime/inline JS instead of CSS, if any are ever added.
// Keep this explicit and justified so missing CSS ownership cannot hide here.
const RUNTIME_TOKEN_ALLOWLIST = new Set([]);

function read(path) {
    return readFileSync(path, 'utf8');
}

function stripComments(css) {
    return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function listDesignSystemCss(dir = designSystemRoot, out = []) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = resolve(dir, entry.name);
        if (entry.isDirectory()) listDesignSystemCss(full, out);
        else if (entry.name.endsWith('.css')) out.push(full);
    }
    return out;
}

function topLevelBlocks(css) {
    const clean = stripComments(css);
    return [...clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
        selector: match[1].replace(/\s+/g, ' ').trim(),
        body: match[2],
    }));
}

function tokenKeys(body) {
    return new Set([...body.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((match) => match[1]));
}

function tokenMap(body) {
    return new Map([...body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map((match) => [match[1], match[2].trim()]));
}

function hexToRgb(value) {
    const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
    assert.ok(match, `expected a hex color, got ${value}`);
    const hex = match[1].length === 3 ? [...match[1]].map((char) => char + char).join('') : match[1];
    return [0, 2, 4].map((index) => Number.parseInt(hex.slice(index, index + 2), 16));
}

function luminance(value) {
    const channels = hexToRgb(value).map((channel) => {
        const s = channel / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatio(foreground, background) {
    const a = luminance(foreground);
    const b = luminance(background);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function parseThemes() {
    const blocks = topLevelBlocks(read(resolve(tokensRoot, 'themes.css')));
    const light = blocks.find((block) => block.selector === '.cn-app');
    const dark = blocks.find((block) =>
        block.selector.split(',').some((part) => part.trim() === ".cn-app[data-theme='dark']"),
    );
    const rootBlock = blocks.find((block) => block.selector === ':root');
    assert.ok(light, 'themes.css must define the light .cn-app token block');
    assert.ok(dark, 'themes.css must define the dark .cn-app token block');
    assert.ok(rootBlock, 'themes.css must define the light :root page backdrop');
    return { light, dark, root: rootBlock, blocks };
}

function parseSkins() {
    const blocks = topLevelBlocks(read(resolve(tokensRoot, 'skins.css')));
    const base = blocks.find((block) => block.selector === '.cn-app');
    const sketch = blocks.find((block) => block.selector.includes("data-skin='sketch'"));
    assert.ok(base, 'skins.css must define the default Soft aliases on .cn-app');
    assert.ok(sketch, 'skins.css must define the Sketch alias overrides');
    return { base, sketch, blocks };
}

test('index.html keeps the legacy stylesheet URLs in cascade order', () => {
    const html = read(resolve(root, 'apps/web/index.html'));
    const links = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)]
        .map((match) => match[1])
        .filter((href) => href.startsWith('/codenavi/src/styles/'));
    assert.deepEqual(
        links,
        Object.keys(FACADES).map((file) => `/codenavi/src/styles/${file}`),
    );
});

test('Design System facades contain only ordered imports to owned non-empty modules', () => {
    const visited = new Set();
    for (const [file, expectedImports] of Object.entries(FACADES)) {
        const facadePath = resolve(stylesRoot, file);
        const source = read(facadePath);
        const imports = [];
        for (const line of source.split('\n')) {
            const text = line.trim();
            if (!text || text.startsWith('/*')) continue;
            const match = /^@import '([^']+)';$/.exec(text);
            assert.ok(match, `${file} must contain only comments and @import rules: ${text}`);
            imports.push(match[1]);
        }
        assert.deepEqual(imports, expectedImports, `${file} cascade order must stay explicit`);

        for (const specifier of imports) {
            const target = resolve(stylesRoot, specifier);
            const ownedPath = relative(designSystemRoot, target);
            assert.ok(
                ownedPath && ownedPath !== '..' && !ownedPath.startsWith(`..${sep}`) && !isAbsolute(ownedPath),
                `${file} imports outside design-system/: ${specifier}`,
            );
            assert.ok(!visited.has(target), `Duplicate Design System module: ${specifier}`);
            visited.add(target);
            assert.ok(statSync(target).isFile(), `Missing Design System module: ${specifier}`);
            assert.ok(read(target).trim(), `Empty Design System module: ${specifier}`);
        }
    }
});

test('docs cascade contract lists every facade import in order', () => {
    const doc = read(resolve(root, 'docs/design-system.md'));
    const section = doc.split('## Cascade contract')[1]?.split('\n## ')[0] ?? '';
    const documented = {};
    let current = null;
    for (const line of section.split(/\r?\n/)) {
        const facade = /^\d+\.\s+`styles\/([^`]+)`\s*$/.exec(line);
        if (facade) {
            current = facade[1];
            documented[current] = [];
            continue;
        }
        const importLine = /^\s+\d+\.\s+`(design-system\/[^`]+)`\s*$/.exec(line);
        if (importLine && current) documented[current].push(`./${importLine[1]}`);
    }
    assert.deepEqual(documented, FACADES, 'docs/design-system.md must mirror the facade cascade');
});

test('index.html has no inline <style> and keeps the skip link inside token scope', () => {
    const html = read(resolve(root, 'apps/web/index.html'));
    assert.equal(/<style\b/i.test(html), false, 'index.html must not contain raw <style> blocks');
    assert.match(html, /<main id="cn-main" tabindex="-1">/);

    const appIndex = html.indexOf('<section id="codenavi" class="cn-app"');
    const skipIndex = html.indexOf('<a class="cn-skip" href="#cn-main"');
    const brandIndex = html.indexOf('<a class="cn-brand"');
    assert.ok(appIndex >= 0, 'app shell section is missing');
    assert.ok(skipIndex > appIndex, 'skip link must live inside .cn-app token scope');
    assert.ok(skipIndex < brandIndex, 'skip link must remain the first focusable element');

    const base = stripComments(read(resolve(tokensRoot, 'base.css')));
    assert.match(base, /body\s*\{[^}]*margin:\s*0;[^}]*min-height:\s*100vh;/s);
    assert.match(base, /\.cn-app \.cn-skip\s*\{/);
    assert.match(base, /\.cn-app \.cn-skip:focus-visible\s*\{/);
    assert.match(base, /min-height:\s*44px/);
    assert.match(base, /transform:\s*translateY\(/);
});

test('Design System CSS hygiene: no outline resets, no !important outside base.css, no danger text token', () => {
    const facadePaths = Object.keys(FACADES).map((file) => resolve(stylesRoot, file));
    for (const file of [...listDesignSystemCss(), ...facadePaths]) {
        const css = stripComments(read(file));
        const rel = relative(designSystemRoot, file).replaceAll('\\', '/');
        const label = rel.startsWith('..') ? relative(stylesRoot, file).replaceAll('\\', '/') : rel;
        assert.equal(
            /outline\s*:\s*(?:none|0)\b/i.test(css),
            false,
            `${label} must not remove the focus outline`,
        );
        assert.equal(
            /(?:^|[;{\s])color\s*:\s*var\(--danger\)\s*(?:;|})/.test(css),
            false,
            `${label} must use --danger-ink for danger text, not --danger`,
        );
        if (rel !== 'tokens/base.css') {
            assert.equal(/!important\b/.test(css), false, `${label} must not use !important outside base.css`);
        }
    }
});

test('accessibility baseline covers form disabled states and SVG node focus-visible', () => {
    const base = stripComments(read(resolve(tokensRoot, 'base.css')));
    for (const selector of [
        '.cn-app button:disabled',
        '.cn-app input:disabled',
        '.cn-app select:disabled',
        '.cn-app textarea:disabled',
        ".cn-app [aria-disabled='true']",
    ]) {
        assert.ok(base.includes(selector), `base.css must cover ${selector}`);
    }

    const pattern = stripComments(read(resolve(designSystemRoot, 'features/pattern-studio.css')));
    assert.match(pattern, /\.cn-ps-uml-node:focus-visible\s+\.cn-ps-uml-box-rect/);

    const overlays = stripComments(read(resolve(designSystemRoot, 'components/overlays.css')));
    assert.match(overlays, /\.cn-backdrop\s*\{[^}]*background:\s*var\(--backdrop\)/s);
    assert.equal(/rgb\(2 6 23/.test(overlays), false, '.cn-backdrop must consume --backdrop, not a raw color');

    const catalog = stripComments(read(resolve(designSystemRoot, 'components/catalog.css')));
    assert.equal(
        [...catalog.matchAll(/(^|\n)\.cn-pill\s*\{/g)].length,
        1,
        '.cn-pill base should have a single owner',
    );
    const contests = stripComments(read(resolve(designSystemRoot, 'features/contests.css')));
    assert.equal(/(^|\n)\.cn-pill\b/.test(contests), false, 'contests.css must not duplicate the .cn-pill base');
});

test('design-system CSS references only tokens defined in tokens/', () => {
    const defined = new Set();
    for (const file of readdirSync(tokensRoot).filter((name) => name.endsWith('.css'))) {
        const css = stripComments(read(resolve(tokensRoot, file)));
        for (const match of css.matchAll(/(--[a-z0-9-]+)\s*:/g)) defined.add(match[1]);
    }
    const missing = [];
    for (const file of listDesignSystemCss()) {
        const css = stripComments(read(file));
        for (const match of css.matchAll(/var\(\s*(--[a-z0-9-]+)/g)) {
            const token = match[1];
            if (!defined.has(token) && !RUNTIME_TOKEN_ALLOWLIST.has(token)) {
                missing.push(`${relative(designSystemRoot, file).replaceAll('\\', '/')}: ${token}`);
            }
        }
    }
    assert.deepEqual(missing, [], `undefined token references:\n${missing.join('\n')}`);
});

test('theme tokens have light/dark parity and documented ownership', () => {
    const primitives = topLevelBlocks(read(resolve(tokensRoot, 'primitives.css')))
        .find((block) => block.selector === ':root');
    assert.ok(primitives, 'primitives.css must define :root defaults');
    const primitiveKeys = tokenKeys(primitives.body);
    assert.equal(primitiveKeys.has('--bg-page'), false, '--bg-page belongs to themes.css, not primitives.css');

    const { light, dark, root: rootBlock } = parseThemes();
    const themeRootKeys = tokenKeys(rootBlock.body);
    assert.ok(themeRootKeys.has('--bg-page'), 'themes.css must own the light --bg-page backdrop');
    const lightKeys = tokenKeys(light.body);
    const darkKeys = tokenKeys(dark.body);

    assert.ok(lightKeys.has('--backdrop') && darkKeys.has('--backdrop'), '--backdrop must exist in both themes');
    assert.equal(darkKeys.has('--violet'), false, 'unused --violet must stay removed from themes');
    assert.equal(primitiveKeys.has('--violet'), false, 'unused --violet must stay removed from primitives');
    assert.equal(primitiveKeys.has('--accent-strong'), false, 'unused --accent-strong alias must stay removed');

    const missingInDark = [...lightKeys].filter((key) => !darkKeys.has(key));
    assert.deepEqual(missingInDark, [], `light theme keys missing a dark value: ${missingInDark.join(', ')}`);

    const darkOnly = [...darkKeys].filter((key) => !lightKeys.has(key));
    const undocumented = darkOnly.filter((key) => !primitiveKeys.has(key));
    assert.deepEqual(
        undocumented,
        [],
        `dark-only keys must override a primitives.css default: ${undocumented.join(', ')}`,
    );
});

test('skin aliases keep Soft defaults and Sketch overrides in key parity', () => {
    const { base, sketch, blocks } = parseSkins();
    assert.deepEqual(
        [...tokenKeys(base.body)].sort(),
        [...tokenKeys(sketch.body)].sort(),
        'Sketch must override every default Soft alias key exactly once',
    );
    assert.equal(
        blocks.some((block) => block.selector.includes("data-skin='soft'")),
        false,
        'Soft is the default alias block; it must not duplicate overrides',
    );
});

function listFrontendJs(dir = resolve(root, 'apps/web/src'), out = []) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = resolve(dir, entry.name);
        if (entry.isDirectory()) listFrontendJs(full, out);
        else if (/\.(?:mjs|js)$/.test(entry.name)) out.push(full);
    }
    return out;
}

test('frontend JS delegates static presentation styles to Design System CSS', () => {
    const violations = [];
    for (const file of listFrontendJs()) {
        const rel = relative(resolve(root, 'apps/web/src'), file).replaceAll('\\', '/');
        const lines = read(file).split(/\r?\n/);
        lines.forEach((line, index) => {
            const where = `${rel}:${index + 1}`;
            if (/\.style\.cssText\s*=/.test(line)) violations.push(`${where}: cssText block`);
            if (/\bstyle\s*:/.test(line) && !/\bstyle\s*:\s*`[^`]*\$\{/.test(line)) {
                violations.push(`${where}: static style prop`);
            }
            const directStatic = /\.style\.[A-Za-z]+\s*=\s*(['"])([^'"]*)\1/.exec(line);
            if (directStatic && directStatic[2] !== '') {
                violations.push(`${where}: static style assignment`);
            }
            if (/var\(--danger\)/.test(line)) {
                violations.push(`${where}: use --danger-ink for danger text`);
            }
        });
    }
    assert.deepEqual(violations, [], `static inline presentation styles must move to CSS:\n${violations.join('\n')}`);

    const feedback = stripComments(read(resolve(designSystemRoot, 'components/feedback.css')));
    for (const selector of [
        '.cn-skeleton-row',
        '.cn-field-error',
        '.cn-diff-line.is-add',
        '.cn-diff-line.is-del',
        '.cn-split-separator',
        '.cn-profile-strip',
    ]) {
        assert.ok(feedback.includes(selector), `feedback.css must own shared class ${selector}`);
    }
});

test('semantic token pairs meet WCAG AA contrast in both themes', () => {
    const primitives = topLevelBlocks(read(resolve(tokensRoot, 'primitives.css')))
        .find((block) => block.selector === ':root');
    const baseTokens = tokenMap(primitives.body);
    const { light, dark } = parseThemes();
    const themes = {
        light: new Map([...baseTokens, ...tokenMap(light.body)]),
        dark: new Map([...baseTokens, ...tokenMap(dark.body)]),
    };
    const pairs = [
        ['text', 'bg', 4.5],
        ['text', 'panel', 4.5],
        ['text', 'code', 4.5],
        ['text', 'soft', 4.5],
        ['muted', 'bg', 4.5],
        ['muted', 'panel', 4.5],
        ['muted', 'code', 4.5],
        ['muted', 'soft', 4.5],
        ['accent', 'bg', 4.5],
        ['accent', 'panel', 4.5],
        ['accent', 'soft', 4.5],
        ['accent-ink', 'bg', 4.5],
        ['accent-ink', 'panel', 4.5],
        ['accent-ink', 'soft', 4.5],
        ['ok', 'bg', 4.5],
        ['ok', 'panel', 4.5],
        ['ok', 'ok-soft', 4.5],
        ['warn', 'bg', 4.5],
        ['warn', 'panel', 4.5],
        ['warn', 'warn-soft', 4.5],
        ['danger-ink', 'bg', 4.5],
        ['danger-ink', 'panel', 4.5],
        ['danger-ink', 'code', 4.5],
        ['danger-ink', 'danger-soft', 4.5],
        ['gold', 'bg', 4.5],
        ['gold', 'warn-soft', 4.5],
        ['on-accent', 'accent', 4.5],
        ['on-accent', 'accent-2', 4.5],
        ['on-danger', 'danger', 4.5],
    ];
    for (const [themeName, tokens] of Object.entries(themes)) {
        for (const [fgToken, bgToken, floor] of pairs) {
            const fg = `--${fgToken}`;
            const bg = `--${bgToken}`;
            assert.ok(tokens.has(fg), `${themeName} theme is missing ${fg}`);
            assert.ok(tokens.has(bg), `${themeName} theme is missing ${bg}`);
            const ratio = contrastRatio(tokens.get(fg), tokens.get(bg));
            assert.ok(
                ratio >= floor,
                `${themeName}: ${fg} (${tokens.get(fg)}) on ${bg} (${tokens.get(bg)}) is ${ratio.toFixed(2)} < ${floor}`,
            );
        }
    }
});
