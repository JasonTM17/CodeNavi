/**
 * Unit tests for the pure helpers powering the LeetCode-inspired IDE UX:
 *  - components/code-editor-gutter.mjs: cursorPositionOf, applyTabIndent
 *  - components/problem-drawer.mjs: pickAdjacentProblem, pickRandomProblem
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const {
    cursorPositionOf,
    applyTabIndent,
    applySmartEnter,
    applyAutoPair,
    applyLineCommentToggle,
    commentPrefixForRuntime,
    syntaxLanguageForRuntime,
    tokenizeCodeLine,
    INDENT_UNIT,
} = await import('../../apps/web/src/components/code-editor-gutter.mjs');

test('cursorPositionOf tracks 1-based line, column and total lines', () => {
    assert.deepEqual(cursorPositionOf('', 0), { line: 1, column: 1, totalLines: 1 });
    assert.deepEqual(cursorPositionOf('abc\ndef\nghi', 0), { line: 1, column: 1, totalLines: 3 });
    assert.deepEqual(cursorPositionOf('abc\ndef\nghi', 4), { line: 2, column: 1, totalLines: 3 });
    assert.deepEqual(cursorPositionOf('abc\ndef\nghi', 6), { line: 2, column: 3, totalLines: 3 });
    assert.deepEqual(cursorPositionOf('abc\ndef\nghi', 99), { line: 3, column: 4, totalLines: 3 });
    assert.deepEqual(cursorPositionOf('a\nb\n', 4), { line: 3, column: 1, totalLines: 3 });
});

test('applyTabIndent inserts spaces for collapsed caret and indents/dedents multiline selections', () => {
    const single = applyTabIndent('x = 1', 2, 2, false);
    assert.equal(single.value, `x ${INDENT_UNIT}= 1`);
    assert.equal(single.selectionStart, 2 + INDENT_UNIT.length);
    assert.equal(single.selectionEnd, 2 + INDENT_UNIT.length);

    const multi = applyTabIndent('a\nb\nc', 0, 3, false);
    assert.equal(multi.value, '    a\n    b\nc');
    assert.equal(multi.selectionStart, 4);
    assert.equal(multi.selectionEnd, 11);

    const dedented = applyTabIndent('    a\n  b\n\tc', 4, 12, true);
    assert.equal(dedented.value, 'a\nb\nc');
    assert.equal(dedented.selectionStart, 0);
    assert.equal(dedented.selectionEnd, 5);
});

test('applyTabIndent does not indent a line when the selection ends at its column 0', () => {
    const indented = applyTabIndent('a\nb', 0, 2, false);
    assert.equal(indented.value, `    a\nb`);
    assert.equal(indented.selectionStart, 4);
    assert.equal(indented.selectionEnd, 6);

    const dedented = applyTabIndent('    a\nb', 0, 6, true);
    assert.equal(dedented.value, 'a\nb');
    assert.equal(dedented.selectionStart, 0);
    assert.equal(dedented.selectionEnd, 2);

    const wholeLines = applyTabIndent('a\nb', 0, 3, false);
    assert.equal(wholeLines.value, '    a\n    b');
    assert.equal(wholeLines.selectionStart, 4);
    assert.equal(wholeLines.selectionEnd, 11);
});

test('icon helper exposes a unique, uniform icon set', async () => {
    const { iconNames } = await import('../../apps/web/src/core/ui/icons.mjs');
    const names = iconNames();
    assert.ok(names.length >= 15);
    assert.equal(new Set(names).size, names.length, 'icon names stay unique');
    for (const name of ['search', 'checkCircle', 'clock', 'copy', 'play', 'sun', 'moon', 'code', 'layers']) {
        assert.ok(names.includes(name), `missing icon: ${name}`);
    }
});

test('problem-drawer navigation helpers stay deterministic when given explicit items', async () => {
    globalThis.location = {
        pathname: '/codenavi/problems/2',
        href: 'http://localhost/codenavi/problems/2',
        origin: 'http://localhost',
    };
    const { pickAdjacentProblem, pickRandomProblem } = await import(
        '../../apps/web/src/components/problem-drawer.mjs'
    );
    const items = [
        { problemId: 1, progress: 'solved' },
        { problemId: 2, progress: 'attempted' },
        { problemId: 3, progress: 'unattempted' },
    ];
    assert.equal(pickAdjacentProblem(items, 2, 'prev').problemId, 1);
    assert.equal(pickAdjacentProblem(items, 1, 'prev').problemId, 3);
    assert.equal(pickAdjacentProblem(items, 3, 'next').problemId, 1);
    assert.equal(pickAdjacentProblem([], 1, 'next'), null);
    // Prefers unsolved problems and excludes current ID.
    assert.equal(pickRandomProblem(items, 2, () => 0).problemId, 3);
    // Falls back to any other problem when all others are solved.
    const solved = items.map((x) => ({ ...x, progress: 'solved' }));
    assert.equal(pickRandomProblem(solved, 2, () => 0).problemId, 1);
});

test('applySmartEnter preserves indentation, indents block openers, and splits empty braces', () => {
    const plain = applySmartEnter('    const x = 1;', 16, 16);
    assert.equal(plain.value, '    const x = 1;\n    ');
    assert.equal(plain.selectionStart, 21);

    const opener = applySmartEnter('  if (ok) {', 11, 11);
    assert.equal(opener.value, '  if (ok) {\n      ');
    assert.equal(opener.selectionStart, 18);

    const split = applySmartEnter('def f():\n  {}', 12, 12);
    assert.equal(split.value, 'def f():\n  {\n      \n  }');
    assert.equal(split.selectionStart, 19);
});

test('applyAutoPair pairs delimiters, wraps selections, and skips over closing chars', () => {
    const paired = applyAutoPair('fn', 2, 2, '(');
    assert.deepEqual(paired, { value: 'fn()', selectionStart: 3, selectionEnd: 3 });

    const wrapped = applyAutoPair('hello world', 0, 5, '"');
    assert.deepEqual(wrapped, { value: '"hello" world', selectionStart: 1, selectionEnd: 6 });

    const skip = applyAutoPair('fn()', 3, 3, ')');
    assert.deepEqual(skip, { value: 'fn()', selectionStart: 4, selectionEnd: 4 });

    assert.equal(applyAutoPair("don", 3, 3, "'"), null);
    assert.equal(applyAutoPair('abc', 0, 0, '('), null);
});

test('applyLineCommentToggle toggles multi-line comments using runtime prefix', () => {
    assert.equal(commentPrefixForRuntime('python'), '#');
    assert.equal(commentPrefixForRuntime('postgresql'), '--');
    assert.equal(commentPrefixForRuntime('cpp'), '//');

    const commented = applyLineCommentToggle('a = 1\n  b = 2', 0, 12, '#');
    assert.equal(commented.value, '# a = 1\n  # b = 2');

    const uncommented = applyLineCommentToggle(commented.value, 0, commented.value.length, '#');
    assert.equal(uncommented.value, 'a = 1\n  b = 2');
});

test('syntaxLanguageForRuntime and tokenizeCodeLine highlight core languages accurately', () => {
    assert.equal(syntaxLanguageForRuntime('python'), 'python');
    assert.equal(syntaxLanguageForRuntime('javascript'), 'javascript');
    assert.equal(syntaxLanguageForRuntime('cpp'), 'cpp');
    assert.equal(syntaxLanguageForRuntime('java'), 'java');
    assert.equal(syntaxLanguageForRuntime('postgresql'), 'sql');
    assert.equal(syntaxLanguageForRuntime('mysql'), 'sql');
    assert.equal(syntaxLanguageForRuntime('sysdesign_sim'), 'json');
    assert.equal(syntaxLanguageForRuntime('unknown_rt'), 'plain');

    const py = tokenizeCodeLine('def solve(n): return n + 42 # ok', 'python');
    assert.ok(py.some((tok) => tok.kind === 'kw' && tok.text === 'def'));
    assert.ok(py.some((tok) => tok.kind === 'fn' && tok.text === 'solve'));
    assert.ok(py.some((tok) => tok.kind === 'kw' && tok.text === 'return'));
    assert.ok(py.some((tok) => tok.kind === 'num' && tok.text === '42'));
    assert.ok(py.some((tok) => tok.kind === 'cmt' && tok.text === '# ok'));

    const sql = tokenizeCodeLine("SELECT COUNT(*) FROM orders WHERE status = 'paid' -- active", 'sql');
    assert.ok(sql.some((tok) => tok.kind === 'kw' && tok.text === 'SELECT'));
    assert.ok(sql.some((tok) => tok.kind === 'type' && tok.text === 'COUNT'));
    assert.ok(sql.some((tok) => tok.kind === 'str' && tok.text === "'paid'"));
    assert.ok(sql.some((tok) => tok.kind === 'cmt' && tok.text === '-- active'));

    const js = tokenizeCodeLine('const msg = "hi";', 'javascript');
    assert.ok(js.some((tok) => tok.kind === 'kw' && tok.text === 'const'));
    assert.ok(js.some((tok) => tok.kind === 'str' && tok.text === '"hi"'));
    assert.equal(tokenizeCodeLine('plain text', 'plain')[0].kind, 'plain');
});

test('pickDailyChallenge is deterministic per local day and handles empty lists', async () => {
    const { pickDailyChallenge } = await import('../../apps/web/src/domain/engagement.mjs');
    assert.equal(pickDailyChallenge([], new Date('2026-12-25T10:00:00Z')), null);

    const a = [
        { problemId: 5, title: 'Five' },
        { problemId: 2, title: 'Two' },
        { problemId: 9, title: 'Nine' },
        { problemId: 12, title: 'Twelve' },
    ];
    const b = [...a].reverse();
    const now = new Date('2026-12-25T10:00:00+07:00');
    const pickA = pickDailyChallenge(a, now);
    const pickB = pickDailyChallenge(b, now);
    assert.equal(pickA.dateKey, '2026-12-25');
    assert.equal(pickA.problem.problemId, pickB.problem.problemId);
    const laterSameDay = pickDailyChallenge(a, new Date('2026-12-25T23:50:00+07:00'));
    assert.equal(laterSameDay.dateKey, '2026-12-25');
    assert.equal(laterSameDay.problem.problemId, pickA.problem.problemId);
});

test('buildActivityHeatmap builds 84 cells ending today with exact intensity buckets', async () => {
    const { buildActivityHeatmap } = await import('../../apps/web/src/domain/engagement.mjs');
    const now = new Date('2026-12-25T12:00:00+07:00');
    const emptyMap = buildActivityHeatmap([], 84, now);
    assert.equal(emptyMap.cells.length, 84);
    assert.equal(emptyMap.totalSubmissions, 0);
    assert.equal(emptyMap.activeDays, 0);
    assert.equal(emptyMap.cells[83].dateKey, '2026-12-25');
    assert.equal(emptyMap.cells[83].isToday, true);
    assert.equal(emptyMap.cells[83].level, 0);

    const subs = [
        // today: 1 submission -> lv 1
        { createdAt: '2026-12-25T08:00:00+07:00', verdict: 'AC' },
        // yesterday: 2 submissions -> lv 2
        { createdAt: '2026-12-24T09:00:00+07:00', verdict: 'WA' },
        { createdAt: '2026-12-24T10:00:00+07:00', verdict: 'AC' },
        // 2 days ago: 5 submissions -> lv 3
        ...Array.from({ length: 5 }, (_, i) => ({
            createdAt: `2026-12-23T0${i}:00:00+07:00`,
            verdict: i === 4 ? 'AC' : 'WA',
        })),
        // 3 days ago: 8 submissions -> lv 4
        ...Array.from({ length: 8 }, () => ({
            createdAt: '2026-12-22T14:00:00+07:00',
            verdict: 'AC',
        })),
    ];
    const map = buildActivityHeatmap(subs, 84, now);
    assert.equal(map.totalSubmissions, 16);
    assert.equal(map.activeDays, 4);
    assert.equal(map.streak.current, 4);
    assert.equal(map.cells[83].level, 1);
    assert.equal(map.cells[82].level, 2);
    assert.equal(map.cells[81].level, 3);
    assert.equal(map.cells[80].level, 4);
    assert.equal(map.cells[82].accepted, 1);
});

test('sysdesign wire helpers cover all 6 edge kinds, suggest defaults, and block DAG cycles', async () => {
    const { EDGE_KINDS, EDGE_KIND_META } = await import('../../apps/web/src/domain/sysdesign/labels.mjs');
    const {
        edgeKeyOf,
        suggestEdgeKind,
        wouldCreateCycle,
        validateEdgeOperation,
    } = await import('../../apps/web/src/domain/sysdesign/topology.mjs');

    assert.deepEqual(EDGE_KINDS, ['sync', 'async', 'read', 'write', 'static', 'fallback']);
    for (const kind of EDGE_KINDS) {
        const meta = EDGE_KIND_META[kind];
        assert.ok(meta && meta.vi && meta.en && meta.shortVi && meta.shortEn && meta.descVi && meta.descEn);
    }

    assert.equal(edgeKeyOf({ from: 'app', to: 'db' }), 'app->db:sync');
    assert.equal(edgeKeyOf({ from: 'app', to: 'db', kind: 'fallback' }), 'app->db:fallback');

    assert.equal(suggestEdgeKind({ type: 'app_server' }, { type: 'message_queue' }), 'async');
    assert.equal(suggestEdgeKind({ type: 'message_queue' }, { type: 'worker_pool' }), 'async');
    assert.equal(suggestEdgeKind({ type: 'client_ingress' }, { type: 'dns_cdn' }), 'static');
    assert.equal(suggestEdgeKind({ type: 'app_server' }, { type: 'object_storage' }), 'static');
    assert.equal(suggestEdgeKind({ type: 'app_server' }, { type: 'redis_cache' }), 'read');
    assert.equal(suggestEdgeKind({ type: 'app_server' }, { type: 'read_replica' }), 'read');
    assert.equal(suggestEdgeKind({ type: 'worker_pool' }, { type: 'primary_db' }), 'write');
    assert.equal(suggestEdgeKind({ type: 'client_ingress' }, { type: 'app_server' }), 'sync');

    const topo = {
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server' },
            { id: 'db', type: 'primary_db' },
        ],
        edges: [
            { from: 'ingress', to: 'app', kind: 'sync' },
            { from: 'app', to: 'db', kind: 'write' },
        ],
    };
    assert.equal(wouldCreateCycle(topo, 'app', 'app'), true);
    assert.equal(wouldCreateCycle(topo, 'db', 'ingress'), true);
    assert.equal(wouldCreateCycle(topo, 'db', 'app'), true);
    // Parallel edge in same DAG direction is legal with a different kind.
    assert.equal(wouldCreateCycle(topo, 'app', 'db'), false);
    assert.deepEqual(validateEdgeOperation(topo, 'app', 'db', 'fallback'), { ok: true, code: null });
    assert.deepEqual(validateEdgeOperation(topo, 'app', 'db', 'write'), { ok: false, code: 'DUPLICATE_EDGE' });
    assert.deepEqual(validateEdgeOperation(topo, 'db', 'ingress', 'sync'), { ok: false, code: 'CYCLE_DETECTED' });
    // Reversing app->db:write ignores itself so no false cycle is reported.
    assert.deepEqual(
        validateEdgeOperation(topo, 'db', 'app', 'write', { ignoreEdgeKey: 'app->db:write' }),
        { ok: true, code: null },
    );
});

test('sysdesign preflight coach, fault parser and star gap reflect real engine physics', async () => {
    const {
        FAULT_LABELS,
        extractWaveFaults,
        computeReachableIds,
        analyzeTopologyPreflight,
        computeStarGap,
    } = await import('../../apps/web/src/domain/sysdesign/preflight.mjs');

    assert.equal(Object.keys(FAULT_LABELS).length, 9);
    assert.deepEqual(
        extractWaveFaults(
            {
                fault: { kind: 'az_outage' },
                faultSchedule: [{ kind: 'bot_flood' }, { kind: 'az_outage' }, { kind: 'downstream_slowdown' }],
            },
            'vi',
        ),
        ['Mất vùng AZ', 'Bão Bot', 'Chậm Downstream'],
    );
    assert.deepEqual(extractWaveFaults({ faultSchedule: { kind: 'cache_flush' } }, 'en'), ['Cache Flush']);
    assert.deepEqual(extractWaveFaults({}, 'vi'), []);

    // Missing service path + orphan node
    const disconnected = {
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'cache_1', type: 'redis_cache', tier: 't1_starter', replicas: 1 },
        ],
        edges: [],
    };
    assert.deepEqual([...computeReachableIds(disconnected)], ['ingress']);
    const discCheck = analyzeTopologyPreflight(disconnected, { sla: { hardBudgetUsd: 500 } });
    assert.equal(discCheck.status, 'error');
    assert.deepEqual(discCheck.orphanNodeIds, ['cache_1']);
    assert.ok(discCheck.issues.some((i) => i.id === 'NO_SERVICE_PATH'));
    assert.ok(discCheck.issues.some((i) => i.id === 'ORPHAN_NODES'));

    // Immediate retry + DB pool exhaustion without PgBouncer + over hard budget + static/bot tips
    const risky = {
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 2, config: { retryPolicy: 'immediate', dbPoolSize: 60 } },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
        ],
        edges: [
            { from: 'ingress', to: 'app' },
            { from: 'app', to: 'db' },
        ],
    };
    const riskyCheck = analyzeTopologyPreflight(risky, {
        sla: { hardBudgetUsd: 80, goldBudgetUsd: 60 },
        publicWaves: [{ rps: 1500, staticRatio: 0.4, botRatio: 0.15 }],
        allowedComponents: ['client_ingress', 'dns_cdn', 'guardrail_waf', 'app_server', 'primary_db', 'pgbouncer_pooler'],
    });
    assert.equal(riskyCheck.status, 'error');
    const ids = riskyCheck.issues.map((i) => i.id);
    assert.ok(ids.includes('OVER_HARD_BUDGET'));
    assert.ok(ids.includes('IMMEDIATE_RETRY_RISK'));
    assert.ok(ids.includes('DB_POOL_RISK'));
    assert.ok(ids.includes('STATIC_OFFLOAD_TIP'));
    assert.ok(ids.includes('BOT_SHIELD_TIP'));

    // Adding PgBouncer clears DB_POOL_RISK and healthy topology returns ready
    const healthy = {
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 2, config: { retryPolicy: 'exponential_backoff', dbPoolSize: 60 } },
            { id: 'pgb', type: 'pgbouncer_pooler', tier: 't1_starter', replicas: 1 },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
        ],
        edges: [
            { from: 'ingress', to: 'app' },
            { from: 'app', to: 'pgb' },
            { from: 'pgb', to: 'db' },
        ],
    };
    const okCheck = analyzeTopologyPreflight(healthy, {
        sla: { hardBudgetUsd: 300, goldBudgetUsd: 150 },
        publicWaves: [{ rps: 500, readRatio: 0.8 }],
        allowedComponents: ['client_ingress', 'app_server', 'pgbouncer_pooler', 'primary_db'],
    });
    assert.equal(okCheck.status, 'ready');
    assert.equal(okCheck.underGold, true);
    assert.deepEqual(okCheck.issues, []);

    // Star gap calculations
    assert.equal(computeStarGap(200, { hardBudgetUsd: 400, silverBudgetUsd: 300, goldBudgetUsd: 220 }, 3), null);
    assert.deepEqual(
        computeStarGap(350, { hardBudgetUsd: 400, silverBudgetUsd: 300, goldBudgetUsd: 220 }, 1),
        { nextTargetStars: 2, toSilverUsd: 50, toGoldUsd: 130, silverBudgetUsd: 300, goldBudgetUsd: 220 },
    );
    assert.deepEqual(
        computeStarGap(260, { hardBudgetUsd: 400, silverBudgetUsd: 300, goldBudgetUsd: 220 }, 2),
        { nextTargetStars: 3, toSilverUsd: 0, toGoldUsd: 40, silverBudgetUsd: 300, goldBudgetUsd: 220 },
    );
});
