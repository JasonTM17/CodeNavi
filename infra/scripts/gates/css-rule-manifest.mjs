#!/usr/bin/env node
/**
 * CSS rule manifest — the cascade contract for `apps/web/src/styles/**`.
 *
 * Why this exists: the P3 CSS split has to move rules between files without
 * changing what the browser renders. Splitting a file into adjacent `@import`
 * slices is only visual-parity-safe while (a) every rule keeps its declarations
 * byte-for-byte and (b) the flattened cascade order is unchanged. This script
 * records that contract so any accidental rule edit, drop, reorder or duplicate
 * fails a test instead of leaking into a stylesheet review.
 *
 * What is recorded:
 *   - `files[]`: every stylesheet under `apps/web/src/styles`, in cascade order,
 *     with its line count and its leaf rules `{ "sel", "decl", "idx" }`.
 *     Concatenating `files[].rules[idx]` in order gives the flattened cascade.
 *     `sel` is whitespace-normalised (a selector list keeps its order),
 *     `decl` is a CRC-32 (unsigned, base 10) of the whitespace-collapsed block
 *     so formatting-only edits pass while any declaration change fails, and
 *     `idx` is the global cascade index so a reordered rule is detectable even
 *     after a legitimate file repartition.
 *     Decimal checksums are deliberate: 16-char hex digests trip the repo's
 *     gitleaks `generic-api-key` entropy rule, so no future fixture may store
 *     hex hashes here.
 *
 * Cascade order: facade files are read in the order `apps/web/index.html`
 * loads them (`layers.css`, `tokens.css`, `layout.css`, `studios.css`,
 * `contests.css`), each followed by the modules it `@import`s; `gallery.css` is
 * appended last because it is the standalone design-system sample page.
 *
 * Usage:
 *   node infra/scripts/gates/css-rule-manifest.mjs --write    regenerate the fixture
 *   node infra/scripts/gates/css-rule-manifest.mjs --check    verify the tree (exit 1 on drift)
 *   node infra/scripts/gates/css-rule-manifest.mjs --check --cascade-only
 *                                                             verify order+declarations only
 *                                                             (file attribution may move)
 *   node infra/scripts/gates/css-rule-manifest.mjs --tokens [--ge3]
 *                                                             report `.cn-*` token spread
 *
 * The fixture is committed at `tests/web/fixtures/css-rule-manifest.v1.json`
 * and asserted by `tests/web/css-split-integrity.test.mjs`.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
export const STYLES_REL = 'apps/web/src/styles';
export const MANIFEST_REL = 'tests/web/fixtures/css-rule-manifest.v1.json';

/** Stylesheet entrypoints in the exact order the HTML loads them. */
export const CASCADE_ENTRYPOINTS = ['layers.css', 'tokens.css', 'layout.css', 'studios.css', 'contests.css', 'gallery.css'];

const normalize = (value) => value.replace(/\s+/g, ' ').trim();

/** CRC-32 (IEEE 802.3) table; decimal output keeps the fixture free of hex digests. */
const CRC32_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let index = 0; index < 256; index += 1) {
        let value = index;
        for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
        table[index] = value >>> 0;
    }
    return table;
})();

/** Unsigned CRC-32 (base 10) of a whitespace-normalised declaration block. */
export function declarationChecksum(body) {
    const text = normalize(body);
    let crc = 0xffffffff;
    for (let index = 0; index < text.length; index += 1) {
        crc = CRC32_TABLE[(crc ^ text.charCodeAt(index)) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

/** Skip a comment starting at `i`, returning the index just past it. */
function skipComment(text, i) {
    const end = text.indexOf('*/', i + 2);
    return end < 0 ? text.length : end + 2;
}

/** Read a prelude up to the next top-level `{` or `;`. */
function scanPrelude(text, i) {
    const start = i;
    let depth = 0;
    let quote = null;
    while (i < text.length) {
        const ch = text[i];
        if (quote) {
            if (ch === '\\') {
                i += 2;
                continue;
            }
            if (ch === quote) quote = null;
            i += 1;
            continue;
        }
        if (ch === '/' && text[i + 1] === '*') {
            i = skipComment(text, i);
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            i += 1;
            continue;
        }
        if (ch === '(') depth += 1;
        else if (ch === ')') depth -= 1;
        else if (depth === 0 && (ch === '{' || ch === ';')) {
            return { end: i, term: ch, prelude: text.slice(start, i) };
        }
        i += 1;
    }
    return { end: text.length, term: null, prelude: text.slice(start) };
}

/** Read a `{ ... }` block body starting at `i` (which must be `{`). */
function scanBlock(text, i) {
    const start = i;
    let depth = 0;
    let quote = null;
    while (i < text.length) {
        const ch = text[i];
        if (quote) {
            if (ch === '\\') {
                i += 2;
                continue;
            }
            if (ch === quote) quote = null;
            i += 1;
            continue;
        }
        if (ch === '/' && text[i + 1] === '*') {
            i = skipComment(text, i);
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            i += 1;
            continue;
        }
        if (ch === '{') depth += 1;
        else if (ch === '}') {
            depth -= 1;
            if (depth === 0) return { body: text.slice(start + 1, i), end: i + 1 };
        }
        i += 1;
    }
    return { body: text.slice(start + 1), end: text.length };
}

/**
 * Parse a stylesheet into leaf rules.
 * Nested at-rules (`@media`, `@keyframes`, ...) become part of the rule path:
 * `@media (max-width: 740px) >> .cn-card`.
 */
export function parseRules(text) {
    const rules = [];
    const walk = (chunk, path) => {
        let i = 0;
        while (i < chunk.length) {
            const ch = chunk[i];
            if (/\s/.test(ch)) {
                i += 1;
                continue;
            }
            if (ch === '/' && chunk[i + 1] === '*') {
                i = skipComment(chunk, i);
                continue;
            }
            const { end, term, prelude } = scanPrelude(chunk, i);
            if (term !== '{') {
                // `@import`, `@charset`, `@layer a, b, c;`, `@custom-media` — statements carry no declarations.
                if (term === ';') {
                    i = end + 1;
                    continue;
                }
                break;
            }
            const block = scanBlock(chunk, end);
            const head = normalize(prelude);
            if (block.body.includes('{')) {
                walk(block.body, head ? [...path, head] : path);
            } else {
                rules.push({ path: head ? [...path, head] : path, body: block.body });
            }
            i = block.end;
        }
    };
    walk(text, []);
    return rules;
}

/** Facade order: entrypoints, then their recursive `@import` targets in file order. */
export function cascadeFiles(root = REPO_ROOT) {
    const stylesRoot = join(root, STYLES_REL);
    const order = [];
    const seen = new Set();
    const visit = (file) => {
        const abs = resolve(file);
        if (seen.has(abs) || !existsSync(abs)) return;
        seen.add(abs);
        order.push(abs);
        const text = readFileSync(abs, 'utf8');
        const dir = dirname(abs);
        for (const raw of text.split(/\r?\n/)) {
            const match = /^\s*@import\s+['"]([^'"]+)['"]\s*(?:layer\([a-z]+\))?\s*;/.exec(raw);
            if (match) visit(resolve(dir, match[1]));
        }
    };
    for (const entry of CASCADE_ENTRYPOINTS) visit(join(stylesRoot, entry));
    return order;
}

const relOf = (root, file) => file.slice(join(root, STYLES_REL).length + 1).replaceAll('\\', '/');

/** Build the manifest object from the current tree. */
export function buildManifest({ root = REPO_ROOT } = {}) {
    const files = cascadeFiles(root);
    const entries = [];
    let ruleCount = 0;
    let cascadeIndex = 0;
    for (const file of files) {
        const text = readFileSync(file, 'utf8');
        const rules = parseRules(text).map((rule) => ({
            sel: rule.path.join(' >> '),
            decl: declarationChecksum(rule.body),
            idx: cascadeIndex++,
        }));
        ruleCount += rules.length;
        entries.push({ file: relOf(root, file), loc: text.split(/\r?\n/).length, rules });
    }
    return {
        version: 1,
        generatedFrom: { styles: STYLES_REL, entrypoints: CASCADE_ENTRYPOINTS, files: entries.length, ruleCount },
        files: entries,
    };
}

/** Flatten a manifest's per-file rule lists into the cascade-order stream. */
export function flattenManifest(manifest) {
    const stream = [];
    for (const entry of manifest?.files || []) {
        for (const rule of entry.rules || []) {
            stream.push({ file: entry.file, sel: rule.sel, decl: rule.decl, idx: rule.idx });
        }
    }
    return stream;
}

/**
 * Compare the current tree with a recorded manifest.
 * `cascadeOnly` ignores per-rule file attribution (a legitimate repartition) but
 * still fails on any declaration change, drop, duplicate or reorder (the global
 * cascade index is compared in both modes).
 */
export function checkManifest(recorded, fresh, { cascadeOnly = false } = {}) {
    const problems = [];
    if (!recorded || recorded.version !== 1) problems.push('manifest version must be 1');
    const want = flattenManifest(recorded);
    const got = flattenManifest(fresh);
    if (recorded?.generatedFrom?.ruleCount !== want.length) {
        problems.push('generatedFrom.ruleCount disagrees with the flattened rule stream');
    }
    if (want.length !== got.length) problems.push(`rule count changed: recorded ${want.length} vs current ${got.length}`);
    const limit = Math.min(want.length, got.length);
    for (let i = 0; i < limit; i += 1) {
        const a = want[i];
        const b = got[i];
        if (a.sel !== b.sel) {
            problems.push(`#${i} selector changed: recorded "${a.sel}" (${a.file}) vs current "${b.sel}" (${b.file})`);
        } else if (a.decl !== b.decl) {
            problems.push(`#${i} declarations changed for "${a.sel}" (${a.file})`);
        } else if (a.idx !== b.idx) {
            problems.push(`#${i} cascade index changed for "${a.sel}": recorded ${a.idx} vs current ${b.idx}`);
        } else if (!cascadeOnly && a.file !== b.file) {
            problems.push(`#${i} rule "${a.sel}" moved: recorded ${a.file} vs current ${b.file}`);
        }
    }
    return problems;
}

export function loadManifest(root = REPO_ROOT) {
    return JSON.parse(readFileSync(join(root, MANIFEST_REL), 'utf8'));
}

/** `.cn-*` token spread report: which files each token reaches, with first file:line. */
export function tokenReport({ root = REPO_ROOT } = {}) {
    const files = cascadeFiles(root).filter((file) => file.endsWith('.css'));
    const per = new Map();
    const cssFiles = readdirSync(join(root, STYLES_REL), { recursive: true })
        .filter((entry) => String(entry).endsWith('.css'))
        .map((entry) => join(root, STYLES_REL, String(entry)));
    for (const file of cssFiles) {
        const rel = relOf(root, file);
        readFileSync(file, 'utf8')
            .split(/\r?\n/)
            .forEach((line, index) => {
                for (const token of new Set(line.match(/\.cn-[a-zA-Z0-9_-]+/g) || [])) {
                    if (!per.has(token)) per.set(token, new Map());
                    const byFile = per.get(token);
                    if (!byFile.has(rel)) byFile.set(rel, []);
                    byFile.get(rel).push(index + 1);
                }
            });
    }
    return [...per]
        .map(([token, byFile]) => ({
            token,
            fileCount: byFile.size,
            occurrences: [...byFile.values()].reduce((sum, lines) => sum + lines.length, 0),
            files: [...byFile].map(([file, lines]) => ({ file, occurrences: lines.length, firstLine: lines[0] })),
        }))
        .sort((left, right) => right.fileCount - left.fileCount || right.occurrences - left.occurrences);
}

/** Deterministic, review-friendly serialisation: one rule per line. */
export function serializeManifest(manifest) {
    const head = {
        version: manifest.version,
        generatedFrom: manifest.generatedFrom,
    };
    const lines = ['{', `  "version": ${head.version},`, '  "generatedFrom": {',
        `    "styles": ${JSON.stringify(head.generatedFrom.styles)},`,
        `    "entrypoints": ${JSON.stringify(head.generatedFrom.entrypoints)},`,
        `    "files": ${head.generatedFrom.files},`,
        `    "ruleCount": ${head.generatedFrom.ruleCount}`, '  },', '  "files": ['];
    manifest.files.forEach((entry, fileIndex) => {
        lines.push(`    {`);
        lines.push(`      "file": ${JSON.stringify(entry.file)},`);
        lines.push(`      "loc": ${entry.loc},`);
        lines.push(`      "rules": [`);
        entry.rules.forEach((rule, ruleIndex) => {
            const comma = ruleIndex + 1 === entry.rules.length ? '' : ',';
            const row = `{"sel":${JSON.stringify(rule.sel)},"decl":${rule.decl},"idx":${rule.idx}}`;
            lines.push(`        ${row}${comma}`);
        });
        lines.push(`      ]`);
        lines.push(`    }${fileIndex + 1 === manifest.files.length ? '' : ','}`);
    });
    lines.push('  ]', '}');
    return `${lines.join('\n')}\n`;
}

function main(argv) {
    const write = argv.includes('--write');
    const check = argv.includes('--check');
    const tokens = argv.includes('--tokens');
    const ge3 = argv.includes('--ge3');
    const cascadeOnly = argv.includes('--cascade-only');
    const target = join(REPO_ROOT, MANIFEST_REL);

    if (tokens) {
        const report = tokenReport({ root: REPO_ROOT });
        const rows = ge3 ? report.filter((row) => row.fileCount >= 3) : report;
        console.log(`css files=${new Set(report.flatMap((row) => row.files.map((f) => f.file))).size} tokens=${report.length} tokens_in_>=3_files=${report.filter((row) => row.fileCount >= 3).length}`);
        for (const row of rows) {
            console.log(`\n${row.token}  files=${row.fileCount} occurrences=${row.occurrences}`);
            for (const file of row.files) console.log(`  ${file.file}:${file.firstLine} (${file.occurrences})`);
        }
        return;
    }
    if (write) {
        const manifest = buildManifest({ root: REPO_ROOT });
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, serializeManifest(manifest), 'utf8');
        console.log(`wrote ${MANIFEST_REL}: ${manifest.files.length} files, ${manifest.generatedFrom.ruleCount} rules`);
        return;
    }
    if (check) {
        const fresh = buildManifest({ root: REPO_ROOT });
        const problems = checkManifest(loadManifest(REPO_ROOT), fresh, { cascadeOnly });
        if (problems.length) {
            console.error(`CSS rule manifest FAILED: ${problems.length} drift(s)${cascadeOnly ? ' (cascade-only)' : ''}:`);
            for (const problem of problems.slice(0, 25)) console.error(`  ${problem}`);
            if (problems.length > 25) console.error(`  ... ${problems.length - 25} more`);
            process.exit(1);
        }
        console.log(`CSS rule manifest passed: ${fresh.files.length} files, ${fresh.generatedFrom.ruleCount} rules preserved in cascade order${cascadeOnly ? ' (file moves allowed)' : ''}.`);
        return;
    }
    console.error('Usage: css-rule-manifest.mjs --write | --check [--cascade-only] | --tokens [--ge3]');
    process.exit(2);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
    main(process.argv.slice(2));
}
