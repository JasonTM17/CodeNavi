import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Machine-checked WCAG 2.2 AA gate for the semantic colour tokens.
 *
 * The palette is read straight out of themes.css, light block and dark block, so
 * this gate follows the design owner's real values instead of a hand-maintained
 * hex list: if a token disappears from one theme block, or its value stops being
 * a parseable opaque colour, the gate fails before anyone has to notice it in a
 * manual contrast review. A red run means the palette violates AA — the design
 * owner changes the colour; this file never edits a theme value and nothing here
 * may be "fixed" by lowering a threshold.
 */

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const TOKENS = join(ROOT, 'apps', 'web', 'src', 'styles', 'design-system', 'tokens');

/** WCAG 2.2 SC 1.4.3: body, secondary, label and accent text. */
const AA_TEXT = 4.5;
/** WCAG 2.2 SC 1.4.11: boundaries and fills of UI components. */
const AA_UI = 3;
/**
 * `--line` is the separator hairline (see the themes.css header comment); it is
 * not the control-boundary token (`--line-strong` is). It therefore carries no
 * AA requirement, but a separator that measures below this floor is invisible,
 * which is its own bug.
 */
const LINE_VISIBLE = 1.1;

/**
 * Pairs actually rendered by the design system, with the usage that justifies
 * each threshold. `accent` and `accent-ink` are asserted as text (4.5) because
 * they are emitted through `color: var(--accent)` / `color: var(--accent-ink)`,
 * which is stricter than the 3:1 a fill-only accent would need.
 */
const PAIRS = [
    { fg: 'text', bg: 'bg', floor: AA_TEXT, usage: 'body text on the page backdrop' },
    { fg: 'text', bg: 'panel', floor: AA_TEXT, usage: 'body text on panels' },
    { fg: 'muted', bg: 'bg', floor: AA_TEXT, usage: 'secondary copy on the backdrop' },
    { fg: 'muted', bg: 'panel', floor: AA_TEXT, usage: 'secondary copy on panels' },
    { fg: 'accent', bg: 'bg', floor: AA_TEXT, usage: 'accent text on the backdrop' },
    { fg: 'accent', bg: 'panel', floor: AA_TEXT, usage: 'accent text on panels' },
    { fg: 'accent-ink', bg: 'bg', floor: AA_TEXT, usage: 'accent label text on the backdrop' },
    { fg: 'accent-ink', bg: 'panel', floor: AA_TEXT, usage: 'accent label text on panels' },
    { fg: 'line-strong', bg: 'bg', floor: AA_UI, usage: 'control border (SC 1.4.11)' },
    { fg: 'line-strong', bg: 'panel', floor: AA_UI, usage: 'control border (SC 1.4.11)' },
    { fg: 'line', bg: 'panel', floor: LINE_VISIBLE, usage: 'separator hairline, no AA requirement' },
    { fg: 'pillar-sql', bg: 'panel', floor: AA_TEXT, usage: 'pillar label text, system-design.css' },
    { fg: 'pillar-dp', bg: 'panel', floor: AA_TEXT, usage: 'pillar label text, system-design.css' },
    { fg: 'pillar-sql', bg: 'pillar-sql-soft', floor: AA_TEXT, usage: 'SQL chip text on its soft fill' },
    { fg: 'pillar-dp', bg: 'pillar-dp-soft', floor: AA_TEXT, usage: 'pattern chip text on its soft fill' },
    { fg: 'pillar-algo', bg: 'panel', floor: AA_TEXT, usage: 'decorative track fill, passes text AA anyway' },
    { fg: 'pillar-sd', bg: 'panel', floor: AA_TEXT, usage: 'decorative track fill, passes text AA anyway' },
    { fg: 'on-accent', bg: 'accent', floor: AA_TEXT, usage: 'primary button label on the accent fill' },
    { fg: 'on-danger', bg: 'danger', floor: AA_TEXT, usage: 'danger button label on the danger fill' },
    { fg: 'danger-ink', bg: 'danger-soft', floor: AA_TEXT, usage: 'error text on its soft fill' },
    { fg: 'danger', bg: 'panel', floor: AA_UI, usage: 'danger fill/border (never text), SC 1.4.11' },
    { fg: 'ok', bg: 'panel', floor: AA_TEXT, usage: 'success text, auth.css' },
    { fg: 'warn', bg: 'panel', floor: AA_TEXT, usage: 'warning text, auth.css' },
    { fg: 'ok', bg: 'ok-soft', floor: AA_TEXT, usage: 'success text on its soft fill' },
    { fg: 'warn', bg: 'warn-soft', floor: AA_TEXT, usage: 'warning text on its soft fill' },
    { fg: 'track-active-ink', bg: 'track-active-bg', floor: AA_TEXT, usage: 'active track tab label' },
    { fg: 'track-active-muted', bg: 'track-active-bg', floor: AA_TEXT, usage: 'active track tab meta' },
    { fg: 'syn-kw', bg: 'panel', floor: AA_TEXT, usage: 'fallback editor syntax text (worst-case bg)' },
    { fg: 'syn-str', bg: 'panel', floor: AA_TEXT, usage: 'fallback editor syntax text (worst-case bg)' },
    { fg: 'syn-num', bg: 'panel', floor: AA_TEXT, usage: 'fallback editor syntax text (worst-case bg)' },
    { fg: 'syn-cmt', bg: 'panel', floor: AA_TEXT, usage: 'fallback editor syntax text (worst-case bg)' },
    { fg: 'syn-fn', bg: 'panel', floor: AA_TEXT, usage: 'fallback editor syntax text (worst-case bg)' },
    { fg: 'syn-type', bg: 'panel', floor: AA_TEXT, usage: 'fallback editor syntax text (worst-case bg)' },
];

const AUDITED_TOKENS = [...new Set(PAIRS.flatMap((pair) => [`--${pair.fg}`, `--${pair.bg}`]))];

const read = (path) => readFileSync(path, 'utf8');
const collapse = (text) => text.replace(/\s+/g, ' ').trim();

function stripComments(css) {
    return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

/** Top-level `selector { body }` blocks, brace-balanced so nested rules stay intact. */
function topLevelBlocks(css) {
    const source = stripComments(css);
    const blocks = [];
    let cursor = 0;
    while (cursor < source.length) {
        const open = source.indexOf('{', cursor);
        if (open === -1) break;
        let depth = 0;
        let close = open;
        for (; close < source.length; close += 1) {
            if (source[close] === '{') depth += 1;
            else if (source[close] === '}') {
                depth -= 1;
                if (depth === 0) break;
            }
        }
        blocks.push({ selector: collapse(source.slice(cursor, open)), body: source.slice(open + 1, close) });
        cursor = close + 1;
    }
    return blocks;
}

function tokenMap(body) {
    return new Map([...body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;{}]+);/g)].map((match) => [match[1], match[2].trim()]));
}

/**
 * Parse the colour forms the palette is allowed to use. Alpha other than 1 is
 * rejected: a translucent token has no single contrast ratio to assert.
 */
function parseColor(value, where) {
    const text = String(value).trim();
    const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text);
    if (hex) {
        const raw = hex[1].length === 3 ? [...hex[1]].map((char) => char + char).join('') : hex[1];
        return [0, 2, 4].map((index) => Number.parseInt(raw.slice(index, index + 2), 16));
    }
    const rgb = /^rgb\(\s*([0-9]+)\s*(?:,|\s)\s*([0-9]+)\s*(?:,|\s)\s*([0-9]+)\s*(?:\/\s*(1|1\.0)\s*)?\)$/.exec(text);
    if (rgb) {
        const channels = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
        if (channels.every((channel) => channel >= 0 && channel <= 255)) return channels;
    }
    assert.fail(`${where}: ${text} is not a parseable opaque colour (allowed: #rgb, #rrggbb, rgb(r g b))`);
}

function relativeLuminance([r, g, b]) {
    const [cr, cg, cb] = [r, g, b].map((channel) => {
        const s = channel / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * cr + 0.7152 * cg + 0.0722 * cb;
}

/** WCAG 2.2 relative-luminance contrast ratio, 1..21. */
function contrastRatio(foreground, background) {
    const a = relativeLuminance(foreground);
    const b = relativeLuminance(background);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function resolveThemes() {
    const blocks = topLevelBlocks(read(join(TOKENS, 'themes.css')));
    const light = blocks.find((block) => block.selector === '.cn-app');
    const dark = blocks.find((block) => block.selector.split(',').some((part) => part.trim() === ".cn-app[data-theme='dark']"));
    assert.ok(light, 'themes.css must define the light `.cn-app` token block');
    assert.ok(dark, 'themes.css must define the dark `.cn-app[data-theme=\'dark\']` token block');
    return {
        light: tokenMap(light.body),
        dark: tokenMap(dark.body),
    };
}

function themePlusTokens() {
    const { light, dark } = resolveThemes();
    for (const [name, tokens] of Object.entries({ light, dark })) {
        const missing = AUDITED_TOKENS.filter((token) => !tokens.has(token));
        assert.deepEqual(
            missing,
            [],
            `${name} theme block in themes.css is missing audited token(s): ${missing.join(', ')}. ` +
                'Light and dark must define the same semantic keys, so a pair can never be measured in one theme only.',
        );
        for (const token of AUDITED_TOKENS) {
            parseColor(tokens.get(token), `${name} ${token}`);
        }
    }
    return { light, dark };
}

/** Measure every pair; throws (loudly) when a token is absent or unparseable. */
function measurePairs(name, tokens, pairs) {
    return pairs.map((pair) => {
        const fgToken = `--${pair.fg}`;
        const bgToken = `--${pair.bg}`;
        const fgValue = tokens.get(fgToken);
        const bgValue = tokens.get(bgToken);
        assert.ok(fgValue, `${name}: ${fgToken} is missing`);
        assert.ok(bgValue, `${name}: ${bgToken} is missing`);
        const ratio = contrastRatio(
            parseColor(fgValue, `${name} ${fgToken}`),
            parseColor(bgValue, `${name} ${bgToken}`),
        );
        return { ...pair, theme: name, fgValue, bgValue, ratio, ok: ratio >= pair.floor };
    });
}

function formatTable(rows) {
    const header = ['pair', 'values', 'ratio', 'floor', 'verdict', 'usage'];
    const body = rows.map((row) => [
        `${row.fg} on ${row.bg}`,
        `${row.fgValue} / ${row.bgValue}`,
        row.ratio.toFixed(2),
        row.floor.toFixed(2),
        row.ok ? 'PASS' : 'FAIL',
        row.usage,
    ]);
    const widths = header.map((cell, index) => Math.max(cell.length, ...body.map((row) => row[index].length)));
    const line = (cells) => cells.map((cell, index) => cell.padEnd(widths[index])).join('  ');
    return [line(header), widths.map((width) => '-'.repeat(width)).join('  '), ...body.map(line)].join('\n');
}

function assertPairs(rows) {
    const failures = rows.filter((row) => !row.ok);
    if (!failures.length) return;
    assert.fail(
        `WCAG contrast FAILED for ${failures.length} token pair(s).\n` +
            'Do not lower a threshold and do not edit themes.css from this test: report the pair and let the owner choose a colour.\n\n' +
            formatTable(rows),
    );
}

test('themes.css defines every audited token in both themes with a parseable opaque colour', () => {
    themePlusTokens();
});

test('skins only alias; they never re-declare an audited colour token', () => {
    const blocks = topLevelBlocks(read(join(TOKENS, 'skins.css'))).filter((block) => !block.selector.startsWith('@'));
    const declared = new Set(blocks.flatMap((block) => [...tokenMap(block.body).keys()]));
    const leaked = AUDITED_TOKENS.filter((token) => declared.has(token));
    assert.deepEqual(
        leaked,
        [],
        `skins.css must stay orthogonal to light/dark: it re-declares ${leaked.join(', ')}, ` +
            'which would put an audited colour outside the palette this gate measures.',
    );
});

test('light theme semantic tokens meet WCAG 2.2 AA', () => {
    const { light } = themePlusTokens();
    assertPairs(measurePairs('light', light, PAIRS));
});

test('dark theme semantic tokens meet WCAG 2.2 AA', () => {
    const { dark } = themePlusTokens();
    assertPairs(measurePairs('dark', dark, PAIRS));
});

test('contrast oracle is non-vacuous: it rejects a known-bad pair and accepts a known-good one', () => {
    const threshold = { fg: 'text', bg: 'panel', floor: AA_TEXT, usage: 'negative control' };
    // #777 on #fff is the classic near-miss: 4.478, below 4.5 but comfortably above 3.
    const bad = measurePairs('negative-control', new Map([['--text', '#777777'], ['--panel', '#ffffff']]), [threshold]);
    assert.equal(bad[0].ok, false);
    assert.ok(Math.abs(bad[0].ratio - 4.478) < 0.01, `expected #777777 on #ffffff to measure ~4.478, got ${bad[0].ratio}`);
    assert.throws(
        () => assertPairs(bad),
        (error) => error.message.includes('WCAG contrast FAILED') && /\b4\.4[78]\b/.test(error.message) && error.message.includes('FAIL'),
    );
    const good = measurePairs('positive-control', new Map([['--text', '#000000'], ['--panel', '#ffffff']]), [threshold]);
    assert.equal(good[0].ok, true);
    assert.ok(good[0].ratio >= 20 && good[0].ratio <= 21, `expected #000000 on #ffffff to measure ~21, got ${good[0].ratio}`);
    assert.doesNotThrow(() => assertPairs(good));
});

test('an unparseable or missing token fails loudly instead of being skipped', () => {
    assert.throws(
        () => measurePairs('synthetic', new Map([['--text', '#000000']]), [{ fg: 'text', bg: 'panel', floor: AA_TEXT, usage: 'x' }]),
        /--panel is missing/,
    );
    assert.throws(
        () => measurePairs('synthetic', new Map([['--text', 'var(--other)'], ['--panel', '#ffffff']]), [
            { fg: 'text', bg: 'panel', floor: AA_TEXT, usage: 'x' },
        ]),
        /var\(--other\) is not a parseable opaque colour/,
    );
});
