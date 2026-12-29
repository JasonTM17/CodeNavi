import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const webRoot = dirname(fileURLToPath(import.meta.url));
const srcRoot = resolve(webRoot, 'src');
const outDir = resolve(webRoot, 'dist');

// AntD & React are sunsetted: remove any stale dist/antd-ui.js bundle so 0 KB remains.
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

console.log(
    `Validated ${checkedModules} ESM/JS modules and ${checkedCss} CSS files under apps/web/src (0 KB AntD/React bundle).`,
);
