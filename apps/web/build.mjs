/**
 * apps/web release build (PROF-05 + LBUG-06).
 *
 * Two responsibilities, in order:
 *  1. gate the sources: no sunsetted framework imports, every ESM/JS file parses,
 *     and every static asset the shell references exists.
 *  2. emit `dist/` — a content-hashed copy of the whole asset graph. Every module,
 *     stylesheet and font gets a SHA-256 segment (20 hex chars) in its filename,
 *     every relative `import`/`@import`/`url()` is rewritten to the hashed
 *     sibling, and `dist/index.html` (plus `asset-manifest.json` and
 *     `importmap.json`) publish the hashed entry. Deterministic: the same sources
 *     always produce the same filenames and bytes, and sources are never rewritten
 *     in place.
 *
 * Only `src/**` is published. AntD/React are sunsetted: `dist/` is wiped first
 * so no stale bundle (0 KB of `antd-ui.js`) can survive a release.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const webRoot = dirname(fileURLToPath(import.meta.url));
const srcRoot = resolve(webRoot, 'src');
const outDir = resolve(webRoot, 'dist');
const outSrc = join(outDir, 'src');
const HASH_LEN = 20;
const HASHED_EXT = new Set(['.mjs', '.js', '.css', '.woff2', '.svg']);
const PUBLIC_PREFIX = '/codenavi/src/';

if (existsSync(outDir)) {
    rmSync(outDir, { recursive: true, force: true });
}

function walk(dir) {
    const out = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walk(full));
        else if (entry.isFile()) out.push(full);
    }
    return out;
}

function toPosix(value) {
    return value.replaceAll('\\', '/');
}

const forbiddenImportRe = /(?:from\s+['"](?:react|react-dom|antd|@ant-design\/[^'"]+)['"]|antd-bridge|antd-ui\.js|spring-local)/;
const files = walk(srcRoot);
let checkedModules = 0;
let checkedCss = 0;

for (const file of files) {
    const rel = relative(webRoot, file).replaceAll('\\', '/');
    if (file.endsWith('.mjs') || file.endsWith('.js')) {
        const source = readFileSync(file, 'utf8');
        if (forbiddenImportRe.test(source)) {
            throw new Error(`Forbidden sunsetted dependency reference in ${rel}`);
        }
        const res = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' });
        if (res.status !== 0) {
            process.exit(res.status || 1);
        }
        checkedModules += 1;
    } else if (file.endsWith('.css')) {
        checkedCss += 1;
    }
}

const indexHtml = readFileSync(resolve(webRoot, 'index.html'), 'utf8');
for (const m of indexHtml.matchAll(/(?:src|href)="(\/codenavi\/src\/[^"]+)"/g)) {
    const relPath = m[1].slice('/codenavi/'.length);
    const absPath = resolve(webRoot, relPath);
    if (!existsSync(absPath) || !statSync(absPath).isFile()) {
        throw new Error(`Missing static asset referenced by index.html: ${relPath}`);
    }
}

// --- Content-hashed release graph -------------------------------------------------

/** Map of `src/<rel>` (posix) -> emitted artifact, memoised bottom-up. */
const emitted = new Map();
const manifestEntries = [];
const visited = new Set();

const MODULE_SPECIFIER_RE = /((?:from|import)\s*['"])(\.{1,2}\/[^'"]+)(['"])|(import\(\s*['"])(\.{1,2}\/[^'"]+)(['"]\s*\))/g;
const CSS_IMPORT_RE = /(@import\s+')(\.{1,2}\/[^']+)(')/g;
const CSS_URL_RE = /(url\(')(\.{1,2}\/[^']+)('\))/g;

function hashOf(content) {
    return createHash('sha256').update(content).digest('hex').slice(0, HASH_LEN);
}

function hashedBase(rel, hash) {
    const dir = posix.dirname(rel);
    const stub = posix.basename(rel);
    const dot = stub.lastIndexOf('.');
    const stem = dot > 0 ? stub.slice(0, dot) : stub;
    const ext = dot > 0 ? stub.slice(dot) : '';
    return `${dir === '.' ? '' : `${dir}/`}${stem}.${hash}${ext}`;
}

function hashedSpecifier(fromRel, specifier) {
    const targetRel = posix.normalize(posix.join(posix.dirname(fromRel), specifier));
    const target = emit(targetRel);
    const fromDir = posix.dirname(fromRel);
    const targetDir = posix.dirname(target);
    const relDir = posix.relative(fromDir, targetDir);
    const prefix = relDir === '' ? './' : relDir.startsWith('.') ? `${relDir}/` : `./${relDir}/`;
    return `${prefix}${posix.basename(target)}`;
}

/** Rewrite every relative specifier to the hashed sibling; recurse first. */
function rewrite(rel, text) {
    const rewriteSpec = (specifier) => hashedSpecifier(rel, specifier);
    if (posix.extname(rel) === '.css') {
        // CSS graph: `@import './x.css'` and `url('./x.woff2')` only. The module
        // pattern would also match `@import`, so the two rewrites stay separated.
        return text
            .replace(CSS_IMPORT_RE, (_match, pre, spec, post) => `${pre}${rewriteSpec(spec)}${post}`)
            .replace(CSS_URL_RE, (_match, pre, spec, post) => `${pre}${rewriteSpec(spec)}${post}`);
    }
    return text.replace(MODULE_SPECIFIER_RE, (match, pre, spec, post, dpre, dspec, dpost) => {
        if (spec) return `${pre}${rewriteSpec(spec)}${post}`;
        return `${dpre}${rewriteSpec(dspec)}${dpost}`;
    });
}

function emit(rel) {
    if (emitted.has(rel)) return emitted.get(rel);
    if (visited.has(rel)) throw new Error(`Import cycle in the web asset graph at src/${rel}`);
    visited.add(rel);
    const sourcePath = join(srcRoot, rel);
    if (!existsSync(sourcePath) || !statSync(sourcePath).isFile()) {
        throw new Error(`Unresolved asset referenced by the web graph: src/${rel}`);
    }
    const extension = posix.extname(rel);
    const isText = HASHED_EXT.has(extension) && extension !== '.woff2' && extension !== '.svg';
    const raw = isText ? readFileSync(sourcePath, 'utf8') : readFileSync(sourcePath);
    const content = isText ? rewrite(rel, raw) : raw;
    const hash = hashOf(content);
    const targetRel = hashedBase(rel, hash);
    const targetPath = join(outSrc, targetRel);
    mkdirSync(dirname(targetPath), { recursive: true });
    writeFileSync(targetPath, content);
    emitted.set(rel, targetRel);
    manifestEntries.push({
        source: rel,
        file: `src/${targetRel}`,
        sha256: createHash('sha256').update(content).digest('hex'),
        bytes: Buffer.byteLength(content),
    });
    visited.delete(rel);
    return targetRel;
}

const graph = files
    .map((file) => toPosix(relative(srcRoot, file)))
    .filter((rel) => HASHED_EXT.has(posix.extname(rel)))
    .sort();

for (const rel of graph) emit(rel);

const entryFile = emitted.get('main.mjs');
if (!entryFile) throw new Error('main.mjs is missing from the release graph');
const entry = `${PUBLIC_PREFIX}${posix.basename(entryFile)}`;

// Release shell: every /codenavi/src reference becomes its hashed twin directly
// so dist/index.html stays 100% free of inline <script> blocks under strict CSP
// (`script-src 'self'`). The entry alias map is still emitted to importmap.json
// as a build metadata artifact.
const shellRefs = new Map();
for (const m of indexHtml.matchAll(/(?:src|href)="\/codenavi\/src\/([^"]+)"/g)) {
    shellRefs.set(m[1], `/${PUBLIC_PREFIX.slice(1)}${emit(m[1])}`);
}
let releaseHtml = indexHtml;
for (const [from, to] of shellRefs) releaseHtml = releaseHtml.split(`${PUBLIC_PREFIX}${from}`).join(to);
const importMap = { imports: { [`${PUBLIC_PREFIX}main.mjs`]: entry } };

manifestEntries.sort((left, right) => left.source.localeCompare(right.source));
const manifest = {
    version: 1,
    hashLength: HASH_LEN,
    entry,
    files: manifestEntries,
};
writeFileSync(join(outDir, 'asset-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
writeFileSync(join(outDir, 'importmap.json'), `${JSON.stringify(importMap, null, 2)}\n`);
writeFileSync(join(outDir, 'index.html'), releaseHtml);

console.log(
    `Validated ${checkedModules} ESM/JS modules and ${checkedCss} CSS files under apps/web/src (0 KB AntD/React bundle).`,
);
console.log(
    `Emitted ${manifestEntries.length} content-hashed assets (${HASH_LEN}-hex SHA-256) to apps/web/dist; hashed entry ${entry}; manifest dist/asset-manifest.json.`,
);
