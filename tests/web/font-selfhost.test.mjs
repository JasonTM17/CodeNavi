/**
 * V3-P5 / PROF-06 — self-hosted WOFF2 fonts, zero CDN.
 *
 * The app declares five families through its design tokens; the old shell loaded
 * them from `fonts.googleapis.com` / `fonts.gstatic.com`, which breaks the
 * offline-LAN promise and forces a third-party origin into the CSP. This oracle
 * pins the replacement: every face is a local OFL-1.1 woff2 with a unicode-range
 * subset and `font-display: swap`, and no source file may request a CDN font.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import test from 'node:test';

const ROOT = resolve(import.meta.dirname, '../..');
const WEB = join(ROOT, 'apps/web');
const FONT_DIR = join(WEB, 'src/assets/fonts');
const FONT_CSS_REL = 'apps/web/src/assets/fonts/fonts.css';
const FONT_CSS = readFileSync(join(ROOT, FONT_CSS_REL), 'utf8');
const INDEX_HTML = readFileSync(join(WEB, 'index.html'), 'utf8');

const CDN_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];
/** Families the design tokens reference; measured from primitives/themes/skins. */
const FAMILIES = ['Inter', 'IBM Plex Sans', 'JetBrains Mono', 'Plus Jakarta Sans', 'Patrick Hand'];

function walk(dir) {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = join(dir, entry.name);
        return entry.isDirectory() ? walk(full) : [full];
    });
}

function fontFaces(css) {
    const faces = [];
    for (const match of css.matchAll(/@font-face\s*\{([^}]*)\}/g)) {
        const body = match[1];
        faces.push({
            family: /font-family:\s*'([^']+)'/.exec(body)?.[1] ?? null,
            weight: /font-weight:\s*([^;]+);/.exec(body)?.[1]?.trim() ?? null,
            display: /font-display:\s*([^;]+);/.exec(body)?.[1]?.trim() ?? null,
            src: /src:\s*url\('([^']+)'\)/.exec(body)?.[1] ?? null,
            unicodeRange: /unicode-range:\s*([^;]+);/.exec(body)?.[1]?.trim() ?? null,
        });
    }
    return faces;
}

const faces = fontFaces(FONT_CSS);

test('shell and sources request zero CDN font origins', () => {
    const offenders = [];
    for (const file of [join(WEB, 'index.html'), join(WEB, 'design-system.html'), ...walk(join(WEB, 'src'))]) {
        if (!/\.(?:html|mjs|js|css|json|md)$/.test(file)) continue;
        const text = readFileSync(file, 'utf8');
        for (const host of CDN_HOSTS) {
            if (text.includes(host)) offenders.push(`${relative(ROOT, file).replaceAll('\\', '/')}: ${host}`);
        }
    }
    assert.deepEqual(offenders, [], `CDN font hosts must be gone from the web shell:\n${offenders.join('\n')}`);
    assert.equal(INDEX_HTML.includes('preconnect'), false, 'index.html must not preconnect to a font CDN');
});

test('index.html loads the local font stylesheet before the cascade', () => {
    const fontLink = '<link rel="stylesheet" href="/codenavi/src/assets/fonts/fonts.css">';
    const fontAt = INDEX_HTML.indexOf(fontLink);
    const cascadeAt = INDEX_HTML.indexOf('<link rel="stylesheet" href="/codenavi/src/styles/layers.css">');
    assert.ok(fontAt >= 0, 'index.html must link the self-hosted font stylesheet');
    assert.ok(cascadeAt >= 0, 'the CSS cascade entrypoint must stay in index.html');
    assert.ok(fontAt < cascadeAt, 'font faces must be declared before the design-system cascade');
});

test('every declared face is a local woff2 with unicode-range and font-display: swap', () => {
    assert.ok(faces.length >= FAMILIES.length * 3, `expected ≥3 subsets per family, got ${faces.length} faces`);
    const problems = [];
    for (const face of faces) {
        if (face.display !== 'swap') problems.push(`${face.family}: font-display ${face.display}`);
        if (!face.unicodeRange) problems.push(`${face.family}: missing unicode-range`);
        if (!face.src || !face.src.startsWith('./')) problems.push(`${face.family}: src must be local, got ${face.src}`);
        const file = face.src ? join(FONT_DIR, face.src.slice(2)) : null;
        if (!file) continue;
        try {
            if (!statSync(file).isFile()) throw new Error('not a file');
        } catch {
            problems.push(`${face.family}: missing woff2 ${face.src}`);
            continue;
        }
        const magic = readFileSync(file).subarray(0, 4).toString('latin1');
        if (magic !== 'wOF2') problems.push(`${face.family}: ${face.src} is not a woff2 (magic ${magic})`);
    }
    assert.deepEqual(problems, [], `font faces must be offline-safe woff2:\n${problems.join('\n')}`);
});

test('the five families the tokens use are all self-hosted, including the Vietnamese subset', () => {
    const declared = new Set(faces.map((face) => face.family));
    for (const family of FAMILIES) assert.ok(declared.has(family), `missing @font-face for ${family}`);
    const tokenSources = ['primitives.css', 'themes.css', 'skins.css']
        .map((name) => readFileSync(join(WEB, 'src/styles/design-system/tokens', name), 'utf8'))
        .join('\n');
    for (const family of FAMILIES) {
        assert.ok(tokenSources.includes(`"${family}"`), `${family} must still be a design token family`);
    }
    // Vietnamese copy is the default locale: every family must ship that subset or
    // accented glyphs would fall back to a system font mid-word.
    for (const family of FAMILIES) {
        const vietnamese = faces.filter((face) => face.family === family && face.unicodeRange.includes('U+1EA0'));
        assert.ok(vietnamese.length >= 1, `${family} must ship a Vietnamese unicode-range subset`);
    }
    // Weight coverage: heading stack reaches 800, mono reaches 700.
    const weightsOf = (family) =>
        faces.filter((face) => face.family === family).map((face) => face.weight ?? '');
    assert.ok(weightsOf('Plus Jakarta Sans').some((w) => w.includes('800')), 'Plus Jakarta Sans must cover weight 800');
    assert.ok(weightsOf('JetBrains Mono').some((w) => w.includes('700')), 'JetBrains Mono must cover weight 700');
});

test('bundled binaries carry their OFL license text and copyright notices', () => {
    const license = readFileSync(join(FONT_DIR, 'LICENSE.md'), 'utf8');
    assert.match(license, /SIL OPEN FONT LICENSE Version 1\.1/, 'OFL-1.1 body must ship with the fonts');
    for (const family of FAMILIES) {
        assert.ok(license.includes(`| ${family} |`), `LICENSE.md must attribute ${family}`);
    }
    const binaries = readdirSync(FONT_DIR).filter((name) => name.endsWith('.woff2'));
    assert.equal(binaries.length, faces.length, 'every declared face maps to exactly one bundled binary');
    assert.equal(readdirSync(FONT_DIR).filter((name) => name.endsWith('.png')).length, 0, 'policy 3=A: 0 .png');
});
