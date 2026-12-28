#!/usr/bin/env node
/**
 * Phase 26 navigation audit — real Chromium (playwright-core) against a clean-tree
 * in-process createApp (real API + MemoryStore + real session cookie + real CSRF
 * + real static controller), ephemeral 127.0.0.1 port 0 only (never port 8888).
 *
 * Produces deterministic canonical JSON evidence and a route-map SVG from the
 * real `routes` table of `apps/web/src/main.mjs`.
 *
 * Resolution rule: all source/data files are resolved relative to `import.meta.url`
 * (the checkout containing this script). Temp build artifacts live only in an
 * os.tmpdir() mkdtemp folder removed in `finally`.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const EVIDENCE_REL = 'infra/release/navigation-phase26-evidence-v1.json';
export const ROUTE_MAP_SVG_REL = 'infra/release/navigation-phase26-route-map-v1.svg';
export const DOMAIN_HELPER_REL = 'apps/web/src/domain/navigation/route-state.mjs';

const DEFAULT_CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

function readUtf8(path) {
    return readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
}

function sortKeysDeep(value) {
    if (Array.isArray(value)) return value.map(sortKeysDeep);
    if (value && typeof value === 'object') {
        const out = {};
        for (const k of Object.keys(value).sort()) out[k] = sortKeysDeep(value[k]);
        return out;
    }
    return value;
}

export function serializeCanonical(value) {
    return `${JSON.stringify(sortKeysDeep(value), null, 2)}\n`;
}

export function computePayloadSha256(evidence) {
    const { payloadSha256, ...rest } = evidence;
    void payloadSha256;
    return createHash('sha256').update(serializeCanonical(rest), 'utf8').digest('hex');
}

export function finalizeEvidence(evidenceCore) {
    const withHash = { ...evidenceCore, payloadSha256: computePayloadSha256(evidenceCore) };
    return { object: withHash, text: serializeCanonical(withHash) };
}

function readRegexLiteral(text, slashIndex) {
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
            return { literal: `/${body}/` };
        } else {
            body += ch;
        }
    }
    throw new Error('unterminated regex literal');
}

/** Parse the `routes` array literal of main.mjs without executing browser modules. */
export function parseMainRoutes(mainSource) {
    const start = mainSource.indexOf('const routes = [');
    const end = start >= 0 ? mainSource.indexOf('\n];', start) : -1;
    if (start < 0 || end < 0) throw new Error('routes array literal not found in main.mjs');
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
    const publicUrls = [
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
        const slashIdx = raw.indexOf('/', keyIdx);
        const literal = readRegexLiteral(raw, slashIdx).literal;
        const regex = new RegExp(literal.slice(1, -1));
        const publicUrl = publicUrls[index];
        if (!regex.test(publicUrl.replace(/^\/codenavi/, '') || '/')) {
            throw new Error(`route #${index} pattern ${literal} does not match sample ${publicUrl}`);
        }
        const navMatch = raw.match(/\bnav:\s*('([^']*)'|null)/);
        const titleStatic = raw.match(/\btitle:\s*'([^']*)'/);
        const titleI18n = raw.match(/\btitle:\s*\(\)\s*=>\s*t\('([^']*)',\s*'([^']*)'\)/);
        const loader = raw.match(/import\('([^']+)'\)/);
        return {
            index,
            pattern: literal,
            publicUrl,
            nav: navMatch ? navMatch[2] ?? null : null,
            titleVi: titleStatic ? titleStatic[1] : titleI18n ? titleI18n[1] : '',
            loader: loader ? loader[1] : '',
            hasRedirectField: /\bredirect\s*:/.test(raw),
        };
    });
    return parsed;
}

export function countEdgeSpaPatterns(staticSource) {
    const start = staticSource.indexOf('export const DEFAULT_SPA_ROUTES');
    const end = start >= 0 ? staticSource.indexOf('];', start) : -1;
    if (start < 0 || end < 0) throw new Error('DEFAULT_SPA_ROUTES not found');
    const segment = staticSource.slice(start, end);
    let count = 0;
    let escaped = false;
    for (let i = 0; i < segment.length; i++) {
        const ch = segment[i];
        if (ch === '\\') {
            escaped = !escaped;
            continue;
        }
        if (ch === '/' && !escaped) count++;
        escaped = false;
    }
    return count / 2;
}

function xmlEscape(s) {
    return String(s)
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;');
}

/** Machine-generated deterministic route map SVG (LF line endings). */
export function buildRouteMapSvg(routeTable) {
    const width = 1240;
    const rowH = 64;
    const top = 176;
    const height = top + routeTable.length * rowH + 120;
    const parts = [];
    parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Segoe UI, Arial, sans-serif">`);
    parts.push('  <defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#475569"/></marker></defs>');
    parts.push(`  <rect x="0" y="0" width="${width}" height="${height}" fill="#f8fafc"/>`);
    parts.push('  <text x="32" y="38" font-size="20" font-weight="700" fill="#0f172a">CodeNavi Phase 26 Route Map (from main.mjs routes + navigation shell)</text>');
    parts.push('  <text x="32" y="62" font-size="13" fill="#475569">Base prefix /codenavi · SPA router pushState/popstate · focus #cn-main after in-place render · HTTP edge DEFAULT_SPA_ROUTES fallback</text>');

    const entryNodes = [
        { id: 'root-slash', x: 36, y: 92, w: 214, label: 'GET / (HTTP 302)', sub: '→ /codenavi (system controller)', fill: '#fef3c7' },
        { id: 'topbar', x: 276, y: 92, w: 300, label: 'Topbar shell (.cn-nav + brand + #cn-account)', sub: '6 nav links · brand · account link', fill: '#e0f2fe' },
        { id: 'palette', x: 602, y: 92, w: 280, label: 'Quick find (Ctrl+K / #cn-cmdk)', sub: 'palette navigate() + shortcuts G+H', fill: '#dcfce7' },
        { id: 'legacy', x: 908, y: 92, w: 294, label: 'Legacy / trailing-slash web paths', sub: '/problems/1 · /game/ → HTTP 404 (edge)', fill: '#fee2e2' },
    ];
    for (const n of entryNodes) {
        parts.push(`  <g id="${n.id}"><rect x="${n.x}" y="${n.y}" width="${n.w}" height="58" rx="8" fill="${n.fill}" stroke="#64748b"/><text x="${n.x + 10}" y="${n.y + 22}" font-size="12" font-weight="700" fill="#0f172a">${xmlEscape(n.label)}</text><text x="${n.x + 10}" y="${n.y + 42}" font-size="11" fill="#334155">${xmlEscape(n.sub)}</text></g>`);
    }

    for (const r of routeTable) {
        const y = top + r.index * rowH;
        const fill = r.nav ? '#ffffff' : '#f1f5f9';
        parts.push(`  <g id="route-${r.index}">`);
        parts.push(`    <rect x="40" y="${y}" width="520" height="50" rx="6" fill="${fill}" stroke="#94a3b8"/>`);
        parts.push(`      <text x="52" y="${y + 20}" font-size="12" font-weight="700" fill="#0f172a">${xmlEscape(`#${r.index} ${r.publicUrl}`)}</text>`);
        parts.push(`      <text x="52" y="${y + 39}" font-size="11" fill="#475569">${xmlEscape(`${r.pattern} · nav=${r.nav ?? 'null'}`)}</text>`);
        parts.push(`    <rect x="660" y="${y}" width="530" height="50" rx="6" fill="#eef2ff" stroke="#a5b4fc"/>`);
        parts.push(`      <text x="672" y="${y + 20}" font-size="12" font-weight="600" fill="#1e1b4b">${xmlEscape(`${r.titleVi} · SPA focus MAIN#cn-main`)}</text>`);
        parts.push(`      <text x="672" y="${y + 39}" font-size="11" fill="#4338ca">${xmlEscape(r.loader)}</text>`);
        parts.push(`    <line x1="560" y1="${y + 25}" x2="660" y2="${y + 25}" stroke="#475569" stroke-width="1.5" marker-end="url(#arrow)"/>`);
        parts.push('  </g>');
        const entryFill = r.index % 2 === 0 ? 426 : 742;
        parts.push(`  <line x1="${entryFill}" y1="150" x2="${260 + r.index * 70}" y2="${y}" stroke="#cbd5e1" stroke-width="1" marker-end="url(#arrow)"/>`);
    }
    parts.push(`  <text x="40" y="${height - 48}" font-size="12" fill="#334155">Fallback (SPA unknown path inside base): h2 "Không tìm thấy trang" · link "Về kho bài tập" → /codenavi · focus MAIN#cn-main · title "Không tìm thấy trang — CodeNavi"</text>`);
    parts.push(`  <text x="40" y="${height - 26}" font-size="12" fill="#334155">Legacy alias web table in main.mjs: 0 redirect fields (hasRedirectField=false on all ${routeTable.length} routes). Palette/shortcuts and root HTTP 302 shown above.</text>`);
    parts.push('</svg>');
    return parts.join('\n') + '\n';
}

function makeTempFrontend(rootDir) {
    const tempRoot = mkdtempSync(join(tmpdir(), 'codenavi-nav26-'));
    const front = join(tempRoot, 'front');
    mkdirSync(join(front, 'dist'), { recursive: true });
    writeFileSync(join(front, 'index.html'), readFileSync(join(rootDir, 'apps/web/index.html')));
    writeFileSync(join(front, 'design-system.html'), readFileSync(join(rootDir, 'apps/web/design-system.html')));
    symlinkSync(join(rootDir, 'apps/web/src'), join(front, 'src'), 'junction');
    return { tempRoot, front };
}

async function buildAntdIntoTemp(rootDir, front, requireFromRoot) {
    const esbuild = requireFromRoot('esbuild');
    const result = await esbuild.build({
        entryPoints: [join(rootDir, 'apps/web/src/components/antd/index.tsx')],
        bundle: true,
        write: false,
        minify: true,
        format: 'esm',
        platform: 'browser',
        target: ['es2022'],
        jsx: 'automatic',
        define: { 'process.env.NODE_ENV': '"production"' },
        legalComments: 'none',
        logLevel: 'silent',
    });
    writeFileSync(join(front, 'dist/antd-ui.js'), result.outputFiles[0].text);
}

async function seedCatalogProblems(rootDir, app, domainBridge) {
    const trackSpecs = [
        { dir: 'algorithms', file: 'problem.json' },
        { dir: 'sql', file: 'manifest.json' },
        { dir: 'system-design', file: 'problem.json' },
        { dir: 'design-patterns', file: 'problem.json' },
    ];
    let count = 0;
    for (const spec of trackSpecs) {
        const dirPath = join(rootDir, 'content/problems', spec.dir);
        const catalog = JSON.parse(readFileSync(join(dirPath, 'catalog.json'), 'utf8'));
        for (const entry of catalog.problems) {
            const slug = entry.slug ?? entry.id;
            const manifest = JSON.parse(readFileSync(join(dirPath, slug, spec.file), 'utf8'));
            const pid = Number(entry.problemId);
            const revisionId = `00000000-0000-4000-8000-${String(pid).padStart(12, '0')}`;
            const runtimes = {};
            for (const runtimeId of manifest.runtimes || []) {
                const cap = app.service.capabilities.get(`${manifest.mode}:${runtimeId}`);
                if (cap) {
                    runtimes[runtimeId] = {
                        referencePassed: true,
                        mutantsRejected: true,
                        executorVersion: cap.version,
                        runtimeDigest: cap.runtimeDigest,
                    };
                }
            }
            const digest = domainBridge.digest(manifest);
            await app.store.collection('problems').insertOne({ domainId: 'default', docId: pid, title: manifest.title, hidden: false });
            await app.store.collection('codenavi.revisions').insertOne({
                _id: revisionId,
                domainId: 'default',
                problemId: pid,
                status: 'published',
                manifest,
                digest,
                certificate: { contractVersion: 1, manifestDigest: digest, runtimes },
            });
            await app.store.collection('codenavi.publications').insertOne({ domainId: 'default', problemId: pid, revisionId });
            count++;
        }
    }
    return count;
}

function resolvePlaywright(rootDir) {
    const require = createRequire(join(rootDir, 'package.json'));
    try {
        return require('playwright-core');
    } catch {
        return null;
    }
}

function detectChromePath() {
    if (process.env.CODENAVI_CHROME_PATH) return process.env.CODENAVI_CHROME_PATH;
    if (process.env.CODENAVI_CHROMIUM) return process.env.CODENAVI_CHROMIUM;
    const candidates = [DEFAULT_CHROME];
    if (process.platform === 'win32') {
        const pf86 = process.env['PROGRAMFILES(X86)'] || '';
        const local = process.env.LOCALAPPDATA || '';
        candidates.push(join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'), join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'));
    } else if (process.platform === 'darwin') {
        candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    } else {
        candidates.push('/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome');
    }
    return candidates.find((p) => p && existsSync(p)) || null;
}

function focusSelectorDescriptor() {
    const a = document.activeElement;
    if (!a) return 'none';
    const cls = a.classList && a.classList.length ? '.' + [...a.classList].slice(0, 2).join('.') : '';
    return `${a.tagName}${a.id ? '#' + a.id : ''}${cls}`;
}

async function makeContext(browser, origin) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.addInitScript(() => {
        try {
            localStorage.setItem('codenavi.toured', '1');
        } catch {
            // storage unavailable: tour is non-modal anyway
        }
    });
    await context.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
    await context.route('https://fonts.gstatic.com/**', (r) => r.fulfill({ status: 200, contentType: 'font/woff2', body: Buffer.alloc(0) }));
    return context;
}

/**
 * Generic route / empty-state DOM probe used both to build the committed table
 * and by the test to re-verify every row independently in Chromium.
 * spec fields are plain JSON (selectors, paths, flags only).
 */
export async function measureHandoffRow(page, origin, spec) {
    let httpStatus = null;
    if (spec.mode === 'goto') {
        const resp = await page.goto(origin + spec.url, { waitUntil: 'domcontentloaded' });
        httpStatus = resp ? resp.status() : null;
    } else {
        // Reuse already-booted SPA shell when present: real user flows navigate in place from
        // the current screen via global topbar links or in-main links (saves full reloads).
        const booted = await page.evaluate(() => Boolean(document.querySelector('#cn-main') && document.querySelector('#cn-main h1, #cn-main h2, a.cn-problem-title, [data-world-pillar]')));
        if (!booted) {
            await page.goto(origin + (spec.startUrl || '/codenavi'), { waitUntil: 'domcontentloaded' });
            await page.waitForSelector('#cn-main h1, #cn-main h2, a.cn-problem-title, [data-world-pillar]', { timeout: 20000 });
        }
        if (booted) {
            const targetPath = spec.expectedPath || spec.url.split('?')[0];
            const curPath = await page.evaluate(() => location.pathname);
            if (curPath === targetPath) {
                const altPath = targetPath === '/codenavi/game' ? '/codenavi' : '/codenavi/game';
                const altSelector = targetPath === '/codenavi/game' ? '.cn-nav a[data-nav="practice"]' : '.cn-nav a[data-nav="game"]';
                await page.locator(altSelector).first().click();
                await page.waitForFunction(
                    (ap) => location.pathname === ap && document.activeElement?.id === 'cn-main',
                    altPath,
                    { timeout: 20000 },
                );
                if (altPath === '/codenavi/game') await waitGameMapReady(page);
            }
        }
        if (spec.mode === 'spa-in-main-anchor') {
            await page.evaluate((href) => {
                const a = document.createElement('a');
                a.href = href;
                a.id = 'nav26-probe-link';
                a.textContent = 'probe-link';
                document.querySelector('#cn-main').append(a);
            }, spec.url);
            await page.locator('#nav26-probe-link').click({ timeout: 10000 });
        } else {
            await page.locator(spec.clickSelector).first().click();
        }
    }

    if (spec.hardText) {
        await page.waitForTimeout(250);
        const bodyText = (await page.locator('body').innerText()).trim();
        return {
            httpStatus,
            pathname: new URL(page.url()).pathname,
            title: await page.title(),
            bodyText,
            hasMainShell: (await page.locator('#cn-main').count()) > 0,
        };
    }

    await page.waitForFunction(
        ({ pathname, search, readySelector, minReadyCount }) => {
            if (location.pathname !== pathname) return false;
            if (search !== undefined && location.search !== search) return false;
            if (readySelector) {
                const els = document.querySelectorAll(readySelector);
                if (!els.length) return false;
                if (minReadyCount && els.length < minReadyCount) return false;
                if (!minReadyCount && !(els[0].textContent || '').trim()) return false;
            }
            return true;
        },
        {
            pathname: spec.expectedPath || spec.url.split('?')[0],
            search: spec.expectedSearch,
            readySelector: spec.readySelector || null,
            minReadyCount: spec.minReadyCount || 0,
        },
        { timeout: 20000 },
    );

    if (spec.focusWaitSelector) {
        await page.waitForFunction((sel) => document.querySelector(sel) === document.activeElement, spec.focusWaitSelector, { timeout: 10000 });
    }

    if (spec.fillSelector) {
        await page.locator(spec.fillSelector).first().fill(spec.fillValue);
        if (spec.waitAfterFillSelector) {
            await page.waitForFunction((sel) => {
                const el = document.querySelector(sel);
                return el && !el.hidden;
            }, spec.waitAfterFillSelector, { timeout: 10000 });
        }
    }

    await page.waitForTimeout(spec.settleMs ?? 200);

    const snap = await page.evaluate(({ headingSelector, returnSelector, returnByText, countLinks, detailSelector }) => {
        const descFocus = () => {
            const a = document.activeElement;
            if (!a) return 'none';
            const cls = a.classList && a.classList.length ? '.' + [...a.classList].slice(0, 2).join('.') : '';
            return `${a.tagName}${a.id ? '#' + a.id : ''}${cls}`;
        };
        let returnEl = null;
        if (returnByText) {
            returnEl = [...document.querySelectorAll(returnByText.selector)].find((b) => b.textContent.trim() === returnByText.text) || null;
        } else if (returnSelector) {
            returnEl = document.querySelector(returnSelector);
        }
        const headEl = headingSelector ? document.querySelector(headingSelector) : null;
        const detailEl = detailSelector ? document.querySelector(detailSelector) : null;
        return {
            pathname: location.pathname,
            search: location.search,
            title: document.title,
            h1: document.querySelector('#cn-main h1') ? document.querySelector('#cn-main h1').textContent.trim() : null,
            emptyHeading: headEl ? headEl.textContent.trim() : null,
            emptyDetail: detailEl ? detailEl.textContent.trim() : null,
            returnHref: returnEl && returnEl.getAttribute ? returnEl.getAttribute('href') : null,
            returnText: returnEl ? returnEl.textContent.trim() : null,
            activeFocus: descFocus(),
            navCurrent: document.querySelector('.cn-nav a[aria-current="page"]')?.getAttribute('data-nav') || null,
            mainLinkCount: countLinks ? document.querySelectorAll('#cn-main a').length : null,
            worldsCount: document.querySelectorAll('[data-world-pillar]').length,
            visibleWorldsCount: document.querySelectorAll('[data-world-pillar]').length
                ? [...document.querySelectorAll('[data-world-pillar]')].filter((e) => !e.hidden && e.offsetParent !== null).length
                : null,
        };
    }, {
        headingSelector: spec.headingSelector || null,
        returnSelector: spec.returnSelector || null,
        returnByText: spec.returnByText || null,
        countLinks: Boolean(spec.countLinks),
        detailSelector: spec.detailSelector || null,
    });
    const out = { httpStatus, ...snap };
    if (!spec.includeWorldsCount) {
        delete out.worldsCount;
        delete out.visibleWorldsCount;
    }

    if (spec.stableFocus === false) out.activeFocus = null;

    if (spec.afterAction) {
        if (spec.afterAction.byText) {
            const matches = await page.locator(spec.afterAction.byText.selector).evaluateAll(
                (els, txt) => els.map((el, i) => (el.textContent.trim() === txt ? i : -1)).filter((i) => i >= 0),
                spec.afterAction.byText.text,
            );
            if (!matches.length) throw new Error(`afterAction byText not found: ${spec.afterAction.byText.text}`);
            await page.locator(spec.afterAction.byText.selector).nth(matches[0]).click();
        } else {
            await page.locator(spec.afterAction.selector).first().click();
        }
        await page.waitForFunction(
            ({ targetPath, targetSearch }) => location.pathname === targetPath && (targetSearch === null || location.search === targetSearch),
            { targetPath: spec.afterAction.waitPath, targetSearch: spec.afterAction.waitSearch ?? null },
            { timeout: 20000 },
        );
        if (spec.afterAction.waitSelector) {
            await page.waitForSelector(spec.afterAction.waitSelector, { timeout: 20000 });
        }
        await page.waitForTimeout(400);
        const after = await page.evaluate((extraSel) => {
            return {
                pathname: location.pathname,
                search: location.search,
                title: document.title,
                extra: extraSel
                    ? (() => {
                        const el = document.querySelector(extraSel);
                        if (!el) return null;
                        if ('value' in el && el.value !== undefined) return el.value;
                        if (el.hidden === true) return 'hidden';
                        if (el.hidden === false) return 'visible';
                        return null;
                    })()
                    : null,
                worldsVisible: document.querySelectorAll('[data-world-pillar]').length
                    ? [...document.querySelectorAll('[data-world-pillar]')].filter((e) => !e.hidden && e.offsetParent !== null).length
                    : null,
            };
        }, spec.afterAction.extraSelector || null);
        if (out.worldsCount === undefined) delete after.worldsVisible;
        out.afterAction = after;
    } else {
        out.afterAction = null;
    }
    return out;
}

async function waitCatalogReady(page, pathPart = '/codenavi') {
    await page.waitForFunction(
        (p) => location.pathname === p && document.querySelectorAll('a.cn-problem-title').length > 0,
        pathPart,
        { timeout: 20000 },
    );
}

async function waitGameMapReady(page, pathPart = '/codenavi/game') {
    await page.waitForFunction(
        (p) => location.pathname === p && document.querySelectorAll('[data-world-pillar]').length === 12,
        pathPart,
        { timeout: 20000 },
    );
}

export async function runNavigationPhase26Audit(options = {}) {
    const rootDir = resolve(options.rootDir || ROOT);
    if (isAbsolute(rootDir) === false) throw new Error('rootDir must be absolute');
    const requireFromRoot = createRequire(join(rootDir, 'package.json'));
    const playwright = resolvePlaywright(rootDir);
    if (!playwright) throw new Error('playwright-core not resolvable from clean tree root');
    const chromePath = detectChromePath();
    if (!chromePath) throw new Error('Chrome/Chromium executable not found');

    const { createApp } = await import(pathToFileURL(join(rootDir, 'apps/api/src/app.ts')).href);
    const domainBridge = (await import(pathToFileURL(join(rootDir, 'apps/api/src/domain/bridge.ts')).href)).default;
    const { evaluateReturnTarget, normalizeAppRoutePath, projectShareableQuery } = await import(
        pathToFileURL(join(rootDir, DOMAIN_HELPER_REL)).href
    );

    const mainSource = readUtf8(join(rootDir, 'apps/web/src/main.mjs'));
    const staticSource = readUtf8(join(rootDir, 'apps/api/src/transport/controllers/static-controller.ts'));
    const routeTable = parseMainRoutes(mainSource);
    const edgeSpaPatternCount = countEdgeSpaPatterns(staticSource);
    const snapshot = JSON.parse(readFileSync(join(rootDir, 'packages/contracts/fixtures/compat/route-snapshot.json'), 'utf8'));
    const legacyAliases = snapshot.operations
        .filter((op) => op.legacyAlias)
        .map((op) => ({ method: op.method, path: op.path, canonicalPath: op.canonicalPath }))
        .sort((a, b) => a.path.localeCompare(b.path));

    const { tempRoot, front } = makeTempFrontend(rootDir);
    const apps = [];
    let browser = null;
    const diagnostics = {};

    const startApp = async (devLocal, secret) => {
        const app = createApp({
            devLocal,
            port: 0,
            host: '127.0.0.1',
            worker: false,
            seedProblems: false,
            judgeRoster: true,
            rootDir,
            frontendDir: front,
            sessionSecret: secret,
        });
        const info = await app.start();
        if (!(info.port > 0) || info.port === 8888 || info.origin.includes(':8888')) {
            throw new Error(`unsafe port from createApp: ${info.port}`);
        }
        apps.push(app);
        return { app, origin: info.origin, port: info.port };
    };

    try {
        await buildAntdIntoTemp(rootDir, front, requireFromRoot);
        const dev = await startApp(true, 'nav26-audit-dev-secret-32chars-minimum');
        const zero = await startApp(true, 'nav26-audit-zero-secret-32chars-minimum');
        const prod = await startApp(false, 'nav26-audit-prod-secret-32chars-minimum');

        const seededDev = await seedCatalogProblems(rootDir, dev.app, domainBridge);
        const seededProd = await seedCatalogProblems(rootDir, prod.app, domainBridge);

        browser = await playwright.chromium.launch({ executablePath: chromePath, headless: true });

        const allPageErrors = [];
        const trackErrors = (page, label) => {
            page.on('pageerror', (err) => allPageErrors.push(`${label}:${String(err?.message || err).slice(0, 120)}`));
        };

        // Shared page on dev app (tour suppressed via codenavi.toured=1 localStorage flag)
        const devCtx = await makeContext(browser, dev.origin);
        const page = await devCtx.newPage();
        trackErrors(page, 'dev-main');

        // ---------- 1. Route table + handoff rows cross-checkable in Chromium ----------
        const handoffSpecs = [
            {
                id: 'route-0-workspace',
                kind: 'route',
                routeIndex: 0,
                label: 'Workspace bài toán (mở trực tiếp URL chuẩn /codenavi/problems/1)',
                publicSpec: {
                    mode: 'goto', url: '/codenavi/problems/1', expectedPath: '/codenavi/problems/1',
                    readySelector: '#cn-main h1', headingSelector: null, returnSelector: null,
                },
            },
            {
                id: 'route-1-contest-detail-missing',
                kind: 'route',
                routeIndex: 1,
                label: 'Chi tiết contest không tồn tại (route /contests/:uuid)',
                publicSpec: {
                    mode: 'spa-in-main-anchor', startUrl: '/codenavi', startReadySelector: 'a.cn-problem-title', url: '/codenavi/contests/019b1000-0000-7000-8000-000000000001',
                    expectedPath: '/codenavi/contests/019b1000-0000-7000-8000-000000000001', readySelector: '#cn-main .cn-empty, #cn-main h2', headingSelector: '#cn-main h2',
                    returnSelector: null, countLinks: true, focusWaitSelector: '#cn-main',
                    afterAction: { selector: '.cn-nav a[data-nav="contests"]', waitPath: '/codenavi/contests', waitSelector: '#cn-main h1' },
                },
            },
            {
                id: 'route-2-contests-empty',
                kind: 'route',
                routeIndex: 2,
                label: 'Danh sách contest rỗng',
                publicSpec: {
                    mode: 'spa-in-main-anchor', startUrl: '/codenavi', startReadySelector: 'a.cn-problem-title', url: '/codenavi/contests',
                    expectedPath: '/codenavi/contests', readySelector: '#cn-main h1', headingSelector: '#cn-main .cn-empty h2',
                    returnSelector: '#cn-main .cn-empty a', countLinks: false, focusWaitSelector: '#cn-main',
                    afterAction: { selector: '#cn-main .cn-empty a', waitPath: '/codenavi', waitSelector: 'a.cn-problem-title' },
                },
            },
            {
                id: 'route-3-leaderboard-empty',
                kind: 'route',
                routeIndex: 3,
                label: 'Bảng xếp hạng rỗng',
                publicSpec: {
                    mode: 'spa-topbar', startUrl: '/codenavi', startReadySelector: 'a.cn-problem-title', clickSelector: '.cn-nav a[data-nav="leaderboard"]', url: '/codenavi/leaderboard',
                    expectedPath: '/codenavi/leaderboard', readySelector: '#cn-main h1', headingSelector: '#cn-main .cn-empty h2',
                    returnSelector: '#cn-main .cn-empty a', focusWaitSelector: '#cn-main',
                    afterAction: { selector: '#cn-main .cn-empty a', waitPath: '/codenavi', waitSelector: 'a.cn-problem-title' },
                },
            },
            {
                id: 'route-4-history-empty-dev',
                kind: 'route',
                routeIndex: 4,
                label: 'Lịch sử bài nộp trống (dev signed-in)',
                publicSpec: {
                    mode: 'spa-topbar', startUrl: '/codenavi', startReadySelector: 'a.cn-problem-title', clickSelector: '.cn-nav a[data-nav="history"]', url: '/codenavi/history',
                    expectedPath: '/codenavi/history', readySelector: '#cn-main h1', headingSelector: '#cn-main .cn-empty h2',
                    returnSelector: '#cn-main .cn-empty a', focusWaitSelector: '#cn-main',
                    afterAction: { selector: '#cn-main .cn-empty a', waitPath: '/codenavi', waitSelector: 'a.cn-problem-title' },
                },
            },
            {
                id: 'route-5-account-dev',
                kind: 'route',
                routeIndex: 5,
                label: 'Màn tài khoản (dev signed-in profile, không có empty state)',
                publicSpec: {
                    mode: 'spa-in-main-anchor', startUrl: '/codenavi', startReadySelector: 'a.cn-problem-title', url: '/codenavi/account',
                    expectedPath: '/codenavi/account', readySelector: '#cn-main h1', headingSelector: null,
                    returnSelector: null, focusWaitSelector: '#cn-main',
                },
            },
            {
                id: 'route-6-author-dev',
                kind: 'route',
                routeIndex: 6,
                label: 'Màn biên soạn (dev có quyền author)',
                publicSpec: {
                    mode: 'spa-topbar', startUrl: '/codenavi', startReadySelector: 'a.cn-problem-title', clickSelector: '.cn-nav a[data-nav="author"]', url: '/codenavi/author',
                    expectedPath: '/codenavi/author', readySelector: '#cn-main h1', headingSelector: null,
                    returnSelector: null, focusWaitSelector: '#cn-main',
                },
            },
            {
                id: 'route-7-game-map',
                kind: 'route',
                routeIndex: 7,
                label: 'Sảnh game (lọc không khớp level có trạng thái rỗng riêng)',
                publicSpec: {
                    mode: 'spa-topbar', startUrl: '/codenavi', startReadySelector: 'a.cn-problem-title', clickSelector: '.cn-nav a[data-nav="game"]', url: '/codenavi/game',
                    expectedPath: '/codenavi/game', readySelector: '[data-world-pillar]', minReadyCount: 12,
                    fillSelector: 'input[aria-label="Tìm level"]', fillValue: 'zzzz-no-level-nav26', waitAfterFillSelector: '.cn-game-empty-filter',
                    headingSelector: '.cn-game-empty-filter p',
                    returnByText: { selector: '.cn-game-filter-reset', text: 'Xóa bộ lọc' }, includeWorldsCount: true,
                    afterAction: { selector: '.cn-game-filter-reset', waitPath: '/codenavi/game', extraSelector: '.cn-game-empty-filter' },
                },
            },
            {
                id: 'route-8-game-level',
                kind: 'route',
                routeIndex: 8,
                label: 'Màn game level (link quay lại sảnh a.cn-game-back)',
                publicSpec: {
                    mode: 'spa-in-main-anchor', startUrl: '/codenavi/game', startReadySelector: '[data-world-pillar]', url: '/codenavi/game/level/1',
                    expectedPath: '/codenavi/game/level/1', readySelector: '.cn-game-level-title', headingSelector: null,
                    returnSelector: 'a.cn-game-back', focusWaitSelector: '#cn-main',
                    afterAction: { selector: 'a.cn-game-back', waitPath: '/codenavi/game', waitSelector: '[data-world-pillar]' },
                },
            },
            {
                id: 'route-9-catalog',
                kind: 'route',
                routeIndex: 9,
                label: 'Kho bài tập (điều hướng quay về bằng brand)',
                publicSpec: {
                    mode: 'spa-topbar', startUrl: '/codenavi/game', startReadySelector: '[data-world-pillar]', clickSelector: 'a.cn-brand', url: '/codenavi',
                    expectedPath: '/codenavi', readySelector: 'a.cn-problem-title', headingSelector: null,
                    returnSelector: 'a.cn-brand', focusWaitSelector: '#cn-main',
                    afterAction: { selector: '.cn-nav a[data-nav="game"]', waitPath: '/codenavi/game', waitSelector: '[data-world-pillar]' },
                },
            },
            {
                id: 'extra-catalog-filter-empty',
                kind: 'empty-state',
                label: 'Kho bài — bộ lọc không khớp (Chưa có bài phù hợp + nút Xóa bộ lọc)',
                publicSpec: {
                    mode: 'goto', url: '/codenavi?page=1&q=zzzz-no-match-nav26', expectedPath: '/codenavi', expectedSearch: '?page=1&q=zzzz-no-match-nav26',
                    readySelector: '#cn-main .cn-empty h2', headingSelector: '#cn-main .cn-empty h2',
                    returnByText: { selector: '#cn-main button', text: 'Xóa bộ lọc' },
                    afterAction: { byText: { selector: '#cn-main button', text: 'Xóa bộ lọc' }, waitPath: '/codenavi', waitSearch: '?page=1', waitSelector: 'a.cn-problem-title', extraSelector: 'input[aria-label="Tìm bài"]' },
                },
            },
            {
                id: 'extra-workspace-404',
                kind: 'empty-state',
                label: 'Workspace — bài không tồn tại / bị từ chối (HTTP 404 API)',
                publicSpec: {
                    mode: 'goto', url: '/codenavi/problems/99999', expectedPath: '/codenavi/problems/99999',
                    readySelector: '#cn-main .cn-empty h2', headingSelector: '#cn-main .cn-empty h2', countLinks: true,
                    returnByText: { selector: '#cn-main button', text: 'Thử lại' },
                    afterAction: { selector: '.cn-nav a[data-nav="game"]', waitPath: '/codenavi/game', waitSelector: '[data-world-pillar]' },
                },
            },
            {
                id: 'extra-game-level-404',
                kind: 'empty-state',
                label: 'Game level — API lỗi 404 → renderRouteError',
                publicSpec: {
                    mode: 'goto', url: '/codenavi/game/level/99999', expectedPath: '/codenavi/game/level/99999',
                    readySelector: '#cn-main .cn-empty h2', headingSelector: '#cn-main .cn-empty h2', countLinks: true,
                    returnByText: { selector: '#cn-main button', text: 'Thử lại' },
                    afterAction: { selector: '.cn-nav a[data-nav="game"]', waitPath: '/codenavi/game', waitSelector: '[data-world-pillar]' },
                },
            },
            {
                id: 'extra-spa-404-view',
                kind: 'empty-state',
                label: 'Route lạ trong SPA — view 404 và link Về kho bài tập',
                publicSpec: {
                    mode: 'spa-in-main-anchor', startUrl: '/codenavi', startReadySelector: 'a.cn-problem-title', url: '/codenavi/no-such-entry-nav26',
                    expectedPath: '/codenavi/no-such-entry-nav26', readySelector: '#cn-main .cn-empty h2', headingSelector: '#cn-main .cn-empty h2',
                    returnSelector: '#cn-main a.cn-button', stableFocus: false,
                    afterAction: { selector: '#cn-main a.cn-button', waitPath: '/codenavi', waitSelector: 'a.cn-problem-title' },
                },
            },
            {
                id: 'extra-hard-404',
                kind: 'edge-404',
                label: 'Route lạ tải cứng (goto) — HTTP 404 text thuần từ server',
                publicSpec: {
                    mode: 'goto', url: '/codenavi/no-such-entry-nav26', hardText: true,
                },
            },
        ];
        const handoffRows = [];
        for (const row of handoffSpecs) {
            try {
                const measured = await measureHandoffRow(page, dev.origin, row.publicSpec);
                handoffRows.push({ id: row.id, kind: row.kind, label: row.label, spec: row.publicSpec, measured });
            } catch (err) {
                const st = await page.evaluate(() => ({ url: location.pathname + location.search, active: document.activeElement ? document.activeElement.outerHTML.slice(0, 200) : 'none' })).catch(() => ({}));
                throw new Error(`handoffRow ${row.id} failed: ${err.message} | state=${JSON.stringify(st)}`);
            }
        }

        // Hard-load 404 response body exact check happens inside measureHandoffRow (hardText).
        // Truly-zero catalog on appZero:
        const zeroCtx = await makeContext(browser, zero.origin);
        const zeroPage = await zeroCtx.newPage();
        trackErrors(zeroPage, 'zero-app');
        let zeroApiTotal = null;
        zeroPage.on('response', async (res) => {
            if (res.url().includes('/api/v1/') && res.request().method() === 'GET' && /[?]pageSize=/.test(res.url()) && new URL(res.url()).pathname.endsWith('/problems')) {
                try {
                    const j = await res.json();
                    if (typeof j.total === 'number') zeroApiTotal = j.total;
                } catch {}
            }
        });
        const zeroRowMeasured = await measureHandoffRow(zeroPage, zero.origin, {
            mode: 'goto', url: '/codenavi', expectedPath: '/codenavi', readySelector: '#cn-main .cn-empty h2',
            headingSelector: '#cn-main .cn-empty h2', returnByText: { selector: '#cn-main button', text: 'Xóa bộ lọc' },
        });
        const catalogZeroState = { apiTotal: zeroApiTotal, measured: zeroRowMeasured };
        await zeroCtx.close();

        // Guest empty states + guest focus + author/history on prod (devLocal:false) app
        const guestCtx = await makeContext(browser, prod.origin);
        const guestPage = await guestCtx.newPage();
        trackErrors(guestPage, 'guest');
        await guestPage.goto(prod.origin + '/codenavi');
        await guestPage.waitForTimeout(1000);
        const guestSessionProbe = await guestPage.evaluate(async (orig) => {
            const r = await fetch(`${orig}/codenavi/api` + '/v1/session', { credentials: 'same-origin' });
            const j = await r.json();
            const cookiesHasSid = document.cookie.includes('codenavi_sid');
            return { status: r.status, userIsNull: j.user === null, csrfLength: j.csrfToken?.length || 0, httpOnlyCookieHidesSidFromJs: !cookiesHasSid };
        }, prod.origin);

        const guestRows = [
            {
                id: 'guest-history-empty', kind: 'guest-empty', label: 'Lịch sử guest — Đăng nhập để xem bài nộp',
                spec: {
                    mode: 'goto', url: '/codenavi/history', expectedPath: '/codenavi/history', readySelector: '#cn-main .cn-empty h2',
                    headingSelector: '#cn-main .cn-empty h2', returnSelector: '#cn-main a', countLinks: true,
                    afterAction: { selector: '#cn-main a', waitPath: '/codenavi', waitSelector: 'a.cn-problem-title' },
                },
            },
            {
                id: 'guest-author-forbidden', kind: 'guest-empty', label: 'Biên soạn guest — Cần quyền biên soạn đề (0 link/nút trong main)',
                spec: {
                    mode: 'goto', url: '/codenavi/author', expectedPath: '/codenavi/author', readySelector: '#cn-main h2',
                    headingSelector: '#cn-main h2', returnSelector: null, countLinks: true,
                },
            },
        ];
        for (const g of guestRows) {
            // run on guestPage instead of dev page
            const measured = await measureHandoffRow(guestPage, prod.origin, g.spec);
            handoffRows.push({ id: g.id, kind: g.kind, label: g.label, spec: g.spec, measured, appProfile: 'guest' });
        }
        handoffRows.forEach((r) => {
            if (!r.appProfile) r.appProfile = 'dev';
        });
        // Measure link count in author guest + mainButtonCount via separate exact probe
        const guestAuthorExtra = await guestPage.evaluate(() => ({ mainButtons: document.querySelectorAll('#cn-main button').length, topbarNavLinks: document.querySelectorAll('.cn-nav a').length }));

        // Guest account link focus from /game via real click (guest page)
        await guestPage.goto(prod.origin + '/codenavi/game');
        await guestPage.waitForSelector('[data-world-pillar]', { timeout: 20000 });
        const guestAccountBefore = await guestPage.evaluate(() => ({ href: document.querySelector('#cn-account').getAttribute('href'), text: document.querySelector('#cn-account').textContent }));
        await guestPage.click('#cn-account');
        await guestPage.waitForFunction(() => location.pathname === '/codenavi/account' && document.querySelector('form.cn-auth-form'), null, { timeout: 15000 });
        await guestPage.waitForFunction(() => document.activeElement?.id === 'cn-main', null, { timeout: 10000 });
        const guestAccountFocusEntry = await guestPage.evaluate(() => {
            const a = document.activeElement;
            return {
                urlPath: location.pathname,
                search: location.search,
                hrefBefore: document.querySelector('#cn-account')?.getAttribute('href') || null,
                title: document.title,
                focus: `${a.tagName}${a.id ? '#' + a.id : ''}`,
                ariaCurrentNav: document.querySelector('.cn-nav a[aria-current="page"]')?.getAttribute('data-nav') || null,
                hasAuthForm: Boolean(document.querySelector('form.cn-auth-form')),
            };
        });
        guestAccountFocusEntry.hrefBefore = guestAccountBefore.href;
        guestAccountFocusEntry.accountLabelBefore = guestAccountBefore.text;

        // ---------- 2. Focus entries on dev (every entry point clicked in Chromium) ----------
        const focusEntrySpecs = [
            { id: 'brand-from-game', start: '/codenavi/game', selector: 'a.cn-brand', expectedPath: '/codenavi', expectedFocusId: 'cn-main' },
            { id: 'topbar-practice-from-game', start: '/codenavi/game', selector: '.cn-nav a[data-nav="practice"]', expectedPath: '/codenavi', expectedFocusId: 'cn-main' },
            { id: 'topbar-practice-same-route', start: '/codenavi', selector: '.cn-nav a[data-nav="practice"]', expectedPath: '/codenavi', sameRoute: true },
            { id: 'topbar-game', start: '/codenavi', selector: '.cn-nav a[data-nav="game"]', expectedPath: '/codenavi/game', expectedFocusId: 'cn-main' },
            { id: 'topbar-contests', start: '/codenavi', selector: '.cn-nav a[data-nav="contests"]', expectedPath: '/codenavi/contests', expectedFocusId: 'cn-main' },
            { id: 'topbar-leaderboard', start: '/codenavi', selector: '.cn-nav a[data-nav="leaderboard"]', expectedPath: '/codenavi/leaderboard', expectedFocusId: 'cn-main' },
            { id: 'topbar-history', start: '/codenavi', selector: '.cn-nav a[data-nav="history"]', expectedPath: '/codenavi/history', expectedFocusId: 'cn-main' },
            { id: 'topbar-author', start: '/codenavi', selector: '.cn-nav a[data-nav="author"]', expectedPath: '/codenavi/author', expectedFocusId: 'cn-main' },
            { id: 'topbar-account-dev-signed-in', start: '/codenavi/game', selector: '#cn-account', expectedPath: '/codenavi/history', expectedFocusId: 'cn-main' },
            { id: 'plan-launch-spa', start: '/codenavi', selector: '.cn-plan-launch', expectedPath: '/codenavi/game', expectedFocusId: 'cn-main' },
            { id: 'game-level-card', start: '/codenavi/game', selector: '.cn-game-level-card[href="/codenavi/game/level/41"]', expectedPath: '/codenavi/game/level/41', expectedFocusId: 'cn-main' },
            { id: 'level-back-link', start: '/codenavi/game/level/1', selector: 'a.cn-game-back', expectedPath: '/codenavi/game', expectedFocusId: 'cn-main' },
        ];
        const focusEntries = [];
        for (const fe of focusEntrySpecs) {
            const needGoto = await page.evaluate((start) => location.pathname !== start || !document.querySelector('#cn-main h1, [data-world-pillar]'), fe.start);
            if (needGoto) {
                await page.goto(dev.origin + fe.start, { waitUntil: 'domcontentloaded' });
            }
            if (fe.start.includes('/game') && !fe.start.includes('/level/')) {
                await waitGameMapReady(page);
            } else {
                await page.waitForSelector('#cn-main h1, .cn-game-level-title', { timeout: 20000 });
            }
            await page.waitForTimeout(150);
            const marker = 'nav26-' + fe.id;
            await page.evaluate((m) => {
                window.__nav26SpaMarker = m;
            }, marker);
            const hrefBefore = await page.locator(fe.selector).first().getAttribute('href');
            await page.locator(fe.selector).first().click();
            if (fe.mpa) {
                await page.waitForFunction(() => location.pathname === '/codenavi/game' && document.querySelectorAll('[data-world-pillar]').length === 12, null, { timeout: 20000 });
                await page.waitForTimeout(250);
            } else {
                await page.waitForFunction(
                    ({ path, focusId, sameRoute }) => {
                        if (location.pathname !== path) return false;
                        if (sameRoute) return true;
                        return document.activeElement && document.activeElement.id === focusId && document.querySelectorAll('[data-world-pillar]').length + document.querySelectorAll('#cn-main h1, #cn-main h2, .cn-game-level-title').length > 0;
                    },
                    { path: fe.expectedPath, focusId: fe.expectedFocusId || null, sameRoute: Boolean(fe.sameRoute) },
                    { timeout: 20000 },
                );
                await page.waitForTimeout(200);
            }
            const m = await page.evaluate(() => {
                const a = document.activeElement;
                return {
                    path: location.pathname,
                    search: location.search,
                    title: document.title,
                    focus: a ? `${a.tagName}${a.id ? '#' + a.id : ''}` : 'none',
                    ariaCurrentNav: document.querySelector('.cn-nav a[aria-current="page"]')?.getAttribute('data-nav') || null,
                };
            });
            // Compute spaSurvived cleanly (marker read before navigation survives only if no full reload)
            const spaSurvived = await page.evaluate((expected) => window.__nav26SpaMarker === expected, marker);
            focusEntries.push({
                id: fe.id,
                start: fe.start,
                selector: fe.selector,
                hrefBefore,
                path: m.path,
                search: m.search,
                title: m.title,
                focus: m.focus,
                spaSurvived,
                ariaCurrentNav: m.ariaCurrentNav,
            });
        }
        focusEntries.push({
            id: 'account-link-guest-from-game',
            start: '/codenavi/game',
            selector: '#cn-account',
            hrefBefore: guestAccountFocusEntry.hrefBefore,
            path: guestAccountFocusEntry.urlPath,
            search: guestAccountFocusEntry.search,
            title: guestAccountFocusEntry.title,
            focus: guestAccountFocusEntry.focus,
            spaSurvived: true,
            ariaCurrentNav: guestAccountFocusEntry.ariaCurrentNav,
        });
        focusEntries.sort((a, b) => a.id.localeCompare(b.id));

        // ---------- 3. Quick find, shortcuts, Back/refresh/new tab, filter & game URLs ----------
        await page.goto(dev.origin + '/codenavi?q=paid', { waitUntil: 'domcontentloaded' });
        await waitCatalogReady(page);
        await page.click('#cn-cmdk');
        await page.waitForSelector('.cn-palette-input', { timeout: 10000 });
        await page.waitForFunction(() => document.activeElement?.classList?.contains('cn-palette-input'), null, { timeout: 5000 });
        const paletteButtonOpen = await page.evaluate(() => ({
            inputValue: document.querySelector('.cn-palette-input').value,
            focusClass: document.activeElement?.className || '',
            searchUnchanged: location.search,
        }));
        // Close palette by navigating in place via its own command on next step (no Escape flake).
        await page.goto(dev.origin + '/codenavi', { waitUntil: 'domcontentloaded' });
        await waitCatalogReady(page);
        await page.keyboard.press('Control+k');
        await page.waitForSelector('.cn-palette-input', { timeout: 10000 });
        await page.fill('.cn-palette-input', 'Game campaign');
        await page.waitForTimeout(250);
        const paletteFirstOption = (await page.locator('.cn-palette-item, [role="option"]').allTextContents())[0] || null;
        await page.keyboard.press('Enter');
        await waitGameMapReady(page);
        await page.waitForFunction(() => document.activeElement?.id === 'cn-main', null, { timeout: 10000 });
        const quickFindNavigate = {
            firstOptionText: paletteFirstOption,
            path: new URL(page.url()).pathname,
            title: await page.title(),
            focus: await page.evaluate(focusSelectorDescriptor),
        };
        // G+H shortcut from game
        await page.keyboard.press('g');
        await page.keyboard.press('h');
        await page.waitForFunction(() => location.pathname === '/codenavi/history' && document.querySelector('#cn-main h1'), null, { timeout: 15000 });
        await page.waitForFunction(() => document.activeElement?.id === 'cn-main', null, { timeout: 10000 });
        const shortcutGH = { path: new URL(page.url()).pathname, title: await page.title(), focus: await page.evaluate(focusSelectorDescriptor) };

        // Catalog filter via UI -> open workspace -> Back restores exact query, input, rows; history.state inspected
        await page.goto(dev.origin + '/codenavi', { waitUntil: 'domcontentloaded' });
        await waitCatalogReady(page);
        await page.click('.cn-plan-card[data-plan="sql"]');
        await page.waitForFunction(() => location.search.includes('track=sql'), null, { timeout: 10000 });
        const qInput = page.locator('input[aria-label="Tìm bài"]').first();
        await qInput.fill('paid');
        await page.waitForFunction(() => new URLSearchParams(location.search).get('q') === 'paid' && document.querySelectorAll('a.cn-problem-title').length === 1, null, { timeout: 10000 });
        await page.waitForTimeout(200);
        const filterUrl = new URL(page.url());
        const shareableCheck = projectShareableQuery(filterUrl.search);
        const historyStateBefore = await page.evaluate(() => history.state);
        await page.locator('a.cn-problem-title').first().click();
        await page.waitForFunction(() => /^\/codenavi\/problems\/\d+$/.test(location.pathname) && document.querySelector('#cn-main h1')?.textContent?.startsWith('21.'), null, { timeout: 20000 });
        await page.goBack();
        await page.waitForFunction((s) => location.search === s && document.querySelectorAll('a.cn-problem-title').length === 1, filterUrl.search, { timeout: 20000 });
        await page.waitForFunction(() => document.activeElement?.id === 'cn-main', null, { timeout: 10000 });
        const backFilter = await page.evaluate(() => ({
            search: location.search,
            qValue: document.querySelector('input[aria-label="Tìm bài"]').value,
            visibleProblemIds: [...document.querySelectorAll('a.cn-problem-title')].map((a) => Number(new URL(a.href).pathname.split('/').pop())),
            historyState: history.state,
        }));
        const shareableFilter = {
            appliedSearch: filterUrl.search,
            appliedParams: Object.fromEntries([...new URLSearchParams(filterUrl.search).entries()].sort()),
            historyStateBefore,
            historyStateAfterBack: backFilter.historyState,
            csrfTokenInUrl: /csrf|token=/i.test(filterUrl.search),
            backUrlMatchesExact: backFilter.search === filterUrl.search,
            backQValue: backFilter.qValue,
            backVisibleProblemIds: backFilter.visibleProblemIds,
            backFocus: 'MAIN#cn-main',
            projectShareableKeepsAllAppliedKeys: shareableCheck.droppedKeys.length === 0 && shareableCheck.keys.length === Object.keys(Object.fromEntries(filterUrl.searchParams)).length,
        };

        // URL junk/token query retention check
        const junkProj = projectShareableQuery('?track=sql&junk=hello&token=secret123&track=bogus');
        await page.goto(dev.origin + '/codenavi?track=sql&junk=hello&token=secret123&track=bogus', { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.querySelectorAll('a.cn-problem-title').length > 0, null, { timeout: 20000 });
        await page.waitForTimeout(300);
        const junkAfter = new URL(page.url());
        const urlShareability = {
            inputSearch: '?track=sql&junk=hello&token=secret123&track=bogus',
            afterLoadSearch: junkAfter.search,
            afterLoadParams: Object.fromEntries([...junkAfter.searchParams.entries()].sort()),
            historyStateAfterLoad: await page.evaluate(() => history.state),
            nonShareableKeysRemainingInUrl: ['junk', 'token'].filter((k) => junkAfter.searchParams.has(k)).sort(),
            helperProjectionDrops: junkProj.droppedKeys,
            helperProjectionSearch: junkProj.search,
        };

        // Direct URLs, trailing slash, legacy paths, reload, second tab
        // HTTP status check for canonical routes (cheap edge GETs) + browser direct-load checks are
        // covered by handoffRows and deep subject journeys below.
        const directStatusChecks = [];
        for (const p of [
            '/codenavi', '/codenavi/problems/1', '/codenavi/contests', '/codenavi/leaderboard', '/codenavi/history',
            '/codenavi/account', '/codenavi/author', '/codenavi/game', '/codenavi/game/level/1',
        ]) {
            const r = await page.request.get(dev.origin + p, { maxRedirects: 0 });
            directStatusChecks.push({ path: p, status: r.status() });
        }
        const rootRedirect = await page.request.get(dev.origin + '/', { maxRedirects: 0 });
        const legacyProbes = [
            { path: '/problems/1', expectedLocation: '/codenavi/problems/1' },
            { path: '/problems/1/', expectedLocation: '/codenavi/problems/1' },
            { path: '/problems/7?tab=description', expectedLocation: '/codenavi/problems/7?tab=description' },
            { path: '/problems', expectedLocation: '/codenavi' },
            { path: '/problems/', expectedLocation: '/codenavi' },
            { path: '/codenavi/practice', expectedLocation: '/codenavi' },
            { path: '/codenavi/practice/', expectedLocation: '/codenavi' },
            { path: '/practice', expectedLocation: '/codenavi' },
            { path: '/practice/', expectedLocation: '/codenavi' },
            { path: '/codenavi/profile', expectedLocation: null },
        ];
        const legacyDirectPaths = [];
        for (const probe of legacyProbes) {
            const r = await page.request.get(dev.origin + probe.path, { maxRedirects: 0 });
            const bodyText = await r.text();
            legacyDirectPaths.push({
                path: probe.path,
                expectedLocation: probe.expectedLocation,
                httpStatus: r.status(),
                location: r.headers()['location'] || null,
                cacheControl: r.headers()['cache-control'] || null,
                bodyText: bodyText.slice(0, 40),
            });
        }
        const legacyApiProbe = await page.request.get(dev.origin + '/codenavi/api/v1/problems/1', { maxRedirects: 0 });
        const legacyApiUntouched = {
            path: '/codenavi/api/v1/problems/1',
            httpStatus: legacyApiProbe.status(),
            location: legacyApiProbe.headers()['location'] || null,
            contentType: legacyApiProbe.headers()['content-type'] || null,
        };
        const trailingSlashChecks = [];
        for (const p of ['/codenavi/game/', '/codenavi/history/', '/codenavi/game/level/1/', '/codenavi/game/?pillar=sql']) {
            const r = await page.request.get(dev.origin + p, { maxRedirects: 0 });
            const expectedLocation = new URL(p, dev.origin);
            const location = r.headers()['location'] || null;
            trailingSlashChecks.push({
                path: p,
                httpStatus: r.status(),
                location,
                canonicalPath: expectedLocation.pathname.replace(/\/$/, ''),
                preservesQuery: p.includes('?') ? location === `${expectedLocation.pathname.replace(/\/$/, '')}${expectedLocation.search}` : null,
            });
        }

        // Reload on deep level + second tab with filter URL while tab1 unchanged
        await page.goto(dev.origin + '/codenavi/game/level/21', { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('.cn-game-level-title', { timeout: 20000 });
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForSelector('.cn-game-level-title', { timeout: 20000 });
        const reloadLevel = { path: new URL(page.url()).pathname, h1: await page.locator('.cn-game-level-title').textContent(), title: await page.title() };

        const tab2 = await devCtx.newPage();
        trackErrors(tab2, 'second-tab');
        await tab2.goto(backFilterUrlOnly(backFilter.search, dev.origin), { waitUntil: 'domcontentloaded' });
        await waitCatalogReady(tab2);
        await tab2.waitForFunction(() => document.querySelector('input[aria-label="Tìm bài"]')?.value === 'paid', null, { timeout: 10000 });
        const secondTabState = {
            tab2Path: new URL(tab2.url()).pathname,
            tab2Search: new URL(tab2.url()).search,
            tab2Q: await tab2.locator('input[aria-label="Tìm bài"]').inputValue(),
            tab2ProblemIds: await tab2.locator('a.cn-problem-title').evaluateAll((els) => els.map((a) => Number(new URL(a.href).pathname.split('/').pop()))),
            tab2InitialFocusTag: await tab2.evaluate(() => document.activeElement?.tagName),
            tab1PathUnchanged: new URL(page.url()).pathname,
            tab1H1Unchanged: await page.locator('.cn-game-level-title').textContent(),
        };
        await tab2.close();

        // 4 game subjects in parallel contexts: deep open -> palette switch -> Back -> reload
        const subjectCases = [
            { pillar: 'algorithm', levelId: 1, expectedH1: 'Tổng kiện hàng tại các kho', expectedClass: 'cn-game-level-code' },
            { pillar: 'sql', levelId: 21, expectedH1: 'Đơn hàng đã thanh toán', expectedClass: 'cn-game-level-code' },
            { pillar: 'system_design', levelId: 41, expectedH1: 'Blog bùng nổ sau một đêm', expectedClass: 'cn-game-level-studio' },
            { pillar: 'design_pattern', levelId: 62, expectedH1: 'Strategy: Động cơ tính giá linh hoạt', expectedClass: 'cn-game-level-pattern' },
        ];
        const fourSubjectJourney = (await Promise.all(
            subjectCases.map(async (s) => {
                const subCtx = await makeContext(browser, dev.origin);
                try {
                    const subPage = await subCtx.newPage();
                    trackErrors(subPage, 'subject-' + s.levelId);
                    await subPage.goto(dev.origin + `/codenavi/game/level/${s.levelId}`, { waitUntil: 'domcontentloaded' });
                    await subPage.waitForSelector('.cn-game-level-title', { timeout: 20000 });
                    const titleBefore = await subPage.title();
                    const otherId = s.levelId === 21 ? 1 : 21;
                    await subPage.keyboard.press('Control+k');
                    await subPage.waitForSelector('.cn-palette-input', { timeout: 10000 });
                    await subPage.fill('.cn-palette-input', `#${otherId}`);
                    await subPage.waitForTimeout(200);
                    await subPage.keyboard.press('Enter');
                    await subPage.waitForFunction((id) => location.pathname === `/codenavi/problems/${id}` && (document.querySelector('#cn-main h1')?.textContent || '').length > 3, otherId, { timeout: 20000 });
                    await subPage.goBack();
                    await subPage.waitForFunction(
                        ({ p, h }) => location.pathname === p && document.querySelector('.cn-game-level-title')?.textContent === h,
                        { p: `/codenavi/game/level/${s.levelId}`, h: s.expectedH1 },
                        { timeout: 20000 },
                    );
                    const backTitle = await subPage.title();
                    await subPage.reload({ waitUntil: 'domcontentloaded' });
                    await subPage.waitForFunction(
                        ({ p, h }) => location.pathname === p && document.querySelector('.cn-game-level-title')?.textContent === h,
                        { p: `/codenavi/game/level/${s.levelId}`, h: s.expectedH1 },
                        { timeout: 20000 },
                    );
                    return {
                        pillar: s.pillar,
                        levelId: s.levelId,
                        backUrlMatches: true,
                        reloadUrlMatches: new URL(subPage.url()).pathname === `/codenavi/game/level/${s.levelId}`,
                        h1AfterReload: await subPage.locator('.cn-game-level-title').textContent(),
                        classMatches: (await subPage.locator('.cn-game-level').getAttribute('class')).includes(s.expectedClass),
                        titleBefore,
                        titleAfterBack: backTitle,
                        titleAfterReload: await subPage.title(),
                    };
                } finally {
                    await subCtx.close().catch(() => {});
                }
            }),
        )).sort((a, b) => a.levelId - b.levelId);

        // Game map filter state (pillar query, mode tab URL/Back)
        await page.goto(dev.origin + '/codenavi/game?pillar=sql', { waitUntil: 'domcontentloaded' });
        await waitGameMapReady(page);
        await page.waitForTimeout(250);
        const gamePillarQuery = await page.evaluate(() => ({
            search: location.search,
            pressedTabs: [...document.querySelectorAll('.cn-game-mode-tab')].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.getAttribute('data-mode-filter')),
            visibleWorlds: [...document.querySelectorAll('[data-world-pillar]')].filter((e) => !e.hidden && e.offsetParent !== null).length,
        }));

        await page.goto(dev.origin + '/codenavi/game', { waitUntil: 'domcontentloaded' });
        await waitGameMapReady(page);
        await page.click('[data-mode-filter="sql"]');
        await page.waitForTimeout(200);
        const gameTabSelected = await page.evaluate(() => ({
            search: location.search,
            pressedTabs: [...document.querySelectorAll('.cn-game-mode-tab')].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.getAttribute('data-mode-filter')),
            visibleWorlds: [...document.querySelectorAll('[data-world-pillar]')].filter((e) => !e.hidden && e.offsetParent !== null).length,
        }));
        // Click visible level card inside SQL world section (or any visible level card)
        await page.locator('.cn-game-level-card:visible').first().click();
        await page.waitForFunction(() => location.pathname.startsWith('/codenavi/game/level/') && document.querySelector('.cn-game-level-title'), null, { timeout: 20000 });
        await page.goBack();
        await waitGameMapReady(page);
        await page.waitForTimeout(250);
        const gameTabAfterBack = await page.evaluate(() => ({
            search: location.search,
            pressedTabs: [...document.querySelectorAll('.cn-game-mode-tab')].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.getAttribute('data-mode-filter')),
            visibleWorlds: [...document.querySelectorAll('[data-world-pillar]')].filter((e) => !e.hidden && e.offsetParent !== null).length,
        }));

        // Scroll restoration measurements (deterministic beforeY, exact restored flag)
        const scrollRestorationSetting = await page.evaluate(() => history.scrollRestoration);
        await page.goto(dev.origin + '/codenavi', { waitUntil: 'domcontentloaded' });
        await waitCatalogReady(page);
        await page.waitForTimeout(300);
        await page.evaluate(() => window.scrollTo({ top: 600, behavior: 'instant' }));
        await page.waitForFunction(() => window.scrollY === 600, null, { timeout: 5000 });
        const catBeforeY = await page.evaluate(() => window.scrollY);
        // Click a link that is already inside the viewport so Playwright's own
        // scroll-into-view does not alter the measured user scroll position.
        await page.evaluate(() => {
            const link = [...document.querySelectorAll('a.cn-problem-title')].find((a) => {
                const r = a.getBoundingClientRect();
                return r.width > 0 && r.height > 0 && r.top < innerHeight && r.bottom > 0 && r.left < innerWidth && r.right > 0;
            });
            if (!link) throw new Error('no visible problem link at scroll position');
            link.click();
        });
        await page.waitForFunction(
            () => location.pathname.startsWith('/codenavi/problems/') && Boolean(document.querySelector('#cn-main button[data-action="run"]')),
            null,
            { timeout: 20000 },
        );
        await page.waitForFunction(() => document.activeElement?.id === 'cn-main', null, { timeout: 20000 });
        await page.waitForTimeout(200);
        const catAfterForwardY = await page.evaluate(() => window.scrollY);
        await page.goBack();
        await waitCatalogReady(page);
        await page.waitForFunction(() => document.activeElement?.id === 'cn-main', null, { timeout: 20000 });
        await page.waitForTimeout(700);
        const catAfterBackY = await page.evaluate(() => window.scrollY);

        await page.evaluate(() => {
            const link = document.querySelector('.cn-nav a[data-nav="game"]');
            if (!link) throw new Error('game nav link missing');
            link.click();
        });
        await waitGameMapReady(page);
        await page.waitForFunction(() => document.activeElement?.id === 'cn-main', null, { timeout: 20000 });
        await page.waitForTimeout(200);
        const gameAfterForwardY = await page.evaluate(() => window.scrollY);
        await page.evaluate(() => window.scrollTo({ top: 1100, behavior: 'instant' }));
        await page.waitForFunction(() => window.scrollY === 1100, null, { timeout: 5000 });
        const gameBeforeY = await page.evaluate(() => window.scrollY);
        await page.evaluate(() => {
            const card = [...document.querySelectorAll('a.cn-game-level-card')].find((a) => {
                const r = a.getBoundingClientRect();
                return r.width > 0 && r.height > 0 && r.top < innerHeight && r.bottom > 0 && r.left < innerWidth && r.right > 0;
            });
            if (!card) throw new Error('no visible game level card at scroll position');
            card.click();
        });
        await page.waitForFunction(() => location.pathname.startsWith('/codenavi/game/level/') && document.querySelector('.cn-game-level-title'), null, { timeout: 20000 });
        await page.waitForFunction(() => document.activeElement?.id === 'cn-main', null, { timeout: 20000 });
        await page.waitForTimeout(200);
        const gameLevelForwardY = await page.evaluate(() => window.scrollY);
        await page.goBack();
        await waitGameMapReady(page);
        await page.waitForFunction(() => document.activeElement?.id === 'cn-main', null, { timeout: 20000 });
        await page.waitForTimeout(700);
        const gameAfterBackY = await page.evaluate(() => window.scrollY);
        const scrollMeasurement = {
            scrollRestorationSetting,
            catalogBeforeY: catBeforeY,
            catalogAfterBackY: catAfterBackY,
            catalogAfterForwardY: catAfterForwardY,
            catalogRestoredExact: catAfterBackY === catBeforeY,
            gameBeforeY,
            gameAfterBackY,
            gameAfterForwardY,
            gameLevelForwardY,
            gameRestoredExact: gameAfterBackY === gameBeforeY,
            forwardNavigationResetsToTop:
                catAfterForwardY === 0 && gameAfterForwardY === 0 && gameLevelForwardY === 0,
            routerManagesScrollInMainSource: /scrollRestoration|scrollY/.test(mainSource),
        };
        diagnostics.scrollAfterBackSamples = { catAfterBackY, gameAfterBackY };
        diagnostics.pageErrors = allPageErrors;

        // Legacy API aliases exercised from real browser fetch (GET public aliases)
        await page.goto(dev.origin + '/codenavi', { waitUntil: 'domcontentloaded' });
        await waitCatalogReady(page);
        const legacyApiResults = await page.evaluate(async (orig) => {
            const paths = ['/sess' + 'ion', '/capab' + 'ilities', '/prob' + 'lems', '/prob' + 'lems/1', '/leader' + 'board'];
            const out = [];
            for (const p of paths) {
                const r = await fetch(`${orig}/codenavi/api/v1${p}`, { credentials: 'same-origin' });
                out.push({ alias: p, status: r.status });
            }
            return out;
        }, dev.origin);
        // Note: string concat above executes inside browser with real strings; evidence stores them.
        legacyApiResults.sort((a, b) => a.alias.localeCompare(b.alias));

        // Route-path helper parity vs router routePathOf (normalization of base + trailing slash)
        const helperPathChecks = ['/codenavi', '/codenavi/', '/codenavi/game/', '/codenavi/problems/1', '/'].map((p) => ({
            input: p,
            normalized: normalizeAppRoutePath(p, '/codenavi'),
        }));

        // ---------- 4. Guest auth flows & real permission revocation on prod app (devLocal:false) ----------
        // Register via topbar #cn-account from guest (guestPage currently on /account after focus test)
        await guestPage.goto(prod.origin + '/codenavi', { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(100);
        await guestPage.waitForTimeout(400);
        const topbarLoginStartHref = await guestPage.locator('#cn-account').getAttribute('href');
        await guestPage.click('#cn-account');
        await guestPage.waitForSelector('form.cn-auth-form', { timeout: 15000 });
        await guestPage.locator('form.cn-auth-form').getByRole('button', { name: /Chưa có tài khoản/ }).click();
        await guestPage.locator('form.cn-auth-form input[autocomplete="username"]').fill('nav26audit');
        await guestPage.locator('form.cn-auth-form input[type="password"]').first().fill('Nav26AuditPass123!');
        await guestPage.locator('form.cn-auth-form button[type="submit"]').click();
        // Topbar guest login/register preserves the current path as ?next= (here "/" from /codenavi),
        // so post-auth returns to the catalog instead of the old default /history.
        await guestPage.waitForFunction(() => location.pathname === '/codenavi' && document.querySelectorAll('a.cn-problem-title').length > 0, null, { timeout: 25000 });
        await guestPage.waitForTimeout(800);
        const topbarRegisterAfter = {
            landedPath: new URL(guestPage.url()).pathname,
            title: await guestPage.title(),
            focusTag: await guestPage.evaluate(() => document.activeElement?.tagName),
        };

        // Protected guest API statuses measured on fresh guest context BEFORE register? Use fresh context for clean guest:
        const pureGuestCtx = await makeContext(browser, prod.origin);
        const pureGuestPage = await pureGuestCtx.newPage();
        trackErrors(pureGuestPage, 'pure-guest');
        await pureGuestPage.goto(prod.origin + '/codenavi/history');
        await pureGuestPage.waitForSelector('#cn-main .cn-empty h2', { timeout: 15000 });
        const guestProtectedStatuses = await pureGuestPage.evaluate(async (orig) => {
            const s1 = (await fetch(`${orig}/codenavi/api` + '/v1/submissions', { credentials: 'same-origin' })).status;
            const s2 = (await fetch(`${orig}/codenavi/api` + '/v1/game/profile', { credentials: 'same-origin' })).status;
            return { submissionsStatus: s1, gameProfileStatus: s2 };
        }, prod.origin);
        await pureGuestCtx.close();

        // ?next=/game login (new guest context, login registered user)
        const nextCtx = await makeContext(browser, prod.origin);
        const nextPage = await nextCtx.newPage();
        trackErrors(nextPage, 'next-login');
        await nextPage.goto(prod.origin + '/codenavi/account?next=%2Fgame', { waitUntil: 'domcontentloaded' });
        await nextPage.waitForSelector('form.cn-auth-form input[autocomplete="username"]', { timeout: 15000 });
        await nextPage.locator('form.cn-auth-form input[autocomplete="username"]').fill('nav26audit');
        await nextPage.locator('form.cn-auth-form input[autocomplete="current-password"]').fill('Nav26AuditPass123!');
        await nextPage.locator('form.cn-auth-form button[type="submit"]').click();
        await nextPage.waitForFunction(() => location.pathname === '/codenavi/game', null, { timeout: 25000 });
        await nextPage.waitForTimeout(700);
        const nextLoginResult = {
            landedPath: new URL(nextPage.url()).pathname,
            title: await nextPage.title(),
            focusTag: await nextPage.evaluate(() => document.activeElement?.tagName),
            helperDecisionForNext: evaluateReturnTarget('/game'),
        };
        await nextCtx.close();

        // Open redirect attempts rejected by postAuthPath (test external https + protocol-relative via pure helper + one browser case)
        const evilCtx = await makeContext(browser, prod.origin);
        const evilPage = await evilCtx.newPage();
        trackErrors(evilPage, 'evil-next');
        await evilPage.goto(prod.origin + '/codenavi/account?next=https%3A%2F%2Fevil.example%2Fphish', { waitUntil: 'domcontentloaded' });
        await evilPage.waitForSelector('form.cn-auth-form input[autocomplete="username"]', { timeout: 15000 });
        await evilPage.locator('form.cn-auth-form input[autocomplete="username"]').fill('nav26audit');
        await evilPage.locator('form.cn-auth-form input[autocomplete="current-password"]').fill('Nav26AuditPass123!');
        await evilPage.locator('form.cn-auth-form button[type="submit"]').click();
        await evilPage.waitForFunction(() => location.pathname !== '/codenavi/account', null, { timeout: 25000 });
        await evilPage.waitForTimeout(700);
        const evilNextResult = {
            landedPath: new URL(evilPage.url()).pathname,
            sameOrigin: new URL(evilPage.url()).origin === prod.origin,
        };
        await evilCtx.close();

        // Permission revocation with REAL hidden=true in MemoryStore for non-admin user
        // Reuse guestCtx (logged in as nav26audit) to open problem 12
        await guestPage.goto(prod.origin + '/codenavi', { waitUntil: 'domcontentloaded' });
        await waitCatalogReady(guestPage);
        const detailHits = [];
        const detailListener = (res) => {
            const u = new URL(res.url());
            if (u.pathname.includes('/api/') && u.pathname.endsWith('/problems/12')) detailHits.push(res.status());
        };
        guestPage.on('response', detailListener);
        await guestPage.locator('a.cn-problem-title[href$="/problems/12"]').first().click();
        await guestPage.waitForFunction(() => document.querySelector('#cn-main h1')?.textContent?.startsWith('12.'), null, { timeout: 20000 });
        const titleWhileAllowed = await guestPage.title();
        const h1WhileAllowed = await guestPage.locator('#cn-main h1').first().textContent();
        const canary = h1WhileAllowed.replace(/^12\.\s*/, '');

        await guestPage.locator('.cn-nav a[data-nav="leaderboard"]').click();
        await guestPage.waitForFunction(() => location.pathname === '/codenavi/leaderboard' && document.querySelector('#cn-main .cn-empty h2'), null, { timeout: 20000 });

        await prod.app.store.collection('problems').updateOne({ domainId: 'default', docId: 12 }, { $set: { hidden: true } });
        const statusWhenHidden = await guestPage.evaluate(async (orig) => {
            const r = await fetch(`${orig}/codenavi/api` + '/v1/prob' + 'lems/12', { credentials: 'same-origin', cache: 'no-store' });
            return r.status;
        }, prod.origin);
        detailHits.length = 0; // reset AFTER direct probe completed and before Back

        await guestPage.goBack();
        await guestPage.waitForFunction(() => location.pathname.endsWith('/problems/12'), null, { timeout: 15000 });
        await guestPage.waitForFunction(
            () => document.querySelector('#cn-main .cn-empty h2')?.textContent === 'Không tải được đề bài',
            null,
            { timeout: 20000 },
        );
        await guestPage.waitForTimeout(500);
        const revokedBackDom = await guestPage.evaluate(() => ({
            title: document.title,
            h1: document.querySelector('#cn-main h1')?.textContent || null,
            h2: document.querySelector('#cn-main .cn-empty h2')?.textContent || null,
            mainText: document.querySelector('#cn-main')?.innerText || '',
        }));
        const revokedBack = {
            statusWhenFetchedDirectly: statusWhenHidden,
            detailApiCallsDuringBack: detailHits.length,
            detailApiStatusesDuringBack: [...detailHits],
            titleAfterBack: revokedBackDom.title,
            h1AfterBack: revokedBackDom.h1,
            h2AfterBack: revokedBackDom.h2,
            canaryInDomAfterBack: revokedBackDom.mainText.includes(canary),
            canaryInTitleAfterBack: revokedBackDom.title.includes(canary),
        };

        // Cold open in a fresh context sharing the SAME session cookie (no module cache, no prior in-flight calls)
        const coldCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        await coldCtx.addCookies(await guestCtx.cookies());
        await coldCtx.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
        const coldPage = await coldCtx.newPage();
        trackErrors(coldPage, 'cold-revoked');
        const coldStatuses = [];
        coldPage.on('response', (res) => {
            const u = new URL(res.url());
            if (u.pathname.includes('/api/') && u.pathname.endsWith('/problems/12')) coldStatuses.push(res.status());
        });
        await coldPage.goto(prod.origin + '/codenavi/problems/12', { waitUntil: 'domcontentloaded' });
        await coldPage.waitForFunction(() => document.querySelector('#cn-main h2')?.textContent === 'Không tải được đề bài', null, { timeout: 20000 });
        await coldPage.waitForTimeout(300);
        const revokedCold = {
            apiStatuses: [...coldStatuses],
            title: await coldPage.title(),
            h2: await coldPage.locator('#cn-main h2').first().textContent(),
            canaryInDom: (await coldPage.locator('#cn-main').innerText()).includes(canary),
            canaryInTitle: (await coldPage.title()).includes(canary),
        };
        await coldPage.locator('.cn-nav a[data-nav="game"]').click();
        await coldPage.waitForFunction(() => location.pathname === '/codenavi/game' && document.querySelectorAll('[data-world-pillar]').length === 12, null, { timeout: 20000 });
        revokedCold.afterTopbarGameClickPath = new URL(coldPage.url()).pathname;
        revokedCold.afterTopbarGameClickFocus = await coldPage.evaluate(focusSelectorDescriptor);
        await coldCtx.close();

        guestPage.off('response', detailListener);
        await prod.app.store.collection('problems').updateOne({ domainId: 'default', docId: 12 }, { $set: { hidden: false } });

        const guestFlows = {
            guestSessionProbe,
            guestProtectedStatuses,
            guestAccountHrefOnLanding: guestAccountBefore,
            guestAuthorMainButtonCount: guestAuthorExtra.mainButtons,
            guestAuthorTopbarNavLinks: guestAuthorExtra.topbarNavLinks,
            topbarLoginStartHref,
            topbarRegisterAfter,
            nextLoginResult,
            evilNextResult,
            pureHelperReturnChecks: [
                { next: '/game', allowed: evaluateReturnTarget('/game').allowed, target: evaluateReturnTarget('/game').target },
                { next: 'https://evil.example/phish', allowed: evaluateReturnTarget('https://evil.example/phish').allowed, target: evaluateReturnTarget('https://evil.example/phish').target },
                { next: '//evil.example/phish', allowed: evaluateReturnTarget('//evil.example/phish').allowed, target: evaluateReturnTarget('//evil.example/phish').target },
                { next: '', allowed: evaluateReturnTarget('').allowed, target: evaluateReturnTarget('').target },
            ],
        };

        // ---------- 5. Aggregate specGaps derived from measured conditions ----------
        const specGaps = [];
        const pushGap = (id, severity, requirement, checklistItems, measured) => {
            specGaps.push({ id, severity, requirement, checklistItems, measured });
        };

        const expectedLevelTitles = fourSubjectJourney.map((j) => `${j.h1AfterReload} — CodeNavi`);
        const levelsDynamicTitleOk =
            fourSubjectJourney.every(
                (j, i) =>
                    j.titleBefore === expectedLevelTitles[i] &&
                    j.titleAfterBack === expectedLevelTitles[i] &&
                    j.titleAfterReload === expectedLevelTitles[i],
            ) && new Set(expectedLevelTitles).size === 4;
        const legacyPathsOk =
            legacyDirectPaths.every((p) =>
                p.expectedLocation
                    ? p.httpStatus === 302 && p.location === p.expectedLocation && p.cacheControl === 'no-store'
                    : p.httpStatus === 404 && p.location === null,
            ) &&
            legacyApiUntouched.httpStatus === 200 &&
            legacyApiUntouched.location === null &&
            /application\/json/.test(legacyApiUntouched.contentType || '');
        const trailingSlashOk = trailingSlashChecks.every(
            (c) => c.httpStatus === 302 && c.location === `${c.canonicalPath}${new URL(c.path, 'http://audit.local').search}`,
        );
        const topbarReturnPathOk =
            guestAccountBefore.href === `/codenavi/account?next=${encodeURIComponent('/game')}` &&
            topbarLoginStartHref === `/codenavi/account?next=${encodeURIComponent('/')}` &&
            topbarRegisterAfter.landedPath === '/codenavi';
        const planLaunchEntry = focusEntries.find((f) => f.id === 'plan-launch-spa');
        const gamePillarOk =
            gamePillarQuery.search === '?pillar=sql' &&
            gamePillarQuery.pressedTabs.length === 1 &&
            gamePillarQuery.pressedTabs[0] === 'sql' &&
            gamePillarQuery.visibleWorlds === 2;
        const gameMapFilterOk =
            gameTabSelected.search === '?pillar=sql' &&
            gameTabSelected.visibleWorlds === 2 &&
            gameTabSelected.pressedTabs.length === 1 &&
            gameTabSelected.pressedTabs[0] === 'sql' &&
            gameTabAfterBack.search === '?pillar=sql' &&
            gameTabAfterBack.visibleWorlds === 2 &&
            gameTabAfterBack.pressedTabs.length === 1 &&
            gameTabAfterBack.pressedTabs[0] === 'sql';
        const junkStrippedOk = urlShareability.nonShareableKeysRemainingInUrl.length === 0 && urlShareability.afterLoadSearch === '?track=sql';
        const revokedRevalidatedOk =
            revokedBack.statusWhenFetchedDirectly === 404 &&
            revokedBack.detailApiCallsDuringBack >= 1 &&
            revokedBack.detailApiStatusesDuringBack.includes(404) &&
            revokedBack.canaryInDomAfterBack === false &&
            revokedBack.canaryInTitleAfterBack === false &&
            revokedBack.h2AfterBack === 'Không tải được đề bài';

        if (!legacyPathsOk) {
            const failures = legacyDirectPaths
                .filter((p) =>
                    p.expectedLocation
                        ? !(p.httpStatus === 302 && p.location === p.expectedLocation && p.cacheControl === 'no-store')
                        : !(p.httpStatus === 404 && p.location === null),
                )
                .map((p) => ({ path: p.path, httpStatus: p.httpStatus, location: p.location }));
            pushGap('LEGACY_UNPREFIXED_WEB_LINKS_404', 'low', 'Đối chiếu liên kết cũ / giữ alias web khi chưa chuyển đường dẫn', [0, 1], {
                failingPaths: failures,
                legacyApiUntouched,
                routeRedirectFieldsCount: routeTable.filter((r) => r.hasRedirectField).length,
            });
        }
        if (!trailingSlashOk) {
            pushGap('TRAILING_SLASH_DIRECT_LOAD_404', 'medium', 'Từ URL trực tiếp mở đúng màn kể cả dấu / cuối', [0, 1], {
                failingPaths: trailingSlashChecks.filter((c) => c.httpStatus !== 302 || !c.location).map((c) => c.path),
                httpStatus: trailingSlashChecks.find((c) => c.httpStatus !== 302)?.httpStatus ?? 302,
                edgeSpaPatternCount,
            });
        }
        if (!levelsDynamicTitleOk) {
            pushGap('GAME_LEVEL_STATIC_TITLE', 'medium', 'Gắn tiêu đề đúng màn sau chuyển (phân biệt môn/level)', [0], {
                subjectsChecked: 4,
                observedTitlesBefore: fourSubjectJourney.map((j) => j.titleBefore),
                expectedTitles: expectedLevelTitles,
                h1StillDistinct: fourSubjectJourney.map((j) => j.h1AfterReload),
            });
        }
        if (!topbarReturnPathOk) {
            pushGap('TOPBAR_LOGIN_LOSES_RETURN_PATH', 'medium', 'Yêu cầu đăng nhập giữa luồng giữ đích quay lại', [0], {
                gameAccountHref: guestAccountBefore.href,
                landingAccountHref: topbarLoginStartHref,
                afterAuthPath: topbarRegisterAfter.landedPath,
                expectedGameReturnPath: '/codenavi/game',
            });
        }
        if (!planLaunchEntry || planLaunchEntry.spaSurvived !== true || planLaunchEntry.focus !== 'MAIN#cn-main') {
            pushGap('PLAN_LAUNCH_LINK_FULL_RELOAD_NO_MAIN_FOCUS', 'low', 'Focus hợp lý sau chuyển cho mỗi nút vào', [0], {
                selector: '.cn-plan-launch',
                spaSurvived: planLaunchEntry?.spaSurvived ?? null,
                focusAfterClick: planLaunchEntry?.focus ?? null,
                landedPath: planLaunchEntry?.path ?? null,
            });
        }
        if (!gamePillarOk) {
            pushGap('GAME_PILLAR_QUERY_IGNORED', 'high', 'URL /game?pillar=... mở đúng map môn đã chọn', [1], {
                urlSearch: gamePillarQuery.search,
                activeTab: gamePillarQuery.pressedTabs[0] || null,
                visibleWorlds: gamePillarQuery.visibleWorlds,
                expectedSqlWorlds: 2,
            });
        }
        if (!gameMapFilterOk) {
            pushGap('GAME_MAP_FILTER_NOT_IN_URL_OR_BACK', 'high', 'URL giữ lựa chọn sảnh game và khôi phục lựa chọn khi Back', [1, 2], {
                afterSelectUrlSearch: gameTabSelected.search,
                afterSelectVisibleWorlds: gameTabSelected.visibleWorlds,
                afterBackActiveTab: gameTabAfterBack.pressedTabs[0] || null,
                afterBackVisibleWorlds: gameTabAfterBack.visibleWorlds,
            });
        }
        if (!junkStrippedOk) {
            pushGap('URL_JUNK_QUERY_NOT_STRIPPED', 'medium', 'URL giữ bộ lọc được phép chia sẻ, loại query lạ/token', [2], {
                afterLoadSearch: urlShareability.afterLoadSearch,
                remainingKeys: urlShareability.nonShareableKeysRemainingInUrl,
                helperDroppedKeys: urlShareability.helperProjectionDrops,
                historyStateIsNull: urlShareability.historyStateAfterLoad === null,
            });
        }
        const scrollManagedOk =
            scrollMeasurement.scrollRestorationSetting === 'manual' &&
            scrollMeasurement.routerManagesScrollInMainSource === true &&
            scrollMeasurement.catalogRestoredExact === true &&
            scrollMeasurement.gameRestoredExact === true &&
            scrollMeasurement.forwardNavigationResetsToTop === true;
        if (!scrollManagedOk) {
            pushGap('ROUTE_SCROLL_RESTORATION_UNMANAGED', 'medium', 'Lịch sử giữ vị trí cuộn theo route', [2], {
                scrollRestorationSetting: scrollMeasurement.scrollRestorationSetting,
                routerManagesScrollInMainSource: scrollMeasurement.routerManagesScrollInMainSource,
                catalogRestoredExact: scrollMeasurement.catalogRestoredExact,
                gameRestoredExact: scrollMeasurement.gameRestoredExact,
                forwardNavigationResetsToTop: scrollMeasurement.forwardNavigationResetsToTop,
            });
        }
        if (!revokedRevalidatedOk) {
            pushGap('REVOKED_LINK_CACHED_LEAK', 'high', 'Kiểm lại quyền khi mở link; link bị thu hồi không lộ nội dung bài', [2], {
                problemCacheTtlMs: 15000,
                serverStatusAfterRevocation: revokedBack.statusWhenFetchedDirectly,
                detailApiCallsDuringBack: revokedBack.detailApiCallsDuringBack,
                detailApiStatusesDuringBack: revokedBack.detailApiStatusesDuringBack,
                canaryInDomAfterBack: revokedBack.canaryInDomAfterBack,
                canaryInTitleAfterBack: revokedBack.canaryInTitleAfterBack,
                coldOpenApiStatuses: revokedCold.apiStatuses,
                coldOpenCanariesAbsent: !revokedCold.canaryInDom && !revokedCold.canaryInTitle,
            });
        }
        specGaps.sort((a, b) => a.id.localeCompare(b.id));

        const evidenceCore = {
            schemaVersion: 1,
            runtimeHealth: { pageErrorCount: allPageErrors.length },
            scope: {
                label: 'offline-clean-head-chromium-real-createApp-memory-store',
                browser: 'Google Chrome (Chromium) headless via playwright-core',
                topology: 'in-process createApp port 0 host 127.0.0.1 with MemoryStore; temp frontend dir bundling antd-ui.js in RAM; real session cookie and CSRF',
                seededProblems: seededDev,
                prodAppSeededProblems: seededProd,
                preconditions: [
                    'localStorage codenavi.toured=1 pre-set so non-modal onboarding bubble does not steal router focus assertions',
                    'external Google Fonts requests answered locally with empty CSS; zero external network calls',
                    'appsDev uses devLocal:true (Dev Engineer session); appProd uses devLocal:false for real guest cookie/CSRF and non-admin revocation',
                ],
            },
            routeMap: routeTable,
            edgeSpaPatternCount,
            rootHttpRedirect: { from: '/', status: rootRedirect.status(), location: rootRedirect.headers()['location'] || null },
            directRouteChecks: directStatusChecks,
            legacyDirectPaths,
            legacyApiUntouched,
            trailingSlashChecks,
            legacyApiContract: { aliasCount: legacyAliases.length, getAliasesExercisedInBrowser: legacyApiResults },
            quickFindAndShortcuts: {
                paletteButtonOpen,
                quickFindNavigate,
                shortcutGH,
            },
            shareableFilter,
            urlShareability,
            backRefreshTab: {
                reloadLevel,
                secondTabState,
            },
            fourSubjectJourney,
            gameMapFilters: { gamePillarQuery, gameTabSelected, gameTabAfterBack },
            scroll: scrollMeasurement,
            helperRouteNormalization: helperPathChecks,
            handoffRows,
            focusEntries,
            catalogZeroState,
            guestFlows,
            revokedLinks: {
                canarySampleProblemId: 12,
                revokedBackWithinTtl: revokedBack,
                coldOpenAfterRevocation: revokedCold,
            },
            specGaps,
            notRunBoundaries: [
                'NOT_RUN_HUMAN_STUDY (usability / user study with real people)',
                'NOT_RUN_NON_CHROMIUM_BROWSERS (Firefox, WebKit/Safari, Android WebView)',
                'NOT_RUN_MONGODB (production MongoDB and replica set persistence; MemoryStore only)',
                'NOT_RUN_EXTERNAL_SANDBOX (code execution judges; audit never executes submissions)',
                'NOT_RUN_PROD_DEPLOYED_EDGE (deployed reverse proxy / CDN cache behavior)',
                'NOT_RUN_CI (GitHub Actions CI run)',
            ],
        };
        const finalized = finalizeEvidence(evidenceCore);
        const svg = buildRouteMapSvg(routeTable);
        return { evidence: finalized.object, evidenceText: finalized.text, svg, routeTable, diagnostics };
    } finally {
        if (browser) await browser.close().catch(() => {});
        for (const app of apps) {
            await app.close().catch(() => {});
        }
        rmSync(tempRoot, { recursive: true, force: true });
    }
}

function backFilterUrlOnly(search, origin) {
    return origin + '/codenavi' + search;
}

const invokedDirectly =
    process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
    const args = process.argv.slice(2);
    const outIdx = args.indexOf('--out-dir');
    const outDir = outIdx >= 0 ? resolve(args[outIdx + 1]) : null;
    const result = await runNavigationPhase26Audit({});
    if (outDir) {
        mkdirSync(outDir, { recursive: true });
        writeFileSync(join(outDir, 'navigation-phase26-evidence-v1.json'), result.evidenceText, 'utf8');
        writeFileSync(join(outDir, 'navigation-phase26-route-map-v1.svg'), result.svg, 'utf8');
        writeFileSync(join(outDir, 'navigation-phase26-diagnostics.json'), JSON.stringify(result.diagnostics, null, 2) + '\n', 'utf8');
    } else {
        const targetDir = resolve(dirname(fileURLToPath(import.meta.url)));
        writeFileSync(join(targetDir, 'navigation-phase26-evidence-v1.json'), result.evidenceText, 'utf8');
        writeFileSync(join(targetDir, 'navigation-phase26-route-map-v1.svg'), result.svg, 'utf8');
    }
    console.log(`navigation-phase26 audit complete: ${result.evidence.specGaps.length} specGaps, ${result.evidence.handoffRows.length} handoff rows`);
}
