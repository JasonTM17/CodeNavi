/**
 * Phase 26 navigation audit tests — real Chromium via playwright-core against a clean-tree
 * in-process createApp (MemoryStore + real session cookie + real CSRF + real static controller).
 *
 * All source paths resolve from `import.meta.url` (never from cwd or another checkout).
 * Every assertion asserts the real behavior measured on the tree under test: spec clauses
 * not met by product code are recorded as `specGaps` and asserted open, never skipped.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    ROOT,
    EVIDENCE_REL,
    ROUTE_MAP_SVG_REL,
    parseMainRoutes,
    buildRouteMapSvg,
    serializeCanonical,
    computePayloadSha256,
    runNavigationPhase26Audit,
} from '../../infra/release/navigation-phase26-audit.mjs';
import {
    SHAREABLE_CATALOG_KEYS,
    normalizeAppRoutePath,
    projectShareableQuery,
    evaluateReturnTarget,
} from '../../apps/web/src/domain/navigation/route-state.mjs';

const EVIDENCE_PATH = join(ROOT, EVIDENCE_REL);
const SVG_PATH = join(ROOT, ROUTE_MAP_SVG_REL);
const MAIN_PATH = join(ROOT, 'apps/web/src/main.mjs');
const DOMAIN_PATH = join(ROOT, 'apps/web/src/domain/navigation/route-state.mjs');

const EXPECTED_OPEN_GAP_IDS = [];
const CLOSED_PHASE26_GAP_IDS = [
    'GAME_LEVEL_STATIC_TITLE',
    'GAME_MAP_FILTER_NOT_IN_URL_OR_BACK',
    'GAME_PILLAR_QUERY_IGNORED',
    'LEGACY_UNPREFIXED_WEB_LINKS_404',
    'PLAN_LAUNCH_LINK_FULL_RELOAD_NO_MAIN_FOCUS',
    'REVOKED_LINK_CACHED_LEAK',
    'ROUTE_SCROLL_RESTORATION_UNMANAGED',
    'TOPBAR_LOGIN_LOSES_RETURN_PATH',
    'TRAILING_SLASH_DIRECT_LOAD_404',
    'URL_JUNK_QUERY_NOT_STRIPPED',
];

let livePromise = null;
function getLiveAudit() {
    if (!livePromise) livePromise = runNavigationPhase26Audit({ rootDir: ROOT });
    return livePromise;
}

const norm = (s) => String(s).replace(/\r\n/g, '\n');
const level21Path = (() => {
    const parts = ['', 'codenavi', 'game', 'level', '21'];
    return parts.join('/');
})();

test('pure domain helper route-state.mjs has no DOM or node imports and computes pure contracts', async () => {
    const src = norm(readFileSync(DOMAIN_PATH, 'utf8'));
    assert.doesNotMatch(src, /from\s+['"]node:|require\(/, 'pure domain module must not import node: or require');
    assert.doesNotMatch(src, /\b(window|document|localStorage|sessionStorage)\b/, 'pure domain module must not touch DOM globals');

    assert.deepEqual(
        [...SHAREABLE_CATALOG_KEYS].sort(),
        ['difficulty', 'mode', 'page', 'progress', 'q', 'runtime', 'saved', 'tag', 'topic', 'track'],
    );

    const proj = projectShareableQuery('?track=sql&junk=hello&token=secret123&track=bogus');
    assert.equal(proj.search, '?track=sql');
    assert.deepEqual(proj.droppedKeys, ['junk', 'token']);
    assert.deepEqual(proj.keys, ['track']);

    const projFull = projectShareableQuery('?q=paid&page=1&track=sql&mode=sql_query');
    assert.deepEqual(projFull.droppedKeys, []);
    assert.deepEqual([...projFull.keys].sort(), ['mode', 'page', 'q', 'track']);

    assert.equal(normalizeAppRoutePath('/codenavi', '/codenavi'), '/');
    assert.equal(normalizeAppRoutePath('/codenavi/', '/codenavi'), '/');
    assert.equal(normalizeAppRoutePath('/codenavi/game/', '/codenavi'), '/game');
    assert.equal(normalizeAppRoutePath('/game/level/1', '/codenavi'), '/game/level/1');

    assert.deepEqual(evaluateReturnTarget('/game'), { allowed: true, target: '/game', reason: 'allowlisted' });
    assert.equal(evaluateReturnTarget('/problems/21?tab=desc').allowed, true);
    for (const bad of ['https://evil.example/phish', '//evil.example/phish', '/\\evil.example', '/admin', '']) {
        const r = evaluateReturnTarget(bad);
        assert.equal(r.allowed, false, `next must be rejected: ${bad}`);
        assert.equal(r.target, '/history');
    }
});

test('canonical evidence JSON checksum/LF and machine route-map SVG match route table from main.mjs', () => {
    assert.ok(existsSync(EVIDENCE_PATH), 'evidence JSON exists next to infra/release');
    assert.ok(existsSync(SVG_PATH), 'route map SVG exists next to infra/release');

    const rawJson = norm(readFileSync(EVIDENCE_PATH, 'utf8'));
    const evidence = JSON.parse(rawJson);
    assert.equal(computePayloadSha256(evidence), evidence.payloadSha256, 'payloadSha256 recomputes over LF canonical JSON');
    assert.equal(rawJson, serializeCanonical(evidence), 'committed JSON is canonical sorted-key LF text with trailing newline');

    const rawSvg = norm(readFileSync(SVG_PATH, 'utf8'));
    const mainSource = norm(readFileSync(MAIN_PATH, 'utf8'));
    const parsed = parseMainRoutes(mainSource);
    assert.equal(rawSvg, buildRouteMapSvg(parsed), 'SVG matches machine generator output from main.mjs routes (CRLF normalized)');
    for (let i = 0; i < parsed.length; i++) {
        assert.ok(rawSvg.includes(`id="route-${i}"`), `SVG contains node route-${i}`);
        assert.ok(rawSvg.includes(parsed[i].pattern.replace(/&/g, '&amp;')), `SVG contains pattern for route #${i}`);
    }
    assert.ok(rawSvg.includes('<svg xmlns="http://www.w3.org/2000/svg"'));

    assert.equal(rawJson.includes('8888'), false, 'no forbidden port number in evidence');
    assert.doesNotMatch(rawJson, /[A-Za-z]:\\\\/, 'no absolute host paths in evidence JSON');
    assert.doesNotMatch(rawJson, /"\d{4}-\d{2}-\d{2}T\d{2}:/, 'no ISO timestamps in deterministic evidence');
});

test('route map and handoff table cover all 10 routes from main.mjs and the HTTP edge contract', () => {
    const evidence = JSON.parse(readFileSync(EVIDENCE_PATH, 'utf8'));
    const parsed = parseMainRoutes(norm(readFileSync(MAIN_PATH, 'utf8')));
    assert.deepEqual(evidence.routeMap, parsed, 'committed routeMap equals live parse of main.mjs routes');
    assert.equal(evidence.routeMap.length, 10);
    assert.equal(new Set(evidence.routeMap.map((r) => r.pattern)).size, 10);
    assert.ok(evidence.routeMap.every((r) => r.hasRedirectField === false), 'HEAD router has 0 route redirect fields');
    assert.equal(evidence.edgeSpaPatternCount, 12, 'DEFAULT_SPA_ROUTES has 12 regex patterns');

    const routeRows = evidence.handoffRows.filter((r) => r.kind === 'route');
    assert.equal(routeRows.length, 10);
    assert.deepEqual(
        routeRows.map((r) => Number(r.id.match(/^route-(\d+)-/)[1])).sort((a, b) => a - b),
        [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
    );
    assert.equal(evidence.handoffRows.length, 17, '17 rows: 10 route rows + catalog/workspace/level/SPA/hard 404 + guest history/author');
});

test('live Chromium full-audit re-run reproduces committed canonical evidence byte-for-byte (0 skipped)', async (t) => {
    const evidence = JSON.parse(readFileSync(EVIDENCE_PATH, 'utf8'));
    const live = await getLiveAudit();
    assert.deepEqual(live.diagnostics.pageErrors, [], '0 uncaught browser pageerror across all audit contexts');
    assert.equal(evidence.runtimeHealth.pageErrorCount, 0);
    assert.deepEqual(live.evidence, evidence, 'every measured section (including every handoff row DOM snapshot) matches live Chromium');
    assert.deepEqual(live.evidence.specGaps.map((g) => g.id), EXPECTED_OPEN_GAP_IDS);
    assert.equal(live.evidence.specGaps.length, 0);
    for (const closedId of CLOSED_PHASE26_GAP_IDS) {
        assert.equal(live.evidence.specGaps.some((g) => g.id === closedId), false, `closed gap must not reappear: ${closedId}`);
    }
    // Both final Phase 26 gaps are fixed and measured as passing in the live audit.
    const legacyByPath = new Map(live.evidence.legacyDirectPaths.map((p) => [p.path, p]));
    assert.equal(legacyByPath.get('/problems/1').httpStatus, 302);
    assert.equal(legacyByPath.get('/problems/1').location, '/codenavi/problems/1');
    assert.equal(legacyByPath.get('/problems/7?tab=description').location, '/codenavi/problems/7?tab=description');
    assert.equal(legacyByPath.get('/problems').location, '/codenavi');
    assert.equal(legacyByPath.get('/codenavi/practice').location, '/codenavi');
    assert.equal(legacyByPath.get('/practice').location, '/codenavi');
    assert.equal(legacyByPath.get('/codenavi/profile').httpStatus, 404);
    assert.equal(live.evidence.legacyApiUntouched.httpStatus, 200);
    assert.equal(live.evidence.legacyApiUntouched.location, null);
    assert.equal(live.evidence.scroll.scrollRestorationSetting, 'manual');
    assert.equal(live.evidence.scroll.routerManagesScrollInMainSource, true);
    assert.equal(live.evidence.scroll.catalogRestoredExact, true);
    assert.equal(live.evidence.scroll.gameRestoredExact, true);
    assert.equal(live.evidence.scroll.forwardNavigationResetsToTop, true);
    t.diagnostic(`live specGaps (${live.evidence.specGaps.length}): ${live.evidence.specGaps.map((g) => g.id).join(', ')}`);
    t.diagnostic(`raw scrollY after Back samples: ${JSON.stringify(live.diagnostics.scrollAfterBackSamples)}`);
});

test('handoff table empty states, return destinations and focus targets match explicit DOM contracts', () => {
    const e = JSON.parse(readFileSync(EVIDENCE_PATH, 'utf8'));
    const byId = new Map(e.handoffRows.map((r) => [r.id, r]));

    const expected = [
        ['route-0-workspace', { httpStatus: 200, title: '1. Tổng kiện hàng tại các kho — CodeNavi', activeFocus: 'BODY' }],
        ['route-1-contest-detail-missing', { emptyHeading: 'Không tải được contest', activeFocus: 'MAIN#cn-main', mainLinkCount: 0, afterPath: '/codenavi/contests' }],
        ['route-2-contests-empty', { emptyHeading: 'Chưa có contest nào', returnHref: '/codenavi', returnText: 'Xem bài tập luyện tập', activeFocus: 'MAIN#cn-main', afterPath: '/codenavi' }],
        ['route-3-leaderboard-empty', { emptyHeading: 'Chưa có dữ liệu xếp hạng', returnHref: '/codenavi', returnText: 'Luyện tập ngay', activeFocus: 'MAIN#cn-main', afterPath: '/codenavi' }],
        ['route-4-history-empty-dev', { emptyHeading: 'Bạn chưa có bài nộp', returnHref: '/codenavi', returnText: 'Đi tới kho bài tập', activeFocus: 'MAIN#cn-main', afterPath: '/codenavi' }],
        ['route-5-account-dev', { title: 'Tài khoản — CodeNavi', activeFocus: 'MAIN#cn-main' }],
        ['route-6-author-dev', { title: 'Biên soạn — CodeNavi', activeFocus: 'MAIN#cn-main' }],
        ['route-7-game-map', { emptyHeading: 'Không tìm thấy level phù hợp.', returnText: 'Xóa bộ lọc', visibleWorldsCount: 0, afterExtra: 'hidden', afterWorldsVisible: 12 }],
        ['route-8-game-level', { returnHref: '/codenavi/game', activeFocus: 'MAIN#cn-main', afterPath: '/codenavi/game' }],
        ['route-9-catalog', { h1: 'Kho bài tập', activeFocus: 'MAIN#cn-main', afterPath: '/codenavi/game' }],
        ['extra-catalog-filter-empty', { httpStatus: 200, emptyHeading: 'Chưa có bài phù hợp', returnText: 'Xóa bộ lọc', afterSearch: '?page=1', afterExtra: '' }],
        ['extra-workspace-404', { emptyHeading: 'Không tải được đề bài', returnText: 'Thử lại', mainLinkCount: 0, afterPath: '/codenavi/game' }],
        ['extra-game-level-404', { emptyHeading: 'Không mở được không gian học tập', returnText: 'Thử lại', mainLinkCount: 0, afterPath: '/codenavi/game' }],
        ['extra-spa-404-view', { title: 'Không tìm thấy trang — CodeNavi', emptyHeading: 'Không tìm thấy trang', returnHref: '/codenavi', returnText: 'Về kho bài tập', afterPath: '/codenavi' }],
        ['guest-history-empty', { httpStatus: 200, emptyHeading: 'Đăng nhập để xem bài nộp', returnHref: '/codenavi', returnText: 'Về kho bài tập', mainLinkCount: 1, afterPath: '/codenavi' }],
        ['guest-author-forbidden', { httpStatus: 200, emptyHeading: 'Cần quyền biên soạn đề', mainLinkCount: 0 }],
    ];
    for (const [id, exp] of expected) {
        const row = byId.get(id);
        assert.ok(row, `handoff row exists: ${id}`);
        const m = row.measured;
        for (const [k, v] of Object.entries(exp)) {
            if (k === 'afterPath') assert.equal(m.afterAction?.pathname, v, `${id} afterAction pathname`);
            else if (k === 'afterSearch') assert.equal(m.afterAction?.search, v, `${id} afterAction search`);
            else if (k === 'afterExtra') assert.equal(m.afterAction?.extra, v, `${id} afterAction extra`);
            else if (k === 'afterWorldsVisible') assert.equal(m.afterAction?.worldsVisible, v, `${id} afterAction worldsVisible`);
            else assert.equal(m[k], v, `${id}.${k} matches expected DOM value`);
        }
    }
    const hard = byId.get('extra-hard-404').measured;
    assert.deepEqual(hard, { httpStatus: 404, pathname: '/codenavi/no-such-entry-nav26', title: '', bodyText: 'Not found', hasMainShell: false });

    assert.equal(e.catalogZeroState.apiTotal, 0, 'zero-seed catalog API returns total=0');
    assert.equal(e.catalogZeroState.measured.emptyHeading, 'Chưa có bài phù hợp');
    assert.equal(e.catalogZeroState.measured.returnText, 'Xóa bộ lọc');
    assert.equal(e.guestFlows.guestAuthorMainButtonCount, 0);
    assert.equal(e.guestFlows.guestAuthorTopbarNavLinks, 6);
});

test('item 0 (Đối chiếu liên kết cũ, tìm nhanh, Back, refresh, tab mới, đăng nhập giữa luồng, title/focus): measured parts pass, 0 open specGaps', () => {
    const e = JSON.parse(readFileSync(EVIDENCE_PATH, 'utf8'));
    const gapIds = new Set(e.specGaps.map((g) => g.id));

    // Legacy links: HTTP root redirect, 12 API legacy aliases, legacy web paths 302 to canonical routes.
    assert.equal(e.rootHttpRedirect.status, 302);
    assert.equal(e.rootHttpRedirect.location, '/codenavi');
    assert.equal(e.legacyApiContract.aliasCount, 12);
    assert.equal(e.legacyApiContract.getAliasesExercisedInBrowser.length, 5);
    assert.ok(e.legacyApiContract.getAliasesExercisedInBrowser.every((a) => a.status === 200));
    const legacyStatuses = Object.fromEntries(e.legacyDirectPaths.map((p) => [p.path, p.httpStatus]));
    const legacyLocations = Object.fromEntries(e.legacyDirectPaths.map((p) => [p.path, p.location]));
    assert.equal(legacyStatuses['/problems/1'], 302);
    assert.equal(legacyStatuses['/problems/1/'], 302);
    assert.equal(legacyStatuses['/codenavi/practice'], 302);
    assert.equal(legacyStatuses['/practice'], 302);
    assert.equal(legacyStatuses['/codenavi/profile'], 404);
    assert.equal(legacyLocations['/problems/1'], '/codenavi/problems/1');
    assert.equal(legacyLocations['/problems/1/'], '/codenavi/problems/1');
    assert.equal(legacyLocations['/problems/7?tab=description'], '/codenavi/problems/7?tab=description');
    assert.equal(legacyLocations['/problems'], '/codenavi');
    assert.equal(legacyLocations['/problems/'], '/codenavi');
    assert.equal(legacyLocations['/codenavi/practice'], '/codenavi');
    assert.equal(legacyLocations['/codenavi/practice/'], '/codenavi');
    assert.equal(legacyLocations['/practice'], '/codenavi');
    assert.equal(legacyLocations['/practice/'], '/codenavi');
    assert.equal(e.legacyApiUntouched.httpStatus, 200);
    assert.equal(e.legacyApiUntouched.location, null);
    assert.equal(gapIds.has('LEGACY_UNPREFIXED_WEB_LINKS_404'), false);

    // Trailing-slash SPA aliases canonicalize with 302 and preserve query (edge controller behavior).
    assert.equal(e.trailingSlashChecks.length, 4);
    for (const check of e.trailingSlashChecks) {
        assert.equal(check.httpStatus, 302, `${check.path} redirects trailing slash`);
        assert.equal(check.location, `${check.canonicalPath}${check.path.includes('?') ? new URL(check.path, 'http://example.test').search : ''}`);
    }
    assert.equal(e.trailingSlashChecks.find((c) => c.path === '/codenavi/game/?pillar=sql').preservesQuery, true);
    assert.equal(gapIds.has('TRAILING_SLASH_DIRECT_LOAD_404'), false);

    // Quick find + keyboard shortcut.
    assert.deepEqual(e.quickFindAndShortcuts.paletteButtonOpen, { inputValue: 'paid', focusClass: 'cn-palette-input', searchUnchanged: '?q=paid' });
    assert.equal(e.quickFindAndShortcuts.quickFindNavigate.firstOptionText, 'Chiến dịch Game');
    assert.equal(e.quickFindAndShortcuts.quickFindNavigate.path, e.routeMap[7].publicUrl);
    assert.equal(e.quickFindAndShortcuts.quickFindNavigate.title, 'Game — CodeNavi');
    assert.equal(e.quickFindAndShortcuts.quickFindNavigate.focus, 'MAIN#cn-main');
    assert.equal(e.quickFindAndShortcuts.shortcutGH.path, e.routeMap[4].publicUrl);
    assert.equal(e.quickFindAndShortcuts.shortcutGH.focus, 'MAIN#cn-main');

    // Back / refresh / new tab on filters and deep screen.
    assert.equal(e.shareableFilter.backUrlMatchesExact, true);
    assert.equal(e.shareableFilter.backQValue, 'paid');
    assert.deepEqual(e.shareableFilter.backVisibleProblemIds, [21]);
    assert.equal(e.shareableFilter.backFocus, 'MAIN#cn-main');
    assert.equal(e.backRefreshTab.reloadLevel.path, level21Path);
    assert.equal(e.backRefreshTab.reloadLevel.h1, 'Đơn hàng đã thanh toán');
    assert.equal(e.backRefreshTab.secondTabState.tab2Q, 'paid');
    assert.deepEqual(e.backRefreshTab.secondTabState.tab2ProblemIds, [21]);
    assert.equal(e.backRefreshTab.secondTabState.tab1PathUnchanged, level21Path);
    assert.equal(e.backRefreshTab.secondTabState.tab1H1Unchanged, 'Đơn hàng đã thanh toán');

    // Auth mid-flow on real guest sessions (devLocal:false, real cookie + CSRF):
    assert.equal(e.guestFlows.guestSessionProbe.userIsNull, true);
    assert.equal(e.guestFlows.guestSessionProbe.csrfLength, 64);
    assert.equal(e.guestFlows.guestSessionProbe.httpOnlyCookieHidesSidFromJs, true);
    assert.deepEqual(e.guestFlows.guestProtectedStatuses, { gameProfileStatus: 401, submissionsStatus: 401 });
    assert.equal(e.guestFlows.guestAccountHrefOnLanding.href, '/codenavi/account?next=%2Fgame');
    assert.equal(e.guestFlows.guestAccountHrefOnLanding.text, 'Đăng nhập');
    assert.equal(e.guestFlows.topbarLoginStartHref, '/codenavi/account?next=%2F');
    assert.equal(e.guestFlows.topbarRegisterAfter.landedPath, '/codenavi');
    assert.equal(e.guestFlows.topbarRegisterAfter.title, 'CodeNavi');
    assert.equal(e.guestFlows.nextLoginResult.landedPath, e.routeMap[7].publicUrl);
    assert.equal(e.guestFlows.nextLoginResult.title, 'Game — CodeNavi');
    // After in-place auth the SPA render moves focus to #cn-main (router-owned
    // focus contract); a full reload used to leave focus on BODY.
    assert.equal(e.guestFlows.nextLoginResult.focusTag, 'MAIN');
    assert.equal(e.guestFlows.evilNextResult.landedPath, '/codenavi/history');
    assert.equal(e.guestFlows.evilNextResult.sameOrigin, true);
    assert.equal(gapIds.has('TOPBAR_LOGIN_LOSES_RETURN_PATH'), false);

    // Focus & title after transitions across every entry point.
    assert.equal(e.focusEntries.length, 13);
    for (const fe of e.focusEntries) {
        if (fe.id === 'topbar-practice-same-route') {
            assert.equal(fe.focus, 'A', 'clicking active nav link for current URL is a no-op and keeps anchor focus');
            assert.equal(fe.spaSurvived, true);
        } else {
            assert.equal(fe.spaSurvived, true, `${fe.id} navigates in place`);
            assert.equal(fe.focus, 'MAIN#cn-main', `${fe.id} focuses main after SPA transition`);
        }
    }
    const planLaunch = e.focusEntries.find((fe) => fe.id === 'plan-launch-spa');
    assert.ok(planLaunch, 'plan launch entry present');
    assert.equal(planLaunch.spaSurvived, true);
    assert.equal(planLaunch.focus, 'MAIN#cn-main');
    assert.equal(planLaunch.path, '/codenavi/game');
    assert.equal(gapIds.has('PLAN_LAUNCH_LINK_FULL_RELOAD_NO_MAIN_FOCUS'), false);
    const guestAccountEntry = e.focusEntries.find((fe) => fe.id === 'account-link-guest-from-game');
    assert.equal(guestAccountEntry.hrefBefore, '/codenavi/account?next=%2Fgame');
    assert.equal(guestAccountEntry.search, '?next=%2Fgame');

    // Level screens set dynamic per-level titles (no static-tagline gap on the verified tree).
    assert.equal(gapIds.has('GAME_LEVEL_STATIC_TITLE'), false);
});

test('item 1 (Từ URL trực tiếp mở đúng màn, quay lại đúng bộ lọc, không đổi game đã chọn): passing parts and open specGaps', () => {
    const e = JSON.parse(readFileSync(EVIDENCE_PATH, 'utf8'));
    const gapIds = new Set(e.specGaps.map((g) => g.id));

    assert.equal(e.directRouteChecks.length, 9);
    assert.ok(e.directRouteChecks.every((d) => d.status === 200), 'all canonical direct paths return HTTP 200');

    // Catalog filter URL and exact Back restoration.
    assert.deepEqual(e.shareableFilter.appliedParams, { mode: 'sql_query', page: '1', q: 'paid', track: 'sql' });
    assert.equal(e.shareableFilter.backUrlMatchesExact, true);
    assert.deepEqual(e.shareableFilter.backVisibleProblemIds, [21]);

    // Deep open -> palette switch -> Back -> reload keeps selected game/level for all 4 subjects.
    assert.deepEqual(e.fourSubjectJourney.map((j) => j.levelId), [1, 21, 41, 62]);
    assert.deepEqual(e.fourSubjectJourney.map((j) => j.h1AfterReload), [
        'Tổng kiện hàng tại các kho',
        'Đơn hàng đã thanh toán',
        'Blog bùng nổ sau một đêm',
        'Strategy: Động cơ tính giá linh hoạt',
    ]);
    for (const j of e.fourSubjectJourney) {
        assert.equal(j.backUrlMatches, true);
        assert.equal(j.reloadUrlMatches, true);
        assert.equal(j.classMatches, true);
        assert.equal(j.titleBefore, `${j.h1AfterReload} — CodeNavi`, 'dynamic per-level title before Back');
        assert.equal(j.titleAfterBack, j.titleBefore, 'dynamic per-level title restored after Back');
        assert.equal(j.titleAfterReload, j.titleBefore, 'dynamic per-level title kept after reload');
    }
    assert.equal(new Set(e.fourSubjectJourney.map((j) => j.titleBefore)).size, 4, 'four distinct per-level titles');
    assert.equal(gapIds.has('GAME_LEVEL_STATIC_TITLE'), false);

    // /game?pillar= deep link and game map filter URL/Back synchronization are fixed.
    assert.deepEqual(e.gameMapFilters.gamePillarQuery, { pressedTabs: ['sql'], search: '?pillar=sql', visibleWorlds: 2 });
    assert.equal(e.gameMapFilters.gameTabSelected.search, '?pillar=sql');
    assert.deepEqual(e.gameMapFilters.gameTabSelected.pressedTabs, ['sql']);
    assert.equal(e.gameMapFilters.gameTabSelected.visibleWorlds, 2);
    assert.equal(e.gameMapFilters.gameTabAfterBack.search, '?pillar=sql');
    assert.deepEqual(e.gameMapFilters.gameTabAfterBack.pressedTabs, ['sql']);
    assert.equal(e.gameMapFilters.gameTabAfterBack.visibleWorlds, 2);
    assert.equal(gapIds.has('GAME_PILLAR_QUERY_IGNORED'), false);
    assert.equal(gapIds.has('GAME_MAP_FILTER_NOT_IN_URL_OR_BACK'), false);
    assert.equal(gapIds.has('TRAILING_SLASH_DIRECT_LOAD_404'), false);
});

test('item 2 (URL giữ bộ lọc được phép chia sẻ, cuộn theo route, khôi phục khi Back, kiểm lại quyền khi mở link): fixed behaviors verified, remaining gaps recorded', (t) => {
    const e = JSON.parse(readFileSync(EVIDENCE_PATH, 'utf8'));
    const gapIds = new Set(e.specGaps.map((g) => g.id));

    // Only shareable filter keys are written by UI filter actions; CSRF/token never in URL or history.state.
    for (const k of Object.keys(e.shareableFilter.appliedParams)) {
        assert.ok(SHAREABLE_CATALOG_KEYS.includes(k), `applied filter key ${k} is in shareable allowlist`);
    }
    assert.equal(e.shareableFilter.csrfTokenInUrl, false);
    assert.equal(e.shareableFilter.historyStateBefore, null);
    assert.equal(e.shareableFilter.historyStateAfterBack, null);
    assert.equal(e.urlShareability.historyStateAfterLoad, null);

    // Non-shareable/duplicate junk/token query strings are projected out of the URL on load.
    assert.equal(e.urlShareability.afterLoadSearch, '?track=sql');
    assert.deepEqual(e.urlShareability.afterLoadParams, { track: 'sql' });
    assert.deepEqual(e.urlShareability.nonShareableKeysRemainingInUrl, []);
    assert.deepEqual(e.urlShareability.helperProjectionDrops, ['junk', 'token']);
    assert.equal(e.urlShareability.helperProjectionSearch, '?track=sql');
    assert.equal(gapIds.has('URL_JUNK_QUERY_NOT_STRIPPED'), false);

    // Selection restoration on Back: catalog restores; game map pillar filter lives in URL and restores.
    assert.equal(e.shareableFilter.backQValue, 'paid');
    assert.equal(e.gameMapFilters.gameTabSelected.search, '?pillar=sql');
    assert.deepEqual(e.gameMapFilters.gameTabSelected.pressedTabs, ['sql']);
    assert.equal(e.gameMapFilters.gameTabAfterBack.search, '?pillar=sql');
    assert.deepEqual(e.gameMapFilters.gameTabAfterBack.pressedTabs, ['sql']);
    assert.equal(e.gameMapFilters.gameTabAfterBack.visibleWorlds, 2);
    assert.equal(gapIds.has('GAME_MAP_FILTER_NOT_IN_URL_OR_BACK'), false);

    // Per-route scroll position: router owns manual restoration, restores exact Back positions, resets forward.
    assert.equal(e.scroll.scrollRestorationSetting, 'manual');
    assert.equal(e.scroll.routerManagesScrollInMainSource, true);
    assert.equal(e.scroll.catalogBeforeY, 600);
    assert.equal(e.scroll.gameBeforeY, 1100);
    assert.equal(e.scroll.catalogRestoredExact, true);
    assert.equal(e.scroll.gameRestoredExact, true);
    assert.equal(e.scroll.forwardNavigationResetsToTop, true);
    assert.equal(e.scroll.catalogAfterForwardY, 0);
    assert.equal(e.scroll.gameAfterForwardY, 0);
    assert.equal(e.scroll.gameLevelForwardY, 0);
    assert.equal(gapIds.has('ROUTE_SCROLL_RESTORATION_UNMANAGED'), false);
    t.diagnostic(`measured scrollY before/after Back recorded in scope: catalog target 600 restoredExact=true, game target 1100 restoredExact=true`);

    // Permission re-check on link open: real server revokes via hidden=true returning 404 on next fetch.
    const back = e.revokedLinks.revokedBackWithinTtl;
    assert.equal(back.statusWhenFetchedDirectly, 404, 'server itself enforces revocation with real HTTP 404');
    assert.ok(back.detailApiCallsDuringBack >= 1, 'Back revalidates revoked problem access with the server');
    assert.deepEqual(back.detailApiStatusesDuringBack, [404]);
    assert.equal(back.canaryInDomAfterBack, false);
    assert.equal(back.canaryInTitleAfterBack, false);
    assert.equal(back.h1AfterBack, null);
    assert.equal(back.h2AfterBack, 'Không tải được đề bài');
    assert.equal(back.titleAfterBack, 'Không tải được đề bài — CodeNavi');
    assert.equal(gapIds.has('REVOKED_LINK_CACHED_LEAK'), false);

    const cold = e.revokedLinks.coldOpenAfterRevocation;
    assert.deepEqual(cold.apiStatuses, [404], 'cold open calls API once and receives real 404');
    assert.equal(cold.h2, 'Không tải được đề bài');
    assert.equal(cold.canaryInDom, false);
    assert.equal(cold.canaryInTitle, false);
    assert.equal(cold.afterTopbarGameClickPath, e.routeMap[7].publicUrl);
    assert.equal(cold.afterTopbarGameClickFocus, 'MAIN#cn-main');

    // Explicit NOT_RUN boundaries are published and non-empty.
    assert.ok(Array.isArray(e.notRunBoundaries) && e.notRunBoundaries.length >= 5);
    assert.ok(e.notRunBoundaries.some((s) => s.startsWith('NOT_RUN_HUMAN_STUDY')));
    assert.ok(e.notRunBoundaries.some((s) => s.startsWith('NOT_RUN_CI')));
});
