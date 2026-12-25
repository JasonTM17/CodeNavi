import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    TRACKS,
    problemTrack,
    starGlyphs,
    filterCatalogItems,
    nodeMonthlyCost,
    computeTopologyCost,
    normalizeTopology,
    autoLayoutTopology,
    nextNonOverlappingPos,
    validateLocalTopology,
    draftKey,
    newerRecord,
    operationFingerprint,
    cellText,
    boundedDelay,
    sameSession,
    applyPolledRecord,
    stringifyJson,
    customInputDraftKey,
    customRunInput,
} from '../../apps/web/src/core/state/state.mjs';

test('draft namespaces separate user, domain, revision and runtime', () => {
    const s = { domainId: 'school', user: { id: 4 } };
    const p = { problemId: 2, revisionId: 'r1', mode: 'function' };
    const key = draftKey(s, p, 'python');
    for (const other of [
        draftKey({ ...s, user: { id: 5 } }, p, 'python'),
        draftKey({ ...s, domainId: 'other' }, p, 'python'),
        draftKey(s, { ...p, revisionId: 'r2' }, 'python'),
        draftKey(s, p, 'java'),
    ]) {
        assert.notEqual(other, key);
    }
    assert.equal(draftKey({ domainId: 'school', user: null }, p, 'python'), null);
});

test('late progress cannot reverse terminal state or new generation', () => {
    const final = { recordId: 'r', generation: 2, sequence: 9, lifecycle: 'finished' };
    assert.equal(newerRecord(final, { ...final, sequence: 8, lifecycle: 'running' }), final);
    assert.equal(newerRecord(final, { ...final, sequence: 10, lifecycle: 'running' }), final);
    assert.equal(newerRecord(final, { ...final, generation: 1, sequence: 100 }), final);
    const newAttempt = { ...final, generation: 3, sequence: 0, lifecycle: 'queued' };
    assert.equal(newerRecord(final, newAttempt), newAttempt);
});

test('operation fingerprint binds all mutable submission choices', () => {
    const p = { problemId: 1, revisionId: 'a', runtimeId: 'python', source: 'x' };
    assert.notEqual(operationFingerprint(p), operationFingerprint({ ...p, source: 'y' }));
    assert.notEqual(operationFingerprint(p), operationFingerprint({ ...p, runtimeId: 'cpp' }));
    assert.notEqual(operationFingerprint(p), operationFingerprint({ ...p, revisionId: 'b' }));
});

test('SQL rendering preserves null, precision, case and whitespace as text', () => {
    assert.equal(cellText(null), 'NULL');
    assert.equal(cellText({ type: 'integer', value: '9007199254740993' }), '9007199254740993');
    assert.equal(cellText({ type: 'text', value: ' <script>X</script> ' }), ' <script>X</script> ');
    assert.equal(cellText({ type: 'text', value: '' }), '');
    assert.equal(boundedDelay(100), 10000);
});

test('old poll cannot replace a newer submission or another account session', () => {
    const a = { recordId: 'a', generation: 1, sequence: 1, lifecycle: 'running' };
    const b = { recordId: 'b', generation: 1, sequence: 0, lifecycle: 'queued' };
    assert.equal(applyPolledRecord(b, 'a', { ...a, sequence: 2, lifecycle: 'finished' }), b);
    assert.equal(applyPolledRecord(a, 'a', { ...b, sequence: 4 }), a);
    assert.equal(sameSession({ domainId: 'a', user: { id: 1 } }, { domainId: 'a', user: { id: 1 } }), true);
    assert.equal(sameSession({ domainId: 'a', user: { id: 1 } }, { domainId: 'a', user: null }), false);
    assert.equal(sameSession({ domainId: 'a', user: { id: 1 } }, { domainId: 'b', user: { id: 1 } }), false);
});

test('author and sample JSON preserve signed zero and literal strings', () => {
    const v = { zero: -0, positive: 0, arr: [-0, null, '-0.0', '__proto__'], str: '<script>' };
    for (const spacing of [0, 2]) {
        const roundtrip = JSON.parse(stringifyJson(v, spacing));
        assert.ok(Object.is(roundtrip.zero, -0));
        assert.equal(Object.is(roundtrip.positive, -0), false);
        assert.deepEqual(roundtrip.arr, v.arr);
        assert.equal(roundtrip.str, v.str);
    }
    assert.throws(() => stringifyJson({ a: Infinity }));
});

test('custom input keeps precision, distinguishes input presence and separates account drafts', () => {
    const body = { problemId: 1, revisionId: 'r', runtimeId: 'python', source: 'return value' };
    assert.notEqual(operationFingerprint(body), operationFingerprint({ ...body, input: null }));
    assert.notEqual(operationFingerprint({ ...body, input: [-0] }), operationFingerprint({ ...body, input: [0] }));
    assert.deepEqual(customRunInput('function', '[{"$int64":"9007199254740993"},null,-0]'), [{ $int64: '9007199254740993' }, null, -0]);
    assert.equal(customRunInput('stdin_stdout', ''), '');
    assert.equal(customRunInput('stdin_stdout', 'A\nB\n'), 'A\nB\n');
    assert.throws(() => customRunInput('function', 'not JSON'), { code: 'INVALID_CUSTOM_INPUT_JSON' });
    assert.throws(() => customRunInput('sql_query', 'SELECT 1'), { code: 'CUSTOM_INPUT_UNSUPPORTED' });
    assert.throws(() => customRunInput('stdin_stdout', 'ắ'.repeat(30000)), { code: 'INPUT_TOO_LARGE' });
    const s = { domainId: 'd', user: { id: 1 } };
    const p = { problemId: 1, revisionId: 'r', mode: 'function' };
    assert.notEqual(customInputDraftKey(s, p, 'python'), draftKey(s, p, 'python'));
    assert.notEqual(customInputDraftKey(s, p, 'python'), customInputDraftKey({ ...s, user: { id: 2 } }, p, 'python'));
    assert.notEqual(customInputDraftKey(s, p, 'python'), customInputDraftKey(s, { ...p, revisionId: 'r2' }, 'python'));
    assert.notEqual(customInputDraftKey(s, p, 'python'), customInputDraftKey(s, p, 'java'));
    assert.equal(customInputDraftKey({ domainId: 'd', user: null }, p, 'python'), null);
});

test('4-pillar track mapping, star glyphs, and catalog filtering behave deterministically', () => {
    assert.equal(TRACKS.length, 5);
    assert.equal(problemTrack('stdin_stdout'), 'algorithm');
    assert.equal(problemTrack('function'), 'algorithm');
    assert.equal(problemTrack('class_sequence'), 'algorithm');
    assert.equal(problemTrack('sql_query'), 'sql');
    assert.equal(problemTrack('system_design'), 'system_design');
    assert.equal(problemTrack('design_pattern'), 'design_pattern');
    assert.equal(starGlyphs(0), '☆☆☆');
    assert.equal(starGlyphs(2), '★★☆');
    assert.equal(starGlyphs(3), '★★★');

    const items = [
        { problemId: 1, title: 'Two Sum', mode: 'function', difficulty: 'easy', progress: 'solved', runtimes: ['python', 'cpp'], tags: ['array'] },
        { problemId: 2, title: 'Orders Revenue', mode: 'sql_query', difficulty: 'medium', progress: 'attempted', runtimes: ['postgresql'], tags: ['SQL'] },
        { problemId: 3, title: 'Viral Blog', mode: 'system_design', difficulty: 'easy', progress: 'unattempted', runtimes: ['sysdesign_sim'], tags: ['cdn'] },
        { problemId: 4, title: 'Strategy Pricing', mode: 'design_pattern', difficulty: 'easy', progress: 'solved', runtimes: ['java', 'python'], tags: ['strategy'] },
    ];
    assert.equal(filterCatalogItems(items, { track: 'algorithm' }).length, 1);
    assert.equal(filterCatalogItems(items, { track: 'system_design', runtime: 'sysdesign_sim' }).length, 1);
    assert.equal(filterCatalogItems(items, { runtime: 'python' }).length, 2);
    assert.equal(filterCatalogItems(items, { q: 'strategy' })[0].problemId, 4);
    assert.equal(filterCatalogItems(items, { tag: 'sql' })[0].problemId, 2);
});

test('system design cost calculation, normalization, layout, and validation match simulator rules', () => {
    assert.equal(nodeMonthlyCost({ id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 }), 40);
    assert.equal(nodeMonthlyCost({ id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1, config: { standbyMultiAz: true } }), 76);
    assert.equal(nodeMonthlyCost({ id: 'sdb', type: 'sharded_db', tier: 't1_starter', replicas: 1, config: { shardCount: 4 } }), 220);
    assert.equal(nodeMonthlyCost({ id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 1, config: { semanticCache: true } }), 70);

    const topo = {
        nodes: [
            { id: 'ingress', type: 'client_ingress', x: 10, y: 20 },
            { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2, config: { dbPoolSize: 20 } },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
        ],
        edges: [
            { from: 'ingress', to: 'app' },
            { from: 'app', to: 'db' },
        ],
    };
    const normalized = normalizeTopology(topo);
    assert.equal(Object.hasOwn(normalized.nodes[0], 'x'), false);
    assert.equal(computeTopologyCost(normalized), 75 * 2 + 40);
    assert.equal(validateLocalTopology(normalized, ['client_ingress', 'app_server', 'primary_db']).valid, true);
    assert.equal(validateLocalTopology(normalized, ['client_ingress', 'app_server']).code, 'DISALLOWED_COMPONENT');
    assert.equal(validateLocalTopology({ nodes: [{ id: 'a', type: 'app_server' }], edges: [{ from: 'a', to: 'a' }] }).code, 'INVALID_EDGE');

    const positions = autoLayoutTopology(normalized);
    assert.ok(positions.ingress.x < positions.app.x && positions.app.x < positions.db.x);
    const nextPos = nextNonOverlappingPos(positions, positions.app.x, positions.app.y);
    assert.ok(Math.abs(nextPos.x - positions.app.x) >= 164 || Math.abs(nextPos.y - positions.app.y) >= 82);
});

test('catalog client-side filters compose case-insensitively and unknown modes map to the algorithm track', () => {
    assert.equal(problemTrack('stdin_stdout'), 'algorithm');
    assert.equal(problemTrack('whatever_new_mode'), 'algorithm');
    assert.equal(problemTrack(''), 'algorithm');
    assert.equal(starGlyphs(-1), '☆☆☆');
    assert.equal(starGlyphs(9), '★★★');
    assert.equal(starGlyphs(1.5), '☆☆☆');
    const items = [
        { problemId: 1, title: 'Two Sum', mode: 'function', difficulty: 'easy', progress: 'solved', runtimes: ['python'], tags: ['Array'] },
        { problemId: 2, title: 'Orders Revenue', mode: 'sql_query', difficulty: 'medium', progress: 'attempted', runtimes: ['postgresql'], tags: ['SQL'] },
        { problemId: 3, title: 'Viral Blog', mode: 'system_design', difficulty: 'easy', progress: 'unattempted', runtimes: ['sysdesign_sim'], tags: ['cdn'] },
    ];
    assert.equal(filterCatalogItems(items, { q: 'TWO' }).length, 1);
    assert.equal(filterCatalogItems(items, { tag: 'array' }).length, 1);
    assert.equal(filterCatalogItems(items, { progress: 'solved' }).length, 1);
    assert.equal(filterCatalogItems(items, { difficulty: 'easy', track: 'algorithm' }).length, 1);
    assert.equal(filterCatalogItems(items, { difficulty: 'easy', track: 'sql' }).length, 0);
    assert.equal(filterCatalogItems(items, { track: 'sql', mode: 'sql_query' }).length, 1);
    assert.equal(filterCatalogItems(null, {}).length, 0);
    assert.equal(filterCatalogItems(items, { runtime: 'python', progress: 'unattempted' }).length, 0);
});

test('polling backoff is capped and grows exponentially per attempt', () => {
    assert.equal(boundedDelay(0), 800);
    assert.equal(boundedDelay(1), 1600);
    assert.equal(boundedDelay(2), 3200);
    assert.equal(boundedDelay(3), 6400);
    assert.equal(boundedDelay(4), 10000);
    assert.equal(boundedDelay(5), 10000);
    assert.equal(boundedDelay(100), 10000);
});
