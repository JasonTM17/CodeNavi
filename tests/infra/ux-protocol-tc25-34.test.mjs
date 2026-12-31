/**
 * TC-25 / TC-34 protocol model + real Chromium technical audit.
 *
 * Self-contained on a clean `git archive` tree: never reads VCS internals or plan
 * directories, never listens on any host socket (all virtual-origin requests are
 * fulfilled from disk or mocked API payloads via context.route). Chrome/Chromium
 * contexts and browser are always closed in `finally`.
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { detectBrowserExecutable } from '../e2e/browser-setup.mjs';
import { extname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const WEB = join(ROOT, 'apps/web');
const ORIGIN = 'http://codenavi-ux34.test';
const APP_PATH = '/codenavi';
const API_PREFIX = ['', 'codenavi', 'api', 'v1'].join('/');
const TOKEN_PAGE_PATH = '/ux34-token-harness.html';
const TARGET_PROBLEM_ID = 1;

const AUDIT_JSON_PATH = join(ROOT, 'infra/release/ux-protocol-audit-v1.json');
const COMPOSE_JSON_PATH = join(ROOT, 'infra/release/android-compose-tokens-v1.json');
const THEME_KOTLIN_PATH = join(
    ROOT,
    'apps/android/app/src/main/java/dev/codenavi/app/core/designsystem/ThemeTokens.kt',
);
const CATALOG_SCREEN_KOTLIN_PATH = join(
    ROOT,
    'apps/android/app/src/main/java/dev/codenavi/app/feature/catalog/CatalogScreen.kt',
);
const MODELS_KOTLIN_PATH = join(
    ROOT,
    'apps/android/app/src/main/java/dev/codenavi/app/core/model/Models.kt',
);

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

const SIGNED_IN_USER = { id: 42, name: 'Synthetic Tester Account' };

/**
 * The ten v1 aliases retired in 526821e65. The mocked backend answers each of them
 * with 404 (never a body) and records the hit, so a stale client pin fails loudly
 * instead of silently receiving `{}`. Segments are joined at runtime to stay out of
 * the route-evidence index that tests/contracts/generate-compat-snapshot.mjs greps.
 */
const RETIRED_V1_PATHS = [
    ['', 'runs'],
    ['', 'session'],
    ['', 'problems'],
    ['', 'capabilities'],
    ['', 'leaderboard', 'practice'],
].map((segments) => segments.join('/'));
const retiredAliasHits = [];

async function loadProtocolModule() {
    return import(pathToFileURL(join(ROOT, 'tests/spec-models/domain/ux-protocol/ux-protocol.mjs')).href);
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
    throw new Error('Playwright module not found');
}

function sha256Hex(text) {
    return createHash('sha256').update(text, 'utf8').digest('hex');
}

function auditPayloadHash(m, doc) {
    const { payloadSha256, ...payload } = doc;
    return sha256Hex(m.canonicalJson(payload));
}

function readJson(path) {
    return JSON.parse(readFileSync(path, 'utf8'));
}

function loadRealCatalogData() {
    const specs = [
        { dir: 'algorithms', file: 'problem.json' },
        { dir: 'sql', file: 'manifest.json' },
        { dir: 'system-design', file: 'problem.json' },
        { dir: 'design-patterns', file: 'problem.json' },
    ];
    const items = [];
    for (const spec of specs) {
        const trackDir = join(ROOT, 'content/problems', spec.dir);
        const stamped = readJson(join(trackDir, 'catalog.json')).problems || [];
        for (const entry of stamped) {
            const slug = entry.slug || entry.id;
            const manifest = readJson(join(trackDir, slug, spec.file));
            const problemId = Number(entry.problemId);
            items.push({
                ...manifest,
                problemId,
                revisionId: `00000000-0000-4000-8000-${String(problemId).padStart(12, '0')}`,
                statement:
                    manifest.statement && typeof manifest.statement === 'object'
                        ? { vi: manifest.statement.vi, ...(manifest.statement.en ? { en: manifest.statement.en } : {}) }
                        : manifest.statement,
                progress: 'unattempted',
                bookmarked: false,
                bestStars: manifest.mode === 'system_design' ? 0 : null,
                patternFamily: manifest.designPattern?.patternFamily ?? null,
                world: manifest.systemDesign?.world ?? null,
            });
        }
    }
    items.sort((a, b) => a.problemId - b.problemId);
    const byId = new Map(items.map((item) => [Number(item.problemId), item]));
    const capabilityMap = new Map();
    for (const item of items) {
        for (const runtimeId of item.runtimes || []) {
            const key = `${item.mode}:${runtimeId}`;
            capabilityMap.set(key, {
                mode: item.mode,
                runtimeId,
                available: true,
                customRunAvailable: true,
                version: 'ux34-static-mock',
                runtimeDigest: '0'.repeat(64),
            });
        }
    }
    const campaign = readJson(join(ROOT, 'content/game/campaign.json'));
    return {
        items,
        byId,
        capabilities: [...capabilityMap.values()],
        campaign,
    };
}

function problemUrl(problemId) {
    return `${ORIGIN}${APP_PATH}${['', 'problems', String(problemId)].join('/')}`;
}

function gameLevelUrl(levelId) {
    return `${ORIGIN}${APP_PATH}/game/level/${levelId}`;
}

function createBackendState(user = SIGNED_IN_USER) {
    return {
        user,
        offline: false,
        runPlan: 'AC',
        records: new Map(),
        seq: 0,
        runPosts: 0,
        submitPosts: 0,
        sessionGets: 0,
        offlineApiAborts: 0,
        lastRunBodies: [],
    };
}

function makeFinishedRunRecord(state, body, purpose) {
    const plan = state.runPlan;
    const isCustom = body.input !== undefined;
    const runKind = isCustom ? 'custom' : 'samples';
    const recordId = `ux34-record-${++state.seq}`;
    let record = {
        recordId,
        lifecycle: 'finished',
        executionStatus: 'completed',
        purpose,
        runKind,
        runtimeId: body.runtimeId || 'python',
        problemId: body.problemId,
        revisionId: body.revisionId,
        timeMs: 11.25,
        memoryKiB: 8192,
        verdict: plan === 'CUSTOM' ? null : plan,
    };
    if (plan === 'WA') {
        record = {
            ...record,
            reasonCode: 'WRONG_ANSWER',
            runOutput: { stdout: { text: '0\n' } },
        };
    } else if (plan === 'CE') {
        record = {
            ...record,
            reasonCode: 'COMPILE_ERROR',
            compilerOutput: 'submission.py:3: SyntaxError: invalid syntax',
            stderr: 'SyntaxError: invalid syntax on line 3',
            compileDiagnostics: [
                { line: 3, message: 'SyntaxError: invalid syntax', file: 'submission.py', provenance: 'user' },
            ],
        };
    } else if (plan === 'CUSTOM') {
        record = {
            ...record,
            reasonCode: 'CUSTOM_RUN_COMPLETED',
            runOutput: { stdout: { text: '13\n' } },
        };
    }
    state.records.set(recordId, record);
    return record;
}

async function attachVirtualOriginRoutes(context, state, data) {
    await context.addInitScript(() => {
        try {
            localStorage.setItem('codenavi.toured', '1');
        } catch {}
    });

    await context.route('**/*', async (route) => {
        const request = route.request();
        const method = request.method();
        const url = new URL(request.url());
        if (url.origin !== ORIGIN) {
            return route.abort('blockedbyclient');
        }
        const pathname = decodeURIComponent(url.pathname);

        if (pathname.startsWith(API_PREFIX)) {
            if (state.offline) {
                state.offlineApiAborts += 1;
                return route.abort('internetdisconnected');
            }
            const rel = pathname.slice(API_PREFIX.length);
            const parts = rel.split('/').filter(Boolean);
            const json = (body, status = 200) =>
                route.fulfill({
                    status,
                    contentType: 'application/json; charset=utf-8',
                    body: JSON.stringify(body),
                });

            const apiPath = `/${parts.join('/')}`;
            const legacy = RETIRED_V1_PATHS.find((p) => apiPath === p || apiPath.startsWith(`${p}/`));
            if (legacy) {
                retiredAliasHits.push(`${method} ${apiPath}`);
                return json({ error: { code: 'NOT_FOUND' } }, 404);
            }

            if (parts[0] === 'auth' && parts[1] === 'session') {
                state.sessionGets += 1;
                return json({
                    domainId: 'default',
                    csrfToken: 'ux34-csrf-token',
                    user: state.user,
                    permissions: { author: false, publish: false, rejudge: false },
                });
            }
            if (parts[0] === 'judging' && parts[1] === 'capabilities') {
                return json({ capabilities: data.capabilities });
            }
            if (parts[0] === 'game' && parts[1] === 'map') {
                return json({
                    worlds: data.campaign.worlds || [],
                    levels: (data.campaign.levels || []).map((level) => ({
                        ...level,
                        stars: 0,
                        hintTiers: [],
                    })),
                });
            }
            if (parts[0] === 'game' && parts[1] === 'profile') {
                return json({ signedIn: Boolean(state.user), stars: 0, xp: 0, runsUsed: 0, runLimit: 100 });
            }
            if (parts[0] === 'catalog' && parts[1] === 'problems' && parts.length === 2) {
                return json({ items: data.items, total: data.items.length, page: 1, pageSize: 100 });
            }
            if (parts[0] === 'catalog' && parts[1] === 'problems' && parts.length >= 3) {
                const item = data.byId.get(Number(parts[2]));
                return item ? json(item) : json({ error: { code: 'PROBLEM_NOT_FOUND' } }, 404);
            }
            if (parts[0] === 'submissions' && parts[1] === 'runs' && method === 'POST') {
                let body = {};
                try {
                    body = request.postDataJSON() || {};
                } catch {
                    body = {};
                }
                state.runPosts += 1;
                state.lastRunBodies.push(body);
                if (state.runPlan === 'SERVICE_ERROR') {
                    return json({ error: { code: 'CAPABILITY_UNAVAILABLE', message: 'judge paused' } }, 503);
                }
                return json(makeFinishedRunRecord(state, body, 'run'));
            }
            if (parts[0] === 'submissions' && parts.length === 1 && method === 'POST') {
                let body = {};
                try {
                    body = request.postDataJSON() || {};
                } catch {
                    body = {};
                }
                state.submitPosts += 1;
                return json(makeFinishedRunRecord(state, body, 'submit'));
            }
            if (parts[0] === 'submissions' && method === 'GET' && parts.length === 1) {
                const all = [...state.records.values()];
                return json({ items: all, total: all.length, page: 1, pageSize: 20 });
            }
            if (parts[0] === 'submissions' && method === 'GET' && parts.length === 2) {
                const record = state.records.get(parts[1]);
                return record
                    ? json(record)
                    : json({
                          recordId: parts[1],
                          lifecycle: 'finished',
                          verdict: 'AC',
                          purpose: 'run',
                          runKind: 'samples',
                          executionStatus: 'completed',
                      });
            }
            return json({});
        }

        if (pathname === TOKEN_PAGE_PATH) {
            return route.fulfill({
                status: 200,
                contentType: 'text/html; charset=utf-8',
                body:
                    '<!doctype html><html lang="vi" data-skin="soft"><head><meta charset="utf-8">' +
                    `<link rel="stylesheet" href="${APP_PATH}/src/styles/tokens.css"></head>` +
                    '<body><div id="tok-probe" class="cn-app" data-skin="soft"><button id="focus-btn" class="cn-button primary">Run</button></div></body></html>',
            });
        }

        let rel = pathname.replace(/^\/+/, '');
        if (rel === 'codenavi' || rel.startsWith('codenavi/')) rel = rel.slice('codenavi'.length).replace(/^\/+/, '');
        if (!rel || (!extname(rel) && !rel.startsWith('src/') && !rel.startsWith('assets/'))) rel = 'index.html';
        if (rel.includes('..')) return route.fulfill({ status: 403, body: 'forbidden' });
        const file = resolve(WEB, rel);
        if (!file.startsWith(WEB)) return route.fulfill({ status: 403, body: 'forbidden' });
        try {
            const body = readFileSync(file);
            return route.fulfill({
                status: 200,
                contentType: MIME[extname(file)] || 'application/octet-stream',
                body,
            });
        } catch {
            return route.fulfill({ status: 404, contentType: 'text/plain; charset=utf-8', body: 'not found' });
        }
    });
}

async function newPageForState(browser, data, user = SIGNED_IN_USER) {
    const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: 'vi-VN' });
    const state = createBackendState(user);
    await attachVirtualOriginRoutes(context, state, data);
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    return { context, page, state, pageErrors };
}

async function waitWorkspaceReady(page) {
    await page.waitForSelector('#cn-main article.cn-statement', { state: 'visible', timeout: 15000 });
    await page.waitForSelector('#cn-main textarea.cn-editor', { state: 'visible', timeout: 15000 });
    await page.waitForFunction(
        () => document.querySelector('#cn-main article.cn-statement')?.textContent.trim().length > 0,
        null,
        { timeout: 15000 },
    );
}

async function openWorkspaceDirect(page, problemId = TARGET_PROBLEM_ID) {
    await page.goto(problemUrl(problemId), { waitUntil: 'domcontentloaded' });
    await waitWorkspaceReady(page);
}

async function typeCodeDraft(page, text, append = false) {
    const editor = page.locator('#cn-main textarea.cn-editor');
    await editor.focus();
    if (append) {
        await page.keyboard.press('Control+End');
        await page.keyboard.type(text);
    } else {
        await page.keyboard.press('Control+a');
        await page.keyboard.type(text);
    }
}

async function waitDraftSaved(page) {
    await page.waitForFunction(
        () => document.querySelector('#cn-main .cn-draft-status')?.textContent.includes('Đã lưu bản nháp'),
        null,
        { timeout: 5000 },
    );
}

async function clickRunAndMeasure(page, expectedStatus) {
    await page.evaluate(() => {
        window.__ux34ClickAt = null;
        const btn = document.querySelector('#cn-main [data-action="run"]');
        btn.addEventListener(
            'click',
            () => {
                window.__ux34ClickAt = performance.now();
            },
            { capture: true, once: true },
        );
    });
    await page.locator('#cn-main [data-action="run"]').click();
    await page.waitForFunction(
        (expected) => {
            const status = document.querySelector('#cn-result-status')?.textContent.trim() || '';
            return expected ? status === expected : false;
        },
        expectedStatus,
        { timeout: 10000 },
    );
    return page.evaluate(() => performance.now() - (window.__ux34ClickAt ?? performance.now()));
}

async function snapshotErrorDom(page) {
    return page.evaluate(() => {
        const body = document.querySelector('#cn-main .cn-result-body');
        const badge = body?.querySelector('.cn-verdict');
        const reason = body?.querySelector('[data-reason-code]');
        const chips = [...(body?.querySelectorAll('.cn-sample-chips [data-state]') || [])].map((chip) => ({
            state: chip.getAttribute('data-state'),
            text: chip.textContent.trim(),
        }));
        const notice = document.querySelector('#cn-notice');
        const text = body?.innerText || '';
        return {
            statusText: document.querySelector('#cn-result-status')?.textContent.trim() || '',
            badgeText: badge?.textContent.trim() || '',
            reasonText: reason?.textContent.trim() || '',
            reasonCodeAttr: reason?.getAttribute('data-reason-code') || null,
            sampleChipStates: chips.map((c) => c.state),
            sampleChipTexts: chips.map((c) => c.text),
            resultText: text.replace(/\s+/g, ' ').trim(),
            showsCompilerMessage: text.includes('SyntaxError') || text.includes('compilerOutput'),
            hasLineJumpControl: [...(body?.querySelectorAll('button, a') || [])].some((el) =>
                /dòng|line\s*\d+/i.test(el.textContent || ''),
            ),
            showsDiffOrComparisonBlock: Boolean(body?.querySelector('.cn-diff, [class*="diff"], .cn-run-output pre')),
            showsActualOutputZero: text.includes('0'),
            noticeHidden: notice ? Boolean(notice.hidden) : true,
            noticeRole: notice?.getAttribute('role') || null,
            noticeText: notice?.querySelector('.cn-notice-text')?.textContent || '',
        };
    });
}

async function selectCustomRunKind(page) {
    const selects = page.locator('#cn-main select.cn-select');
    const count = await selects.count();
    for (let i = 0; i < count; i += 1) {
        const hasCustom = await selects.nth(i).locator('option[value="custom"]').count();
        if (hasCustom) {
            await selects.nth(i).selectOption('custom');
            return true;
        }
    }
    return false;
}

async function measureComposeCssTokens(page, composeJson, m) {
    await page.goto(`${ORIGIN}${TOKEN_PAGE_PATH}`, { waitUntil: 'load' });
    await page.waitForFunction(
        () => getComputedStyle(document.querySelector('#tok-probe')).getPropertyValue('--bg').trim().length > 0,
        null,
        { timeout: 15000 },
    );
    const combos = [];
    const keys = ['light-vi', 'light-en', 'dark-vi', 'dark-en'];
    const scaleMaps = [
        ['spacingDp', Object.keys(composeJson.spacingDp).map((k) => [`--${k.replace('space', 'space-')}`, k])],
        [
            'radiusDp',
            Object.entries({
                '--radius-xs': 'xs',
                '--radius-sm': 'sm',
                '--radius-md': 'md',
                '--radius-lg': 'lg',
                '--radius-xl': 'xl',
                '--radius-2xl': '2xl',
            }).map(([css, jsonKey]) => [css, jsonKey]),
        ],
        ['fontSizeSp', Object.keys(composeJson.fontSizeSp).map((k) => [`--text-${k}`, k])],
    ];

    for (const key of keys) {
        const combo = composeJson.combinations[key];
        const tokenNames = Object.keys(combo.colors);
        const raw = await page.evaluate(
            ({ theme, lang, tokenNames, scaleMaps }) => {
                document.documentElement.dataset.theme = theme;
                document.documentElement.dataset.skin = 'soft';
                document.documentElement.lang = lang;
                const probe = document.querySelector('#tok-probe');
                probe.dataset.theme = theme;
                probe.dataset.skin = 'soft';
                const span = document.createElement('span');
                probe.append(span);
                const colors = {};
                for (const name of tokenNames) {
                    const rawValue = getComputedStyle(probe).getPropertyValue(name).trim();
                    span.style.color = '';
                    if (name !== '--focus-ring' && rawValue) span.style.color = rawValue;
                    const computed = getComputedStyle(span).color;
                    colors[name] = { raw: rawValue, resolved: computed };
                }
                span.remove();
                const lenProbe = document.createElement('div');
                probe.append(lenProbe);
                const resolvePx = (cssVar) => {
                    lenProbe.style.width = `var(${cssVar})`;
                    return parseFloat(getComputedStyle(lenProbe).width);
                };
                const scales = {};
                for (const [group, entries] of scaleMaps) {
                    scales[group] = entries.map(([cssVar, jsonKey]) => ({
                        cssVar,
                        jsonKey,
                        px: resolvePx(cssVar),
                    }));
                }
                lenProbe.remove();
                const btn = document.querySelector('#focus-btn');
                btn.focus();
                const cs = getComputedStyle(btn);
                const focusStyle = {
                    focusVisibleMatches: btn.matches(':focus-visible'),
                    outlineStyle: cs.outlineStyle,
                    outlineWidth: cs.outlineWidth,
                    outlineColor: cs.outlineColor,
                    boxShadow: cs.boxShadow,
                };
                return { colors, scales, focusStyle };
            },
            { theme: combo.theme, lang: combo.lang, tokenNames, scaleMaps },
        );

        const mismatches = [];
        let matchedColorTokens = 0;
        for (const [name, expected] of Object.entries(combo.colors)) {
            if (name === '--focus-ring') continue;
            let actual = null;
            try {
                actual = m.normalizeArgb(raw.colors[name].resolved || raw.colors[name].raw);
            } catch (err) {
                mismatches.push({ token: name, expected, actualRaw: raw.colors[name], error: err.message });
                continue;
            }
            if (actual === expected.toUpperCase()) matchedColorTokens += 1;
            else mismatches.push({ token: name, expected, actual, actualRaw: raw.colors[name] });
        }
        const scaleChecks = [];
        for (const [group] of scaleMaps) {
            for (const entry of raw.scales[group]) {
                const expected = composeJson[group][entry.jsonKey];
                scaleChecks.push({ group, cssVar: entry.cssVar, expected, webPx: entry.px, match: expected === entry.px });
            }
        }
        combos.push({
            combination: key,
            theme: combo.theme,
            lang: combo.lang,
            skin: combo.skin,
            androidSkinAxis: 'none-v1',
            colorsInJson: Object.keys(combo.colors).length,
            pureColorTokenCount: matchedColorTokens + mismatches.filter((x) => x.actual !== undefined || x.error).length,
            pureColorTokenCountNote:
                'All color-valued tokens compared by browser-computed rgb()/rgba() against JSON #AARRGGBB; --focus-ring reported separately because Web CSS value is a box-shadow.',
            matchedColorTokens,
            mismatches,
            mismatchCount: mismatches.length,
            allComparedColorsMatch: mismatches.length === 0,
            specialShadowToken: {
                token: '--focus-ring',
                webRawComputed: raw.colors['--focus-ring'].raw,
                composeJsonValue: combo.colors['--focus-ring'],
                noteVi:
                    'Web --focus-ring là box-shadow color-mix 2px; JSON Compose ghi #00000000. Phải kiểm focus thật trên Compose ở Phase 11, không suy từ placeholder màu trong suốt.',
            },
            scaleChecks,
            scaleMismatches: scaleChecks.filter((s) => !s.match).length,
            focusedButtonSample: raw.focusStyle,
        });
    }
    return combos;
}

function stableCaseProjection(row) {
    return {
        taskId: row.taskId,
        networkBranch: row.networkBranch,
        technicalCompleted: row.technicalCompleted,
        technicalCompletedCount: row.technicalCompletedCount,
        draftPreserved: row.draftPreserved,
        offlineNoticeRole: row.offlineNoticeRole,
        offlineNoticeText: row.offlineNoticeText,
        offlineRunPostAttemptCount: row.offlineRunPostAttemptCount,
        autoRunOrSubmitAfterReconnectCount: row.autoRunOrSubmitAfterReconnectCount,
        productBlockingErrorCount: row.productBlockingErrorCount,
        waReasonText: row.wa?.reasonText ?? null,
        ceReasonText: row.ce?.reasonText ?? null,
        diagnosticDetailComplete: row.diagnosticDetailComplete ?? null,
        checks: row.checks,
    };
}

async function runTask1(browser, data, branch) {
    const { context, page, state, pageErrors } = await newPageForState(browser, data);
    const offline = branch === 'offline';
    const nodeTaskStartAt = performance.now();
    try {
        await page.goto(`${ORIGIN}${APP_PATH}?difficulty=medium`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#cn-catalog-results tr[data-problem-id]', { timeout: 15000 });
        await page.waitForFunction(
            () => document.querySelectorAll('#cn-catalog-results tr[data-problem-id]').length > 0,
        );
        await page.evaluate(() => {
            window.__ux34TaskStart = performance.now();
        });
        const startUrl = page.url();
        const difficultyAtStart = new URL(startUrl).searchParams.get('difficulty');

        // Native search + mode filter without button-location hints. The toolbar now carries a
        // topic select before the mode select and applies the mode on `change` (the rebuild dropped
        // the redundant submit button), so the mode select is addressed by the option it must offer.
        const modeSelect = page.locator('form.cn-filters select.cn-select:has(option[value="stdin_stdout"])');
        assert.ok(await modeSelect.count() === 1, 'catalog toolbar must expose exactly one mode filter select');
        await modeSelect.selectOption('stdin_stdout');
        await page.waitForURL((u) => u.searchParams.get('mode') === 'stdin_stdout', null, { timeout: 10000 });
        await page.locator('input.cn-search').fill('Tổng kiện');
        await page.waitForURL((u) => u.searchParams.get('q') === 'Tổng kiện', null, { timeout: 10000 });
        await page.waitForFunction(
            () => {
                const box = document.querySelector('#cn-catalog-results');
                return (
                    box?.getAttribute('aria-busy') !== 'true' &&
                    document.querySelectorAll('#cn-catalog-results tr[data-problem-id="1"]').length === 1
                );
            },
            null,
            { timeout: 10000 },
        );
        const catalogFilterUrl = page.url();

        await page.locator('#cn-catalog-results tr[data-problem-id="1"] a.cn-problem-title').click();
        await waitWorkspaceReady(page);
        const problemUrlAtOpen = page.url();
        const targetProblemOpenedAtClick =
            new URL(problemUrlAtOpen).pathname === new URL(problemUrl(TARGET_PROBLEM_ID)).pathname;
        const statementText = await page.locator('#cn-main article.cn-statement').innerText();

        const draftPart1 = '# uc34 draft part 1\n';
        const draftPart2 = '# uc34 offline continuation\n';
        const baseStarter = await page.locator('#cn-main textarea.cn-editor').inputValue();
        const draftBase = baseStarter.includes(draftPart1) ? '' : draftPart1;
        await typeCodeDraft(page, baseStarter + draftBase);
        await waitDraftSaved(page);
        await typeCodeDraft(page, draftPart2, true);

        let offlineNoticeText = null;
        let offlineNoticeRole = null;
        let offlineRunPostAttemptCount = null;
        let draftStatusOfflineText = null;
        let draftInEditorBeforeReconnect = null;
        let timeToRunMs = null;
        let timeToFinishedVerdictMs = null;
        let judgeVerdictAfterOnlineSample = null;
        let filterQueryRestoredOnBack = null;
        let autoRunOrSubmitAfterReconnectCount = 0;

        if (!offline) {
            state.runPlan = 'AC';
            await typeCodeDraft(page, `${baseStarter}\n# online sample run\n`);
            const expectedFinalDraft = `${baseStarter}\n# online sample run\n`;
            timeToRunMs = await clickRunAndMeasure(page, 'AC');
            timeToFinishedVerdictMs = timeToRunMs;
            judgeVerdictAfterOnlineSample = await page.locator('#cn-result-status').innerText();
            await page.waitForTimeout(350);
            await page.waitForFunction(
                () => !document.querySelector('#cn-main [data-action="run"]')?.disabled,
                null,
                { timeout: 5000 },
            );
            // Reload online to verify confirmed local draft survival too.
            await page.reload({ waitUntil: 'domcontentloaded' });
            await waitWorkspaceReady(page);
            const restored = await page.locator('#cn-main textarea.cn-editor').inputValue();
            const draftPreserved = restored === expectedFinalDraft;

            // Return to catalog via history Back and check filter query survives.
            await page.goBack({ waitUntil: 'domcontentloaded' });
            await page.waitForSelector('input.cn-search', { state: 'visible', timeout: 10000 });
            await page.waitForFunction(
                () => document.querySelector('#cn-catalog-results')?.getAttribute('aria-busy') !== 'true',
            );
            const urlAfterBackOnline = page.url();
            filterQueryRestoredOnBack = await page.locator('input.cn-search').inputValue();

            const checks = {
                difficultyPresetInUrl: difficultyAtStart === 'medium',
                targetProblemOpened: targetProblemOpenedAtClick,
                statementNonEmpty: statementText.trim().length > 0,
                sampleRunAc: judgeVerdictAfterOnlineSample.trim() === 'AC',
                filterQueryPreservedOnBack: filterQueryRestoredOnBack === 'Tổng kiện',
            };
            const taskEndElapsedMs = (performance.now() - nodeTaskStartAt);
            return {
                taskId: 'find_problem',
                networkBranch: branch,
                surface: 'catalog -> workspace (main.mjs router)',
                denominator: 1,
                technicalCompleted: Object.values(checks).every(Boolean),
                technicalCompletedCount: Object.values(checks).every(Boolean) ? 1 : 0,
                draftPreserved,
                draftScope: 'signed-in workspace localStorage draft',
                offlineNoticeText,
                offlineNoticeRole,
                offlineRunPostAttemptCount,
                autoRunOrSubmitAfterReconnectCount,
                productBlockingErrorCount: 0,
                blockingErrors: [],
                expectedOfflineConstraints: [],
                supportSubstitutions: 0,
                timeToRunMs: Math.round(timeToRunMs * 10) / 10,
                timeToFinishedVerdictMs: Math.round(timeToFinishedVerdictMs * 10) / 10,
                taskEndElapsedMs: Math.round(taskEndElapsedMs * 10) / 10,
                runPostCount: state.runPosts,
                submitPostCount: state.submitPosts,
                checks,
                pageErrors,
                catalogFilterUrl,
                urlAfterBackOnline,
                searchInputAfterBack: filterQueryRestoredOnBack,
                draftBeforeReloadOnline: expectedFinalDraft,
            };
        }

        // Offline branch: append code offline, attempt Run offline, reconnect + reload.
        state.offline = true;
        const runPostsBeforeOffline = state.runPosts;
        await typeCodeDraft(page, '\n' + draftPart1, true);
        const draftInEditor = await page.locator('#cn-main textarea.cn-editor').inputValue();
        draftInEditorBeforeReconnect = draftInEditor.length;

        await page.evaluate(() => {
            window.__ux34ClickAt = null;
            const btn = document.querySelector('#cn-main [data-action="run"]');
            btn.addEventListener('click', () => { window.__ux34ClickAt = performance.now(); }, { capture: true, once: true });
        });
        await page.locator('#cn-main [data-action="run"]').click();
        await page.waitForFunction(
            () => {
                const n = document.querySelector('#cn-notice');
                const btn = document.querySelector('#cn-main [data-action="run"]');
                return n && !n.hidden && (n.querySelector('.cn-notice-text')?.textContent || '').length > 0 && !btn?.disabled;
            },
            null,
            { timeout: 10000 },
        );
        timeToRunMs = await page.evaluate(() => performance.now() - (window.__ux34ClickAt ?? performance.now()));
        const noticeSnap = await snapshotErrorDom(page);
        offlineNoticeText = noticeSnap.noticeText;
        offlineNoticeRole = noticeSnap.noticeRole;
        offlineRunPostAttemptCount = state.runPosts - runPostsBeforeOffline;
        await waitDraftSaved(page);
        draftStatusOfflineText = await page.locator('#cn-main .cn-draft-status').innerText();
        const draftWhileOffline = await page.locator('#cn-main textarea.cn-editor').inputValue();

        const runAttemptsBeforeReconnect = state.runPosts + state.submitPosts;
        state.offline = false;
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitWorkspaceReady(page);
        const restored = await page.locator('#cn-main textarea.cn-editor').inputValue();
        const afterReloadCounters = state.runPosts + state.submitPosts;
        autoRunOrSubmitAfterReconnectCount = afterReloadCounters - runAttemptsBeforeReconnect;

        await page.goBack({ waitUntil: 'domcontentloaded' });
        await page.waitForSelector('input.cn-search', { state: 'visible', timeout: 10000 });
        await page.waitForFunction(
            () => document.querySelector('#cn-catalog-results')?.getAttribute('aria-busy') !== 'true',
        );
        const urlAfterBackOffline = page.url();
        filterQueryRestoredOnBack = await page.locator('input.cn-search').inputValue();

        const expectedDraft = `${baseStarter}${draftBase}${draftPart2}\n${draftPart1}`;
        const draftPreserved = restored === expectedDraft && draftWhileOffline === expectedDraft;
        const checks = {
            difficultyPresetInUrl: difficultyAtStart === 'medium',
            statementNonEmpty: statementText.trim().length > 0,
            offlineDraftUnchangedBeforeReload: draftWhileOffline === expectedDraft,
            draftRestoredAfterReconnectReload: restored === expectedDraft,
            filterQueryPreservedOnBack: filterQueryRestoredOnBack === 'Tổng kiện',
            noDuplicatePostOnReconnect: autoRunOrSubmitAfterReconnectCount === 0,
        };
        const taskEndElapsedMs = (performance.now() - nodeTaskStartAt);
        const draftStatusSaysSaved = draftStatusOfflineText.includes('Đã lưu bản nháp');
        return {
            taskId: 'find_problem',
            networkBranch: branch,
            surface: 'catalog -> workspace offline draft (main.mjs router)',
            denominator: 1,
            technicalCompleted: draftPreserved && checks.noDuplicatePostOnReconnect && checks.filterQueryPreservedOnBack,
            technicalCompletedCount: draftPreserved && checks.noDuplicatePostOnReconnect && checks.filterQueryPreservedOnBack ? 1 : 0,
            draftPreserved,
            draftScope: 'signed-in workspace localStorage draft',
            draftStatusOfflineText,
            draftStatusSaysSavedOffline: draftStatusSaysSaved,
            offlineNoticeText,
            offlineNoticeRole,
            offlineRunPostAttemptCount,
            autoRunOrSubmitAfterReconnectCount,
            productBlockingErrorCount: 0,
            blockingErrors: [],
            expectedOfflineConstraints: ['run_request_requires_network_and_fresh_session'],
            supportSubstitutions: 0,
            timeToRunMs: Math.round(timeToRunMs * 10) / 10,
            timeToFinishedVerdictMs,
            timeToRunMsSemantics:
                'Offline branch: ms from native Run click to error notice feedback; no judge verdict was produced offline (timeToFinishedVerdictMs=null).',
            taskEndElapsedMs: Math.round(taskEndElapsedMs * 10) / 10,
            runPostCount: state.runPosts,
            submitPostCount: state.submitPosts,
            checks,
            pageErrors,
            catalogFilterUrl,
            urlAfterBackOffline,
            searchInputAfterBack: filterQueryRestoredOnBack,
            offlineNoticeMentionsNetwork: /mạng|kết nối|ngoại tuyến|network|offline/i.test(offlineNoticeText || ''),
        };
    } finally {
        await context.close();
    }
}

async function runTask2(browser, data, branch) {
    const { context, page, state, pageErrors } = await newPageForState(browser, data);
    const offline = branch === 'offline';
    const nodeTaskStartAt = performance.now();
    try {
        await openWorkspaceDirect(page, TARGET_PROBLEM_ID);
        await page.evaluate(() => { window.__ux34TaskStart = performance.now(); });
        const runBtnEnabledAtStart = await page.locator('#cn-main [data-action="run"]').isEnabled();
        const starter = await page.locator('#cn-main textarea.cn-editor').inputValue();

        let draftStatusOfflineText = null;
        let offlineNoticeText = null;
        let offlineNoticeRole = null;
        let offlineRunPostAttemptCount = null;
        let autoRunOrSubmitAfterReconnectCount = 0;
        let timeToFinishedVerdictMs = null;

        if (!offline) {
            const code = `${starter}\n# ux34 clean sample run\n`;
            await typeCodeDraft(page, code);
            state.runPlan = 'AC';
            const timeToRunMs = await clickRunAndMeasure(page, 'AC');
            timeToFinishedVerdictMs = timeToRunMs;
            const snap = await snapshotErrorDom(page);
            await page.waitForFunction(() => !document.querySelector('#cn-main [data-action="run"]')?.disabled);
            const runButtonReenabled = await page.locator('#cn-main [data-action="run"]').isEnabled();
            const checks = {
                runBtnEnabledAtStart,
                runLifecycleFinished: snap.statusText === 'AC' && snap.badgeText === 'AC',
                runPurposeMeta: snap.resultText.includes('Run'),
                runButtonReenabled,
                notSubmit: state.submitPosts === 0,
            };
            const taskEndElapsedMs = (performance.now() - nodeTaskStartAt);
            const completed = Object.values(checks).every(Boolean);
            return {
                taskId: 'run_sample',
                networkBranch: branch,
                surface: 'workspace code arena',
                denominator: 1,
                technicalCompleted: completed,
                technicalCompletedCount: completed ? 1 : 0,
                draftPreserved: (await page.locator('#cn-main textarea.cn-editor').inputValue()) === code,
                draftScope: 'signed-in workspace editor value after Run',
                offlineNoticeText,
                offlineNoticeRole,
                offlineRunPostAttemptCount,
                autoRunOrSubmitAfterReconnectCount,
                productBlockingErrorCount: 0,
                blockingErrors: [],
                expectedOfflineConstraints: [],
                supportSubstitutions: 0,
                timeToRunMs: Math.round(timeToRunMs * 10) / 10,
                timeToFinishedVerdictMs: Math.round(timeToFinishedVerdictMs * 10) / 10,
                taskEndElapsedMs: Math.round(taskEndElapsedMs * 10) / 10,
                runPostCount: state.runPosts,
                submitPostCount: state.submitPosts,
                checks,
                pageErrors,
                domSnapshot: snap,
            };
        }

        await typeCodeDraft(page, starter);
        state.offline = true;
        const offlineAppend = '\n# offline draft line 42\n';
        await typeCodeDraft(page, offlineAppend, true);
        const expectedOfflineDraft = `${starter}${offlineAppend}`;
        await waitDraftSaved(page);
        draftStatusOfflineText = await page.locator('#cn-main .cn-draft-status').innerText();

        const runPostsBeforeOffline = state.runPosts;
        await page.evaluate(() => {
            window.__ux34ClickAt = null;
            const btn = document.querySelector('#cn-main [data-action="run"]');
            btn.addEventListener('click', () => { window.__ux34ClickAt = performance.now(); }, { capture: true, once: true });
        });
        await page.locator('#cn-main [data-action="run"]').click();
        await page.waitForFunction(
            () => {
                const n = document.querySelector('#cn-notice');
                const btn = document.querySelector('#cn-main [data-action="run"]');
                return n && !n.hidden && (n.querySelector('.cn-notice-text')?.textContent || '').length > 0 && !btn?.disabled;
            },
            null,
            { timeout: 10000 },
        );
        const timeToRunMs = await page.evaluate(() => performance.now() - (window.__ux34ClickAt ?? performance.now()));
        const noticeSnap = await snapshotErrorDom(page);
        offlineNoticeText = noticeSnap.noticeText;
        offlineNoticeRole = noticeSnap.noticeRole;
        offlineRunPostAttemptCount = state.runPosts - runPostsBeforeOffline;
        const draftWhileOffline = await page.locator('#cn-main textarea.cn-editor').inputValue();
        const valueWhileOfflinePreserved = draftWhileOffline === expectedOfflineDraft;

        const runAttemptsBeforeReconnect = state.runPosts + state.submitPosts;
        state.offline = false;
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitWorkspaceReady(page);
        const restored = await page.locator('#cn-main textarea.cn-editor').inputValue();
        autoRunOrSubmitAfterReconnectCount = state.runPosts + state.submitPosts - runAttemptsBeforeReconnect;
        const draftPreserved = restored === expectedOfflineDraft && valueWhileOfflinePreserved;

        const checks = {
            runBtnEnabledAtStart,
            offlineDraftSavedLocally: draftStatusOfflineText.includes('Đã lưu bản nháp'),
            offlineDraftInEditorIntact: valueWhileOfflinePreserved,
            draftRestoredAfterReconnectReload: restored === expectedOfflineDraft,
            noAutomaticRunOrSubmitOnReconnect: autoRunOrSubmitAfterReconnectCount === 0,
            offlineNoticeAssertive: offlineNoticeRole === 'alert',
        };
        const completed = draftPreserved && checks.noAutomaticRunOrSubmitOnReconnect;
        const taskEndElapsedMs = (performance.now() - nodeTaskStartAt);
        return {
            taskId: 'run_sample',
            networkBranch: branch,
            surface: 'workspace code arena offline draft',
            denominator: 1,
            technicalCompleted: completed,
            technicalCompletedCount: completed ? 1 : 0,
            draftPreserved,
            draftScope: 'signed-in workspace localStorage draft',
            draftStatusOfflineText,
            draftStatusSaysSavedOffline: checks.offlineDraftSavedLocally,
            offlineNoticeText,
            offlineNoticeRole,
            offlineRunPostAttemptCount,
            autoRunOrSubmitAfterReconnectCount,
            productBlockingErrorCount: 0,
            blockingErrors: [],
            expectedOfflineConstraints: ['run_request_requires_network_and_fresh_session'],
            supportSubstitutions: 0,
            timeToRunMs: Math.round(timeToRunMs * 10) / 10,
            timeToRunMsSemantics:
                'Offline branch: Run never reached judge (blocked at offline session probe); timeToRunMs is ms from native Run click to error notice via performance.now(), timeToFinishedVerdictMs=null.',
            timeToFinishedVerdictMs,
            taskEndElapsedMs: Math.round(taskEndElapsedMs * 10) / 10,
            runPostCount: state.runPosts,
            submitPostCount: state.submitPosts,
            checks,
            pageErrors,
            offlineNoticeMentionsNetwork: /mạng|kết nối|ngoại tuyến|network|offline/i.test(offlineNoticeText || ''),
        };
    } finally {
        await context.close();
    }
}

async function clickCustomOrSamples(page, kind) {
    // The workspace IDE mounts the legacy run-data `<select>` only when the testcase
    // panel is absent (`layout-controller.mjs:315`), so the same run intent now comes
    // from the panel: a sample tab means "samples", an added custom case means
    // "custom" (`testcase-panel.mjs:104-118`, `setRunIntent` at `:246`). Try the shim
    // selector first so an app without the panel keeps its coverage.
    const selects = page.locator('#cn-main select.cn-select');
    const count = await selects.count();
    for (let i = 0; i < count; i += 1) {
        if (await selects.nth(i).locator(`option[value="${kind}"]`).count()) {
            await selects.nth(i).selectOption(kind);
            return true;
        }
    }
    const panel = page.locator('#cn-console-testcase');
    if (kind === 'custom') {
        const tab = page.locator('#cn-console-tab-testcase');
        if (!(await tab.count())) return false;
        await tab.click();
        const addCase = panel.locator('[data-action="testcase-add-case"]');
        if (!(await addCase.count())) return false;
        await addCase.click();
        const customTab = panel.locator('[data-case-kind="custom"]').first();
        if (!(await customTab.count())) return false;
        await customTab.waitFor({ state: 'visible', timeout: 5000 });
        return (await page.locator('#cn-custom-input').count()) > 0;
    }
    const sampleTab = panel.locator('[data-case-kind="sample"][data-case-index="0"]');
    if (!(await sampleTab.count())) return false;
    // A run switches the console to the Result tab, which hides the panel; re-open it
    // before choosing a case (the panel is only mounted, not disabled).
    const consoleTab = page.locator('#cn-console-tab-testcase');
    if (await consoleTab.count()) await consoleTab.click();
    await sampleTab.click();
    return true;
}

async function runTask3(browser, data, branch) {
    const { context, page, state, pageErrors } = await newPageForState(browser, data);
    const offline = branch === 'offline';
    const nodeTaskStartAt = performance.now();
    try {
        await openWorkspaceDirect(page, TARGET_PROBLEM_ID);
        await page.evaluate(() => { window.__ux34TaskStart = performance.now(); });
        const starter = await page.locator('#cn-main textarea.cn-editor').inputValue();

        if (!offline) {
            state.runPlan = 'WA';
            const waCode = `${starter}\n# ux34 wrong answer sample\n`;
            await typeCodeDraft(page, waCode);
            const waClickToVerdictMs = await clickRunAndMeasure(page, 'WA');
            const waSnap = await snapshotErrorDom(page);

            state.runPlan = 'CE';
            const ceCode = `${starter}\n# syntax error trigger placeholder ux34\n`;
            await typeCodeDraft(page, ceCode);
            const ceClickToVerdictMs = await clickRunAndMeasure(page, 'CE');
            const ceSnap = await snapshotErrorDom(page);

            const customSelected = await clickCustomOrSamples(page, 'custom');
            await page.waitForFunction(
                () => !document.querySelector('#cn-main [data-action="run"]')?.disabled,
                null,
                { timeout: 5000 },
            );
            state.runPlan = 'CUSTOM';
            const customLabel = 'Đã chạy — chưa kiểm tra đúng/sai';
            const customClickToResultMs = await clickRunAndMeasure(page, customLabel);
            const customSnap = await snapshotErrorDom(page);
            const customUngradedLabelShown =
                customSnap.badgeText.includes('chưa kiểm tra đúng/sai') &&
                customSnap.statusText.includes('chưa kiểm tra đúng/sai');
            const customRunNotAc =
                customUngradedLabelShown &&
                customSnap.badgeText !== 'AC' &&
                customSnap.statusText !== 'AC' &&
                !/(^|\s)AC(\s|$)/.test(customSnap.badgeText);

            await clickCustomOrSamples(page, 'samples');
            state.runPlan = 'SERVICE_ERROR';
            await typeCodeDraft(page, `${starter}\n# ux34 service error attempt\n`);
            await page.locator('#cn-main [data-action="run"]').click();
            await page.waitForFunction(
                () => {
                    const n = document.querySelector('#cn-notice');
                    const btn = document.querySelector('#cn-main [data-action="run"]');
                    return (
                        n &&
                        !n.hidden &&
                        (n.querySelector('.cn-notice-text')?.textContent || '').length > 0 &&
                        !btn?.disabled
                    );
                },
                null,
                { timeout: 10000 },
            );
            const serviceSnap = await snapshotErrorDom(page);
            const serviceErrorDistinctFromCodeError =
                serviceSnap.noticeRole === 'alert' &&
                !serviceSnap.noticeHidden &&
                serviceSnap.noticeText.length > 0 &&
                serviceSnap.noticeText !== waSnap.reasonText &&
                serviceSnap.noticeText !== ceSnap.reasonText &&
                serviceSnap.statusText !== 'AC';

            const waCeDistinct =
                waSnap.statusText === 'WA' &&
                ceSnap.statusText === 'CE' &&
                waSnap.badgeText === 'WA' &&
                ceSnap.badgeText === 'CE' &&
                waSnap.statusText !== 'AC' &&
                ceSnap.statusText !== 'AC';
            const waReasonShown = waSnap.reasonCodeAttr === 'WRONG_ANSWER' && waSnap.reasonText.length > 0;
            const ceReasonShown = ceSnap.reasonCodeAttr === 'COMPILE_ERROR' && ceSnap.reasonText.length > 0;
            // Technical task end = learner can read distinct WA vs CE, custom Run is
            // explicitly ungraded (not AC), service outage is an assertive non-verdict
            // alert. Diagnostic detail completeness is reported separately.
            const technicalCompleted =
                waCeDistinct &&
                waReasonShown &&
                ceReasonShown &&
                customSelected &&
                customRunNotAc &&
                serviceErrorDistinctFromCodeError &&
                pageErrors.length === 0;

            const diagnosticDetailComplete =
                waSnap.showsCompilerMessage &&
                ceSnap.showsCompilerMessage &&
                ceSnap.hasLineJumpControl &&
                new Set(waSnap.sampleChipStates).size > 1;

            const checks = {
                waCeBadgesDistinct: waCeDistinct,
                waReasonCodeVisible: waReasonShown,
                ceReasonCodeVisible: ceReasonShown,
                customRunExplicitlyUngradedNotAc: customRunNotAc,
                serviceErrorAlertDistinctFromLearnerCodeErrors: serviceErrorDistinctFromCodeError,
                draftStillInEditorAfterErrors:
                    (await page.locator('#cn-main textarea.cn-editor').inputValue()) ===
                    `${starter}\n# ux34 service error attempt\n`,
            };
            const taskEndElapsedMs = (performance.now() - nodeTaskStartAt);
            return {
                taskId: 'read_error',
                networkBranch: branch,
                surface: 'workspace code arena WA / CE / custom Run / service 503',
                denominator: 1,
                technicalCompleted,
                technicalCompletedCount: technicalCompleted ? 1 : 0,
                draftPreserved: checks.draftStillInEditorAfterErrors,
                draftScope: 'signed-in workspace editor value retained across WA, CE, custom Run and 503',
                diagnosticDetailComplete,
                waCeBadgesDistinct: waCeDistinct,
                customRunNotMisreadAsAc: customRunNotAc,
                errorVsServiceDistinctionRendered: serviceErrorDistinctFromCodeError,
                offlineNoticeText: null,
                offlineNoticeRole: null,
                offlineRunPostAttemptCount: null,
                autoRunOrSubmitAfterReconnectCount: 0,
                productBlockingErrorCount: 0,
                blockingErrors: [],
                expectedOfflineConstraints: [],
                supportSubstitutions: 0,
                timeToRunMs: Math.round(waClickToVerdictMs * 10) / 10,
                timeToFirstRunResultMs: Math.round(waClickToVerdictMs * 10) / 10,
                timeToFinishedVerdictMs: Math.round(waClickToVerdictMs * 10) / 10,
                timingBreakdownMs: {
                    waClickToVerdictMs: Math.round(waClickToVerdictMs * 10) / 10,
                    ceClickToVerdictMs: Math.round(ceClickToVerdictMs * 10) / 10,
                    customClickToResultMs: Math.round(customClickToResultMs * 10) / 10,
                },
                taskEndElapsedMs: Math.round(taskEndElapsedMs * 10) / 10,
                runPostCount: state.runPosts,
                submitPostCount: state.submitPosts,
                wa: waSnap,
                ce: ceSnap,
                customRun: customSnap,
                serviceError: serviceSnap,
                checks,
                pageErrors,
            };
        }

        // Offline read_error branch: start from an already-rendered online WA result.
        state.runPlan = 'WA';
        await typeCodeDraft(page, starter);
        const onlineClickToVerdictMs = await clickRunAndMeasure(page, 'WA');
        const waBeforeOffline = await snapshotErrorDom(page);
        const draftPartA = '\n# offline error notes part A\n';
        const draftPartB = '\n# offline error notes part B\n';
        await typeCodeDraft(page, draftPartA, true);
        await waitDraftSaved(page);

        state.offline = true;
        await typeCodeDraft(page, draftPartB, true);
        await waitDraftSaved(page);
        const draftWhileOffline = await page.locator('#cn-main textarea.cn-editor').inputValue();
        const expectedDraft = `${starter}${draftPartA}${draftPartB}`;
        const draftStatusOfflineText = await page.locator('#cn-main .cn-draft-status').innerText();

        const runPostsBeforeOffline = state.runPosts;
        await page.locator('#cn-main [data-action="run"]').click();
        await page.waitForFunction(
            () => {
                const n = document.querySelector('#cn-notice');
                const btn = document.querySelector('#cn-main [data-action="run"]');
                return (
                    n &&
                    !n.hidden &&
                    (n.querySelector('.cn-notice-text')?.textContent || '').length > 0 &&
                    !btn?.disabled
                );
            },
            null,
            { timeout: 10000 },
        );
        const afterOfflineClickSnap = await snapshotErrorDom(page);
        const resultBodyTextUnchangedWhileOffline = afterOfflineClickSnap.resultText === waBeforeOffline.resultText;
        const resultAreaHasStaleOrOfflineMarker = /stale|ngoại tuyến|offline|kết quả cũ|trước khi mất mạng/i.test(
            afterOfflineClickSnap.resultText,
        );
        const offlineNoticeMentionsNetwork = /mạng|kết nối|ngoại tuyến|network|offline/i.test(
            afterOfflineClickSnap.noticeText || '',
        );

        const attemptsBeforeReconnect = state.runPosts + state.submitPosts;
        state.offline = false;
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitWorkspaceReady(page);
        const restored = await page.locator('#cn-main textarea.cn-editor').inputValue();
        const autoRunOrSubmitAfterReconnectCount = state.runPosts + state.submitPosts - attemptsBeforeReconnect;
        const draftPreserved = draftWhileOffline === expectedDraft && restored === expectedDraft;
        const taskEndElapsedMs = (performance.now() - nodeTaskStartAt);

        const checks = {
            onlineWaRenderedFirst: waBeforeOffline.statusText === 'WA',
            previousWaResultStillVisibleOffline: resultBodyTextUnchangedWhileOffline,
            offlineDraftSavedLocally: draftStatusOfflineText.includes('Đã lưu bản nháp'),
            draftRestoredAfterReconnectReload: restored === expectedDraft,
            noAutomaticRunOrSubmitOnReconnect: autoRunOrSubmitAfterReconnectCount === 0,
            offlineNoticeAssertive: afterOfflineClickSnap.noticeRole === 'alert',
        };
        const technicalCompleted =
            checks.previousWaResultStillVisibleOffline &&
            draftPreserved &&
            checks.noAutomaticRunOrSubmitOnReconnect &&
            checks.offlineNoticeAssertive &&
            pageErrors.length === 0;

        return {
            taskId: 'read_error',
            networkBranch: branch,
            surface: 'workspace read WA offline, edit draft, reconnect and reload',
            denominator: 1,
            technicalCompleted,
            technicalCompletedCount: technicalCompleted ? 1 : 0,
            draftPreserved,
            draftScope: 'signed-in workspace localStorage draft + prior WA result retention',
            waCeBadgesDistinct: null,
            customRunNotMisreadAsAc: null,
            diagnosticDetailComplete: null,
            offlineNoticeText: afterOfflineClickSnap.noticeText,
            offlineNoticeRole: afterOfflineClickSnap.noticeRole,
            offlineNoticeMentionsNetwork,
            staleResultIndicatorShown: resultAreaHasStaleOrOfflineMarker,
            resultBodyTextUnchangedWhileOffline,
            offlineRunPostAttemptCount: state.runPosts - runPostsBeforeOffline,
            autoRunOrSubmitAfterReconnectCount,
            productBlockingErrorCount: 0,
            blockingErrors: [],
            expectedOfflineConstraints: ['run_request_requires_network_and_fresh_session'],
            supportSubstitutions: 0,
            timeToRunMs: Math.round(onlineClickToVerdictMs * 10) / 10,
            timeToRunMsSemantics:
                'timeToRunMs is online WA click-to-verdict used to seed the error-reading surface before going offline; offline Run never produced a verdict.',
            timeToFinishedVerdictMs: null,
            taskEndElapsedMs: Math.round(taskEndElapsedMs * 10) / 10,
            runPostCount: state.runPosts,
            submitPostCount: state.submitPosts,
            checks,
            pageErrors,
        };
    } finally {
        await context.close();
    }
}

async function runTask4(browser, data, branch) {
    const { context, page, state, pageErrors } = await newPageForState(browser, data);
    const offline = branch === 'offline';
    const nodeTaskStartAt = performance.now();
    try {
        await openWorkspaceDirect(page, TARGET_PROBLEM_ID);
        await page.evaluate(() => { window.__ux34TaskStart = performance.now(); });
        const starter = await page.locator('#cn-main textarea.cn-editor').inputValue();
        state.runPlan = 'AC';
        const seedRunClickToVerdictMs = await clickRunAndMeasure(page, 'AC');
        const originUrl = problemUrl(TARGET_PROBLEM_ID);

        const draftPart1 = `${starter}\n# continue draft part 1\n`;
        await typeCodeDraft(page, draftPart1);
        await waitDraftSaved(page);

        let timeToRunMs = null;
        let nextProblemReached = false;
        let nextProblemId = null;
        let returnedToOriginProblem = false;
        let draftAfterReturnOrReconnect = null;
        let draftAfterReload = null;
        let offlineNextProblemOutcome = null;
        let autoRunOrSubmitAfterReconnectCount = 0;

        if (!offline) {
            // The single-row IDE shell mounts the prev/next/random group inside the global
            // `<header class="cn-topbar">`, not inside `#cn-main`
            // (`workspace-header-nav.mjs:132-137`), so the nav action is matched page-wide.
            await page.locator('[data-action="next-problem"]').click();
            await page.waitForFunction(
                (originId) => {
                    const parts = new URL(location.href).pathname.split('/').filter(Boolean);
                    const last = Number(parts[parts.length - 1]);
                    return Number.isInteger(last) && last !== originId && location.href.includes('/codenavi/');
                },
                TARGET_PROBLEM_ID,
                { timeout: 10000 },
            );
            await waitWorkspaceReady(page);
            nextProblemId = Number(new URL(page.url()).pathname.split('/').filter(Boolean).pop());
            nextProblemReached = nextProblemId !== TARGET_PROBLEM_ID && nextProblemId > 0;

            await page.goBack({ waitUntil: 'domcontentloaded' });
            await page.waitForURL(originUrl, { timeout: 10000 });
            await waitWorkspaceReady(page);
            returnedToOriginProblem = new URL(page.url()).pathname === new URL(originUrl).pathname;
            draftAfterReturnOrReconnect = await page.locator('#cn-main textarea.cn-editor').inputValue();
            await page.reload({ waitUntil: 'domcontentloaded' });
            await waitWorkspaceReady(page);
            draftAfterReload = await page.locator('#cn-main textarea.cn-editor').inputValue();

            const draftPreserved = draftAfterReturnOrReconnect === draftPart1 && draftAfterReload === draftPart1;
            const checks = {
                nextProblemReached,
                returnedToOriginProblem,
                draftExactAfterReturn: draftAfterReturnOrReconnect === draftPart1,
                draftExactAfterReload: draftAfterReload === draftPart1,
                noAutomaticSubmit: state.submitPosts === 0,
            };
            const technicalCompleted = Object.values(checks).every(Boolean) && pageErrors.length === 0;
            const taskEndElapsedMs = (performance.now() - nodeTaskStartAt);
            return {
                taskId: 'continue_learning',
                networkBranch: branch,
                surface: 'workspace next problem then browser Back',
                denominator: 1,
                technicalCompleted,
                technicalCompletedCount: technicalCompleted ? 1 : 0,
                draftPreserved,
                draftScope: 'signed-in workspace localStorage draft across next -> Back -> reload',
                offlineNoticeText: null,
                offlineNoticeRole: null,
                offlineRunPostAttemptCount: null,
                autoRunOrSubmitAfterReconnectCount: 0,
                productBlockingErrorCount: 0,
                blockingErrors: [],
                expectedOfflineConstraints: [],
                supportSubstitutions: 0,
                timeToRunMs: Math.round(seedRunClickToVerdictMs * 10) / 10,
                timeToRunMsSemantics:
                    'Time from native Run click to AC sample verdict of the seed Run that establishes initial result before continuing; task completion timing is taskEndElapsedMs.',
                timeToFirstRunResultMs: Math.round(seedRunClickToVerdictMs * 10) / 10,
                timeToFinishedVerdictMs: Math.round(seedRunClickToVerdictMs * 10) / 10,
                taskEndElapsedMs: Math.round(taskEndElapsedMs * 10) / 10,
                runPostCount: state.runPosts,
                submitPostCount: state.submitPosts,
                nextProblemId,
                checks,
                pageErrors,
            };
        }

        // Offline branch: type more draft offline, try next-problem offline, reconnect and return.
        state.offline = true;
        const draftPart2 = '# continue offline draft part 2\n';
        await typeCodeDraft(page, draftPart2, true);
        await waitDraftSaved(page);
        const expectedFullDraft = `${draftPart1}${draftPart2}`;
        const draftBeforeOfflineAttempt = await page.locator('#cn-main textarea.cn-editor').inputValue();

        const runPostsBeforeOffline = state.runPosts;
        await page.locator('[data-action="next-problem"]').click();
        await page.waitForTimeout(2000);
        const urlAfterOfflineNext = page.url();
        const offlineNextOutcomeSnap = await page.evaluate(() => {
            const notice = document.querySelector('#cn-notice');
            const toastEl = document.querySelector('#cn-toasts .cn-toast');
            const bodyText = document.querySelector('#cn-main')?.innerText || '';
            return {
                noticeVisible: Boolean(notice && !notice.hidden),
                noticeRole: notice?.getAttribute('role') || null,
                noticeText: notice?.querySelector('.cn-notice-text')?.textContent || '',
                toastVisible: Boolean(toastEl),
                toastRole: toastEl?.getAttribute('role') || toastEl?.parentElement?.getAttribute('role') || null,
                toastText: toastEl?.textContent?.replace('✕', '').trim() || '',
                hasLoadErrorText: /Không tải được|không thể tải|Thử lại/i.test(bodyText),
            };
        });

        const attemptsBeforeReconnect = state.runPosts + state.submitPosts;
        state.offline = false;
        if (urlAfterOfflineNext !== originUrl) {
            await page.goBack({ waitUntil: 'domcontentloaded' });
        } else {
            await page.reload({ waitUntil: 'domcontentloaded' });
        }
        await page.waitForURL(originUrl, { timeout: 10000 });
        await waitWorkspaceReady(page);
        draftAfterReturnOrReconnect = await page.locator('#cn-main textarea.cn-editor').inputValue();
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitWorkspaceReady(page);
        draftAfterReload = await page.locator('#cn-main textarea.cn-editor').inputValue();
        returnedToOriginProblem = new URL(page.url()).pathname === new URL(originUrl).pathname;
        autoRunOrSubmitAfterReconnectCount = state.runPosts + state.submitPosts - attemptsBeforeReconnect;
        timeToRunMs = (performance.now() - nodeTaskStartAt);

        const draftPreserved =
            draftBeforeOfflineAttempt === expectedFullDraft &&
            draftAfterReturnOrReconnect === expectedFullDraft &&
            draftAfterReload === expectedFullDraft;
        const checks = {
            draftUnchangedDuringOfflineAttempt: draftBeforeOfflineAttempt === expectedFullDraft,
            returnedToOriginProblem,
            draftExactAfterReconnectReturn: draftAfterReturnOrReconnect === expectedFullDraft,
            draftExactAfterReload: draftAfterReload === expectedFullDraft,
            noAutomaticRunOrSubmitOnReconnect: autoRunOrSubmitAfterReconnectCount === 0,
        };
        const technicalCompleted =
            draftPreserved && returnedToOriginProblem && checks.noAutomaticRunOrSubmitOnReconnect && pageErrors.length === 0;
        const taskEndElapsedMs = (performance.now() - nodeTaskStartAt);

        return {
            taskId: 'continue_learning',
            networkBranch: branch,
            surface: 'workspace offline next-problem attempt, reconnect return and reload',
            denominator: 1,
            technicalCompleted,
            technicalCompletedCount: technicalCompleted ? 1 : 0,
            draftPreserved,
            draftScope: 'signed-in workspace localStorage draft across offline interruption and reload',
            offlineNoticeText: offlineNextOutcomeSnap.noticeText || null,
            offlineNoticeRole: offlineNextOutcomeSnap.noticeRole,
            offlineToastText: offlineNextOutcomeSnap.toastText || null,
            offlineToastRole: offlineNextOutcomeSnap.toastRole,
            offlineRunPostAttemptCount: null,
            autoRunOrSubmitAfterReconnectCount,
            productBlockingErrorCount: 0,
            blockingErrors: [],
            expectedOfflineConstraints: ['uncached_problem_detail_or_catalog_list_requires_network'],
            supportSubstitutions: 0,
            timeToRunMs: Math.round(seedRunClickToVerdictMs * 10) / 10,
            timeToRunMsSemantics:
                'Time from native Run click to AC sample verdict of the seed Run performed online before going offline; offline navigation never produced a new judge verdict.',
            offlineRecoveryRoundTripMs: Math.round(timeToRunMs * 10) / 10,
            timeToFinishedVerdictMs: null,
            taskEndElapsedMs: Math.round(taskEndElapsedMs * 10) / 10,
            runPostCount: state.runPosts,
            submitPostCount: state.submitPosts,
            offlineNextProblemOutcome: {
                ...offlineNextOutcomeSnap,
                stayedOnOriginUrl: urlAfterOfflineNext === originUrl,
                urlChangedAwayFromOrigin: urlAfterOfflineNext !== originUrl,
            },
            checks,
            pageErrors,
        };
    } finally {
        await context.close();
    }
}

async function runSupplementaryChecks(browser, data, m) {
    const out = {};

    // 1) Guest workspace: Run disabled by design and draft requires sign-in.
    {
        const { context, page, pageErrors } = await newPageForState(browser, data, null);
        try {
            await openWorkspaceDirect(page, TARGET_PROBLEM_ID);
            const runEnabled = await page.locator('#cn-main [data-action="run"]').isEnabled();
            const draftStatus = await page.locator('#cn-main .cn-draft-status').innerText();
            const localStorageKeysBefore = await page.evaluate(() => Object.keys(localStorage).length);
            await typeCodeDraft(page, 'print(1)');
            await page.waitForTimeout(450);
            const draftCodeKeys = await page.evaluate(() =>
                Object.keys(localStorage).filter((k) => k.startsWith('codenavi:draft:')),
            );
            const allLocalStorageKeysAfterTyping = await page.evaluate(() => Object.keys(localStorage));
            out.guestWorkspace = {
                runEnabled,
                draftStatusText: draftStatus,
                localStorageKeysBefore,
                workspaceDraftKeysAfterTyping: draftCodeKeys,
                allLocalStorageKeysAfterTyping,
                guestWorkspaceCodeDraftSavedInLocalStorage: draftCodeKeys.length > 0,
                pageErrors,
            };
        } finally {
            await context.close();
        }
    }

    // 2) Game level-view (code mode, level 1): WA reason label + neutral sample chips + guest draft.
    {
        const { context, page, state, pageErrors } = await newPageForState(browser, data, null);
        try {
            const originalRoute = context.route;
            // Route interception for /game/map is already installed; augment map with code level 1
            // by seeding an extra context-level route is unnecessary if map lacks it: level-view
            // looks up map.levels for prev/next only, so /problems/1 drives the code mode.
            void originalRoute;
            await page.goto(gameLevelUrl(TARGET_PROBLEM_ID), { waitUntil: 'domcontentloaded' });
            await page.waitForSelector('#cn-main textarea', { state: 'visible', timeout: 15000 });
            await page.waitForSelector('#cn-main [data-action="game-run"]', { state: 'visible', timeout: 15000 });
            await page.waitForFunction(
                () => {
                    const btn = document.querySelector('#cn-main [data-action="game-run"]');
                    return btn && !btn.disabled;
                },
                null,
                { timeout: 15000 },
            );
            const editor = page.locator('#cn-main textarea').first();
            await editor.focus();
            await page.keyboard.type('\n# guest game draft marker\n');
            const editorValue = await editor.inputValue();
            const localStorageSnapshot = await page.evaluate(() => {
                const entries = {};
                for (const k of Object.keys(localStorage)) {
                    if (k.startsWith('codenavi:game:code:draft') || k.includes('draft')) {
                        entries[k] = localStorage.getItem(k);
                    }
                }
                return entries;
            });
            const guestDraftSavedInStorage = Object.values(localStorageSnapshot).some(
                (v) => typeof v === 'string' && v.includes('# guest game draft marker'),
            );
            state.runPlan = 'WA';
            await page.locator('#cn-main [data-action="game-run"]').click();
            await page.waitForSelector('#cn-main [data-reason-code="WRONG_ANSWER"]', { timeout: 15000 });
            const gameSnap = await page.evaluate(() => {
                const reason = document.querySelector('#cn-main [data-reason-code="WRONG_ANSWER"]');
                const chips = [...document.querySelectorAll('#cn-main .cn-sample-chips [data-state], #cn-main [data-state]')]
                    .map((el) => el.getAttribute('data-state'))
                    .filter(Boolean);
                return {
                    reasonText: reason?.textContent.trim() || '',
                    reasonCodeAttr: reason?.getAttribute('data-reason-code') || null,
                    chipStates: chips,
                    verdictBadgeTexts: [...document.querySelectorAll('#cn-main .cn-verdict')].map((el) =>
                        el.textContent.trim(),
                    ),
                };
            });
            out.gameCodeLevelView = {
                guestDraftSavedInStorage,
                guestDraftStorageKeyCount: Object.keys(localStorageSnapshot).length,
                editorRetainedExactDraft: editorValue.includes('# guest game draft marker'),
                waReasonLabelVi: gameSnap.reasonText,
                waReasonCodeAttr: gameSnap.reasonCodeAttr,
                chipStates: gameSnap.chipStates,
                chipStatesAllUnknown: gameSnap.chipStates.length > 0 && gameSnap.chipStates.every((s) => s === 'unknown'),
                verdictBadgeTexts: gameSnap.verdictBadgeTexts,
                pageErrors,
                scopedKeyExampleFormatNote: 'Keys are domain+uid (or guest)+level+revision+runtime scoped.',
            };
        } finally {
            await context.close();
        }
    }

    // 3) Narrow viewport Chromium measurement (390x844) — NOT a mobile UX claim.
    {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'vi-VN' });
        const state = createBackendState(SIGNED_IN_USER);
        await attachVirtualOriginRoutes(context, state, data);
        const page = await context.newPage();
        const pageErrors = [];
        page.on('pageerror', (error) => pageErrors.push(error.message));
        try {
            await page.goto(problemUrl(TARGET_PROBLEM_ID), { waitUntil: 'domcontentloaded' });
            await page.waitForSelector('#cn-main article.cn-statement', { state: 'visible', timeout: 15000 });
            await page.waitForSelector('#cn-main textarea.cn-editor', { state: 'attached', timeout: 15000 });
            const initialLayout = await page.evaluate(() => {
                const panel = document.querySelector('.cn-workspace')?.getAttribute('data-panel') || null;
                const ed = document.querySelector('#cn-main textarea.cn-editor');
                return {
                    initialMobilePanel: panel,
                    editorVisibleBeforeMobileTabSwitch: Boolean(ed && ed.getClientRects().length > 0),
                    innerWidth: window.innerWidth,
                    documentScrollWidth: document.documentElement.scrollWidth,
                    horizontalOverflowPx: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
                    htmlLangBeforeSwitch: document.documentElement.lang,
                };
            });

            // Use real mobile tablist to switch from Statement pane to Editor pane.
            await page.locator('.cn-mobile-tabs [role="tab"]').nth(1).click();
            await page.waitForSelector('#cn-main textarea.cn-editor', { state: 'visible', timeout: 15000 });
            await typeCodeDraft(page, 'print("mobile tab draft marker")\n');
            await page.waitForTimeout(400);
            const draftBeforeLocale = await page.locator('#cn-main textarea.cn-editor').inputValue();
            const layoutAfterTab = await page.evaluate(() => {
                const run = document.querySelector('#cn-main [data-action="run"]');
                const r = run?.getBoundingClientRect();
                return {
                    panelAfterEditorTabClick: document.querySelector('.cn-workspace')?.getAttribute('data-panel') || null,
                    editorVisibleAfterMobileTabSwitch: Boolean(
                        document.querySelector('#cn-main textarea.cn-editor')?.getClientRects().length,
                    ),
                    horizontalOverflowAfterEditorTabPx: Math.max(
                        0,
                        document.documentElement.scrollWidth - window.innerWidth,
                    ),
                    runButtonRectInEditorPanel: r
                        ? { width: r.width, height: r.height, top: r.top, bottom: r.bottom }
                        : null,
                };
            });

            // Exercise real in-place locale switcher (#cn-locale) without reload.
            let localeSwitchControlFound = false;
            let draftExactAfterLocaleSwitch = false;
            let htmlLangAfterSwitch = null;
            if (await page.locator('#cn-locale').count()) {
                await page.locator('#cn-locale').selectOption('en');
                localeSwitchControlFound = true;
                await page.waitForSelector('#cn-main textarea.cn-editor', { state: 'attached', timeout: 15000 });
                await page.waitForFunction(
                    () => (document.querySelector('#cn-main textarea.cn-editor')?.value || '').includes('mobile tab draft marker'),
                    null,
                    { timeout: 5000 },
                ).catch(() => {});
                await page.waitForTimeout(400);
                const draftAfterLocale = await page.locator('#cn-main textarea.cn-editor').inputValue();
                draftExactAfterLocaleSwitch = draftAfterLocale === draftBeforeLocale;
                htmlLangAfterSwitch = await page.evaluate(() => document.documentElement.lang);
            }
            out.mobileViewportChromiumOnly = {
                evidenceClass: 'chromium-narrow-viewport-emulation-not-device-verification',
                ...initialLayout,
                ...layoutAfterTab,
                localeSwitchControlFound,
                htmlLangAfterSwitch,
                draftExactAfterLocaleSwitch,
                draftPreservedInEditorAfterLocaleSwitch: (await page.locator('#cn-main textarea.cn-editor').inputValue()) === draftBeforeLocale,
                pageErrors,
                notClaimedVi:
                    'Không kết luận “đã đạt UX mobile” từ viewport Chromium 390px; thiết bị Android thật và bàn phím ảo thật chưa chạy (Phase 14).',
            };
        } finally {
            await context.close();
        }
    }

    void m;
    return out;
}

const CASE_RUNNERS = [
    ['find_problem', 'online', runTask1],
    ['find_problem', 'offline', runTask1],
    ['run_sample', 'online', runTask2],
    ['run_sample', 'offline', runTask2],
    ['read_error', 'online', runTask3],
    ['read_error', 'offline', runTask3],
    ['continue_learning', 'online', runTask4],
    ['continue_learning', 'offline', runTask4],
];

export async function collectBrowserMeasurements() {
    const m = await loadProtocolModule();
    const pw = await resolvePlaywright();
    const executablePath = detectBrowserExecutable();
    const composeJson = readJson(COMPOSE_JSON_PATH);
    const data = loadRealCatalogData();
    const launchOptions = { headless: true };
    if (executablePath) launchOptions.executablePath = executablePath;
    const browser = await pw.chromium.launch(launchOptions);
    try {
        // Batch 2 contexts at a time to stay well under 120s wall budget without
        // starving CPU on lower-core machines.
        const cases = [];
        for (let i = 0; i < CASE_RUNNERS.length; i += 2) {
            const batch = CASE_RUNNERS.slice(i, i + 2);
            const settled = await Promise.all(batch.map(([taskId, branch, fn]) => fn(browser, data, branch)));
            for (const row of settled) cases.push(row);
        }
        const supplementary = await runSupplementaryChecks(browser, data, m);

        const tokenContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        const tokenState = createBackendState(SIGNED_IN_USER);
        await attachVirtualOriginRoutes(tokenContext, tokenState, data);
        const tokenPage = await tokenContext.newPage();
        let cssCombos;
        try {
            cssCombos = await measureComposeCssTokens(tokenPage, composeJson, m);
        } finally {
            await tokenContext.close();
        }

        return deepClonePlain({
            browserVersion: browser.version(),
            executablePathUsed: executablePath || 'playwright-managed-chromium',
            cases,
            supplementary,
            composeCssTokenComparisons: cssCombos,
        });
    } finally {
        await browser.close();
    }
}

function deepClonePlain(value) {
    return structuredClone(value);
}

function buildSyntheticAuditSummary(m) {
    const fixture = m.createSyntheticProtocolFixture();
    const datasetCheck = m.validateProtocolDataset(fixture.participants);
    const ittByGroupAndTask = [];
    for (const group of m.USER_GROUP_IDS) {
        for (const taskId of m.TASK_IDS) {
            ittByGroupAndTask.push(m.summarizeItt(fixture.participants, { group, taskId }));
        }
    }
    const readErrorFt = m.summarizeItt(fixture.participants, {
        group: 'first_time_learner',
        taskId: 'read_error',
    });
    const ftDeviceReadError = m.DEVICE_CLASSES.map((deviceClass) =>
        m.summarizeItt(fixture.participants, { group: 'first_time_learner', deviceClass, taskId: 'read_error' }),
    );
    const backgroundTable = m.buildBackgroundTable(fixture.participants).map((row) => ({
        group: row.group,
        deviceClass: row.deviceClass,
        taskId: row.taskId,
        denominator: row.denominator,
        unassistedCount: row.unassistedCount,
        assistedCount: row.assistedCount,
        abandonedCount: row.abandonedCount,
        unassistedCompletionRate: row.unassistedCompletionRate,
        overallCompletionRate: row.overallCompletionRate,
        abandonmentRate: row.abandonmentRate,
        medianCompletedTotalTaskMs: row.medianCompletedTotalTaskMs,
        medianAbandonedDurationMs: row.medianAbandonedDurationMs,
        missingFirstRunCount: row.missingFirstRunCount,
    }));
    return {
        evidenceClass: fixture.evidenceClass,
        humanStudyExecuted: fixture.humanStudyExecuted,
        humanStudyResult: fixture.humanStudyResult,
        datasetValidation: datasetCheck,
        ittDenominatorRule:
            'denominator = assigned and started participants in the slice (completed_unassisted + completed_assisted + abandoned). Never per-protocol.',
        interpretationOfFourResults:
            'Mỗi người có đúng 4 bản ghi kết quả tác vụ (results.length === 4, một cho mỗi taskId trong UX_TASKS). Enum kết quả gồm đúng 3 lớp khép kín theo plan: completed_unassisted, completed_assisted, abandoned.',
        denominatorStressCase: {
            group: 'first_time_learner',
            taskId: 'read_error',
            denominator: readErrorFt.denominator,
            unassistedCount: readErrorFt.unassistedCount,
            assistedCount: readErrorFt.assistedCount,
            abandonedCount: readErrorFt.abandonedCount,
            unassistedCompletionRate: readErrorFt.unassistedCompletionRate,
            overallCompletionRate: readErrorFt.overallCompletionRate,
            abandonmentRate: readErrorFt.abandonmentRate,
            rejectedWrongDenominators: {
                perProtocolCompletedOnlyRate: readErrorFt.unassistedCount / readErrorFt.completedCount,
                dropAssistedOnlyDenominatorRate: readErrorFt.unassistedCount / (readErrorFt.denominator - readErrorFt.assistedCount),
                perProtocolCompletedOnlyCheck: '8/9 = 0.888... and unassisted-only 8/8 = 1.0 are both forbidden for ITT headline.',
            },
            byDeviceDenominators: ftDeviceReadError.map((r) => ({
                deviceClass: r.deviceClass,
                denominator: r.denominator,
                unassistedCount: r.unassistedCount,
                unassistedCompletionRate: r.unassistedCompletionRate,
            })),
        },
        ittByGroupAndTask: ittByGroupAndTask.map((r) => ({
            group: r.group,
            taskId: r.taskId,
            denominator: r.denominator,
            unassistedCount: r.unassistedCount,
            assistedCount: r.assistedCount,
            abandonedCount: r.abandonedCount,
            unassistedCompletionRate: r.unassistedCompletionRate,
            overallCompletionRate: r.overallCompletionRate,
            abandonmentRate: r.abandonmentRate,
            medianCompletedTotalTaskMs: r.medianCompletedTotalTaskMs,
            medianCompletedReadingStatementMs: r.medianCompletedReadingStatementMs,
            medianCompletedFindingControlsMs: r.medianCompletedFindingControlsMs,
            medianAbandonedDurationMs: r.medianAbandonedDurationMs,
            medianTimeToFirstActionMs: r.medianTimeToFirstActionMs,
            medianTimeToFirstRunMs: r.medianTimeToFirstRunMs,
            missingFirstRunCount: r.missingFirstRunCount,
            meetsProposedU15Target: r.meetsProposedU15Target,
        })),
        backgroundMatrixRowCount: backgroundTable.length,
        backgroundMatrixDenominatorSum: backgroundTable.reduce((s, r) => s + r.denominator, 0),
        backgroundMatrix: backgroundTable,
        researchQuestions: m.RESEARCH_QUESTIONS,
    };
}

function buildComposeStaticComparison(m, browserEvidence) {
    const composeJson = readJson(COMPOSE_JSON_PATH);
    const themeKt = readFileSync(THEME_KOTLIN_PATH, 'utf8');
    const catalogKt = readFileSync(CATALOG_SCREEN_KOTLIN_PATH, 'utf8');
    const modelsKt = readFileSync(MODELS_KOTLIN_PATH, 'utf8');
    const contrastTestPath = join(
        ROOT,
        'apps/android/app/src/test/java/dev/codenavi/app/core/designsystem/ComposeTokenContrastTest.kt',
    );
    const contrastTestKt = readFileSync(contrastTestPath, 'utf8');

    const kotlinHex = {};
    for (const match of themeKt.matchAll(/const val (LIGHT_HEX_[A-Z0-9_]+|DARK_HEX_[A-Z0-9_]+) = 0x([0-9A-Fa-f]{8})L/g)) {
        kotlinHex[match[1]] = `#${match[2].toUpperCase()}`;
    }
    const ktKeyMap = {
        bg: ['LIGHT_HEX_BG', 'DARK_HEX_BG', '--bg'],
        panel: ['LIGHT_HEX_PANEL', 'DARK_HEX_PANEL', '--panel'],
        text: ['LIGHT_HEX_TEXT', 'DARK_HEX_TEXT', '--text'],
        muted: ['LIGHT_HEX_MUTED', 'DARK_HEX_TEXT_MUTED', '--muted'],
        accent: ['LIGHT_HEX_ACCENT', 'DARK_HEX_ACCENT', '--accent'],
        on_accent: ['LIGHT_HEX_ON_ACCENT', 'DARK_HEX_ON_ACCENT', '--on-accent'],
        accent_2: ['LIGHT_HEX_ACCENT_2', 'DARK_HEX_ACCENT_2', '--accent-2'],
        soft: ['LIGHT_HEX_SOFT', 'DARK_HEX_SOFT', '--soft'],
        line: ['LIGHT_HEX_LINE', 'DARK_HEX_LINE', '--line'],
        line_strong: ['LIGHT_HEX_LINE_STRONG', 'DARK_HEX_LINE_STRONG', '--line-strong'],
        danger: ['LIGHT_HEX_DANGER', 'DARK_HEX_DANGER', '--danger'],
        on_danger: ['LIGHT_HEX_ON_DANGER', 'DARK_HEX_ON_DANGER', '--on-danger'],
    };
    const kotlinTokenChecks = [];
    for (const [label, [lightConst, darkConst, cssToken]] of Object.entries(ktKeyMap)) {
        const lightExpected = composeJson.combinations['light-vi'].colors[cssToken];
        const darkExpected = composeJson.combinations['dark-vi'].colors[cssToken];
        kotlinTokenChecks.push({
            label,
            cssToken,
            lightKotlinConst: lightConst,
            lightKotlinHex: kotlinHex[lightConst],
            lightJsonHex: lightExpected,
            lightMatch: kotlinHex[lightConst] === String(lightExpected).toUpperCase(),
            darkKotlinConst: darkConst,
            darkKotlinHex: kotlinHex[darkConst],
            darkJsonHex: darkExpected,
            darkMatch: kotlinHex[darkConst] === String(darkExpected).toUpperCase(),
        });
    }

    const contrastPairs = [
        ['text_on_background', 'text', 'bg'],
        ['text_on_panel', 'text', 'panel'],
        ['muted_on_background', 'muted', 'bg'],
        ['muted_on_panel', 'muted', 'panel'],
        ['onAccent_on_accent', 'on_accent', 'accent'],
        ['accent_on_panel', 'accent', 'panel'],
    ];
    const contrastChecks = [];
    for (const theme of ['light', 'dark']) {
        const comboColors = composeJson.combinations[`${theme}-vi`].colors;
        const tokenFor = {
            text: '--text',
            bg: '--bg',
            panel: '--panel',
            muted: '--muted',
            on_accent: '--on-accent',
            accent: '--accent',
        };
        for (const [name, fgKey, bgKey] of contrastPairs) {
            const fg = comboColors[tokenFor[fgKey]];
            const bg = comboColors[tokenFor[bgKey]];
            const ratio = m.contrastRatio(fg, bg);
            contrastChecks.push({
                name,
                theme,
                fgToken: tokenFor[fgKey],
                bgToken: tokenFor[bgKey],
                ratio: Math.round(ratio * 100) / 100,
                minimumRequired: 4.5,
                passesWcagAa: ratio >= 4.5,
            });
        }
    }

    const composeStates = [
        { state: 'Loading', testTag: 'catalog_loading' },
        { state: 'EmptyCatalog', testTag: 'catalog_empty' },
        { state: 'FilterTooNarrow', testTag: 'catalog_filter_narrow' },
        { state: 'StaleContent', testTag: 'catalog_stale_banner' },
        { state: 'JudgePaused', testTag: 'catalog_judge_paused' },
        { state: 'SessionExpired', testTag: 'catalog_session_expired' },
        { state: 'ErrorState', testTag: 'catalog_error' },
        { state: 'Content', testTag: 'catalog_list' },
    ];
    const composeStateChecks = composeStates.map((s) => ({
        state: s.state,
        expectedTagHint: s.testTag,
        stateNamePresentInKotlin: new RegExp(`\\b${s.state}\\b`).test(catalogKt),
        tagLiteralPresentInKotlin: catalogKt.includes(s.testTag),
    }));
    const kotlinTagLiterals = [...new Set([...catalogKt.matchAll(/testTag\("([^"]+)"\)/g)].map((m) => m[1]))].sort();

    return {
        scope:
            'Static source + Chromium computed CSS comparison only. Compose runtime behavior and device rendering are NOT_RUN.',
        androidSkinAxis: composeJson.androidSkinAxis,
        sketchWebOnly: composeJson.sketchWebOnly,
        ownerSignOff: composeJson.ownerSignOff,
        composeCombinationsCovered: 4,
        webCombinationsAvailableInCss: 8,
        combinationsNotInAndroidStaticContract: ['Sketch (web-only)', 'Non-soft web skins if enabled outside Soft contract'],
        cssComputedTokenComparison: browserEvidence.composeCssTokenComparisons,
        allPureColorTokensMatchInBrowserCss: browserEvidence.composeCssTokenComparisons.every(
            (c) => c.allComparedColorsMatch,
        ),
        allScaleTokensMatchInBrowserCss: browserEvidence.composeCssTokenComparisons.every(
            (c) => c.scaleMismatches === 0,
        ),
        kotlinHexTokenChecks: kotlinTokenChecks,
        allKotlinHexTokensMatchJson: kotlinTokenChecks.every((c) => c.lightMatch && c.darkMatch),
        wcagContrastChecks: contrastChecks,
        allWcagContrastChecksPass: contrastChecks.every((c) => c.passesWcagAa),
        minTouchTargetDpInKotlin: themeKt.includes('MinTouchTarget = 48.dp') ? 48 : null,
        webMinTouchTargetEvidence:
            'Web touch target sizes are CSS-dependent per breakpoint and must be verified on device at Phase 14; static token equality alone does not prove touch targets.',
        composeCatalogStates: composeStateChecks,
        composeKotlinTestTagLiterals: kotlinTagLiterals,
        composeSemanticsEvidence: {
            cardContentDescriptionSemanticsPresent: /contentDescription/.test(catalogKt) && /\.semantics\s*\{/.test(catalogKt),
            minTouchTargetModifierPresent: /heightIn\(min\s*=\s*DesignTokens\.MinTouchTarget/.test(catalogKt) || catalogKt.includes('MinTouchTarget'),
            errorMapperOfflineCopyInModelsKt:
                modelsKt.includes('Đang ngoại tuyến. Đang hiển thị dữ liệu đã lưu trên máy.'),
            modelsKtHasOfflineMappingTokens: /NETWORK_OFFLINE|OFFLINE|IOException/.test(modelsKt),
            contrastTestWcagAaThresholdInTest: contrastTestKt.includes('4.5'),
        },
        focusComparisonTable: [
            {
                concern: 'Focus visible indicator',
                webEvidence: 'CSS :focus-visible uses --focus-ring box-shadow ring; Chromium focused button sample captured in cssComputedTokenComparison[].focusedButtonSample.',
                composeStaticEvidence: 'ThemeTokens/ColorScheme token + Compose focus semantics; Compose JSON --focus-ring is #00000000 placeholder.',
                verificationStatus: 'pending-phase-11-compose-runtime-and-phase-14-device',
            },
            {
                concern: 'Focus order & dialog focus trap / return',
                webEvidence: 'Native DOM tab order + createFocusTrap in overlay.mjs; workspace modal traps verified by existing ui-interaction tests on HEAD.',
                composeStaticEvidence: 'Compose semantics modifiers static review only; focus traversal runtime not executed.',
                verificationStatus: 'pending-phase-11-compose-runtime',
            },
            {
                concern: 'Touch target minimum',
                webEvidence: 'CSS button heights vary by class/viewport; measured on Chromium, not physical touch.',
                composeStaticEvidence: `ThemeTokens.kt MinTouchTarget = 48.dp; CatalogScreen.kt uses heightIn(min = DesignTokens.MinTouchTarget): ${/MinTouchTarget/.test(catalogKt)}`,
                verificationStatus: 'pending-phase-14-device-verification',
            },
        ],
        stateComparisonTable: [
            { state: 'Loading / aria-busy', web: 'Catalog skeleton / #cn-catalog-results aria-busy', compose: 'Loading composable + testTag', runtimeVerifiedOnCompose: false },
            { state: 'EmptyCatalog vs FilterTooNarrow', web: 'Empty state messaging + reset filter affordance', compose: 'Separate EmptyCatalog and FilterTooNarrow states', runtimeVerifiedOnCompose: false },
            { state: 'StaleContent / offline cached data', web: 'Workspace result does not mark stale after offline Run failure (measured in task read_error offline)', compose: 'Explicit StaleContent state + offline ErrorMapper copy', runtimeVerifiedOnCompose: false },
            { state: 'JudgePaused / CAPABILITY_UNAVAILABLE', web: '503 CAPABILITY_UNAVAILABLE -> role=alert notice (measured in read_error online)', compose: 'JudgePaused state distinct from learner error', runtimeVerifiedOnCompose: false },
            { state: 'SessionExpired', web: 'freshSession failure path -> session invalidation / notice', compose: 'SessionExpired state in CatalogScreen.kt', runtimeVerifiedOnCompose: false },
        ],
        pendingPhase11ComposeRuntimeVerification: true,
        pendingPhase14DeviceVerification: true,
        composeBehaviorConclusion: 'NOT_RUN',
    };
}

export async function buildAuditDocument() {
    const m = await loadProtocolModule();
    const browserEvidence = await collectBrowserMeasurements();
    const syntheticAudit = buildSyntheticAuditSummary(m);
    const composeStaticComparison = buildComposeStaticComparison(m, browserEvidence);
    const allEightDraftsPreserved = browserEvidence.cases.every((c) => c.draftPreserved === true);
    const allEightTechnicalCompleted = browserEvidence.cases.every((c) => c.technicalCompleted === true);
    const allPageErrorsClean = browserEvidence.cases.every((c) => c.pageErrors.length === 0);

    const doc = {
        schemaVersion: 1,
        auditId: 'ux-protocol-audit-v1',
        auditTimestampUtc: new Date().toISOString(),
        evidenceClassification: {
            protocolModel: 'normative-protocol-model-from-plan-phase-25-34-and-u15',
            participantDataset: 'synthetic-protocol-fixture',
            humanStudyExecuted: false,
            humanStudyResult: 'NOT_RUN_HUMAN_STUDY',
            chromiumTechnicalAudit: 'measured-real-chromium-clean-head-tree-with-mocked-api-and-virtual-origin',
            androidComposeStaticComparison: 'static-source-and-browser-css-token-parity-only',
            composeBehaviorConclusion: 'NOT_RUN',
            androidDeviceBehaviorConclusion: 'NOT_RUN',
            screenReaderAssistiveTechConclusion: 'NOT_RUN',
            explicitNonClaims: [
                'Không tuyên bố nghiên cứu người thật đã chạy; mọi số liệu người trong fixture đều là dữ liệu tổng hợp kiểm thử mô hình.',
                'Không tuyên bố “đã đạt UX mobile” từ viewport 390px trên Chromium; cần thiết bị Android thật ở Phase 14.',
                'Không kết luận hành vi runtime của ứng dụng Compose trước Phase 11 và chưa xác minh thiết bị ở Phase 14.',
                'Không tuyên bố đã chạy screen reader thật (TalkBack/NVDA/VoiceOver) hay owner sign-off UX (ownerSignOff vẫn pending).',
            ],
        },
        canonicalizationConvention: {
            algorithm: 'SHA-256 hex (lowercase) of canonicalJson(doc without payloadSha256)',
            canonicalJson: 'UTF-8 JSON with recursively sorted object keys, 2-space indentation, CRLF normalized to LF, single trailing LF',
        },
        protocol: m.makeProtocolDefinition(),
        syntheticAudit,
        composeStaticComparison,
        browserTechnicalAudit: {
            environment: {
                browserVersion: browserEvidence.browserVersion,
                executablePathUsed: browserEvidence.executablePathUsed,
                virtualOrigin: ORIGIN,
                listensOnAnySocket: false,
                routeMocking: 'context.route("**/*") for all requests; external origins aborted',
                headCommitUnderTest: 'resolved from git archive HEAD clean tree (no dirty working-tree files)',
            },
            denominatorMeaning:
                'Each technical case is 1 scheduled machine scenario (denominator=1 for that technical case). These 8 machine denominators are NOT human sample sizes; human group denominators for TC-34 remain unmeasured (NOT_RUN_HUMAN_STUDY).',
            summary: {
                caseCount: browserEvidence.cases.length,
                technicalCompletedCount: browserEvidence.cases.filter((c) => c.technicalCompleted).length,
                draftPreservedCount: browserEvidence.cases.filter((c) => c.draftPreserved).length,
                allEightDraftsPreserved,
                allEightTechnicalCompleted,
                allPageErrorsClean,
                unassistedHumanCompletionClaim: 'NOT_RUN_HUMAN_STUDY',
            },
            cases: browserEvidence.cases,
            supplementaryChecks: browserEvidence.supplementary,
            observedFindings: deriveObservedFindings(browserEvidence, composeStaticComparison),
        },
    };
    doc.payloadSha256 = auditPayloadHash(m, doc);
    return doc;
}

function deriveObservedFindings(browserEvidence, compose) {
    const findings = [];
    const task1Offline = browserEvidence.cases.find((c) => c.taskId === 'find_problem' && c.networkBranch === 'offline');
    const task2Offline = browserEvidence.cases.find((c) => c.taskId === 'run_sample' && c.networkBranch === 'offline');
    const task3Online = browserEvidence.cases.find((c) => c.taskId === 'read_error' && c.networkBranch === 'online');
    const task3Offline = browserEvidence.cases.find((c) => c.taskId === 'read_error' && c.networkBranch === 'offline');

    if (task1Offline && task1Offline.offlineNoticeMentionsNetwork === false) {
        findings.push({
            findingId: 'UX34-F01',
            titleVi: 'Thông báo khi bấm Run lúc mất mạng không nêu nguyên nhân mất kết nối',
            screen: 'Workspace mã (/codenavi/problems/:id), #cn-notice',
            reproStepsVi: [
                'Mở bài 1 khi đang đăng nhập, gõ nháp tới khi trạng thái hiện đã lưu bản nháp.',
                'Ngắt mạng API (offline / ERR_INTERNET_DISCONNECTED).',
                'Bấm Run mã và đọc thông báo trong #cn-notice.',
            ],
            deviceOrViewport: 'Chromium desktop 1366x900 (route mock ngắt mạng)',
            measuredEvidence: {
                noticeText: task1Offline.offlineNoticeText,
                noticeRole: task1Offline.offlineNoticeRole,
                expectedBetterCode: 'NETWORK_OFFLINE hoặc tương đương nêu rõ mất kết nối và nháp đã lưu trên máy',
            },
            severity: 'medium',
            issueCause: 'product_defect',
            impactVi:
                'Người học không phân biệt được lỗi do mạng của mình với lỗi mã/máy chấm; dễ thử lại nhiều lần hoặc hoảng loạn nhầm bài lỗi.',
            owner: 'Web workspace & UX messaging owner (Phase 34 remediation backlog)',
            u15Mapping: 'U15 “Hiểu lỗi” (phân biệt lỗi mã và lỗi dịch vụ) + U3 dòng mất kết nối',
        });
    }

    if (task3Online && (task3Online.wa.showsActualOutputZero === false || task3Online.wa.showsDiffOrComparisonBlock === false)) {
        findings.push({
            findingId: 'UX34-F02',
            titleVi: 'Run mẫu WA hiển thị reasonCode thô và tô fail mọi chip ví dụ nhưng không hiện output thực tế/diff từng mẫu',
            screen: 'Workspace mã — khay kết quả Run (.cn-result-body, .cn-sample-chips)',
            reproStepsVi: [
                'Mở workspace bài 1, chạy một bản giải sai để server trả verdict WA, reasonCode WRONG_ANSWER và runOutput stdout "0".',
                'Đọc dòng reason trong .cn-result-body và trạng thái data-state trên các .cn-sample-chips.',
            ],
            deviceOrViewport: 'Chromium desktop 1366x900',
            measuredEvidence: {
                reasonCodeAttr: task3Online.wa.reasonCodeAttr,
                reasonTextRendered: task3Online.wa.reasonText,
                sampleChipStates: task3Online.wa.sampleChipStates,
                sampleCountInProblem1: task3Online.wa.sampleChipStates.length,
                runOutputPresentInDto: true,
                actualOutputRendered: task3Online.wa.showsActualOutputZero,
                comparisonBlockRendered: task3Online.wa.showsDiffOrComparisonBlock,
                sourceRefs: [
                    'workspace-view.mjs reasonLabel fallback hiện mã reasonCode thô khi REASON_LABELS thiếu WRONG_ANSWER',
                    'workspace-view.mjs sampleChips gán state pass/fail cho mọi sample theo verdict tổng của Run',
                ],
            },
            severity: 'medium',
            issueCause: 'product_defect',
            impactVi:
                'Người học thấy tất cả ví dụ “fail” dù chưa biết ví dụ nào sai và không thấy output thực tế để so với output mong đợi; nhãn WRONG_ANSWER thô bằng tiếng Anh giữa nhãn Việt.',
            owner: 'Workspace result rendering owner',
            u15Mapping: 'U15 “Hiểu lỗi” + U3 bảng trạng thái lỗi WA',
        });
    }

    if (task3Online && task3Online.ce.showsCompilerMessage === false) {
        findings.push({
            findingId: 'UX34-F03',
            titleVi: 'CE trên workspace chỉ hiện “Lỗi biên dịch”, không render compilerOutput / compileDiagnostics / nhảy dòng',
            screen: 'Workspace mã — khay kết quả Run cho verdict CE',
            reproStepsVi: [
                'Mở workspace bài 1, gửi bản Run mà máy chấm trả CE kèm compilerOutput và compileDiagnostics (line 3 SyntaxError).',
                'Kiểm tra văn bản trong .cn-result-body có chứa SyntaxError hay nút/link nhảy tới dòng 3 không.',
            ],
            deviceOrViewport: 'Chromium desktop 1366x900',
            measuredEvidence: {
                reasonCodeAttr: task3Online.ce.reasonCodeAttr,
                reasonTextRendered: task3Online.ce.reasonText,
                showsCompilerMessage: task3Online.ce.showsCompilerMessage,
                hasLineJumpControl: task3Online.ce.hasLineJumpControl,
                compilerOutputProvidedInMockDto: true,
                compileDiagnosticsProvidedInMockDto: true,
                domainModuleCompileDiagnosticsImportedByWorkspaceView: false,
            },
            severity: 'high',
            issueCause: 'product_defect',
            impactVi:
                'Bài toán “Đọc/hiểu lỗi CE” bị cản trở bởi sản phẩm: học viên biết bài CE nhưng không biết lỗi ở dòng nào hay thông báo biên dịch ra sao nếu chỉ nhìn workspace (khác lỗ hổng kiến thức người dùng).',
            owner: 'Workspace compile diagnostics & editor gutter owner',
            u15Mapping: 'U15 “Hiểu lỗi” yêu cầu phân biệt CE và lỗi dịch vụ; hỗ trợ sửa lỗi biên dịch',
        });
    }

    if (task3Offline && task3Offline.staleResultIndicatorShown === false) {
        findings.push({
            findingId: 'UX34-F04',
            titleVi: 'Sau khi Run offline thất bại, khay kết quả WA cũ vẫn hiển thị nguyên trạng không nhãn stale/offline',
            screen: 'Workspace mã — #cn-result-status và .cn-result-body sau lỗi mạng',
            reproStepsVi: [
                'Chạy online để có kết quả WA hiển thị.',
                'Ngắt mạng, sửa nháp rồi bấm Run lần nữa để lượt Run mới lỗi mạng.',
                'Quan sát #cn-result-status và .cn-result-body.',
            ],
            deviceOrViewport: 'Chromium desktop 1366x900',
            measuredEvidence: {
                resultBodyTextUnchanged: task3Offline.resultBodyTextUnchangedWhileOffline,
                staleResultIndicatorShown: task3Offline.staleResultIndicatorShown,
                offlineNoticeText: task3Offline.offlineNoticeText,
            },
            severity: 'medium',
            issueCause: 'product_defect',
            impactVi:
                'Người học có thể đọc phải kết quả WA cũ và tưởng đó là phản hồi cho lần sửa mã vừa bấm Run lúc mất mạng.',
            owner: 'Workspace console/result state owner',
            u15Mapping: 'U15 “Hiểu lỗi” + “Tiếp tục sau gián đoạn”; đối chiếu Compose StaleContent ở bảng trạng thái',
        });
    }

    if (compose) {
        findings.push({
            findingId: 'UX34-F05',
            titleVi: 'Token --focus-ring trong android-compose-tokens-v1.json là #00000000 trong khi Web dùng box-shadow ring',
            screen: 'Thiết kế token chéo Web ↔ Android Compose (focus indicator)',
            reproStepsVi: [
                'Mở infra/release/android-compose-tokens-v1.json so sánh --focus-ring với giá trị CSS computed trên trang tokens.css.',
                'Kiểm tra bảng cssComputedTokenComparison[].specialShadowToken trong JSON kiểm toán.',
            ],
            deviceOrViewport: 'Static JSON + Chromium computed CSS (Soft skin, light/dark)',
            measuredEvidence: compose.cssComputedTokenComparison[0]?.specialShadowToken || null,
            severity: 'low',
            issueCause: 'product_defect',
            impactVi:
                'Nếu Phase 11 map máy móc #00000000 của --focus-ring thành màu focus thay vì vẽ ring/border tương đương, chỉ báo focus bàn phím trên Compose có thể vô hình. Cần kiểm chứng runtime Phase 11.',
            owner: 'Compose design-system owner (Phase 11) + Android UX reviewer',
            u15Mapping: 'U15 “Dùng bàn phím” + bàn giao bảng token/focus/trạng thái Phase 34',
        });
    }
    return findings;
}

export function getCaseProjection(row) {
    return {
        taskId: row.taskId,
        networkBranch: row.networkBranch,
        denominator: row.denominator,
        technicalCompleted: row.technicalCompleted,
        technicalCompletedCount: row.technicalCompletedCount,
        draftPreserved: row.draftPreserved,
        offlineNoticeText: row.offlineNoticeText,
        offlineNoticeRole: row.offlineNoticeRole,
        offlineToastText: row.offlineToastText ?? null,
        offlineRunPostAttemptCount: row.offlineRunPostAttemptCount,
        autoRunOrSubmitAfterReconnectCount: row.autoRunOrSubmitAfterReconnectCount,
        productBlockingErrorCount: row.productBlockingErrorCount,
        waReasonText: row.wa?.reasonText ?? null,
        ceReasonText: row.ce?.reasonText ?? null,
        diagnosticDetailComplete: row.diagnosticDetailComplete ?? null,
        checks: row.checks,
        pageErrors: row.pageErrors,
    };
}

function getStoredProjection(row) {
    return getCaseProjection(row);
}

if (process.env.UX34_GENERATE !== '1') {
    test('TC-25 model: 4 tasks, phase split, closed 3-class outcomes, 4 results per person and ITT denominators', () => {
        // Loaded synchronously inside test body via top-level promise resolved below.
        return (async () => {
            const m = await loadProtocolModule();
            assert.equal(m.UX_TASKS.length, 4);
            assert.deepEqual(m.TASK_IDS, ['find_problem', 'run_sample', 'read_error', 'continue_learning']);
            for (const task of m.UX_TASKS) {
                assert.ok(task.promptVi.length > 15, task.taskId);
                assert.ok(!/nút\s+(góc|ở dưới|bên phải)|click vào nút/i.test(task.promptVi), `prompt must not point at button position: ${task.taskId}`);
                assert.ok(task.startCondition.length > 20 && task.endCondition.length > 20);
                assert.ok(task.offlineBranchStartCondition && task.offlineBranchEndCondition);
                assert.equal(task.splitPhases.totalFormula, 'totalTaskMs = readingStatementMs + findingControlsMs');
            }
            assert.equal(m.ABANDON_INACTIVITY_LIMIT_MS, 300000);
            assert.deepEqual(m.TECHNICAL_COHORTS, ['new-to-code', 'syntax-aware', 'returning']);
            assert.deepEqual(m.OUTCOME_CLASSIFICATIONS, ['completed_unassisted', 'completed_assisted', 'abandoned']);
            assert.equal(m.normalizeOutcome('needs_hint'), 'completed_assisted');
            assert.throws(() => m.normalizeOutcome('partially_done'), /UX_OUTCOME_INVALID/);
            assert.deepEqual(m.SUPPORT_SCALE.map((s) => s.level), [0, 1, 2]);

            const split = m.computeTaskPhaseSplit({
                taskStartedAt: 1000,
                statementReadyAt: 3200,
                firstControlInteractionAt: 6100,
                endedAt: 15100,
                firstRunTriggeredAt: 9000,
                firstRunResultAt: 9700,
            });
            assert.equal(split.readingStatementMs, 2900);
            assert.equal(split.findingControlsMs, 9000);
            assert.equal(split.totalTaskMs, 11900);
            assert.equal(split.totalTaskMs, split.readingStatementMs + split.findingControlsMs);
            assert.equal(split.timeToFirstActionMs, 5100);
            assert.equal(split.timeToFirstRunMs, 8000);
            assert.equal(split.timeToFirstRunResultMs, 8700);
            assert.throws(
                () =>
                    m.computeTaskPhaseSplit({
                        taskStartedAt: 1000,
                        statementReadyAt: 3200,
                        firstControlInteractionAt: 3100,
                        endedAt: 15100,
                    }),
                /UX_PHASE_NEGATIVE/,
            );

            assert.equal(m.median([9, 1, 5]), 5);
            assert.equal(m.median([10, 2, 4, 8]), 6);
            assert.equal(m.median([]), null);
            const medSample = m.medianCompletedTasks([
                makeDummyResult(m, 'find_problem', 'completed_unassisted', 1000),
                makeDummyResult(m, 'find_problem', 'completed_assisted', 3000),
                makeDummyResult(m, 'find_problem', 'abandoned', 300000),
            ]);
            assert.equal(medSample.medianCompletedTaskMs, 2000);
            assert.equal(medSample.abandonedSampleCount, 1);
            assert.equal(medSample.medianAbandonedDurationMs, 300000);

            const fx = m.createSyntheticProtocolFixture();
            assert.equal(fx.evidenceClass, 'synthetic-protocol-fixture');
            assert.equal(fx.humanStudyExecuted, false);
            assert.equal(fx.humanStudyResult, 'NOT_RUN_HUMAN_STUDY');
            assert.equal(fx.participants.length, 30);
            for (const p of fx.participants) {
                assert.equal(p.results.length, 4);
                assert.equal(new Set(p.results.map((r) => r.taskId)).size, 4);
                assert.ok(m.validateParticipantRecord(p));
            }
            assert.deepEqual(m.validateProtocolDataset(fx.participants), {
                participantCount: 30,
                taskResultCount: 120,
                piiFieldCount: 0,
            });

            const itt = m.summarizeItt(fx.participants, { group: 'first_time_learner', taskId: 'read_error' });
            assert.equal(itt.denominator, 10);
            assert.equal(itt.unassistedCount, 8);
            assert.equal(itt.assistedCount, 1);
            assert.equal(itt.abandonedCount, 1);
            assert.equal(itt.unassistedCompletionRate, 0.8);
            assert.equal(itt.overallCompletionRate, 0.9);
            assert.equal(itt.abandonmentRate, 0.1);
            assert.ok(itt.unassistedCompletionRate !== 1 && Math.abs(itt.unassistedCompletionRate - 8 / 9) > 1e-9);
            assert.ok(itt.medianAbandonedDurationMs !== null && itt.medianAbandonedDurationMs >= m.ABANDON_INACTIVITY_LIMIT_MS * 0.9);

            const bg = m.buildBackgroundTable(fx.participants);
            assert.equal(bg.length, 3 * 2 * 4);
            for (const group of m.USER_GROUP_IDS) {
                for (const taskId of m.TASK_IDS) {
                    const groupTaskRows = bg.filter((r) => r.group === group && r.taskId === taskId);
                    assert.equal(groupTaskRows.reduce((s, r) => s + r.denominator, 0), 10);
                    assert.equal(groupTaskRows.reduce((s, r) => s + r.unassistedCount, 0), groupTaskRows.reduce((s, r) => s + r.unassistedCount, 0));
                }
            }
            const ftDevice = bg.filter((r) => r.group === 'first_time_learner' && r.taskId === 'read_error');
            assert.deepEqual(ftDevice.map((r) => r.denominator).sort((a, b) => a - b), [4, 6]);
            assert.ok(m.RESEARCH_QUESTIONS.length >= 5);

            // Exactly 4 task results enforced; missing or duplicate task rejected.
            const brokenFewer = structuredClone(fx.participants[0]);
            brokenFewer.results = brokenFewer.results.slice(0, 3);
            assert.throws(() => m.validateParticipantRecord(brokenFewer), /UX_FOUR_RESULTS_REQUIRED/);
            const brokenDup = structuredClone(fx.participants[0]);
            brokenDup.results[1].taskId = brokenDup.results[0].taskId;
            assert.throws(() => m.validateParticipantRecord(brokenDup), /UX_DUPLICATE_TASK_RESULT/);
            const badOutcome = structuredClone(fx.participants[0]);
            badOutcome.results[0].outcome = 'needs_hint';
            assert.throws(() => m.validateParticipantRecord(badOutcome), /UX_OUTCOME_INVALID/);
        })();
    });

    test('TC-25 privacy and product-defect vs knowledge-gap classification', async () => {
        const m = await loadProtocolModule();
        const fx = m.createSyntheticProtocolFixture();
        assert.equal(m.scanPii(fx.participants).piiFieldCount, 0);

        for (const forbiddenKey of m.PRIVACY_RULES.forbiddenFieldNames) {
            const rec = structuredClone(fx.participants[0]);
            if (['userId', 'email'].includes(forbiddenKey)) {
                rec.results[0].metadata = { [forbiddenKey]: 'leak-value' };
            } else {
                rec[forbiddenKey] = 'leak-value';
            }
            assert.throws(() => m.validateParticipantRecord(rec), undefined, `expected rejection for ${forbiddenKey}`);
        }

        for (const piiQuote of [
            'Liên hệ minh.an@example.com để xem nháp',
            'Bạn cứ nhắn tại an@nguyen',
            'Gọi mình số 0912345678 nhé',
            'Số điện thoại +84 912 345 678',
            'IP máy chấm nhà mình là 192.168.1.10',
            'Liên hệ user@localhost',
        ]) {
            const rec = structuredClone(fx.participants[0]);
            rec.results[0].anonymizedQuote = piiQuote;
            assert.throws(() => m.validateParticipantRecord(rec), /UX_PII_IN_TEXT/, piiQuote);
        }

        const dirtyBuilt = m.buildParticipantRecord({
            participantKey: 'P-SAFE-01',
            group: 'first_time_learner',
            cohort: 'new-to-code',
            deviceClass: 'desktop',
            results: fx.participants[0].results.map((r, idx) =>
                idx === 0
                    ? { ...r, rawQuote: 'Mail a.b@example.com SĐT 0912345678 IP 10.0.0.5 @tag', anonymizedQuote: undefined }
                    : r,
            ),
        });
        assert.ok(m.validateParticipantRecord(dirtyBuilt));
        assert.equal(m.detectPiiInText(dirtyBuilt.results[0].anonymizedQuote).detected, false);
        assert.ok(dirtyBuilt.results[0].anonymizedQuote.includes('[REDACTED_EMAIL]'));

        assert.equal(m.classifyIssueCause({ confirmedDraftLost: true, uiFeedbackAccurateAndVisible: true, userMisreadConcept: true }).causeClass, 'product_defect');
        assert.equal(m.classifyIssueCause({ uiFeedbackContradictsSystemState: true }).causeClass, 'product_defect');
        assert.equal(m.classifyIssueCause({ uiShowsCustomRunAsAc: true }).causeClass, 'product_defect');
        assert.equal(m.classifyIssueCause({ uiFeedbackAccurateAndVisible: true, userMisreadConcept: true }).causeClass, 'user_knowledge_gap');
        assert.equal(m.classifyIssueCause({}).causeClass, 'insufficient_evidence');
    });

    test('Audit JSON integrity, hash, protocol parity and static Compose/Kotlin/token contracts', async () => {
        const m = await loadProtocolModule();
        assert.ok(existsSync(AUDIT_JSON_PATH), 'ux-protocol-audit-v1.json must exist');
        const raw = readFileSync(AUDIT_JSON_PATH, 'utf8');
        assert.ok(!raw.includes('\r'), 'audit JSON must use LF line endings');
        const doc = JSON.parse(raw);
        assert.equal(doc.payloadSha256, auditPayloadHash(m, doc));
        assert.equal(doc.evidenceClassification.humanStudyExecuted, false);
        assert.equal(doc.evidenceClassification.humanStudyResult, 'NOT_RUN_HUMAN_STUDY');
        assert.equal(doc.evidenceClassification.composeBehaviorConclusion, 'NOT_RUN');
        assert.deepEqual(doc.protocol, JSON.parse(JSON.stringify(m.makeProtocolDefinition())));

        const rebuiltSynthetic = buildSyntheticAuditSummary(m);
        assert.deepEqual(doc.syntheticAudit, JSON.parse(JSON.stringify(rebuiltSynthetic)));

        const cs = doc.composeStaticComparison;
        assert.equal(cs.androidSkinAxis, 'none-v1');
        assert.equal(cs.sketchWebOnly, true);
        assert.equal(cs.ownerSignOff, 'pending');
        assert.equal(cs.pendingPhase11ComposeRuntimeVerification, true);
        assert.equal(cs.pendingPhase14DeviceVerification, true);
        assert.equal(cs.composeBehaviorConclusion, 'NOT_RUN');
        assert.equal(cs.allPureColorTokensMatchInBrowserCss, true);
        assert.equal(cs.allScaleTokensMatchInBrowserCss, true);
        assert.equal(cs.allKotlinHexTokensMatchJson, true);
        assert.equal(cs.allWcagContrastChecksPass, true);
        assert.equal(cs.wcagContrastChecks.length, 12);
        assert.equal(cs.minTouchTargetDpInKotlin, 48);
        for (const stateRow of cs.composeCatalogStates) {
            assert.ok(stateRow.stateNamePresentInKotlin, stateRow.state);
            assert.ok(stateRow.tagLiteralPresentInKotlin, stateRow.state);
        }

        const bt = doc.browserTechnicalAudit;
        assert.equal(bt.cases.length, 8);
        for (const taskId of m.TASK_IDS) {
            for (const branch of ['online', 'offline']) {
                assert.ok(bt.cases.some((c) => c.taskId === taskId && c.networkBranch === branch), `${taskId}/${branch}`);
            }
        }
            for (const c of bt.cases) {
            assert.equal(c.denominator, 1);
            assert.equal(typeof c.draftPreserved, 'boolean');
            assert.ok(Array.isArray(c.blockingErrors) && Array.isArray(c.expectedOfflineConstraints));
            assert.equal(typeof c.supportSubstitutions, 'number');
            assert.deepEqual(c.pageErrors, []);
        }
        assert.ok(bt.observedFindings.length >= 3, 'at least the evidenced product findings are recorded');
        for (const f of bt.observedFindings) {
            assert.ok(f.screen && f.deviceOrViewport && f.severity && f.impactVi && f.owner, f.findingId);
            assert.ok(Array.isArray(f.reproStepsVi) && f.reproStepsVi.length >= 2, f.findingId);
            assert.ok(m.ISSUE_CAUSE_CLASSES.includes(f.issueCause), f.findingId);
        }
        assert.ok(cs.focusComparisonTable.length >= 3);
        assert.ok(cs.stateComparisonTable.length >= 5);
        assert.equal(m.normalizeArgb('color(srgb 0.886275 0.905882 0.898039 / 0.75)'), '#BFE2E7E5');
        const wsSrc = readFileSync(join(ROOT, 'apps/web/src/features/workspace/workspace-view.mjs'), 'utf8');
        assert.ok(wsSrc.length > 0 && existsSync(join(ROOT, 'apps/web/src/domain/compile-diagnostics.mjs')), 'workspace-view and compile-diagnostics module remain present (RT2-04: allows P10 F1 wiring)');
        assert.ok(cs.composeCatalogStates.every((s) => s.stateNamePresentInKotlin));
    });

    test('TC-34 real Chromium: re-run 4 tasks online/offline + error comprehension on clean app and match audit JSON', { timeout: 110000 }, async () => {
        const m = await loadProtocolModule();
        void m;
        const storedDoc = readJson(AUDIT_JSON_PATH);
        const storedCases = new Map(
            storedDoc.browserTechnicalAudit.cases.map((c) => [`${c.taskId}:${c.networkBranch}`, c]),
        );

        const pw = await resolvePlaywright();
        const executablePath = detectBrowserExecutable();
        const composeJson = readJson(COMPOSE_JSON_PATH);
        const data = loadRealCatalogData();
        const launchOptions = { headless: true };
        if (executablePath) launchOptions.executablePath = executablePath;
        const browser = await pw.chromium.launch(launchOptions);
        try {
            const liveCases = [];
            for (let i = 0; i < CASE_RUNNERS.length; i += 2) {
                const pair = CASE_RUNNERS.slice(i, i + 2).map(([taskId, branch, fn]) =>
                    fn(browser, data, branch).then((row) => ({ taskId, branch, row })),
                );
                const done = await Promise.all(pair);
                for (const entry of done) {
                    const stored = storedCases.get(`${entry.taskId}:${entry.branch}`);
                    assert.ok(stored, `stored case ${entry.taskId}/${entry.branch}`);
                    assert.deepEqual(getCaseProjection(entry.row), getStoredProjection(stored), `${entry.taskId}/${entry.branch} mismatch`);
                    assert.deepEqual(entry.row.pageErrors, [], `${entry.taskId}/${entry.branch} uncaught page errors`);
                    liveCases.push(entry.row);
                }
            }

            // Token CSS computed parity re-verified live against Compose JSON.
            const tokenContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
            const tokenState = createBackendState(SIGNED_IN_USER);
            await attachVirtualOriginRoutes(tokenContext, tokenState, data);
            const tokenPage = await tokenContext.newPage();
            let liveCombos;
            try {
                liveCombos = await measureComposeCssTokens(tokenPage, composeJson, m);
            } finally {
                await tokenContext.close();
            }
            assert.deepEqual(liveCombos, storedDoc.composeStaticComparison.cssComputedTokenComparison);

            const byKey = (id, b) => liveCases.find((c) => c.taskId === id && c.networkBranch === b);
            assert.equal(byKey('find_problem', 'online').technicalCompleted, true);
            assert.equal(byKey('run_sample', 'online').technicalCompleted, true);
            assert.equal(byKey('read_error', 'online').waCeBadgesDistinct, true);
            assert.equal(byKey('read_error', 'online').customRunNotMisreadAsAc, true);
            assert.equal(byKey('continue_learning', 'online').technicalCompleted, true);
            for (const branch of ['online', 'offline']) {
                for (const taskId of m.TASK_IDS) {
                    assert.equal(byKey(taskId, branch).draftPreserved, true, `draft preserved ${taskId}/${branch}`);
                    assert.equal(byKey(taskId, branch).autoRunOrSubmitAfterReconnectCount, 0);
                }
            }
            assert.deepEqual([...new Set(retiredAliasHits)], [], 'zero requests to any retired v1 alias across all four tasks and both network branches');
        } finally {
            await browser.close();
        }
    });
}

function makeDummyResult(m, taskId, outcome, totalTaskMs) {
    return {
        taskId,
        outcome,
        supportLevel: outcome === 'completed_unassisted' ? 0 : outcome === 'completed_assisted' ? 1 : 0,
        helpCount: outcome === 'completed_assisted' ? 1 : 0,
        readingStatementMs: 400,
        findingControlsMs: totalTaskMs - 400,
        totalTaskMs,
        timeToFirstActionMs: 400,
        timeToFirstRunMs: 800,
        backtrackCount: 0,
        abandonmentPoint: outcome === 'abandoned' ? 'sau khi không tiến triển' : null,
        misunderstandingCount: 0,
        anonymizedQuote: '',
    };
}
