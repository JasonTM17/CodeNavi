/**
 * Phase 27 / Phase 28 token + component contract evidence audit.
 *
 * Pure on import: reading source files, launching Chromium and writing JSON only
 * happen inside exported functions or the CLI entry point. Generated JSON is
 * canonical (sorted keys, LF only, trailing newline) with zero timestamps or
 * random values, and reflects only files read under `root` (clean tree safe).
 *
 * CLI:
 *   node infra/release/design-tokens-phase27-audit.mjs --out infra/release/design-tokens-phase27-evidence-v1.json
 *   node infra/release/design-tokens-phase27-audit.mjs   # writes canonical JSON to stdout
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildTokenContractEvidence } from '../../tests/spec-models/domain/ui-tokens/token-contracts.mjs';

const require = createRequire(import.meta.url);
export const REPO_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');
export const TOKENS_AUDIT_ORIGIN = 'http://tokens2728.test';
export const LEVEL_HTML_PATH = '/__level-27-28.html';

const readTextLf = (absPath) => readFileSync(absPath, 'utf8').replace(/\r\n/g, '\n');

function walkCssFiles(dir, rootDir) {
    const out = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walkCssFiles(full, rootDir));
        else if (entry.isFile() && entry.name.endsWith('.css')) {
            out.push(relative(rootDir, full).replace(/\\/g, '/'));
        }
    }
    return out.sort();
}

/** Read committed source inputs from `<root>` (never reads plans/ or .git). */
export function readTokenAuditInputs(root = REPO_ROOT) {
    const stylesDir = join(root, 'apps/web/src/styles');
    const styleCssFiles = {};
    for (const rel of walkCssFiles(stylesDir, root)) {
        styleCssFiles[rel] = readTextLf(join(root, rel));
    }
    const readRepo = (rel) => readTextLf(join(root, rel));
    const readOptionalRepo = (rel) => {
        const abs = join(root, rel);
        return existsSync(abs) ? readTextLf(abs) : '';
    };
    return {
        styleCssFiles,
        antdThemeSource: readOptionalRepo('apps/web/src/components/antd/theme-provider.tsx'),
        domModuleSource: readRepo('apps/web/src/core/ui/dom.mjs'),
        sampleGallerySource: readRepo('apps/web/src/features/design-system/sample-gallery.mjs'),
        feedbackStatesSource: readRepo('tests/spec-models/domain/feedback-states.mjs'),
        androidThemeTokensSource: readRepo('apps/android/app/src/main/java/dev/codenavi/app/core/designsystem/ThemeTokens.kt'),
        androidComposeContrastTestSource: readRepo('apps/android/app/src/test/java/dev/codenavi/app/core/designsystem/ComposeTokenContrastTest.kt'),
        androidComposeTokens: JSON.parse(readRepo('infra/release/android-compose-tokens-v1.json')),
    };
}

export function buildDesignTokensEvidence({ root = REPO_ROOT } = {}) {
    return buildTokenContractEvidence(readTokenAuditInputs(root));
}

function canonicalize(value) {
    if (Array.isArray(value)) return value.map(canonicalize);
    if (value && typeof value === 'object') {
        const out = {};
        for (const key of Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
            if (value[key] !== undefined) out[key] = canonicalize(value[key]);
        }
        return out;
    }
    return value;
}

export function canonicalJsonStringify(value) {
    return `${JSON.stringify(canonicalize(value), null, 2)}\n`;
}

/* ------------------------------------------------------------------ */
/* Chromium harness helpers (virtual origin only, 0 listening sockets) */
/* ------------------------------------------------------------------ */

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
};

export async function resolvePlaywright() {
    const candidates = [];
    if (process.env.CODENAVI_PLAYWRIGHT_MODULE) candidates.push(process.env.CODENAVI_PLAYWRIGHT_MODULE);
    for (const pkg of ['playwright', 'playwright-core']) {
        candidates.push(pkg);
        try {
            candidates.push(pathToFileURL(require.resolve(pkg)).href);
        } catch {
            // try next candidate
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
        candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium');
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

const LEVEL_HTML = `<!doctype html>
<html lang="vi" data-theme="light">
<head>
<meta charset="utf-8">
<title>Tokens 27 28 level harness</title>
<link rel="stylesheet" href="/src/styles/tokens.css">
<link rel="stylesheet" href="/src/styles/layout.css">
<link rel="stylesheet" href="/src/styles/studios.css">
<link rel="stylesheet" href="/src/styles/contests.css">
<link rel="stylesheet" href="/src/styles/gallery.css">
</head>
<body>
<div class="cn-topbar" style="height:56px">CodeNavi</div>
<div id="codenavi" class="cn-app" data-theme="light">
<main id="main"></main>
<div id="cn-overlay-root"></div>
</div>
</body>
</html>
`;

/** Deterministic system-design level fixture for production renderGameLevelView. */
export function auditLevelProblem(id = 9101) {
    return {
        problemId: id,
        title: `Audit Level ${id}`,
        revisionId: 'rev-tokens-2728',
        mode: 'system_design',
        runtimes: ['sysdesign_sim'],
        statement: { vi: 'Mô tả kiểm chứng hợp đồng trạng thái.', en: 'State contract verification.' },
        systemDesign: {
            allowedComponents: ['client_ingress', 'app_server', 'primary_db'],
            sla: { maxP95Ms: 200, maxMonthlyCostUsd: 500 },
            starterTopology: {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'app', type: 'app_server' },
                    { id: 'db', type: 'primary_db' },
                ],
                edges: [],
            },
        },
    };
}

export function auditFinishedLevelRecord(recordId = 'rec-tokens-2728') {
    return {
        recordId,
        lifecycle: 'finished',
        verdict: 'AC',
        purpose: 'run',
        systemDesignPreview: {
            stars: 1,
            monthlyCostUsd: 40,
            summary: { p95LatencyMs: 45, availability: 0.9995 },
            nodeLoad: [],
        },
    };
}

/**
 * Open a Playwright BrowserContext routed on virtual origin `http://tokens2728.test`.
 * Every non-origin request is aborted. API paths used by level-view are mocked by
 * pathname segments (no host socket or backend server is ever opened).
 */
export async function openTokenAuditSession({ root = REPO_ROOT, browser, viewport = { width: 1440, height: 960 } } = {}) {
    const webRoot = join(root, 'apps/web');
    const context = await browser.newContext({ viewport });
    const servedRequests = [];
    const blockedExternalUrls = [];
    const runControl = {
        pendingRunDeferreds: [],
        postArrivalWaiters: [],
        submissionRecord: auditFinishedLevelRecord(),
        runPostCount: 0,
        // 526821e65 retired the ten v1 aliases. The mock answers them with 404 and
        // records every hit, so a client that reverts to one cannot pass silently.
        retiredAliasRequests: [],
        waitForNextRunPost() {
            return new Promise((resolveWaiter) => this.postArrivalWaiters.push(resolveWaiter));
        },
        respondToNextRun({ status = 200, body = { recordId: `rec-manual-${this.runPostCount}` } } = {}) {
            const deferred = this.pendingRunDeferreds.shift();
            if (!deferred) throw new Error('No pending manual run POST is waiting for a response');
            deferred.resolve({ status, body });
        },
        setNextSubmissionRecord(record) {
            this.submissionRecord = record;
        },
    };
    const RETIRED_V1_PATHS = ['/runs', '/session', '/problems', '/capabilities', '/leaderboard/practice'];

    const routeHandler = async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.origin !== TOKENS_AUDIT_ORIGIN) {
            blockedExternalUrls.push(url.origin);
            await route.abort('blockedbyclient');
            return;
        }
        const pathname = decodeURIComponent(url.pathname);
        const method = req.method();

        const apiMarker = '/api' + '/v1/';
        if (pathname.includes(apiMarker)) {
            const segments = pathname.slice(pathname.indexOf(apiMarker) + apiMarker.length).split('/').filter(Boolean);
            const json = (status, obj) => route.fulfill({ status, contentType: 'application/json; charset=utf-8', body: JSON.stringify(obj) });
            const apiPath = `/${segments.join('/')}`;
            const legacy = RETIRED_V1_PATHS.find((p) => apiPath === p || apiPath.startsWith(`${p}/`));
            if (legacy) {
                runControl.retiredAliasRequests.push(`${method} ${apiPath}`);
                return json(404, { error: { code: 'NOT_FOUND' } });
            }
            if (method === 'GET' && segments[0] === 'catalog' && segments[1] === 'problems') {
                return json(200, auditLevelProblem(Number(segments[2]) || 9101));
            }
            if (method === 'GET' && segments[0] === 'game' && segments[1] === 'map') {
                return json(200, { levels: [{ levelId: '9101', title: 'Màn 9101', stars: 0, hintTiers: [], pillar: 'system_design' }] });
            }
            if (method === 'GET' && segments[0] === 'game' && segments[1] === 'profile') {
                return json(200, { stars: 0, xp: 0, runQuota: { remaining: 10, limit: 10 } });
            }
            if (method === 'POST' && segments[0] === 'submissions' && segments[1] === 'runs') {
                runControl.runPostCount += 1;
                let resolveDeferred;
                const promise = new Promise((res) => { resolveDeferred = res; });
                const deferred = { promise, resolve: resolveDeferred };
                runControl.pendingRunDeferreds.push(deferred);
                const waiter = runControl.postArrivalWaiters.shift();
                if (waiter) waiter(runControl.runPostCount);
                const spec = await promise;
                return json(spec.status, spec.body);
            }
            if (method === 'GET' && segments[0] === 'submissions') {
                return json(200, runControl.submissionRecord);
            }
            return json(200, {});
        }

        if (pathname === LEVEL_HTML_PATH) {
            return route.fulfill({ status: 200, contentType: MIME['.html'], body: LEVEL_HTML });
        }
        if (pathname === '/tests/spec-models/domain/feedback-states.mjs') {
            const file = resolve(root, 'tests/spec-models/domain/feedback-states.mjs');
            servedRequests.push('tests/spec-models/domain/feedback-states.mjs');
            return route.fulfill({
                status: 200,
                contentType: MIME['.mjs'],
                body: readFileSync(file),
                headers: { 'Cache-Control': 'no-store' },
            });
        }
        if (pathname.startsWith('/apps/web/src/')) {
            const relApp = pathname.replace(/^\/+/, '');
            const fileApp = resolve(root, relApp);
            if (!fileApp.startsWith(webRoot) || relApp.includes('..')) {
                return route.fulfill({ status: 403, body: 'forbidden' });
            }
            try {
                const body = readFileSync(fileApp);
                servedRequests.push(relApp);
                return route.fulfill({
                    status: 200,
                    contentType: MIME[extname(fileApp)] || 'application/octet-stream',
                    body,
                    headers: { 'Cache-Control': 'no-store' },
                });
            } catch {
                return route.fulfill({ status: 404, body: 'not found' });
            }
        }

        const rel = pathname.replace(/^\/+/, '');
        const file = resolve(webRoot, rel || 'design-system.html');
        if (!file.startsWith(webRoot) || rel.includes('..')) {
            return route.fulfill({ status: 403, body: 'forbidden' });
        }
        try {
            const body = readFileSync(file);
            servedRequests.push(rel || 'design-system.html');
            return route.fulfill({
                status: 200,
                contentType: MIME[extname(file)] || 'application/octet-stream',
                body,
                headers: { 'Cache-Control': 'no-store' },
            });
        } catch {
            return route.fulfill({ status: 404, body: 'not found' });
        }
    };

    await context.route('**/*', routeHandler);

    return {
        context,
        origin: TOKENS_AUDIT_ORIGIN,
        servedRequests,
        blockedExternalUrls,
        runControl,
        async openGalleryPage() {
            const page = await context.newPage();
            await page.goto(`${TOKENS_AUDIT_ORIGIN}/design-system.html`, { waitUntil: 'networkidle' });
            await page.waitForSelector('#ds-gallery .cn-app', { timeout: 20000 });
            await page.waitForSelector('[data-component="dialog"] [data-state="default"]', { timeout: 20000 });
            return page;
        },
        async openLevelPage() {
            const page = await context.newPage();
            await page.goto(`${TOKENS_AUDIT_ORIGIN}${LEVEL_HTML_PATH}`, { waitUntil: 'networkidle' });
            return page;
        },
        async close() {
            await context.close();
        },
    };
}

function parseCliArgs(argv) {
    const out = { out: null, root: REPO_ROOT };
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === '--out') {
            out.out = argv[++i] || null;
            if (!out.out) throw new Error('--out requires a file path');
        } else if (arg === '--root') {
            out.root = resolve(argv[++i] || '');
        } else {
            throw new Error(`Unknown argument: ${arg}`);
        }
    }
    return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const args = parseCliArgs(process.argv.slice(2));
    const evidence = buildDesignTokensEvidence({ root: args.root });
    const text = canonicalJsonStringify(evidence);
    if (args.out) {
        const target = resolve(process.cwd(), args.out);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, text, 'utf8');
    } else {
        process.stdout.write(text);
    }
}
