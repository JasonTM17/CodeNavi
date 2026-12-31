/**
 * Phase 5 web regressions: A13 (contest DTO safety), A15 (detail/preview
 * rendering), A26 (view/router), A32 (engagement cache + tutor copy).
 *
 * These lanes exercise only exported pure helpers and one injected-API poller,
 * so no browser, live Spring stack or DOM is required. Source-level guards
 * cover the wiring that is only reachable through `boot()`/view refresh.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';

if (!globalThis.location) {
    globalThis.location = {
        pathname: '/codenavi/',
        href: 'http://127.0.0.1:8080/codenavi/',
        origin: 'http://127.0.0.1:8080',
        search: '',
        hash: '',
    };
}

const ROOT = resolve(import.meta.dirname, '../..');
const SRC = join(ROOT, 'apps/web/src');
const readSource = (rel) => readFileSync(join(SRC, rel), 'utf8');

const { contestProblemEntries, clarificationAnswerPath } = await import(
    '../../apps/web/src/features/contests/contest-clarifications.mjs'
);
const { projectionRecordCount } = await import('../../apps/web/src/features/contests/contest-view.mjs');
const { historyModeLabel } = await import('../../apps/web/src/features/history/history-detail-drawer.mjs');
const { computeEngagement } = await import('../../apps/web/src/domain/engagement.mjs');
const { engagementCacheKey, pickEasyProblems } = await import('../../apps/web/src/components/profile-strip.mjs');
const { consentLabelFor } = await import('../../apps/web/src/components/tutor-drawer.mjs');
const { setLocale } = await import('../../apps/web/src/core/i18n/i18n.mjs');
const { createGameLevelSession } = await import('../../apps/web/src/features/game/level-session.mjs');

// ---------------------------------------------------------------------------
// A13 — ContestResponse carries problemIds (not an embedded problems array)
// ---------------------------------------------------------------------------

test('A13: contest problems fall back to problemIds and survive missing fields', () => {
    const fromIds = contestProblemEntries({ problemIds: [7, '8', 0, 'x', null] });
    assert.deepEqual(fromIds, [
        { problemId: 7, title: '', available: true },
        { problemId: 8, title: '', available: true },
    ]);

    const embedded = contestProblemEntries({
        problems: [
            { problemId: 7, title: 'Two Sum', available: true },
            { id: 9, title: 'Orders', available: false },
            null,
            { title: 'no id' },
        ],
    });
    assert.deepEqual(embedded, [
        { problemId: 7, title: 'Two Sum', available: true },
        { problemId: 9, title: 'Orders', available: false },
    ]);

    assert.deepEqual(contestProblemEntries(undefined), []);
    assert.deepEqual(contestProblemEntries({ problems: 'garbage' }), []);
});

test('A13: clarification answer path uses the UUID `id` and never emits undefined', () => {
    const uuid = '11111111-2222-3333-4444-555555555555';
    assert.equal(
        clarificationAnswerPath('cid-1', { id: uuid }),
        `/contests/cid-1/clarifications/${uuid}/answer`,
    );
    assert.equal(
        clarificationAnswerPath('cid-1', { _id: uuid }),
        `/contests/cid-1/clarifications/${uuid}/answer`,
    );
    assert.equal(clarificationAnswerPath('cid-1', { uid: 9 }), null);
    assert.equal(clarificationAnswerPath('cid-1', null), null);
});

test('A13: scoreboard projection count never renders "undefined"', () => {
    assert.equal(projectionRecordCount({ projection: { authoritativeRecords: 12 }, total: 3 }), 12);
    assert.equal(projectionRecordCount({ projection: {}, total: 3 }), null, 'participant total is not a submission count');
    assert.equal(projectionRecordCount({}), null);
    assert.equal(projectionRecordCount(null), null);
});

test('A13: the contest renderer never interpolates undefined clarification fields', () => {
    const source = readSource('features/contests/contest-clarifications.mjs');
    assert.equal(source.includes('${item.answeredBy}'), false, 'answeredBy is optional on ClarificationDto');
    assert.equal(source.includes('${item._id}/answer'), false, 'ClarificationDto publishes `id`, not `_id`');
    assert.equal(source.includes('detail.problems.map'), false, 'ContestResponse publishes problemIds');
    assert.match(source, /contestProblemEntries\(detail\)/);
});

// ---------------------------------------------------------------------------
// A15 — public detail fields (mode/pillar + pillar preview) are consumed
// ---------------------------------------------------------------------------

test('A15: history detail labels the pillar from mode or the summary pillar', () => {
    assert.equal(historyModeLabel({ mode: 'system_design' }), 'System Design');
    assert.equal(historyModeLabel({ pillar: 'sql' }), 'sql');
    assert.equal(historyModeLabel({}), '');
});

test('A15: System Design stars are recognised when only `pillar` is published', () => {
    const submissions = [
        { problemId: 1, purpose: 'submit', verdict: 'AC', pillar: 'system_design', stars: 3, createdAt: '2026-12-29T10:00:00Z' },
        { problemId: 2, purpose: 'submit', verdict: 'AC', pillar: 'system_design', stars: 1, createdAt: '2026-12-29T11:00:00Z' },
        { problemId: 3, purpose: 'submit', verdict: 'AC', pillar: 'algorithm', stars: 2, createdAt: '2026-12-29T12:00:00Z' },
    ];
    const stats = computeEngagement({ submissions, leaderboardItems: [], uid: 7, easyProblems: [] }, new Date('2026-12-30T00:00:00Z'));
    assert.equal(stats.totalStars, 4, 'system_design stars count even without `mode`');
    assert.equal(stats.sysdesign3Star, true);
});

test('A15: history detail surfaces every public pillar preview the detail returns', () => {
    const source = readSource('features/history/history-detail-drawer.mjs');
    assert.match(source, /function previewTable\(\s*preview\)/);
    assert.match(source, /full\?\.preview/);
    assert.match(source, /full\?\.systemDesignPreview/);
    assert.match(source, /record\?\.designPatternPreview/);
    assert.match(source, /\.\.\.historyPreviewNodes\(full, problemLabel\)/);
    const catalogView = readSource('features/catalog/catalog-view.mjs');
    assert.match(catalogView, /p\.bestStars/, 'catalog rows must render earned stars');
    assert.match(catalogView, /p\.world/, 'catalog rows must render the world tag');
    assert.match(catalogView, /p\.patternFamily/, 'catalog rows must render the pattern family tag');
    assert.match(catalogView, /p\.runtimes/, 'catalog rows must render the runtimes');
    assert.match(catalogView, /difficulty: selectedDifficulty/);
});

// ---------------------------------------------------------------------------
// A26 — Game poller stops on every terminal lifecycle spelling
// ---------------------------------------------------------------------------

function makeLevelHarness(terminalLifecycle) {
    const calls = [];
    const results = [];
    const canceled = [];
    const statuses = [];
    const session = createGameLevelSession({
        levelId: 1,
        getRevisionId: () => 'rev-1',
        getRuntime: () => 'python',
        getSource: () => 'print(1)',
        live: () => true,
        setStatus: () => {},
        setRawStatus: (message) => statuses.push(message),
        onCanceled: () => canceled.push(terminalLifecycle),
        onResult: async () => {
            results.push(terminalLifecycle);
        },
        createId: () => 'idem-key-synthetic-01',
        pollIntervalMs: 0,
        delayFn: () => 0,
        apiFn: async (path) => {
            calls.push(path);
            if (path === '/submissions/runs') return { recordId: 'rec-level' };
            if (path === '/game/profile') return { signedIn: true };
            return {
                recordId: 'rec-level',
                problemId: 1,
                generation: 2,
                lifecycle: terminalLifecycle,
                verdict: terminalLifecycle === 'finished' ? 'AC' : null,
            };
        },
    });
    return { session, calls, results, canceled, statuses };
}

test('A26: Game poller stops at cancelled/failed_infra on the first terminal GET', async () => {
    for (const lifecycle of ['cancelled', 'failed_infra']) {
        const harness = makeLevelHarness(lifecycle);
        await harness.session.submit('run');
        const polls = harness.calls.filter((path) => path === '/submissions/rec-level');
        assert.equal(polls.length, 1, `${lifecycle} must settle after the first terminal GET`);
        assert.deepEqual(harness.statuses, [], `${lifecycle} must not surface RUN_TIMEOUT`);
        if (lifecycle === 'cancelled') {
            assert.deepEqual(harness.canceled, ['cancelled'], 'the double-l spelling cancels the level run');
            assert.deepEqual(harness.results, [], 'a cancelled run never reports a grading result');
        } else {
            assert.deepEqual(harness.results, ['failed_infra'], 'failed_infra reaches the result panel (not WA)');
            assert.deepEqual(harness.canceled, []);
        }
        harness.session.dispose();
    }
});

test('A26: main.mjs creates scroll restoration inside boot() with the fresh signal', () => {
    const source = readSource('main.mjs');
    assert.match(source, /let scroll = null;/);
    const bootAt = source.indexOf('async function boot()');
    const createAt = source.indexOf('scroll = createScrollRestoration({ signal });');
    assert.ok(bootAt > 0 && createAt > bootAt, 'scroll restoration must be created inside boot()');
    assert.equal(
        /const scroll = createScrollRestoration/.test(source),
        false,
        'a module-scope instance dies when boot() aborts the shell controller',
    );
});

test('A26: inline History normalizes array and wrapper responses', () => {
    const source = readSource('features/workspace/workspace-run-controller.mjs');
    assert.match(source, /import \{ normalizeSubmissionList \} from '..\/..\/core\/state\/state\.mjs'/);
    assert.match(source, /inlineHistoryData = normalizeSubmissionList\(data, \{ problemId: pid \}\)\.items;/);
    assert.equal(source.includes('data.items || []'), false, 'raw `data.items` loses the array shape');
});

// ---------------------------------------------------------------------------
// A32 — engagement cache scoping, easy-difficulty filter, tutor copy
// ---------------------------------------------------------------------------

test('A32: engagement cache key is scoped to domainId and uid', () => {
    assert.equal(engagementCacheKey('default', 7), 'default:7');
    assert.equal(engagementCacheKey('tenant-a', 7), 'tenant-a:7');
    assert.notEqual(engagementCacheKey('default', 7), engagementCacheKey('tenant-a', 7));
    assert.equal(engagementCacheKey(undefined, 7), 'default:7');
});

test('A32: easy-problem badge input filters the ignored ?difficulty query client-side', () => {
    const items = [
        { problemId: 1, difficulty: 'easy', mode: 'function' },
        { problemId: 2, difficulty: 'hard', mode: 'function' },
        { problemId: 3, difficulty: 'medium', mode: 'sql_query' },
        { problemId: 4, mode: 'system_design' },
    ];
    assert.deepEqual(pickEasyProblems(items).map((p) => p.problemId), [1]);
});

test('A32: engagement shared fetch is signal-decoupled via raceWithAbort and clears cache on restart', () => {
    const strip = readSource('components/profile-strip.mjs');
    assert.match(strip, /raceWithAbort\(entry\.promise, signal\)/);
    assert.match(strip, /raceWithAbort\(hit\.promise, signal\)/);
    assert.match(strip, /fetchAllPages\(api, '\/submissions'\)/);
    assert.match(strip, /fetchAllPages\(api, '\/catalog\/problems\?pageSize=100'\)/);
    const main = readSource('main.mjs');
    const restartAt = main.indexOf('async function restartApplication');
    const invalidateAt = main.indexOf('invalidateProfileStrip();', restartAt);
    assert.ok(restartAt > 0 && invalidateAt > restartAt, 'restartApplication must clear engagementCache');
});

test('A32: tutor consent copy follows the live locale and level-view refreshes it', () => {
    setLocale('vi');
    assert.equal(consentLabelFor('granted'), 'Đã bật lưu ngữ cảnh AI');
    setLocale('en');
    assert.equal(consentLabelFor('granted'), 'AI context retention on');
    assert.equal(consentLabelFor('revoked'), 'AI context retention off');
    setLocale('vi');

    const levelView = readSource('features/game/level-view.mjs');
    assert.match(levelView, /tutorDrawer\.refresh\(\);/, 'level-view.refresh must refresh the tutor drawer');
    const workspaceView = readSource('features/workspace/workspace-view.mjs');
    assert.match(workspaceView, /tutorDrawer\?\.refresh\(\);/, 'workspace.refresh must refresh the tutor drawer too');
});

// ---------------------------------------------------------------------------
// A16 — workspace passes the live runtime, not a captured string
// ---------------------------------------------------------------------------

test('A16: workspace draft sync reads the runtime through a getter', () => {
    const source = readSource('features/workspace/workspace-view.mjs');
    assert.match(source, /get language\(\) \{ return runtime; \}/);
    assert.equal(
        /\n\s+language: runtime,\n/.test(source),
        false,
        'a captured language freezes the first runtime into every remote write',
    );
    const draftSession = readSource('features/workspace/draft-session.mjs');
    assert.equal(
        draftSession.includes('baseVersion: draftSync.client.baseVersion()'),
        false,
        'the shared lock read leaks the previous language version into the next write',
    );
});
