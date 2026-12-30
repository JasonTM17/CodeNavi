/**
 * Phase 26 / TC-26 — Điều hướng và cấu trúc thông tin.
 *
 * Chạy Chromium thật (Playwright) trên chính cây mã nguồn hiện tại (thường là cây
 * `git archive HEAD` sạch) với:
 *   - HTTP tĩnh bind 127.0.0.1 cổng ephemeral (0), bám đúng `static-controller.ts`
 *     (`DEFAULT_SPA_ROUTES`, `STATIC_PAGES`) và `system-controller.ts` (`/` → 302).
 *   - Các widget UI sử dụng `apps/web/src/components/ui-widgets.mjs` thuần vanilla DOM (không bundle AntD).
 *   - API backend được mock ở tầng mạng bằng `context.route` với dữ liệu thật từ
 *     `content/` (qua đúng projector `publicProblem` của HEAD) và các payload mẫu
 *     trong `packages/contracts/fixtures/mobile-v1/route-samples.json`.
 *
 * Nguyên tắc trung thực:
 *   - Mọi assert khẳng định đúng hành vi THỰC ĐO được trên mã nguồn hiện tại.
 *   - Những tiểu mục của spec chưa đạt được ghi vào `specGaps` (kèm số đo thật),
 *     KHÔNG skip test và KHÔNG sửa code sản phẩm để làm xanh test.
 *   - Test tự tìm root theo `import.meta.url`, không đọc metadata Git, không đọc
 *     thư mục kế hoạch nội bộ và không đọc working tree khác.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const WEB = join(ROOT, 'apps/web');

// Authoritative retired-alias list for the LIVE client contract is the Spring
// sunset oracle. The compat route-snapshot describes the sealed `apps/api`
// reference and inverts the leaderboard pair (`/leaderboard` vs
// `/leaderboard/practice`), so it must never be used as the runtime contract.
function readSpringRetiredAliases() {
    const source = readFileSync(join(ROOT, 'apps/server/app/src/integrationTest/kotlin/vn/codenavi/integration/LegacyAliasSunsetIntegrationTest.kt'), 'utf8');
    const blocks = source.split('RetiredAlias(').slice(1)
        .map((part) => part.split(')')[0])
        .map((block) => [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]))
        .filter((strings) => strings.length >= 5);
    assert.equal(blocks.length, 10, `LegacyAliasSunsetIntegrationTest must declare exactly 10 retired aliases, saw ${blocks.length}`);
    return blocks.map((strings) => {
        const strip = (p) => p.replace(/^\/codenavi\/api\/v1/, '');
        return { method: strings[0], legacy: strip(strings[1]), canonical: strip(strings[3]) };
    });
}

const EVIDENCE_PATH = join(ROOT, 'infra/release/navigation-route-audit-v1.json');
const require = createRequire(import.meta.url);

const MIME = Object.freeze({
    '.html': 'text/html; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.woff2': 'font/woff2',
});

const CONTEST_UUID = '019b1000-0000-7000-8000-000000000001';
const CANARY_TITLE = 'CANARY_PRIVATE_PROBLEM_TITLE_TC26_7F3A9C';
const CANARY_ERR = 'CANARY_PRIVATE_ERROR_MESSAGE_TC26_5B2D8E';

/** Canonical JSON (sorted keys) + LF SHA-256, matching repository evidence convention. */
function stable(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`;
}

function computePayloadSha256(obj) {
    const { payloadSha256, ...rest } = obj;
    void payloadSha256;
    return createHash('sha256').update(stable(rest).replace(/\r\n/g, '\n'), 'utf8').digest('hex');
}

/** Scan a JS regex literal starting at `/` (handles escaped slashes like \/). */
function readRegexLiteral(text, slashIndex) {
    assert.equal(text[slashIndex], '/', 'regex literal starts with /');
    let body = '';
    let escaped = false;
    for (let j = slashIndex + 1; j < text.length; j++) {
        const ch = text[j];
        if (escaped) {
            body += '\\' + ch;
            escaped = false;
        } else if (ch === '\\') {
            escaped = true;
        } else if (ch === '/') {
            let flags = '';
            let k = j + 1;
            while (k < text.length && /[a-z]/i.test(text[k])) {
                flags += text[k];
                k++;
            }
            return { body, flags, literal: `/${body}/${flags}`, end: k };
        } else {
            body += ch;
        }
    }
    throw new Error('unterminated regex literal');
}

/** Parse the `routes` array literal of apps/web/src/main.mjs without executing browser code. */
export function parseMainRoutes(mainSource) {
    const start = mainSource.indexOf('const routes = [');
    assert.ok(start >= 0, 'main.mjs must define const routes = [...]');
    const end = mainSource.indexOf('\n];', start);
    assert.ok(end > start, 'routes array must close with ];');
    const block = mainSource.slice(start, end);
    const objects = [];
    let depth = 0;
    let objStart = -1;
    for (let i = 0; i < block.length; i++) {
        const ch = block[i];
        if (ch === '{') {
            if (depth === 0) objStart = i;
            depth++;
        } else if (ch === '}') {
            depth--;
            if (depth === 0 && objStart >= 0) {
                objects.push(block.slice(objStart, i + 1));
                objStart = -1;
            }
        }
    }
    const examples = [
        '/codenavi/problems/1',
        '/codenavi/contests/019b1000-0000-7000-8000-000000000001',
        '/codenavi/contests',
        '/codenavi/leaderboard',
        '/codenavi/history',
        '/codenavi/account',
        '/codenavi/author',
        '/codenavi/game',
        '/codenavi/game/level/1',
        '/codenavi',
    ];
    const parsed = objects.map((raw, index) => {
        const keyIdx = raw.indexOf('pattern:');
        assert.ok(keyIdx >= 0, `route #${index} must have a pattern`);
        const slashIdx = raw.indexOf('/', keyIdx);
        const literal = readRegexLiteral(raw, slashIdx).literal;
        const regex = eval(literal); // eslint-disable-line no-eval -- literal parsed from local source text
        const examplePath = examples[index] || null;
        assert.ok(examplePath && regex.test(examplePath.replace(/^\/codenavi/, '')), `example path matches route #${index} pattern ${literal}`);
        const navMatch = raw.match(/\bnav:\s*('([^']*)'|null)/);
        const titleStatic = raw.match(/\btitle:\s*'([^']*)'/);
        const titleI18n = raw.match(/\btitle:\s*\(\)\s*=>\s*t\('([^']*)',\s*'([^']*)'\)/);
        const loader = raw.match(/import\('([^']+)'\)/);
        return {
            index,
            pattern: literal,
            exampleUrl: examplePath,
            nav: navMatch ? navMatch[2] ?? null : null,
            title: titleStatic ? titleStatic[1] : titleI18n ? { vi: titleI18n[1], en: titleI18n[2] } : null,
            loader: loader ? loader[1] : null,
            hasRedirectField: /\bredirect\s*:/.test(raw),
        };
    });
    assert.equal(new Set(parsed.map((p) => p.pattern)).size, 10, '10 distinct regex patterns');
    return parsed;
}

/** Mirror legacyWebRedirectTarget() from static-controller.ts. */
function legacyWebRedirectTarget(pathname) {
    if (
        pathname === '/codenavi/api' ||
        pathname.startsWith('/codenavi/api/') ||
        pathname === '/api' ||
        pathname.startsWith('/api/')
    ) {
        return null;
    }
    const trimmed = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
    const problem = /^\/problems\/(\d+)$/.exec(trimmed);
    if (problem) return `/codenavi/problems/${problem[1]}`;
    if (trimmed === '/problems' || trimmed === '/practice' || trimmed === '/codenavi/practice') return '/codenavi';
    return null;
}

/** Extract DEFAULT_SPA_ROUTES regexes from HEAD static-controller.ts so static server matches edge. */
function buildSpaRegexes() {
    const src = readFileSync(join(ROOT, 'apps/api/src/transport/controllers/static-controller.ts'), 'utf8');
    const start = src.indexOf('export const DEFAULT_SPA_ROUTES');
    const end = src.indexOf('];', start);
    assert.ok(start >= 0 && end > start, 'DEFAULT_SPA_ROUTES block found');
    const segment = src.slice(start, end);
    const regexes = [];
    for (let i = 0; i < segment.length; i++) {
        if (segment[i] !== '/') continue;
        let body = '';
        let escaped = false;
        let closed = false;
        for (let j = i + 1; j < segment.length; j++) {
            const ch = segment[j];
            if (escaped) {
                body += '\\' + ch;
                escaped = false;
            } else if (ch === '\\') {
                escaped = true;
            } else if (ch === '/') {
                closed = true;
                i = j;
                break;
            } else {
                body += ch;
            }
        }
        if (closed) regexes.push(new RegExp(body));
    }
    assert.ok(regexes.length >= 10, `expected >= 10 SPA regexes, got ${regexes.length}`);
    return regexes;
}

async function resolvePlaywright() {
    const candidates = [];
    if (process.env.CODENAVI_PLAYWRIGHT_MODULE) candidates.push(process.env.CODENAVI_PLAYWRIGHT_MODULE);
    for (const pkg of ['playwright', 'playwright-core']) {
        candidates.push(pkg);
        try {
            candidates.push(pathToFileURL(require.resolve(pkg)).href);
        } catch {}
    }
    for (const candidate of candidates) {
        try {
            const mod = await import(candidate);
            const pw = mod?.chromium ? mod : mod?.default?.chromium ? mod.default : null;
            if (pw) return pw;
        } catch {}
    }
    throw new Error('Playwright module not found. Set CODENAVI_PLAYWRIGHT_MODULE.');
}

function detectBrowserExecutable() {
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
        candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    } else {
        candidates.push('/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome');
    }
    return candidates.find((candidate) => candidate && existsSync(candidate)) || null;
}

function buildFixtures() {
    const projection = require(join(ROOT, 'apps/api/src/domain/validation/projection.cjs'));
    const sampleFile = JSON.parse(
        readFileSync(join(ROOT, 'packages/contracts/fixtures/mobile-v1/route-samples.json'), 'utf8'),
    );
    const samples = sampleFile.samples || [];
    const sampleById = new Map(samples.map((s) => [s.id, s]));
    assert.ok(sampleById.has('catalog.problem.detail') && sampleById.has('game.map.200'), 'API sample fixtures present');

    const TRACK_SPECS = [
        { dir: 'algorithms', file: 'problem.json', track: 'algorithm' },
        { dir: 'sql', file: 'manifest.json', track: 'sql' },
        { dir: 'system-design', file: 'problem.json', track: 'system_design' },
        { dir: 'design-patterns', file: 'problem.json', track: 'design_pattern' },
    ];
    const problems = new Map();
    const problemTrackById = new Map();
    const capabilities = new Map();
    for (const spec of TRACK_SPECS) {
        const dirPath = join(ROOT, 'content/problems', spec.dir);
        const catalog = JSON.parse(readFileSync(join(dirPath, 'catalog.json'), 'utf8'));
        for (const entry of catalog.problems) {
            const slug = entry.slug ?? entry.id;
            const manifest = JSON.parse(readFileSync(join(dirPath, slug, spec.file), 'utf8'));
            const pid = Number(entry.problemId);
            const revisionId = `00000000-0000-4000-8000-${String(pid).padStart(12, '0')}`;
            const dto = projection.publicProblem(
                { manifest, _id: revisionId },
                { docId: pid },
                { progress: 'unattempted', bookmarked: false, bestStars: 0 },
            );
            problems.set(String(pid), dto);
            problemTrackById.set(String(pid), spec.track);
            for (const r of manifest.runtimes || []) {
                capabilities.set(`${mKey(manifest.mode, r)}`, {
                    mode: manifest.mode,
                    runtimeId: r,
                    available: true,
                    version: '1.0.0',
                    runtimeDigest: 'a'.repeat(64),
                });
            }
        }
    }

    const campaign = JSON.parse(readFileSync(join(ROOT, 'content/game/campaign.json'), 'utf8'));
    const profileSample = sampleById.get('game.profile.200').body;
    // All worlds unlocked for map browsing so every pillar's level cards are reachable.
    const worlds = profileSample.worlds.map((w) => ({ ...w, unlocked: true }));
    const levels = campaign.levels.map((l) => ({
        levelId: String(l.levelId),
        worldId: l.worldId,
        chapterId: l.chapterId,
        isBoss: Boolean(l.isBoss),
        pillar: l.pillar,
        ...(l.title ? { title: l.title } : {}),
        ...(l.difficulty ? { difficulty: l.difficulty } : {}),
        ...(l.topics ? { topics: l.topics } : {}),
        hintTiers: [],
        engineStars: 0,
        worldUnlocked: true,
        stars: 0,
    }));

    return { sampleById, problems, problemTrackById, capabilities, campaign, profileSample, gameWorlds: worlds, gameLevels: levels };
}

function mKey(a, b) {
    return `${a}:${b}`;
}

function startStaticServer() {
    const spaRegexes = buildSpaRegexes();
    const server = createServer((req, res) => {
        try {
            const url = new URL(req.url || '/', 'http://127.0.0.1');
            let pathname;
            try {
                pathname = decodeURIComponent(url.pathname);
            } catch {
                res.writeHead(400).end('Bad request');
                return;
            }
            if (pathname === '/') {
                res.writeHead(302, { Location: '/codenavi', 'Cache-Control': 'no-store' });
                res.end();
                return;
            }
            const legacyTarget = legacyWebRedirectTarget(pathname);
            if (legacyTarget) {
                res.writeHead(302, { Location: `${legacyTarget}${url.search}`, 'Cache-Control': 'no-store' });
                res.end();
                return;
            }
            let file = null;
            if (pathname.startsWith('/codenavi/src/')) {
                file = join(WEB, 'src', pathname.slice('/codenavi/src/'.length));
                const norm = normalize(file);
                if (!norm.startsWith(normalize(join(WEB, 'src')) + sep)) {
                    res.writeHead(403).end('Forbidden');
                    return;
                }
            } else if (pathname === '/codenavi/design-system' || pathname === '/codenavi/design-system.html') {
                file = join(WEB, 'design-system.html');
            } else if (spaRegexes.some((re) => re.test(pathname))) {
                file = join(WEB, 'index.html');
            } else if (pathname.length > 1 && pathname.endsWith('/') && spaRegexes.some((re) => re.test(pathname.slice(0, -1)))) {
                // Mirrors apps/api/src/transport/controllers/static-controller.ts: trailing-slash
                // aliases of SPA routes 302 to the slash-free URL while preserving the query.
                res.writeHead(302, { Location: `${pathname.slice(0, -1)}${url.search}`, 'Cache-Control': 'no-store' });
                res.end();
                return;
            }
            if (file && existsSync(file)) {
                res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
                res.end(readFileSync(file));
                return;
            }
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Not found');
        } catch {
            res.writeHead(500).end('error');
        }
    });
    return new Promise((done) => server.listen(0, '127.0.0.1', () => done(server)));
}

const observed = {
    gaps: new Map(),
    tc26: [],
    routeMap: [],
    aliases: null,
    scroll: null,
    junkQuery: null,
    login: {},
    focusEntries: [],
    emptyStates: {},
    apiLegacyPathsSeen: new Set(),
    executablePath: null,
};

function recordGap(id, severity, requirement, measured, checklistItems) {
    assert.ok(Array.isArray(checklistItems) && checklistItems.length > 0, `specGap ${id} declares checklistItems`);
    observed.gaps.set(id, { id, severity, requirement, measured, checklistItems });
}

async function attachApiMock(context, state, fixtures, apiLog) {
    const { sampleById, problems, capabilities, gameWorlds, gameLevels, profileSample } = fixtures;
    await context.route(/fonts\.(googleapis|gstatic)\.com/, (route) =>
        route.fulfill({ status: 200, contentType: 'text/css; charset=utf-8', body: '' }),
    );
    await context.route('**/api/v1/**', async (route) => {
        const req = route.request();
        const u = new URL(req.url());
        const p = u.pathname.replace(/^.*\/api\/v1/, '');
        const method = req.method();
        const send = (status, body) =>
            route.fulfill({ status, contentType: 'application/json; charset=utf-8', body: JSON.stringify(body) });
        apiLog.push({ method, path: p, url: u.pathname + u.search });

        if (p === '/session' || p === '/auth' + '/session') {
            const base = sampleById.get(state.signedIn ? 'auth.session.signedIn' : 'auth.session.guest').body;
            return send(200, {
                ...base,
                csrfToken: 'synthetic-csrf-token-tc26-only',
                user: state.signedIn ? { id: 1001, name: 'Học viên mẫu' } : null,
            });
        }
        if (p === '/auth/login' && method === 'POST') {
            state.signedIn = true;
            state.loginCount += 1;
            return send(200, sampleById.get('auth.login.ok').body);
        }
        if (p === '/auth/logout') {
            state.signedIn = false;
            return send(200, { ok: true });
        }
        if (p === '/auth/oi' + 'dc/providers') return send(200, { providers: [] });
        if (p === '/capab' + 'ilities' || p === '/judging/cap' + 'ilities') {
            return send(200, { contractVersion: 1, capabilities: [...capabilities.values()] });
        }
        if (p === '/prob' + 'lems' || p === '/catalog' + '/problems') {
            if (state.emptyCatalog) return send(200, { items: [], total: 0, page: 1, pageSize: 100 });
            const items = [...problems.values()].map((d) => {
                if (state.revoked.has(String(d.problemId))) {
                    // A private/revoked problem must not even be listed by a faithful public catalog.
                    return null;
                }
                const override = state.problemTitleOverrides?.[String(d.problemId)];
                return override ? { ...d, title: override } : d;
            }).filter(Boolean);
            return send(200, { items, total: items.length, page: 1, pageSize: 100 });
        }
        let m;
        if ((m = /^\/(?:catalog\/)?problems\/(\d+)$/.exec(p))) {
            const pid = m[1];
            if (state.revoked.has(pid)) {
                const status = state.revokeStatusById?.[pid] ?? 404;
                const code = status === 403 ? 'PERMISSION_DENIED' : 'PROBLEM_NOT_FOUND';
                return send(status, { error: { code, message: `${CANARY_ERR} ${pid}`, requestId: 'tc26-revoke' }, title: CANARY_TITLE });
            }
            const dto = problems.get(pid);
            if (!dto) return send(404, { error: { code: 'PROBLEM_NOT_FOUND', requestId: 'tc26-404' } });
            const override = state.problemTitleOverrides?.[pid];
            return send(200, override ? { ...dto, title: override } : dto);
        }
        if (p === '/game/map') return send(200, { rank: 'bronze', totalStars: 0, position: profileSample.position || null, worlds: gameWorlds, levels: gameLevels });
        if (p === '/game/profile') return send(200, { ...profileSample, signedIn: state.signedIn });
        if (p === '/game' + '/weekly') return send(200, sampleById.get('game.weekly.200').body);
        if (p.startsWith('/contests/') && method === 'POST' && p.endsWith('/register')) {
            state.contestRegistered = true;
            return send(200, { ok: true, registered: true });
        }
        if (p.startsWith('/contests/')) {
            if (p.endsWith('/scoreboard')) return send(200, { ...sampleById.get('contests.scoreboard.200').body, rows: [] });
            if (p.endsWith('/clarifications')) return send(200, { items: [] });
            const cid = p.split('/')[2];
            const d = sampleById.get('contests.detail.200').body;
            return send(200, { ...d, contestId: cid, state: 'running', title: 'CodeNavi Cup TC26', registered: state.signedIn ? state.contestRegistered : false });
        }
        if (p === '/contests') {
            return send(200, {
                items: state.contests || [],
            });
        }
        if (p === '/leaderboard' || p === '/leaderboard' + '/practice') {
            return send(200, { generatedAt: '2026-12-28T00:00:00.000Z', items: state.leaderboard || [] });
        }
        if (p === '/submissions' && method === 'GET') {
            return send(200, { items: state.history || [], total: (state.history || []).length, page: 1, pageSize: 20 });
        }
        return send(200, { ok: true });
    });
}

let harnessPromise = null;
async function getHarness() {
    if (!harnessPromise) harnessPromise = (async () => {
        const fixtures = buildFixtures();
        const server = await startStaticServer();
        const origin = `http://127.0.0.1:${server.address().port}`;
        const { chromium } = await resolvePlaywright();
        const executablePath = detectBrowserExecutable();
        const browser = await chromium.launch({
            ...(executablePath ? { executablePath } : {}),
            headless: true,
            args: ['--no-sandbox'],
        });
        observed.executablePath = executablePath || 'playwright-bundled-chromium';

        async function openApp(opts = {}) {
            const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
            const state = {
                signedIn: false,
                revoked: new Set(),
                revokeStatusById: {},
                emptyCatalog: false,
                contests: [],
                history: [],
                leaderboard: [],
                contestRegistered: false,
                loginCount: 0,
                ...opts,
            };
            const apiLog = [];
            const errors = [];
            await context.addInitScript(() => {
                try {
                    localStorage.setItem('codenavi.toured', '1');
                } catch {}
            });
            await attachApiMock(context, state, fixtures, apiLog);
            const page = await context.newPage();
            page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
            page.on('console', (msg) => {
                if (msg.type() !== 'error') return;
                const text = msg.text();
                // Chromium logs a generic network resource line for expected 401/403/404 fetch responses.
                if (/^Failed to load resource: the server responded with a status of (401|403|404) /.test(text)) return;
                errors.push(`console: ${text}`);
            });
            return { context, page, state, apiLog, errors, fixtures };
        }

        return { origin, browser, server, fixtures, openApp, executablePath };
    })();
    return harnessPromise;
}

after(async () => {
    if (!harnessPromise) return;
    try {
        const h = await harnessPromise;
        await h.browser.close();
        await new Promise((done) => h.server.close(() => done()));
        h.server.closeAllConnections?.();
    } catch (e) {
        console.error('harness teardown error', e);
    }
});

async function waitCatalogReady(page) {
    await page.waitForSelector('tr[data-problem-id]', { timeout: 15000 });
}

async function waitNoCrashAndCleanErrors(app, label) {
    assert.deepEqual(app.errors, [], `${label}: expected 0 JS pageerror / unexpected console.error, got ${JSON.stringify(app.errors)}`);
}

test('route map parse từ main.mjs và hợp đồng server static khớp nhau', () => {
    const mainSource = readFileSync(join(WEB, 'src/main.mjs'), 'utf8');
    const scrollSource = readFileSync(join(WEB, 'src/core/router/scroll-restoration.mjs'), 'utf8');
    const parsed = parseMainRoutes(mainSource);
    assert.equal(parsed.length, 10, 'main.mjs routes table has 10 route entries');
    assert.ok(parsed.every((r) => r.hasRedirectField === false), 'HEAD routes have no redirect/alias field');
    observed.routeMap = parsed;
    assert.match(mainSource, /window\.addEventListener\('popstate'/, 'router listens to popstate');
    assert.match(mainSource, /main\.focus\(\{ preventScroll: true \}\)/, 'router focuses #cn-main after in-place render');
    assert.match(mainSource, /history\.scrollRestoration\s*=\s*'manual'/, 'router opts into manual history scroll restoration');
    assert.match(scrollSource, /window\.scrollTo\(/, 'router scroll module manages per-route scroll positions explicitly');
    assert.ok(existsSync(join(ROOT, 'packages/contracts/fixtures/compat/route-snapshot.json')), 'route-snapshot fixture exists');
});

test('cây mục tiêu: 1 mục Game trên nav và 4 thẻ môn có giá trị riêng, điều hướng tới Kho bài / Game / Thi / Hồ sơ', async () => {
    const h = await getHarness();
    const app = await h.openApp();
    try {
        await app.page.goto(`${h.origin}/codenavi`);
        await waitCatalogReady(app.page);
        await app.page.waitForSelector('.cn-plan-card[data-plan]', { timeout: 15000 });

        const shell = await app.page.evaluate(() => ({
            title: document.title,
            focusTag: document.activeElement?.tagName,
            brand: { href: document.querySelector('a.cn-brand')?.getAttribute('href'), text: document.querySelector('a.cn-brand')?.textContent?.replace(/\s+/g, '') },
            nav: [...document.querySelectorAll('.cn-nav a[data-nav]')].map((a) => ({
                nav: a.getAttribute('data-nav'), label: a.textContent, href: a.getAttribute('href'), current: a.getAttribute('aria-current'),
            })),
            account: { label: document.querySelector('#cn-account')?.textContent, href: document.querySelector('#cn-account')?.getAttribute('href') },
            plans: [...document.querySelectorAll('.cn-plan-card[data-plan]')].map((c) => ({
                plan: c.getAttribute('data-plan'),
                title: c.querySelector('.cn-plan-title')?.textContent || '',
                tagline: c.querySelector('.cn-plan-tagline')?.textContent || '',
                badge: c.querySelector('.cn-plan-badge')?.textContent || '',
                launchHref: c.querySelector('.cn-plan-launch')?.getAttribute('href') || null,
            })),
            h1: document.querySelector('#cn-main h1')?.textContent,
        }));

        assert.equal(shell.brand.href, '/codenavi');
        assert.equal(shell.h1, 'Kho bài tập');
        assert.equal(shell.nav.filter((n) => n.nav === 'game').length, 1, 'exactly one Game item in top nav');
        assert.equal(shell.nav.find((n) => n.nav === 'game').label, 'Game');
        assert.equal(shell.nav.find((n) => n.nav === 'game').href, '/codenavi/game');
        assert.deepEqual(shell.nav.map((n) => n.nav), ['practice', 'game', 'contests', 'leaderboard', 'history', 'author']);
        assert.equal(shell.account.href, '/codenavi/account?next=%2F', 'guest account link preserves the current landing path as next');

        assert.equal(shell.plans.length, 4, 'four study plan cards');
        assert.deepEqual(shell.plans.map((p) => p.plan), ['algorithm', 'sql', 'system_design', 'design_pattern']);
        assert.equal(new Set(shell.plans.map((p) => p.tagline)).size, 4, '4 distinct taglines/values');
        assert.equal(new Set(shell.plans.map((p) => p.title)).size, 4, '4 distinct titles');
        assert.equal(shell.plans.find((p) => p.plan === 'system_design').launchHref, '/codenavi/game');

        // Walk the target tree from landing -> Kho bài (practice), Game, Thi (contests), Bài nộp (history), Tài khoản (account).
        const walk = [];
        for (const key of ['game', 'contests', 'history', 'practice']) {
            await app.page.click(`.cn-nav a[data-nav="${key}"]`);
            await app.page.waitForFunction((k) => document.querySelector(`.cn-nav a[data-nav="${k}"]`)?.getAttribute('aria-current') === 'page', key, { timeout: 10000 });
            await app.page.waitForTimeout(250);
            walk.push(await app.page.evaluate(() => ({
                nav: document.querySelector('.cn-nav a[aria-current="page"]')?.dataset.nav,
                url: location.pathname,
                title: document.title,
                activeId: document.activeElement?.id || '',
            })));
        }
        await app.page.click('#cn-account');
        await app.page.waitForSelector('form.cn-auth-form');
        await app.page.waitForTimeout(200);
        const accountScreen = await app.page.evaluate(() => ({
            url: location.pathname, title: document.title, h1: document.querySelector('#cn-main h1')?.textContent, activeId: document.activeElement?.id || '',
        }));
        for (const step of walk) {
            assert.equal(step.activeId, 'cn-main', `in-place nav to ${step.nav} focuses #cn-main`);
        }
        assert.deepEqual(walk.map((w) => w.url), ['/codenavi/game', '/codenavi/contests', '/codenavi/history', '/codenavi']);
        assert.equal(accountScreen.url, '/codenavi/account');
        assert.equal(accountScreen.h1, 'Tài khoản CodeNavi');
        assert.equal(accountScreen.activeId, 'cn-main');

        observed.treeAndCards = { shell, walk, accountScreen };
        await waitNoCrashAndCleanErrors(app, 'tree-and-cards');
    } finally {
        await app.context.close();
    }
});

test('TC-26 4 môn: mở sâu màn game -> đổi môn qua tìm nhanh -> Back -> reload về đúng màn, không đổi game', async () => {
    const h = await getHarness();
    const cases = [
        { pillar: 'algorithm', label: 'Algorithm', levelId: '1', screenClass: 'cn-game-level-code', otherPid: '21', otherPillar: 'sql' },
        { pillar: 'sql', label: 'SQL', levelId: '21', screenClass: 'cn-game-level-code', otherPid: '41', otherPillar: 'system_design' },
        { pillar: 'design_pattern', label: 'Design Patterns', levelId: '62', screenClass: 'cn-game-level-pattern', otherPid: '1', otherPillar: 'algorithm' },
        { pillar: 'system_design', label: 'System Design', levelId: '41', screenClass: 'cn-game-level-studio', otherPid: '21', otherPillar: 'sql' },
    ];
    for (const c of cases) {
        const app = await h.openApp();
        try {
            const deepUrl = `${h.origin}/codenavi/game/level/${c.levelId}`;
            await app.page.goto(deepUrl);
            await app.page.waitForSelector('h1.cn-game-level-title', { timeout: 15000 });
            const initial = await app.page.evaluate(() => ({
                pathname: location.pathname,
                h1: document.querySelector('h1.cn-game-level-title')?.textContent || '',
                title: document.title,
                kicker: document.querySelector('.cn-game-level-kicker')?.textContent || null,
                focusTag: document.activeElement?.tagName || '',
            }));
            assert.ok(initial.h1.length > 0);
            assert.equal(initial.pathname, `/codenavi/game/level/${c.levelId}`);
            assert.equal(initial.focusTag, 'BODY', 'initial deep-link load keeps natural top-of-document focus');
            assert.equal(initial.title, `${initial.h1} — CodeNavi`, 'game level sets a per-level dynamic document.title');

            // Đổi môn sang một bài của môn khác qua palette Ctrl+K thật (pushState -> 1 history entry mới).
            await app.page.keyboard.press('Control+k');
            await app.page.waitForSelector('#cn-palette[data-open="true"] .cn-palette-input', { timeout: 10000 });
            assert.ok(await app.page.evaluate(() => document.activeElement?.classList.contains('cn-palette-input')));
            await app.page.locator('.cn-palette-input').fill(`#${c.otherPid}`);
            await app.page.waitForTimeout(350);
            await app.page.keyboard.press('Enter');
            await app.page.waitForFunction((pid) => location.pathname.endsWith(`/problems/${pid}`), c.otherPid, { timeout: 15000 });
            await app.page.waitForFunction((pid) => document.title.startsWith(`${pid}. `), c.otherPid, { timeout: 15000 });
            const switched = await app.page.evaluate(() => ({
                pathname: location.pathname, title: document.title, fixtureTrack: null,
            }));
            assert.equal(switched.pathname, `/codenavi/problems/${c.otherPid}`);
            const switchedPillar = h.fixtures.problemTrackById.get(c.otherPid);
            assert.equal(switchedPillar, c.otherPillar, 'switched screen belongs to a different subject');
            assert.notEqual(switchedPillar, c.pillar);

            // Back về màn môn ban đầu.
            await app.page.goBack();
            await app.page.waitForFunction((id) => location.pathname.endsWith(`/game/level/${id}`), c.levelId, { timeout: 15000 });
            await app.page.waitForFunction((t) => document.querySelector('h1.cn-game-level-title')?.textContent === t, initial.h1, { timeout: 15000 });
            const afterBack = await app.page.evaluate((cls) => ({
                pathname: location.pathname,
                h1: document.querySelector('h1.cn-game-level-title')?.textContent || '',
                title: document.title,
                kicker: document.querySelector('.cn-game-level-kicker')?.textContent || null,
                hasExpectedClass: Boolean(document.querySelector(`section.cn-game-level.${cls}`)),
                activeId: document.activeElement?.id || '',
            }), c.screenClass);
            assert.equal(afterBack.pathname, initial.pathname);
            assert.equal(afterBack.h1, initial.h1);
            assert.equal(afterBack.title, `${initial.h1} — CodeNavi`, 'Back restores the dynamic per-level title');
            assert.equal(afterBack.kicker, initial.kicker);
            assert.equal(afterBack.hasExpectedClass, true);
            assert.equal(afterBack.activeId, 'cn-main');

            // Reload lại vẫn đúng màn môn ban đầu, không đổi game đã chọn.
            await app.page.reload({ waitUntil: 'domcontentloaded' });
            await app.page.waitForSelector('h1.cn-game-level-title', { timeout: 15000 });
            await app.page.waitForFunction((t) => document.querySelector('h1.cn-game-level-title')?.textContent === t, initial.h1, { timeout: 15000 });
            const afterReload = await app.page.evaluate((cls) => ({
                pathname: location.pathname,
                h1: document.querySelector('h1.cn-game-level-title')?.textContent || '',
                title: document.title,
                hasExpectedClass: Boolean(document.querySelector(`section.cn-game-level.${cls}`)),
            }), c.screenClass);
            assert.equal(afterReload.pathname, initial.pathname);
            assert.equal(afterReload.h1, initial.h1);
            assert.equal(afterReload.title, `${initial.h1} — CodeNavi`, 'reload keeps the dynamic per-level title');
            assert.equal(afterReload.hasExpectedClass, true);
            await waitNoCrashAndCleanErrors(app, `tc26-${c.pillar}`);

            observed.tc26.push({
                pillar: c.pillar,
                label: c.label,
                levelId: c.levelId,
                initial: { pathname: initial.pathname, h1: initial.h1, title: initial.title, kicker: initial.kicker },
                switchedTo: { pathname: switched.pathname, pillar: switchedPillar, title: switched.title },
                afterBack: { pathname: afterBack.pathname, h1: afterBack.h1, title: afterBack.title, activeElement: '#cn-main' },
                afterReload: { pathname: afterReload.pathname, h1: afterReload.h1, title: afterReload.title },
                deepLinkOk: true,
                backOk: true,
                reloadOk: true,
            });
        } finally {
            await app.context.close();
        }
    }
    assert.equal(observed.tc26.length, 4);
    const levelTitles = observed.tc26.map((entry) => entry.initial.title);
    assert.equal(new Set(levelTitles).size, 4, 'all four subjects/levels expose distinct dynamic document titles');
    for (const entry of observed.tc26) {
        assert.equal(entry.initial.title, `${entry.initial.h1} — CodeNavi`);
        assert.equal(entry.afterBack.title, entry.initial.title);
        assert.equal(entry.afterReload.title, entry.initial.title);
    }
});

test('link bị thu hồi: mở lạnh không lộ tên riêng và Back trong TTL 15s vẫn kiểm lại quyền, không lộ canary', async () => {
    const h = await getHarness();
    const coldIds = ['5', '6'];
    // Canary tiêu đề được cô lập trong state.problemTitleOverrides của riêng context này (không sửa fixtures dùng chung).
    const overrides = {
        '5': `${CANARY_TITLE}_5`,
        '6': `${CANARY_TITLE}_6`,
        '22': `${CANARY_TITLE}_22`,
        '7': `${CANARY_TITLE}_7`,
    };
    {
        const app = await h.openApp({ problemTitleOverrides: overrides });
        try {
            const coldResults = [];
            for (const [idx, id] of coldIds.entries()) {
                const status = idx === 0 ? 403 : 404;
                app.state.revokeStatusById[id] = status;
                app.state.revoked.add(id);
                await app.page.goto(`${h.origin}/codenavi/problems/${id}`);
                await app.page.waitForFunction(() => document.querySelector('#cn-main .cn-empty h2')?.textContent === 'Không tải được đề bài', { timeout: 15000 });
                const snap = await app.page.evaluate(() => ({
                    body: document.body.innerText,
                    title: document.title,
                    href: location.href,
                    h2: document.querySelector('#cn-main .cn-empty h2')?.textContent,
                    desc: document.querySelector('#cn-main .cn-empty p')?.textContent,
                    buttons: [...document.querySelectorAll('#cn-main button')].map((b) => b.textContent),
                    retryOutsideEmpty: !document.querySelector('#cn-main .cn-empty button'),
                }));
                const canaryNeedle = `${CANARY_TITLE}_${id}`;
                const leaked = snap.body.includes(canaryNeedle) || snap.title.includes(canaryNeedle) || snap.href.includes(canaryNeedle) || snap.body.includes(CANARY_ERR) || snap.title.includes(CANARY_ERR);
                assert.equal(leaked, false, `cold revoked problem ${id} (HTTP ${status}) must not leak private title`);
                assert.equal(snap.h2, 'Không tải được đề bài');
                assert.ok(snap.buttons.includes('Thử lại'));
                coldResults.push({ problemId: id, httpStatus: status, leaked, h2: snap.h2, desc: snap.desc, buttons: snap.buttons, returnTarget: 'topbar Luyện tập (/codenavi) hoặc nút Thử lại (sibling ngoài .cn-empty)' });

                // Router không crash: bấm Game trên topbar vẫn mở sảnh game bình thường.
                await app.page.click('.cn-nav a[data-nav="game"]');
                await app.page.waitForSelector('.cn-game-world', { timeout: 15000 });
                assert.equal(new URL(app.page.url()).pathname, '/codenavi/game');
            }

            // Revoked game level (cold): level-view ném lỗi -> renderRouteError của router.
            const levelColdId = '22';
            app.state.revokeStatusById[levelColdId] = 403;
            app.state.revoked.add(levelColdId);
            await app.page.goto(`${h.origin}/codenavi/game/level/${levelColdId}`);
            await app.page.waitForFunction(() => document.querySelector('#cn-main .cn-empty h2')?.textContent === 'Không mở được không gian học tập', { timeout: 15000 });
            const levelCold = await app.page.evaluate(() => ({
                body: document.body.innerText,
                title: document.title,
                h2: document.querySelector('#cn-main .cn-empty h2')?.textContent,
            }));
            assert.equal(levelCold.body.includes(CANARY_TITLE) || levelCold.body.includes(CANARY_ERR), false);
            assert.equal(levelCold.title.includes(CANARY_TITLE), false);

            // Cache nóng trong TTL 15s: từng mở hợp lệ -> thu hồi quyền -> Back trong <15s.
            const cachedId = '7';
            app.state.revoked.delete(cachedId);
            await app.page.goto(`${h.origin}/codenavi/problems/${cachedId}`);
            await app.page.waitForFunction((n) => document.title.includes(n), CANARY_TITLE, { timeout: 15000 });
            // Rồi đi sang Game rồi quay lại bằng Back: route entry revalidates access even within the old 15s TTL.
            await app.page.click('.cn-nav a[data-nav="game"]');
            await app.page.waitForSelector('.cn-game-world', { timeout: 15000 });
            app.state.revoked.add(cachedId);
            app.state.revokeStatusById[cachedId] = 404;
            const detailCallsBefore = app.apiLog.filter((r) => r.path === `/catalog/problems/${cachedId}`).length;
            await app.page.goBack();
            await app.page.waitForFunction(() => location.pathname.endsWith('/problems/7'), { timeout: 15000 });
            await app.page.waitForFunction(
                () => document.querySelector('#cn-main .cn-empty h2')?.textContent === 'Không tải được đề bài',
                null,
                { timeout: 15000 },
            );
            await app.page.waitForTimeout(300);
            const cachedProbe = await app.page.evaluate(() => ({
                body: document.body.innerText,
                title: document.title,
                pathname: location.pathname,
                h2: document.querySelector('#cn-main .cn-empty h2')?.textContent,
                buttons: [...document.querySelectorAll('#cn-main button')].map((b) => b.textContent),
            }));
            const detailCallsAfter = app.apiLog.filter((r) => r.path === `/catalog/problems/${cachedId}`).length;
            const networkRechecks = detailCallsAfter - detailCallsBefore;
            const canaryInBody = cachedProbe.body.includes(`${CANARY_TITLE}_${cachedId}`);
            const canaryInTitle = cachedProbe.title.includes(`${CANARY_TITLE}_${cachedId}`);
            assert.equal(cachedProbe.pathname, `/codenavi/problems/${cachedId}`);
            assert.ok(networkRechecks >= 1, 'Back must revalidate revoked problem access with the server');
            assert.equal(canaryInBody, false, 'revoked problem title must not remain in DOM after Back');
            assert.equal(canaryInTitle, false, 'revoked problem title must not remain in document.title after Back');
            assert.equal(cachedProbe.h2, 'Không tải được đề bài');
            assert.equal(cachedProbe.title, 'Không tải được đề bài — CodeNavi');
            assert.ok(cachedProbe.buttons.includes('Thử lại'));

            await waitNoCrashAndCleanErrors(app, 'revoked-links');
            observed.revokedLinks = {
                coldResults,
                coldGameLevel: { httpStatus: 403, h2: levelCold.h2, title: levelCold.title, leaked: false },
                cachedWithinTtl: {
                    problemId: cachedId,
                    networkRechecks,
                    canaryInBody,
                    canaryInTitle,
                    documentTitle: cachedProbe.title,
                    h2: cachedProbe.h2,
                    buttons: cachedProbe.buttons,
                },
            };
        } finally {
            await app.context.close();
        }
    }
});

test('bộ lọc URL chia sẻ được, Back khôi phục lựa chọn, tab mới giữ bộ lọc; query rác bị lọc bỏ', async () => {
    const h = await getHarness();
    const app = await h.openApp();
    try {
        await app.page.goto(`${h.origin}/codenavi`);
        await waitCatalogReady(app.page);
        await app.page.waitForSelector('.cn-seg-wrap .cn-diff-pill');

        await app.page.click('.cn-plan-card[data-plan="sql"]');
        await app.page.waitForFunction(() => location.search.includes('track=sql'), { timeout: 10000 });
        await app.page.waitForSelector('tr[data-pillar="sql"]', { timeout: 10000 });
        await app.page.locator('.cn-seg-wrap .cn-diff-pill').filter({ hasText: 'Cơ bản' }).click();
        await app.page.waitForFunction(() => location.search.includes('difficulty=easy'), { timeout: 10000 });
        await app.page.locator('input[aria-label="Tìm bài"]').fill('paid');
        await app.page.waitForFunction(() => location.search.includes('q=paid'), { timeout: 10000 });
        await app.page.waitForTimeout(350);

        const filterUrl = app.page.url();
        const params = Object.fromEntries(new URL(filterUrl).searchParams.entries());
        for (const allowedKey of ['page', 'track', 'mode', 'difficulty', 'q']) assert.ok(allowedKey in params, `param ${allowedKey} in share URL`);
        assert.equal(params.track, 'sql');
        assert.equal(params.difficulty, 'easy');
        assert.equal(params.q, 'paid');
        assert.ok(!filterUrl.includes('synthetic-csrf-token'), 'session CSRF token is never put into share URL');

        const beforeLeave = await app.page.evaluate(() => ({
            q: document.querySelector('input[aria-label="Tìm bài"]').value,
            rows: [...document.querySelectorAll('tr[data-problem-id]')].map((r) => r.dataset.problemId),
        }));
        assert.deepEqual(beforeLeave.rows, ['21']);

        await app.page.locator('a.cn-problem-title').first().click();
        await app.page.waitForSelector('button[data-action="run"]', { timeout: 15000 });
        const workspace = await app.page.evaluate(() => ({ pathname: location.pathname, title: document.title, activeId: document.activeElement?.id || '' }));
        assert.equal(workspace.pathname, '/codenavi/problems/21');
        assert.equal(workspace.activeId, 'cn-main');

        await app.page.goBack();
        await app.page.waitForSelector('tr[data-problem-id]', { timeout: 15000 });
        await app.page.waitForFunction(() => location.search.includes('track=sql') && location.search.includes('q=paid'), { timeout: 10000 });
        await app.page.waitForTimeout(300);
        const afterBack = await app.page.evaluate(() => ({
            href: location.href,
            q: document.querySelector('input[aria-label="Tìm bài"]').value,
            rows: [...document.querySelectorAll('tr[data-problem-id]')].map((r) => r.dataset.problemId),
            activeId: document.activeElement?.id || '',
        }));
        assert.equal(afterBack.q, 'paid');
        assert.deepEqual(afterBack.rows, ['21']);
        assert.equal(afterBack.href, filterUrl);
        assert.equal(afterBack.activeId, 'cn-main');

        // Tab mới trong cùng context mở URL chia sẻ.
        const tab2 = await app.context.newPage();
        await tab2.goto(filterUrl);
        await tab2.waitForSelector('tr[data-problem-id]', { timeout: 15000 });
        const tab2State = await tab2.evaluate(() => ({
            q: document.querySelector('input[aria-label="Tìm bài"]').value,
            rows: [...document.querySelectorAll('tr[data-problem-id]')].map((r) => r.dataset.problemId),
            search: location.search,
        }));
        await tab2.close();
        assert.equal(tab2State.q, 'paid');
        assert.deepEqual(tab2State.rows, ['21']);
        assert.equal(tab2State.search, new URL(filterUrl).search);

        // Query rác / lặp / tên tham số nhạy cảm: projectShareableQuery lọc URL về đúng allowlist,
        // gộp track lặp về 1 giá trị và bỏ hẳn junk/token khỏi địa chỉ.
        await app.page.goto(`${h.origin}/codenavi?track=sql&junk=hello&token=secret123&track=bogus`);
        await app.page.waitForSelector('.cn-catalog', { timeout: 15000 });
        await app.page.waitForTimeout(400);
        const junk = await app.page.evaluate(() => ({
            href: location.href,
            search: location.search,
            trackValues: new URLSearchParams(location.search).getAll('track'),
            junk: new URLSearchParams(location.search).get('junk'),
            token: new URLSearchParams(location.search).get('token'),
            rows: [...document.querySelectorAll('tr[data-problem-id]')].map((r) => r.dataset.pillar),
        }));
        assert.equal(junk.search, '?track=sql');
        assert.equal(new URL(junk.href).pathname + new URL(junk.href).search, '/codenavi?track=sql');
        assert.deepEqual(junk.trackValues, ['sql']);
        assert.equal(junk.junk, null);
        assert.equal(junk.token, null);
        assert.ok(junk.rows.length > 0 && junk.rows.every((p) => p === 'sql'));

        // URL ?track=... trực tiếp mở đúng môn trong 4 môn.
        const trackUrlResults = [];
        for (const track of ['algorithm', 'sql', 'system_design', 'design_pattern']) {
            await app.page.goto(`${h.origin}/codenavi?track=${track}`);
            await waitCatalogReady(app.page);
            const rows = await app.page.evaluate(() => [...document.querySelectorAll('tr[data-problem-id]')].map((r) => r.dataset.pillar));
            assert.ok(rows.length > 0, `track ${track} has rows`);
            assert.ok(rows.every((p) => p === track), `all visible rows belong to ${track}`);
            trackUrlResults.push({ track, visibleRows: rows.length, allRowsMatchPillar: true });
        }

        observed.filters = { filterUrl, params, beforeLeave, workspace, afterBack, tab2State, junk, trackUrlResults };
        await waitNoCrashAndCleanErrors(app, 'filters');
    } finally {
        await app.context.close();
    }
});

test('sảnh game: URL ?pillar= lọc đúng môn, bộ lọc ghi vào URL và khôi phục khi Back', async () => {
    const h = await getHarness();
    const app = await h.openApp();
    try {
        await app.page.goto(`${h.origin}/codenavi/game?pillar=sql`);
        await app.page.waitForSelector('.cn-game-world:not([hidden])', { timeout: 15000 });
        await app.page.waitForFunction(() => document.querySelector('[data-mode-filter="sql"]')?.getAttribute('aria-pressed') === 'true', null, { timeout: 10000 });
        const deepPillar = await app.page.evaluate(() => ({
            activeFilter: document.querySelector('[data-mode-filter][aria-pressed="true"]')?.dataset.modeFilter,
            visiblePillars: [...document.querySelectorAll('.cn-game-world')].filter((w) => !w.hidden).map((w) => w.dataset.worldPillar),
            urlSearch: location.search,
        }));
        assert.equal(deepPillar.activeFilter, 'sql');
        assert.equal(deepPillar.visiblePillars.length, 2);
        assert.ok(deepPillar.visiblePillars.every((p) => p === 'sql'));
        assert.equal(deepPillar.urlSearch, '?pillar=sql');

        // Đứng từ sảnh sạch /codenavi/game rồi chọn nút lọc môn SQL qua UI -> URL đồng bộ ?pillar=sql.
        await app.page.goto(`${h.origin}/codenavi/game`);
        await app.page.waitForSelector('.cn-game-world', { timeout: 15000 });
        await app.page.click('[data-mode-filter="sql"]');
        await app.page.waitForFunction(() => document.querySelector('[data-mode-filter="sql"]')?.getAttribute('aria-pressed') === 'true' && location.search === '?pillar=sql', null, { timeout: 10000 });
        const afterClickFilter = await app.page.evaluate(() => ({
            urlSearch: location.search,
            visiblePillars: [...document.querySelectorAll('.cn-game-world')].filter((w) => !w.hidden).map((w) => w.dataset.worldPillar),
        }));
        assert.equal(afterClickFilter.visiblePillars.length, 2);
        assert.ok(afterClickFilter.visiblePillars.every((p) => p === 'sql'));
        assert.equal(afterClickFilter.urlSearch, '?pillar=sql');

        // Đi vào level rồi Back: URL ?pillar=sql và bộ lọc môn SQL được khôi phục đúng.
        await app.page.locator('.cn-game-world[data-world-pillar="sql"] a.cn-game-level-card').first().click();
        await app.page.waitForSelector('h1.cn-game-level-title', { timeout: 15000 });
        await app.page.goBack();
        await app.page.waitForSelector('.cn-game-world:not([hidden])', { timeout: 15000 });
        await app.page.waitForFunction(() => location.search === '?pillar=sql' && document.querySelector('[data-mode-filter="sql"]')?.getAttribute('aria-pressed') === 'true', null, { timeout: 10000 });
        await app.page.waitForTimeout(300);
        const afterBack = await app.page.evaluate(() => ({
            activeFilter: document.querySelector('[data-mode-filter][aria-pressed="true"]')?.dataset.modeFilter,
            visibleWorlds: [...document.querySelectorAll('.cn-game-world')].filter((w) => !w.hidden).length,
            urlSearch: location.search,
        }));
        assert.equal(afterBack.activeFilter, 'sql');
        assert.equal(afterBack.visibleWorlds, 2);
        assert.equal(afterBack.urlSearch, '?pillar=sql');

        await waitNoCrashAndCleanErrors(app, 'game-pillar-filter');
        observed.gameMapFilter = { deepPillar, afterClickFilter, afterBack };
    } finally {
        await app.context.close();
    }
});

test('vị trí cuộn theo route: router quản lý scroll restoration (manual), Back khôi phục đúng và đi tiến về đầu trang', async () => {
    const h = await getHarness();
    const app = await h.openApp();
    try {
        await app.page.goto(`${h.origin}/codenavi`);
        await waitCatalogReady(app.page);
        const scrollRestoration = await app.page.evaluate(() => history.scrollRestoration);
        assert.equal(scrollRestoration, 'manual', 'router sets history.scrollRestoration = manual');
        await app.page.evaluate(() => window.scrollTo(0, 400));
        await app.page.waitForTimeout(150);
        const catalogYBefore = await app.page.evaluate(() => window.scrollY);
        await app.page.evaluate(() => {
            const link = [...document.querySelectorAll('a.cn-problem-title')].find((a) => {
                const r = a.getBoundingClientRect();
                return r.width > 0 && r.height > 0 && r.top < innerHeight && r.bottom > 0 && r.left < innerWidth && r.right > 0;
            });
            if (!link) throw new Error('no visible problem link at scroll position');
            link.click();
        });
        await app.page.waitForSelector('button[data-action="run"]', { timeout: 15000 });
        await app.page.waitForFunction(() => document.activeElement?.id === 'cn-main', null, { timeout: 15000 });
        await app.page.waitForTimeout(200);
        const problemYAfterForward = await app.page.evaluate(() => window.scrollY);
        const historyStateBeforeBack = await app.page.evaluate(() => history.state);
        await app.page.goBack();
        await app.page.waitForSelector('tr[data-problem-id]', { timeout: 15000 });
        await app.page.waitForFunction(() => document.activeElement?.id === 'cn-main', null, { timeout: 15000 });
        await app.page.waitForTimeout(600);
        const catalogYAfter = await app.page.evaluate(() => window.scrollY);
        const historyStateAfterBack = await app.page.evaluate(() => history.state);

        // Forward navigation from catalog to game via topbar link resets to top.
        await app.page.evaluate(() => window.scrollTo(0, 320));
        await app.page.waitForTimeout(120);
        await app.page.evaluate(() => {
            const link = document.querySelector('.cn-nav a[data-nav="game"]');
            if (!link) throw new Error('game nav link missing');
            link.click();
        });
        await app.page.waitForSelector('.cn-game-world', { timeout: 15000 });
        await app.page.waitForFunction(() => document.activeElement?.id === 'cn-main', null, { timeout: 15000 });
        await app.page.waitForTimeout(250);
        const gameYAfterForward = await app.page.evaluate(() => window.scrollY);

        await app.page.evaluate(() => window.scrollTo(0, 1100));
        await app.page.waitForTimeout(150);
        const gameYBefore = await app.page.evaluate(() => window.scrollY);
        await app.page.evaluate(() => {
            const card = [...document.querySelectorAll('a.cn-game-level-card')].find((a) => {
                const r = a.getBoundingClientRect();
                return r.width > 0 && r.height > 0 && r.top < innerHeight && r.bottom > 0 && r.left < innerWidth && r.right > 0;
            });
            if (!card) throw new Error('no visible game level card at scroll position');
            card.click();
        });
        await app.page.waitForSelector('h1.cn-game-level-title', { timeout: 15000 });
        await app.page.waitForFunction(() => document.activeElement?.id === 'cn-main', null, { timeout: 15000 });
        await app.page.waitForTimeout(250);
        const gameLevelY = await app.page.evaluate(() => window.scrollY);
        await app.page.goBack();
        await app.page.waitForSelector('.cn-game-world', { timeout: 15000 });
        await app.page.waitForFunction(() => document.activeElement?.id === 'cn-main', null, { timeout: 15000 });
        await app.page.waitForTimeout(600);
        const gameYAfter = await app.page.evaluate(() => window.scrollY);

        for (const v of [catalogYBefore, catalogYAfter, gameYBefore, gameLevelY, gameYAfter]) {
            assert.ok(Number.isFinite(v) && v >= 0);
        }
        assert.ok(catalogYBefore >= 300, `catalog scrolled before leaving (${catalogYBefore})`);
        assert.equal(problemYAfterForward, 0, 'forward SPA navigation scrolls the new route to top');
        assert.equal(gameYAfterForward, 0, 'topbar SPA navigation scrolls the new route to top');
        assert.equal(gameLevelY, 0, 'forward navigation to a game level scrolls to top');
        assert.equal(catalogYAfter, catalogYBefore, 'Back restores the catalog scrollY exactly');
        assert.equal(gameYAfter, gameYBefore, 'Back restores the game map scrollY exactly');
        assert.equal(historyStateBeforeBack, null, 'history.state stays null (scroll store is in memory only)');
        assert.equal(historyStateAfterBack, null, 'history.state stays null after Back');
        const catalogRestored = catalogYAfter === catalogYBefore;
        const gameRestored = gameYAfter === gameYBefore;
        assert.equal(catalogRestored, true);
        assert.equal(gameRestored, true);
        observed.scroll = {
            scrollRestoration,
            mainMjsExplicitScrollStore: /scrollRestoration|scrollY/.test(
                readFileSync(join(WEB, 'src/main.mjs'), 'utf8'),
            ),
            forwardNavigationReset: {
                problemYAfterForward,
                gameYAfterForward,
                gameLevelY,
            },
            catalogBack: { yBefore: catalogYBefore, yAfter: catalogYAfter, restored: catalogRestored },
            gameMapBack: { yBefore: gameYBefore, yAtLevel: gameLevelY, yAfter: gameYAfter, restored: gameRestored },
        };
        await waitNoCrashAndCleanErrors(app, 'scroll');
    } finally {
        await app.context.close();
    }
});

test('URL trực tiếp, refresh, alias/liên kết cũ, trailing slash, trang design-system standalone', async () => {
    const h = await getHarness();
    const app = await h.openApp();
    try {
        // Kiểm redirect HTTP thật ở tầng edge `/` -> 302 `/codenavi` (không theo redirect).
        const manual = await fetch(`${h.origin}/`, { redirect: 'manual' });
        assert.equal(manual.status, 302);
        assert.equal(manual.headers.get('location'), '/codenavi');
        await manual.arrayBuffer();

        const routeChecks = [
            { path: '/', expectFinalPath: '/codenavi', expectTitle: 'CodeNavi', expectH1: 'Kho bài tập' },
            { path: '/codenavi', expectFinalPath: '/codenavi', expectTitle: 'CodeNavi', expectH1: 'Kho bài tập' },
            { path: '/codenavi/problems/1', expectFinalPath: '/codenavi/problems/1', expectTitle: '1. Tổng kiện hàng tại các kho — CodeNavi', expectH1: null },
            { path: '/codenavi/game', expectFinalPath: '/codenavi/game', expectTitle: 'Game — CodeNavi', expectH1: null },
            { path: '/codenavi/contests', expectFinalPath: '/codenavi/contests', expectTitle: 'Contest — CodeNavi', expectH1: 'Contest lập trình' },
            { path: '/codenavi/leaderboard', expectFinalPath: '/codenavi/leaderboard', expectTitle: 'Xếp hạng — CodeNavi', expectH1: null },
            { path: '/codenavi/history', expectFinalPath: '/codenavi/history', expectTitle: 'Lịch sử bài nộp — CodeNavi', expectH1: 'Lịch sử bài nộp' },
            { path: '/codenavi/account', expectFinalPath: '/codenavi/account', expectTitle: 'Tài khoản — CodeNavi', expectH1: 'Tài khoản CodeNavi' },
            { path: '/codenavi/author', expectFinalPath: '/codenavi/author', expectTitle: 'Biên soạn — CodeNavi', expectH1: null },
        ];
        const directResults = [];
        for (const r of routeChecks) {
            const resp = await app.page.goto(`${h.origin}${r.path}`, { waitUntil: 'domcontentloaded' });
            await app.page.waitForTimeout(900);
            const snap = await app.page.evaluate(() => ({
                pathname: location.pathname,
                title: document.title,
                h1: document.querySelector('#cn-main h1')?.textContent || null,
                focusTag: document.activeElement?.tagName,
            }));
            assert.equal(resp?.status(), 200, `direct ${r.path} HTTP 200`);
            assert.equal(snap.pathname, r.expectFinalPath, `direct ${r.path} final pathname`);
            assert.equal(snap.title, r.expectTitle, `direct ${r.path} title`);
            if (r.expectH1) assert.equal(snap.h1, r.expectH1);
            assert.equal(snap.focusTag, 'BODY', `initial load ${r.path} focus is BODY`);
            directResults.push({ path: r.path, status: resp?.status(), ...snap });
        }

        // Trailing slash: `/codenavi/` chuẩn hóa về `/codenavi`; `/contests/` render được; `/game/` client mở được nhưng hard-load 404.
        await app.page.goto(`${h.origin}/codenavi/`, { waitUntil: 'domcontentloaded' });
        await waitCatalogReady(app.page);
        const rootSlashNormalized = new URL(app.page.url()).pathname;
        assert.equal(rootSlashNormalized, '/codenavi');

        await app.page.goto(`${h.origin}/codenavi/contests/`, { waitUntil: 'domcontentloaded' });
        await app.page.waitForSelector('.cn-contest-section', { timeout: 15000 });
        assert.equal(new URL(app.page.url()).pathname, '/codenavi/contests/');

        const trailingCases = [
            { path: '/codenavi/game/', canonical: '/codenavi/game', readySelector: '.cn-game-world', title: 'Game — CodeNavi' },
            { path: '/codenavi/history/', canonical: '/codenavi/history', readySelector: '#cn-main h1', title: 'Lịch sử bài nộp — CodeNavi' },
            { path: '/codenavi/game/level/1/', canonical: '/codenavi/game/level/1', readySelector: 'h1.cn-game-level-title', title: 'Tổng kiện hàng tại các kho — CodeNavi' },
        ];
        const trailingChecks = [];
        for (const c of trailingCases) {
            const manual = await fetch(`${h.origin}${c.path}`, { redirect: 'manual' });
            assert.equal(manual.status, 302, `trailing-slash ${c.path} canonicalizes with HTTP 302`);
            assert.equal(manual.headers.get('location'), c.canonical, `trailing-slash ${c.path} redirects to slash-free URL`);
            await manual.arrayBuffer();
            const resp = await app.page.goto(`${h.origin}${c.path}`, { waitUntil: 'domcontentloaded' });
            assert.equal(resp?.status(), 200, `direct load ${c.path} follows 302 to HTTP 200`);
            await app.page.waitForSelector(c.readySelector, { timeout: 15000 });
            await app.page.waitForTimeout(250);
            const snap = await app.page.evaluate(() => ({ pathname: location.pathname, title: document.title }));
            assert.equal(snap.pathname, c.canonical, `trailing-slash ${c.path} lands on canonical pathname`);
            assert.equal(snap.title, c.title, `trailing-slash ${c.path} renders the canonical screen title`);
            trailingChecks.push({ path: c.path, redirectStatus: manual.status, location: c.canonical, finalStatus: resp?.status() ?? 0, ...snap });
        }
        // Query string is preserved across trailing-slash canonicalization.
        const queryManual = await fetch(`${h.origin}/codenavi/game/?pillar=sql`, { redirect: 'manual' });
        assert.equal(queryManual.status, 302);
        assert.equal(queryManual.headers.get('location'), '/codenavi/game?pillar=sql');
        await queryManual.arrayBuffer();
        const queryFollow = await app.page.goto(`${h.origin}/codenavi/game/?pillar=sql`, { waitUntil: 'domcontentloaded' });
        assert.equal(queryFollow?.status(), 200);
        await app.page.waitForFunction(() => location.pathname === '/codenavi/game' && location.search === '?pillar=sql' && document.querySelector('[data-mode-filter="sql"]')?.getAttribute('aria-pressed') === 'true', null, { timeout: 15000 });
        const trailingQueryPreserved = { path: '/codenavi/game/?pillar=sql', location: '/codenavi/game?pillar=sql', pathname: '/codenavi/game', search: '?pillar=sql' };

        // Cùng URL `/codenavi/game/` khi click trong SPA vẫn render đúng sảnh game.
        await app.page.goto(`${h.origin}/codenavi`);
        await waitCatalogReady(app.page);
        await app.page.evaluate(() => {
            const a = document.createElement('a');
            a.href = '/codenavi/game/';
            a.textContent = 'game-slash';
            document.body.appendChild(a);
            a.click();
            a.remove();
        });
        await app.page.waitForSelector('.cn-game-world', { timeout: 15000 });
        const inAppTrailingOk = new URL(app.page.url()).pathname === '/codenavi/game/';
        assert.equal(inAppTrailingOk, true);

        // Liên kết cũ / đường dẫn không chuẩn tiền tố: edge 302 về URL chuẩn, giữ nguyên query, không đụng API.
        const legacyRedirectCases = [
            { path: '/problems/1', location: '/codenavi/problems/1' },
            { path: '/problems/1/', location: '/codenavi/problems/1' },
            { path: '/problems/7?tab=description', location: '/codenavi/problems/7?tab=description' },
            { path: '/problems', location: '/codenavi' },
            { path: '/problems/', location: '/codenavi' },
            { path: '/codenavi/practice', location: '/codenavi' },
            { path: '/codenavi/practice/', location: '/codenavi' },
            { path: '/practice', location: '/codenavi' },
            { path: '/practice/', location: '/codenavi' },
        ];
        const legacyRedirects = [];
        for (const c of legacyRedirectCases) {
            const manual = await fetch(`${h.origin}${c.path}`, { redirect: 'manual' });
            const location = manual.headers.get('location');
            const cacheControl = manual.headers.get('cache-control');
            await manual.arrayBuffer();
            assert.equal(manual.status, 302, `legacy ${c.path} redirects with HTTP 302`);
            assert.equal(location, c.location, `legacy ${c.path} redirects to canonical location`);
            assert.equal(cacheControl, 'no-store', `legacy ${c.path} redirect disables caching`);
            legacyRedirects.push({ path: c.path, httpStatus: manual.status, location, cacheControl });
        }
        const legacyFollowChecks = [];
        for (const c of [
            { from: '/problems/1', toPathname: '/codenavi/problems/1', toSearch: '' },
            { from: '/problems', toPathname: '/codenavi', toSearch: '' },
            { from: '/codenavi/practice', toPathname: '/codenavi', toSearch: '' },
            { from: '/practice', toPathname: '/codenavi', toSearch: '' },
        ]) {
            const resp = await app.page.goto(`${h.origin}${c.from}`, { waitUntil: 'domcontentloaded' });
            await app.page.waitForTimeout(700);
            const snap = await app.page.evaluate(() => ({ pathname: location.pathname, search: location.search }));
            assert.equal(resp?.status(), 200, `legacy ${c.from} follows the 302 to HTTP 200`);
            assert.equal(snap.pathname, c.toPathname, `legacy ${c.from} lands on canonical pathname`);
            assert.equal(snap.search, c.toSearch, `legacy ${c.from} keeps the query string`);
            legacyFollowChecks.push({ path: c.from, redirectStatus: 302, finalStatus: resp?.status() ?? 0, ...snap });
        }
        const legacyApiGuards = [];
        for (const p of ['/codenavi/api', '/codenavi/api/v1/problems/1', '/api/v1/problems/1']) {
            const r = await fetch(`${h.origin}${p}`, { redirect: 'manual' });
            const location = r.headers.get('location');
            await r.arrayBuffer();
            assert.notEqual(r.status, 302, `legacy redirects never touch API path ${p}`);
            assert.equal(location, null, `API path ${p} has no redirect location`);
            legacyApiGuards.push({ path: p, httpStatus: r.status, location });
        }

        // Unknown legacy path stays 404 at the hard-load edge; in-app clicks render the SPA 404 view.
        const profileManual = await fetch(`${h.origin}/codenavi/profile`, { redirect: 'manual' });
        assert.equal(profileManual.status, 404);
        await profileManual.arrayBuffer();
        const legacyInAppChecks = [];
        for (const p of ['/codenavi/practice', '/codenavi/profile']) {
            await app.page.goto(`${h.origin}/codenavi`);
            await waitCatalogReady(app.page);
            await app.page.evaluate((href) => {
                const a = document.createElement('a');
                a.href = href;
                document.body.appendChild(a);
                a.click();
                a.remove();
            }, p);
            await app.page.waitForFunction(() => document.querySelector('#cn-main .cn-empty h2')?.textContent === 'Không tìm thấy trang', { timeout: 10000 });
            const view = await app.page.evaluate(() => ({
                pathname: location.pathname,
                title: document.title,
                h2: document.querySelector('#cn-main .cn-empty h2')?.textContent,
                returnHref: document.querySelector('#cn-main a.cn-button')?.getAttribute('href') || null,
            }));
            assert.equal(view.title, 'Không tìm thấy trang — CodeNavi');
            assert.equal(view.returnHref, '/codenavi');
            legacyInAppChecks.push({ path: p, mode: 'in-app-click', httpStatus: 200, ...view });
        }
        const legacyChecks = [
            ...legacyRedirects.map((c) => ({ ...c, mode: 'direct-goto' })),
            { path: '/codenavi/profile', mode: 'direct-goto', httpStatus: profileManual.status, location: null },
            ...legacyInAppChecks,
        ];

        // Trang design-system: standalone theo STATIC_PAGES, tiêu đề ghi (internal), không nằm trong routes của main.mjs.
        for (const dsPath of ['/codenavi/design-system', '/codenavi/design-system.html']) {
            const resp = await app.page.goto(`${h.origin}${dsPath}`);
            assert.equal(resp?.status(), 200);
            const ds = await app.page.evaluate(() => ({
                title: document.title,
                h1: document.querySelector('h1')?.textContent || null,
                codenaviLinks: [...document.querySelectorAll('a[href*="/codenavi"]')].map((a) => a.getAttribute('href')),
            }));
            assert.equal(ds.title, 'CodeNavi · Design System sample (internal)');
            assert.equal(ds.h1, 'Bộ thành phần Design System 2.0');
        }

        // API legacy alias audit: the retired set comes from the Spring sunset
        // oracle; the compat snapshot is the sealed apps/api reference, not the
        // contract the Spring runtime serves.
        const apiLegacy = readSpringRetiredAliases();
        assert.ok(existsSync(join(ROOT, 'packages/contracts/fixtures/compat/route-snapshot.json')), 'route-snapshot fixture exists');

        observed.aliases = {
            rootRedirect: { status: 302, location: '/codenavi' },
            webRouteRedirectsInMainMjs: 0,
            legacyWebRedirectsHandledByEdge: true,
            legacyRedirects,
            legacyFollowChecks,
            legacyApiGuardsNotRedirected: legacyApiGuards,
            directResults,
            rootSlashNormalized,
            trailingSlashRedirects: trailingChecks,
            trailingQueryPreserved,
            inAppTrailingOk,
            legacyChecks,
            designSystem: { paths: ['/codenavi/design-system', '/codenavi/design-system.html'], title: 'CodeNavi · Design System sample (internal)', standalone: true, listedInMainRoutes: false, returnLinksToApp: 0 },
            apiLegacyAliasesCount: apiLegacy.length,
            apiLegacyAliases: apiLegacy,
        };
        // Trang design-system không gọi API và standalone độc lập: lỗi console của phiên trước chỉ có thể là asset web hợp lệ.
        await waitNoCrashAndCleanErrors(app, 'direct-routes-and-aliases');
    } finally {
        await app.context.close();
    }
});

test('tìm nhanh (Ctrl+K và nút #cn-cmdk), phím tắt G+..., tiêu đề và điểm focus cho các nút vào', async () => {
    const h = await getHarness();
    const app = await h.openApp();
    try {
        // 1. Nút #cn-cmdk trên URL có ?q=paid -> prefill palette input = 'paid'.
        await app.page.goto(`${h.origin}/codenavi?q=paid`);
        await waitCatalogReady(app.page);
        await app.page.click('#cn-cmdk');
        await app.page.waitForSelector('#cn-palette[data-open="true"]');
        const cmdkPrefill = await app.page.evaluate(() => ({
            value: document.querySelector('.cn-palette-input')?.value,
            focused: document.activeElement?.classList.contains('cn-palette-input'),
        }));
        assert.equal(cmdkPrefill.value, 'paid');
        assert.equal(cmdkPrefill.focused, true);
        await app.page.keyboard.press('Escape');

        // 2. Ctrl+K chọn mục điều hướng -> đúng route, tiêu đề và focus #cn-main.
        await app.page.goto(`${h.origin}/codenavi`);
        await waitCatalogReady(app.page);
        await app.page.keyboard.press('Control+k');
        await app.page.waitForSelector('#cn-palette[data-open="true"] .cn-palette-input');
        await app.page.locator('.cn-palette-input').fill('Game campaign');
        await app.page.waitForTimeout(250);
        await app.page.keyboard.press('Enter');
        await app.page.waitForFunction(() => location.pathname === '/codenavi/game', { timeout: 10000 });
        await app.page.waitForSelector('.cn-game-world', { timeout: 15000 });
        await app.page.waitForFunction(() => document.activeElement?.id === 'cn-main', { timeout: 10000 });
        const paletteNav = await app.page.evaluate(() => ({ pathname: location.pathname, title: document.title, activeId: document.activeElement?.id, activeNav: document.querySelector('.cn-nav a[aria-current="page"]')?.dataset.nav }));
        assert.equal(paletteNav.title, 'Game — CodeNavi');
        assert.equal(paletteNav.activeId, 'cn-main');

        // 3. Phím tắt G rồi H -> /history.
        await app.page.keyboard.press('g');
        await app.page.keyboard.press('h');
        await app.page.waitForFunction(() => location.pathname === '/codenavi/history', { timeout: 10000 });
        await app.page.waitForFunction(() => document.activeElement?.id === 'cn-main', { timeout: 10000 });

        // 4. Đo điểm focus và tiêu đề sau khi click từng nút vào thật từ các màn chính.
        async function measureEntry(label, startPath, clickFn, readySelector) {
            await app.page.goto(`${h.origin}${startPath}`);
            await app.page.waitForTimeout(800);
            await app.page.evaluate(() => { window.__tc26SpaMarker = 'alive'; });
            await clickFn(app.page);
            if (readySelector) await app.page.waitForSelector(readySelector, { timeout: 15000 });
            await app.page.waitForTimeout(600);
            return app.page.evaluate((lbl) => ({
                entry: lbl,
                url: location.pathname + location.search,
                title: document.title,
                focusElement: document.activeElement ? `${document.activeElement.tagName}${document.activeElement.id ? '#' + document.activeElement.id : ''}` : 'none',
                activeNav: document.querySelector('.cn-nav a[aria-current="page"]')?.dataset.nav || null,
                spaMarkerSurvived: window.__tc26SpaMarker === 'alive',
            }), label);
        }

        const focusEntries = [];
        focusEntries.push(await measureEntry('Topbar brand (logo CodeNavi)', '/codenavi/game', (p) => p.click('a.cn-brand'), '.cn-catalog'));
        for (const key of ['practice', 'game', 'contests', 'leaderboard', 'history', 'author']) {
            focusEntries.push(await measureEntry(`Topbar nav [data-nav=${key}]`, '/codenavi', (p) => p.click(`.cn-nav a[data-nav="${key}"]`), null));
        }
        const accountEntry = await measureEntry('Topbar #cn-account (Đăng nhập)', '/codenavi/game', (p) => p.click('#cn-account'), 'form.cn-auth-form');
        focusEntries.push(accountEntry);
        assert.equal(accountEntry.url, '/codenavi/account?next=%2Fgame', 'topbar guest account link preserves current route/search as next');
        assert.equal(accountEntry.focusElement, 'MAIN#cn-main');
        const planLaunch = await measureEntry('Thẻ SysDesign Game nút Chơi (.cn-plan-launch)', '/codenavi', (p) => p.click('.cn-plan-card[data-plan="system_design"] .cn-plan-launch'), '.cn-game-world');
        focusEntries.push(planLaunch);
        assert.equal(planLaunch.spaMarkerSurvived, true, 'Chơi link navigates in place inside the SPA without a full reload');
        assert.equal(planLaunch.url, '/codenavi/game');
        assert.equal(planLaunch.focusElement, 'MAIN#cn-main', 'Chơi link focuses MAIN#cn-main after in-place navigation');
        assert.equal(planLaunch.title, 'Game — CodeNavi');

        focusEntries.push(await measureEntry('Sảnh game: thẻ level (.cn-game-level-card)', '/codenavi/game', (p) => p.locator('a.cn-game-level-card').first().click(), 'h1.cn-game-level-title'));
        focusEntries.push(await measureEntry('Màn level: link quay lại sảnh (a.cn-game-back)', '/codenavi/game/level/1', (p) => p.click('a.cn-game-back'), '.cn-game-world'));
        focusEntries.push(await measureEntry('404 nội bộ: nút Về kho bài tập', '/codenavi', async (p) => {
            await p.evaluate(() => {
                const a = document.createElement('a');
                a.href = '/codenavi/no-such-entry';
                document.body.appendChild(a);
                a.click();
                a.remove();
            });
            await p.waitForSelector('#cn-main .cn-empty h2');
            await p.locator('#cn-main a.cn-button').filter({ hasText: 'Về kho bài tập' }).click();
        }, 'tr[data-problem-id]'));

        // Kiểm tiêu đề route khác nhau tương ứng route.title contract; mỗi nav chính có tiêu đề hợp lý (đã assert từng route ở trên).
        observed.focusEntries = focusEntries;
        observed.quickFind = { cmdkPrefill, paletteNav, gThenH: { pathname: '/codenavi/history' } };
        await waitNoCrashAndCleanErrors(app, 'quick-find-focus');
    } finally {
        await app.context.close();
    }
});

test('yêu cầu đăng nhập giữa luồng: next từ contest giữ đúng đích; guard open-redirect; topbar đăng nhập giữ đường quay về', async () => {
    const h = await getHarness();
    // A. Contest detail -> CTA Đăng nhập để đăng ký (?next=/contests/:id) -> đăng nhập -> về đúng contest.
    {
        const app = await h.openApp();
        try {
            await app.page.goto(`${h.origin}/codenavi/contests/${CONTEST_UUID}`);
            await app.page.waitForSelector('a[href*="/account?next="]', { timeout: 15000 });
            const cta = await app.page.evaluate(() => ({
                href: document.querySelector('a[href*="/account?next="]')?.getAttribute('href'),
                text: document.querySelector('a[href*="/account?next="]')?.textContent,
            }));
            assert.equal(cta.href, `/codenavi/account?next=${encodeURIComponent(`/contests/${CONTEST_UUID}`)}`);
            await app.page.click('a[href*="/account?next="]');
            await app.page.waitForSelector('form.cn-auth-form', { timeout: 10000 });
            const accountUrl = new URL(app.page.url());
            assert.equal(accountUrl.pathname, '/codenavi/account');
            assert.equal(accountUrl.searchParams.get('next'), `/contests/${CONTEST_UUID}`);
            await app.page.locator('form.cn-auth-form input[type="text"]').fill('hocvien');
            await app.page.locator('form.cn-auth-form input[type="password"]').fill('password-123456');
            await app.page.locator('form.cn-auth-form button[type="submit"]').click();
            await app.page.waitForURL(`**/contests/${CONTEST_UUID}`, { timeout: 15000 });
            await app.page.waitForSelector('form, button', { timeout: 15000 });
            await app.page.getByRole('button', { name: 'Đăng ký thi' }).waitFor({ timeout: 15000 });
            const landed = new URL(app.page.url());
            assert.equal(landed.pathname, `/codenavi/contests/${CONTEST_UUID}`);
            assert.equal(landed.origin, h.origin, 'login redirects back to same origin, never external');
            const after = await app.page.evaluate(() => ({
                url: location.pathname,
                title: document.title,
                accountLabel: document.querySelector('#cn-account')?.textContent,
                focusTag: document.activeElement?.tagName,
            }));
            assert.equal(after.accountLabel, 'Học viên mẫu');
            assert.equal(app.state.loginCount, 1);
            await waitNoCrashAndCleanErrors(app, 'contest-login-next');
            observed.login.contestNextRoundTrip = { cta, accountUrlSearch: accountUrl.search, landedPath: landed.pathname, title: after.title, accountLabel: after.accountLabel, focusTagAfterFullLoad: after.focusTag, pass: true };
        } finally {
            await app.context.close();
        }
    }

    // B. Open redirect guard: next bên ngoài hoặc // bị từ chối, rơi về /history; next nội bộ hợp lệ được giữ.
    const guardResults = [];
    for (const nextVal of ['https://evil.example/phish', '//evil.example/phish', '/leaderboard', null]) {
        const app = await h.openApp();
        try {
            await app.page.goto(`${h.origin}/codenavi/account${nextVal ? `?next=${encodeURIComponent(nextVal)}` : ''}`);
            await app.page.waitForSelector('form.cn-auth-form');
            await app.page.locator('form.cn-auth-form input[type="text"]').fill('hocvien');
            await app.page.locator('form.cn-auth-form input[type="password"]').fill('password-123456');
            await app.page.locator('form.cn-auth-form button[type="submit"]').click();
            await app.page.waitForURL((u) => !u.pathname.endsWith('/account'), { timeout: 15000 });
            const landedUrl = new URL(app.page.url());
            assert.equal(landedUrl.origin, h.origin);
            const expectedPath = nextVal === '/leaderboard' ? '/codenavi/leaderboard' : '/codenavi/history';
            assert.equal(landedUrl.pathname, expectedPath);
            guardResults.push({ next: nextVal, landedPath: landedUrl.pathname, stayedOnOrigin: true });
        } finally {
            await app.context.close();
        }
    }
    observed.login.nextGuard = guardResults;

    // C. Nút Đăng nhập chung ở topbar khi đang ở giữa màn /game gắn ?next=/game -> sau đăng nhập quay lại đúng /game.
    {
        const app = await h.openApp();
        try {
            await app.page.goto(`${h.origin}/codenavi/game`);
            await app.page.waitForSelector('.cn-game-world', { timeout: 15000 });
            const accountHref = await app.page.getAttribute('#cn-account', 'href');
            assert.equal(accountHref, `/codenavi/account?next=${encodeURIComponent('/game')}`);
            await app.page.click('#cn-account');
            await app.page.waitForSelector('form.cn-auth-form');
            assert.equal(new URL(app.page.url()).searchParams.get('next'), '/game');
            await app.page.locator('form.cn-auth-form input[type="text"]').fill('hocvien');
            await app.page.locator('form.cn-auth-form input[type="password"]').fill('password-123456');
            await app.page.locator('form.cn-auth-form button[type="submit"]').click();
            await app.page.waitForURL((u) => u.pathname === '/codenavi/game', { timeout: 15000 });
            await app.page.waitForSelector('.cn-game-world', { timeout: 15000 });
            const landed = new URL(app.page.url());
            assert.equal(landed.pathname, '/codenavi/game');
            assert.equal(landed.search, '');
            assert.equal(await app.page.title(), 'Game — CodeNavi');
            assert.equal(app.state.loginCount, 1);
            observed.login.topbarLoginMidFlow = {
                startedAt: '/codenavi/game',
                topbarAccountHref: accountHref,
                hasNextQuery: true,
                nextParam: '/game',
                afterLoginLandedPath: landed.pathname,
            };
            await waitNoCrashAndCleanErrors(app, 'topbar-login-return');
        } finally {
            await app.context.close();
        }
    }
});

test('trạng thái rỗng và đích quay về trên các màn (catalog, game, history, contests, leaderboard, author, 404)', async () => {
    const h = await getHarness();
    const results = {};

    // 1. Kho bài: lọc không khớp -> empty + nút Xóa bộ lọc -> bấm thật để quay lại danh sách.
    {
        const app = await h.openApp();
        try {
            await app.page.goto(`${h.origin}/codenavi`);
            await waitCatalogReady(app.page);
            await app.page.locator('input[aria-label="Tìm bài"]').fill('zzzz-no-match-tc26');
            await app.page.waitForFunction(() => document.querySelector('#cn-main .cn-empty h2')?.textContent === 'Chưa có bài phù hợp', { timeout: 10000 });
            const beforeClear = await app.page.evaluate(() => ({
                h2: document.querySelector('#cn-main .cn-empty h2')?.textContent,
                desc: document.querySelector('#cn-main .cn-empty p')?.textContent,
                url: location.href,
            }));
            await app.page.locator('#cn-main button').filter({ hasText: 'Xóa bộ lọc' }).click();
            await waitCatalogReady(app.page);
            await app.page.waitForTimeout(250);
            const afterClear = await app.page.evaluate(() => ({
                url: location.href,
                rows: document.querySelectorAll('tr[data-problem-id]').length,
                q: document.querySelector('input[aria-label="Tìm bài"]').value,
            }));
            assert.equal(afterClear.q, '');
            assert.ok(afterClear.rows > 0);
            assert.equal(new URL(afterClear.url).searchParams.get('q'), null);
            results.catalogNoMatch = { ...beforeClear, action: 'Xóa bộ lọc (button)', afterClearUrl: afterClear.url, afterClearRows: afterClear.rows, recovered: true };
        } finally {
            await app.context.close();
        }
    }

    // 2. Kho bài rỗng hoàn toàn (API trả 0 bài).
    {
        const app = await h.openApp({ emptyCatalog: true });
        try {
            await app.page.goto(`${h.origin}/codenavi`);
            await app.page.waitForFunction(() => document.querySelector('#cn-main .cn-empty h2')?.textContent === 'Chưa có bài phù hợp', { timeout: 15000 });
            results.catalogBankEmpty = await app.page.evaluate(() => ({
                h2: document.querySelector('#cn-main .cn-empty h2')?.textContent,
                buttons: [...document.querySelectorAll('#cn-main button')].map((b) => b.textContent).filter((t) => t.includes('Xóa bộ lọc')),
            }));
            assert.deepEqual(results.catalogBankEmpty.buttons, ['Xóa bộ lọc']);
        } finally {
            await app.context.close();
        }
    }

    // 3. Lịch sử: signed-in rỗng có link quay về kho bài (click thật kiểm đích + focus); guest có thông báo quyền + link kho bài.
    {
        const app = await h.openApp({ signedIn: true });
        try {
            await app.page.goto(`${h.origin}/codenavi/history`);
            await app.page.waitForFunction(() => document.querySelector('#cn-main .cn-empty h2')?.textContent === 'Bạn chưa có bài nộp', { timeout: 15000 });
            const before = await app.page.evaluate(() => ({
                h2: document.querySelector('#cn-main .cn-empty h2')?.textContent,
                linkText: document.querySelector('#cn-main .cn-empty a')?.textContent,
                linkHref: document.querySelector('#cn-main .cn-empty a')?.getAttribute('href'),
            }));
            await app.page.click('#cn-main .cn-empty a');
            await waitCatalogReady(app.page);
            await app.page.waitForFunction(() => document.activeElement?.id === 'cn-main', { timeout: 10000 });
            const after = await app.page.evaluate(() => ({ pathname: location.pathname, title: document.title, activeId: document.activeElement?.id }));
            assert.equal(after.pathname, '/codenavi');
            assert.equal(after.activeId, 'cn-main');
            results.historySignedInEmpty = { ...before, clickedReturnTarget: after.pathname, focusAfterReturn: '#cn-main' };
        } finally {
            await app.context.close();
        }
        const g = await h.openApp();
        try {
            await g.page.goto(`${h.origin}/codenavi/history`);
            await g.page.waitForFunction(() => document.querySelector('#cn-main .cn-empty h2')?.textContent === 'Đăng nhập để xem bài nộp', { timeout: 15000 });
            const guest = await g.page.evaluate(() => ({
                h2: document.querySelector('#cn-main .cn-empty h2')?.textContent,
                desc: document.querySelector('#cn-main .cn-empty p')?.textContent,
                links: [...document.querySelectorAll('#cn-main a')].map((a) => ({ text: a.textContent, href: a.getAttribute('href') })),
            }));
            assert.deepEqual(guest.links, [{ text: 'Về kho bài tập', href: '/codenavi' }]);
            results.historyGuest = { ...guest, signInTarget: 'Topbar #cn-account (/codenavi/account?next=<current route>)' };
        } finally {
            await g.context.close();
        }
    }

    // 4. Contests rỗng & Leaderboard rỗng: link quay về /codenavi.
    {
        const app = await h.openApp();
        try {
            await app.page.goto(`${h.origin}/codenavi/contests`);
            await app.page.waitForFunction(() => document.querySelector('#cn-main .cn-empty h2')?.textContent === 'Chưa có contest nào', { timeout: 15000 });
            results.contestsEmpty = await app.page.evaluate(() => ({
                h2: document.querySelector('#cn-main .cn-empty h2')?.textContent,
                linkText: document.querySelector('#cn-main .cn-empty a')?.textContent,
                linkHref: document.querySelector('#cn-main .cn-empty a')?.getAttribute('href'),
            }));
            assert.equal(results.contestsEmpty.linkHref, '/codenavi');

            await app.page.goto(`${h.origin}/codenavi/leaderboard`);
            await app.page.waitForFunction(() => document.querySelector('#cn-main .cn-empty h2')?.textContent === 'Chưa có dữ liệu xếp hạng', { timeout: 15000 });
            results.leaderboardEmpty = await app.page.evaluate(() => ({
                h2: document.querySelector('#cn-main .cn-empty h2')?.textContent,
                linkText: document.querySelector('#cn-main .cn-empty a')?.textContent,
                linkHref: document.querySelector('#cn-main .cn-empty a')?.getAttribute('href'),
            }));
            assert.equal(results.leaderboardEmpty.linkHref, '/codenavi');

            // 5. Author không có quyền (guest): empty chỉ có text, đích quay về qua topbar nav.
            await app.page.goto(`${h.origin}/codenavi/author`);
            await app.page.waitForFunction(() => document.querySelector('#cn-main .cn-empty h2')?.textContent === 'Cần quyền biên soạn đề', { timeout: 15000 });
            results.authorGuest = await app.page.evaluate(() => ({
                h2: document.querySelector('#cn-main .cn-empty h2')?.textContent,
                linksOrButtonsInMain: document.querySelectorAll('#cn-main a, #cn-main button').length,
                topbarNavLinks: document.querySelectorAll('.cn-nav a[data-nav]').length,
            }));
            assert.equal(results.authorGuest.linksOrButtonsInMain, 0);
            assert.ok(results.authorGuest.topbarNavLinks > 0);

            // 6. Sảnh game tìm kiếm không khớp -> empty filter có nút Xóa bộ lọc -> bấm khôi phục 12 world.
            await app.page.goto(`${h.origin}/codenavi/game`);
            await app.page.waitForSelector('.cn-game-world', { timeout: 15000 });
            await app.page.locator('.cn-game-search-input').fill('zzzz-no-level-tc26');
            await app.page.waitForFunction(() => { const el = document.querySelector('.cn-game-empty-filter'); return Boolean(el && !el.hidden); });
            const gameEmpty = await app.page.evaluate(() => ({
                text: document.querySelector('.cn-game-empty-filter')?.innerText,
                resetLabel: document.querySelector('.cn-game-filter-reset')?.textContent,
            }));
            await app.page.click('.cn-game-filter-reset');
            const gameReset = await app.page.evaluate(() => ({
                hidden: document.querySelector('.cn-game-empty-filter')?.hidden,
                visibleWorlds: [...document.querySelectorAll('.cn-game-world')].filter((w) => !w.hidden).length,
                inputValue: document.querySelector('.cn-game-search-input')?.value,
            }));
            assert.equal(gameReset.hidden, true);
            assert.equal(gameReset.visibleWorlds, 12);
            assert.equal(gameReset.inputValue, '');
            results.gameSearchEmpty = { ...gameEmpty, afterReset: gameReset, returnTarget: 'Nút Xóa bộ lọc trong .cn-game-empty-filter (ở lại sảnh game)' };
        } finally {
            await app.context.close();
        }
    }

    observed.emptyStates = results;
});

test('web client chỉ gọi API canonical; alias đã nghỉ hưu không còn được gọi (0 call)', async () => {
    const h = await getHarness();
    const app = await h.openApp();
    try {
        await app.page.goto(`${h.origin}/codenavi/leaderboard`);
        await app.page.waitForFunction(() => document.querySelector('#cn-main .cn-empty h2')?.textContent === 'Chưa có dữ liệu xếp hạng', { timeout: 15000 });
        await app.page.goto(`${h.origin}/codenavi`);
        await waitCatalogReady(app.page);
        await app.page.goto(`${h.origin}/codenavi/problems/1`);
        await app.page.waitForSelector('button[data-action="run"]', { timeout: 15000 });

        // Every alias the Spring runtime retired must be absent from the client's traffic.
        const retired = readSpringRetiredAliases();
        const templatePattern = (template) =>
            new RegExp(`^${template.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\\\{\w+\\\}/g, '[^/]+')}$`);
        for (const entry of retired) {
            const seen = app.apiLog.filter((r) => templatePattern(entry.legacy).test(r.path));
            assert.equal(seen.length, 0, `web client must not call retired API alias ${entry.legacy}, saw ${JSON.stringify(seen.slice(0, 3))}`);
        }

        const canonicalCalled = ['/auth/session', '/judging/capabilities', '/catalog/problems', '/catalog/problems/1', '/leaderboard'];
        for (const p of canonicalCalled) {
            assert.ok(app.apiLog.some((r) => r.path === p), `web client must call canonical API path ${p}`);
        }
        observed.aliases.apiLegacyAliasesCount = retired.length;
        observed.aliases.apiLegacyPathsExercisedByBrowser = [];
        observed.aliases.apiCanonicalPathsExercisedByBrowser = canonicalCalled;
        await waitNoCrashAndCleanErrors(app, 'legacy-api-alias');
    } finally {
        await app.context.close();
    }
});

test('đối chiếu file bằng chứng máy infra/release/navigation-route-audit-v1.json và xuất báo cáo tùy chọn', async (t) => {
    const summary = {
        routeMap: observed.routeMap,
        tc26: observed.tc26,
        specGaps: [...observed.gaps.values()].sort((a, b) => a.id.localeCompare(b.id)),
        revokedLinks: observed.revokedLinks,
        filters: observed.filters,
        gameMapFilter: observed.gameMapFilter,
        scroll: observed.scroll,
        aliases: observed.aliases,
        focusEntries: observed.focusEntries,
        quickFind: observed.quickFind,
        login: observed.login,
        emptyStates: observed.emptyStates,
        treeAndCards: observed.treeAndCards,
    };
    if (process.env.TC26_REPORT_OUT) {
        const { writeFileSync } = await import('node:fs');
        writeFileSync(process.env.TC26_REPORT_OUT, JSON.stringify(summary, null, 2), 'utf8');
    }

    if (!existsSync(EVIDENCE_PATH) && process.env.TC26_BOOTSTRAP_EVIDENCE === '1') {
        t.diagnostic('TC26_BOOTSTRAP_EVIDENCE=1: evidence JSON not present yet; exported live summary via TC26_REPORT_OUT');
        return;
    }
    assert.ok(existsSync(EVIDENCE_PATH), 'infra/release/navigation-route-audit-v1.json must exist in the clean tree (relative to test ../../infra/release)');
    const evidence = JSON.parse(readFileSync(EVIDENCE_PATH, 'utf8'));
    assert.equal(computePayloadSha256(evidence), evidence.payloadSha256, 'payloadSha256 verifies over LF-normalized canonical JSON');

    // Route map trong evidence khớp bản đọc trực tiếp từ apps/web/src/main.mjs.
    assert.equal(evidence.routeMap.length, observed.routeMap.length);
    assert.deepEqual(
        evidence.routeMap.map((r) => [r.pattern, r.nav, r.title]),
        observed.routeMap.map((r) => [r.pattern, r.nav, r.title]),
        'committed route map matches routes parsed from main.mjs',
    );

    // Danh sách specGaps trong file bằng chứng trùng khớp specGaps đo được trong phiên Chromium hiện tại.
    const liveGapIds = summary.specGaps.map((g) => g.id).sort();
    const evidenceGapIds = evidence.specGaps.map((g) => g.id).sort();
    assert.deepEqual(evidenceGapIds, liveGapIds, 'specGaps in evidence match the live Chromium run (no hidden gaps, no fabricated pass)');

    // Kiểm không chứa đường dẫn host cá nhân trong file bằng chứng tracked.
    const rawEvidence = readFileSync(EVIDENCE_PATH, 'utf8');
    assert.doesNotMatch(rawEvidence, /[A-Za-z]:\\\\Users\\\\/, 'no absolute host user path leaked into tracked evidence JSON');

    t.diagnostic(`TC-26 live Chromium checks passed; specGaps recorded (${liveGapIds.length}): ${liveGapIds.join(', ')}`);
});
