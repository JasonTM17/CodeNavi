/**
 * V3-P5 / PROF-05 + LBUG-06 — content-hashed release artifacts.
 *
 * `apps/web/build.mjs` used to only `node --check` sources and count CSS: the
 * shipped module graph had no content identity, so a deploy could serve a stale
 * `main.mjs` next to fresh siblings (the mixed-version ES-module failure). The
 * build must now emit `dist/` with a SHA-256 content hash in every module, CSS
 * and font filename, rewrite the import graph to the hashed names, and publish
 * `asset-manifest.json` + a hashed `index.html` — deterministically.
 *
 * Oracle (V3-P5-T01): two builds produce identical filenames and bytes, every
 * relative specifier resolves inside `dist/`, the shell references only hashed
 * paths that exist, the entry import map points at the hashed entry, and the
 * sources themselves are never rewritten in place.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const ROOT = resolve(import.meta.dirname, '../..');
const WEB = join(ROOT, 'apps/web');
const SRC = join(WEB, 'src');
const DIST = join(WEB, 'dist');
const HASH_RE = /\.[0-9a-f]{20}\.(?:mjs|js|css|woff2|svg)$/;

function sha256(file) {
    return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function walk(dir, out = []) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full, out);
        else out.push(full);
    }
    return out;
}

/** Content snapshot of every source file, so in-place rewriting is detectable. */
function sourceSnapshot() {
    return new Map(
        walk(SRC).map((file) => [relative(SRC, file).replaceAll('\\', '/'), sha256(file)]),
    );
}

function runBuild() {
    const res = spawnSync(process.execPath, [join(WEB, 'build.mjs')], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(res.status, 0, `build.mjs must succeed:\n${res.stdout}\n${res.stderr}`);
    return res.stdout;
}

function distSnapshot() {
    const files = walk(DIST).map((file) => relative(DIST, file).replaceAll('\\', '/'));
    const digests = {};
    for (const rel of files) digests[rel] = sha256(join(DIST, rel));
    return { files: files.sort(), digests };
}

function relativeSpecifiers(source) {
    const specs = [];
    const patterns = [
        /(?:from|import)\s*['"](\.{1,2}\/[^'"]+)['"]/g,
        /import\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g,
    ];
    for (const pattern of patterns) {
        for (const match of source.matchAll(pattern)) specs.push(match[1]);
    }
    return specs;
}

const sourcesBefore = sourceSnapshot();
const firstRun = runBuild();
const first = distSnapshot();
const manifest = JSON.parse(readFileSync(join(DIST, 'asset-manifest.json'), 'utf8'));

test('build emits a hashed module graph with a deterministic manifest and stable shell', () => {
    const secondRun = runBuild();
    const second = distSnapshot();
    assert.deepEqual(second, first, 'two builds must emit identical filenames and bytes');
    assert.deepEqual(
        sourceSnapshot(),
        sourcesBefore,
        'the build must never rewrite sources in place (dist/ only)',
    );
    assert.match(firstRun, /hashed/i, `build must report the hashed artifacts: ${firstRun}`);
    assert.equal(secondRun, firstRun, 'build output must be deterministic too');

    assert.equal(manifest.version, 1);
    assert.equal(manifest.hashLength, 20, 'the edge matcher pins a 20-hex hash segment');
    assert.equal(typeof manifest.entry, 'string', 'the manifest must publish the hashed entry');
    assert.match(manifest.entry, HASH_RE, `entry must be content-hashed: ${manifest.entry}`);
    const entries = manifest.files;
    assert.ok(Array.isArray(entries) && entries.length > 150, `expected the full asset graph, got ${entries?.length}`);
    const sources = entries.map((entry) => entry.source);
    assert.deepEqual([...sources].sort(), sources, 'manifest entries must be ordered by source path');
    for (const entry of entries) {
        assert.match(entry.file, HASH_RE, `hashed filename expected: ${entry.file}`);
        assert.equal(sha256(join(DIST, entry.file)), entry.sha256, `digest mismatch for ${entry.file}`);
        assert.ok(entry.bytes > 0, `empty artifact: ${entry.file}`);
    }
});

test('the release shell references only hashed paths that exist', () => {
    const html = readFileSync(join(DIST, 'index.html'), 'utf8');
    const srcRefs = [...html.matchAll(/(?:src|href)="(\/codenavi\/src\/[^"]+)"/g)].map((m) => m[1]);
    assert.ok(srcRefs.length >= 7, `expected the shell asset set, got ${srcRefs.length}: ${srcRefs.join(', ')}`);
    for (const ref of srcRefs) {
        const rel = ref.slice('/codenavi/src/'.length);
        assert.match(rel, HASH_RE, `shell reference must be hashed: ${ref}`);
        const emitted = entriesFileFor(rel);
        assert.ok(emitted, `shell reference has no manifest entry: ${ref}`);
        assert.equal(statSync(join(DIST, 'src', emitted)).isFile(), true, `missing emitted artifact for ${ref}`);
    }
    // Only the import-map *key* may stay unhashed (it is the deep-link alias);
    // every fetched URL must be a content-hashed path.
    const allSrcPaths = [...html.matchAll(/\/codenavi\/src\/([^"'\s<]+)/g)].map((m) => m[1]);
    for (const path of allSrcPaths) {
        if (path === 'main.mjs') continue;
        assert.match(path, HASH_RE, `unhashed /codenavi/src reference survived: ${path}`);
    }
});

function entriesFileFor(hashedRel) {
    const hit = manifest.files.find((entry) => entry.file === `src/${hashedRel}`);
    return hit ? hit.file.slice('src/'.length) : null;
}

test('every relative import inside dist resolves to an emitted hashed module', () => {
    const emitted = new Set(manifest.files.map((entry) => entry.file));
    const unresolved = [];
    for (const entry of manifest.files) {
        if (!/\.(?:mjs|js)$/.test(entry.file)) continue;
        const source = readFileSync(join(DIST, entry.file), 'utf8');
        const dir = entry.file.slice(0, entry.file.lastIndexOf('/'));
        for (const spec of relativeSpecifiers(source)) {
            const target = resolve(DIST, dir, spec);
            const rel = relative(DIST, target).replaceAll('\\', '/');
            if (!emitted.has(rel)) unresolved.push(`${entry.file} -> ${spec}`);
        }
    }
    assert.deepEqual(unresolved, [], '0 unresolved module specifiers (V3-P5-T01)');
});

test('CSS and font artifacts are hashed, referenced locally and png-free', () => {
    const css = manifest.files.filter((entry) => entry.file.endsWith('.css'));
    assert.ok(css.length >= 19, `expected every stylesheet in the graph, got ${css.length}`);
    const fonts = manifest.files.filter((entry) => entry.file.endsWith('.woff2'));
    assert.equal(fonts.length, 15, 'the five self-hosted families × 3 subsets must ship hashed');
    const fontCss = css.find((entry) => entry.source.endsWith('assets/fonts/fonts.css'));
    assert.ok(fontCss, 'the self-hosted font stylesheet must be emitted');
    const text = readFileSync(join(DIST, fontCss.file), 'utf8');
    for (const match of text.matchAll(/url\('([^']+)'\)/g)) {
        assert.match(match[1], HASH_RE, `font url must be hashed: ${match[1]}`);
        assert.equal(text.includes(match[1]), true);
    }
    assert.equal(manifest.files.some((entry) => entry.file.endsWith('.png')), false, 'policy 3=A: 0 .png artifacts');
    const styleEntry = css.find((entry) => entry.source.endsWith('styles/tokens.css'));
    const styleText = readFileSync(join(DIST, styleEntry.file), 'utf8');
    for (const match of styleText.matchAll(/@import\s+'([^']+)'/g)) {
        assert.match(match[1], HASH_RE, `css @import must be hashed: ${match[1]}`);
    }
});

test('the release shell loads the hashed entry directly without inline importmap (strict CSP)', () => {
    const html = readFileSync(join(DIST, 'index.html'), 'utf8');
    assert.equal(
        /<script\s+type="importmap"/i.test(html),
        false,
        'dist/index.html must not embed an inline <script type="importmap"> blocked by script-src self',
    );
    assert.equal(
        html.includes(`src="${manifest.entry}"`),
        true,
        `dist/index.html must load hashed entry directly: ${manifest.entry}`,
    );
    const importmap = JSON.parse(readFileSync(join(DIST, 'importmap.json'), 'utf8'));
    assert.equal(importmap.imports['/codenavi/src/main.mjs'], manifest.entry, 'importmap.json artifact must pin the hashed entry');
    const emittedEntry = manifest.files.find((entry) => entry.source === 'main.mjs');
    assert.equal(manifest.entry, `/codenavi/src/${emittedEntry.file.slice('src/'.length)}`);
});

test('the development shell stays unhashed and servable from src', () => {
    const html = readFileSync(join(WEB, 'index.html'), 'utf8');
    const refs = [...html.matchAll(/(?:src|href)="(\/codenavi\/src\/[^"]+)"/g)].map((m) => m[1]);
    for (const ref of refs) {
        const file = join(WEB, ref.slice('/codenavi/'.length));
        assert.equal(statSync(file).isFile(), true, `dev shell reference must exist: ${ref}`);
        assert.equal(HASH_RE.test(ref), false, `dev shell must stay unhashed: ${ref}`);
    }
});
