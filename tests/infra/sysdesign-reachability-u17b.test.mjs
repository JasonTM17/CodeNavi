import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import { traverseReachableFromStarts } from '../../apps/web/src/domain/sysdesign/graph-traversal.mjs';
import { computeReachableIds, analyzeTopologyPreflight } from '../../apps/web/src/domain/sysdesign/preflight.mjs';
import { estimateRagReadiness } from '../../apps/web/src/domain/sysdesign/rag.mjs';
import {
    simulateArchitecture,
    validateSystemDesignSpec,
} from '../../packages/judge-sysdesign/src/index.ts';

const require = createRequire(import.meta.url);
const contracts = require('../../packages/contracts/index.cjs');

const readJsonUrl = (rel) => JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n'));

// Reference implementations of the pre-refactor BFS bodies (from git HEAD) for differential testing.
function headStrictBfs(topology) {
    const nodes = Array.isArray(topology?.nodes) ? topology.nodes : [];
    const edges = Array.isArray(topology?.edges) ? topology.edges : [];
    const ids = new Set(nodes.map((n) => String(n.id)));
    const adj = new Map(nodes.map((n) => [String(n.id), []]));
    for (const edge of edges) {
        if (!edge) continue;
        const from = String(edge.from);
        const to = String(edge.to);
        if (ids.has(from) && ids.has(to)) adj.get(from).push(to);
    }
    const starts = nodes.filter((n) => n.type === 'client_ingress').map((n) => String(n.id));
    const seen = new Set(starts);
    const queue = [...starts];
    while (queue.length > 0) {
        const cur = queue.shift();
        for (const next of adj.get(cur) || []) {
            if (!seen.has(next)) {
                seen.add(next);
                queue.push(next);
            }
        }
    }
    return seen;
}

function headLenientBfs(topology) {
    const nodes = topology.nodes;
    const ids = new Set(nodes.map((n) => String(n.id)));
    const starts = nodes.filter((n) => n.type === 'client_ingress').map((n) => String(n.id));
    if (starts.length === 0) return ids;
    const adj = new Map(nodes.map((n) => [String(n.id), []]));
    for (const edge of topology.edges) {
        const from = String(edge.from);
        const to = String(edge.to);
        if (adj.has(from) && adj.has(to)) adj.get(from).push(to);
    }
    const seen = new Set(starts);
    const queue = [...starts];
    while (queue.length > 0) {
        const cur = queue.shift();
        for (const next of adj.get(cur) || []) {
            if (!seen.has(next)) {
                seen.add(next);
                queue.push(next);
            }
        }
    }
    return seen;
}

test('U17.B traverseReachableFromStarts handles missing endpoints, cycles, numeric/string IDs and BFS order', () => {
    // Missing endpoints and null edge entries never throw and never add unknown IDs.
    const missing = traverseReachableFromStarts(
        [{ id: 'a' }, { id: 'b' }],
        [{ from: 'a', to: 'missing' }, { from: 'ghost', to: 'b' }, { from: 'a', to: 'b' }, null, { from: 'a', to: undefined }, undefined],
        ['a', 'also_missing_start'],
    );
    assert.ok(missing instanceof Set);
    assert.deepEqual([...missing], ['a', 'b']);
    assert.ok(!missing.has('missing') && !missing.has('ghost') && !missing.has('undefined') && !missing.has('also_missing_start'));

    // Self-loop + long cycle terminates and does not revisit.
    const cycle = traverseReachableFromStarts(
        [{ id: 's' }, { id: 'c1' }, { id: 'c2' }, { id: 'c3' }],
        [
            { from: 's', to: 's' },
            { from: 's', to: 'c1' },
            { from: 'c1', to: 'c2' },
            { from: 'c2', to: 'c3' },
            { from: 'c3', to: 'c1' },
            { from: 'c3', to: 's' },
        ],
        ['s'],
    );
    assert.deepEqual([...cycle], ['s', 'c1', 'c2', 'c3']);

    // Disconnected clusters only reachable when started from that cluster.
    const disconnected = traverseReachableFromStarts(
        [{ id: 'r1' }, { id: 'r2' }, { id: 'x1' }, { id: 'x2' }],
        [{ from: 'r1', to: 'r2' }, { from: 'x1', to: 'x2' }],
        ['r1'],
    );
    assert.deepEqual([...disconnected], ['r1', 'r2']);

    // Numeric 1 matches string "1" via String(node.id); "01" stays distinct from 1.
    const ids = traverseReachableFromStarts(
        [{ id: 1 }, { id: '2' }, { id: '01' }],
        [{ from: '1', to: 2 }, { from: '01', to: 2 }],
        ['1'],
    );
    assert.deepEqual([...ids], ['1', '2']);
    assert.ok(ids.has('1') && ids.has('2') && !ids.has('01') && !ids.has(1));
    const startFromNumber01 = traverseReachableFromStarts([{ id: '01' }, { id: 1 }], [{ from: 1, to: '01' }], [1]);
    assert.deepEqual([...startFromNumber01], ['1', '01']);

    // Deterministic BFS discovery order ([...seen] is level-order, not DFS order).
    const order = traverseReachableFromStarts(
        [{ id: 'root' }, { id: 'b' }, { id: 'c' }, { id: 'd' }, { id: 'e' }],
        [
            { from: 'root', to: 'b' },
            { from: 'root', to: 'c' },
            { from: 'b', to: 'd' },
            { from: 'c', to: 'e' },
            { from: 'd', to: 'b' },
        ],
        ['root'],
    );
    assert.deepEqual([...order], ['root', 'b', 'c', 'd', 'e']);
});

test('U17.B caller policies: strict preflight returns empty without ingress, lenient callers return all', () => {
    const topo = {
        nodes: [
            { id: 'orphan_app', type: 'app_server' },
            { id: 'orphan_cache', type: 'redis_cache' },
            { id: 'orphan_llm', type: 'llm_router' },
        ],
        edges: [{ from: 'orphan_app', to: 'orphan_cache' }],
    };
    const strictReach = computeReachableIds(topologySafe(topo));
    assert.ok(strictReach instanceof Set);
    assert.equal(strictReach.size, 0);

    const preflight = analyzeTopologyPreflight(topo, { sla: { hardBudgetUsd: 500 }, publicWaves: [], allowedComponents: [] });
    const noIngress = preflight.issues.find((i) => i.id === 'NO_INGRESS');
    assert.ok(noIngress, 'preflight must emit NO_INGRESS');
    assert.equal(noIngress.severity, 'error');
    assert.deepEqual(preflight.orphanNodeIds, ['orphan_app', 'orphan_cache', 'orphan_llm']);

    // Caller-chosen lenient start set = all node IDs (workbench / rag policy).
    const allIds = topo.nodes.map((n) => String(n.id));
    const ingressIds = topo.nodes.filter((n) => n.type === 'client_ingress').map((n) => String(n.id));
    const lenientStarts = ingressIds.length > 0 ? ingressIds : allIds;
    const lenientReach = traverseReachableFromStarts(topo.nodes, topo.edges, lenientStarts);
    assert.deepEqual([...lenientReach].sort(), [...allIds].sort());
});

function topologySafe(t) {
    return t;
}

test('U17.B differential fuzz vs pre-refactor BFS bodies preserves 100% output and iteration order', () => {
    // Deterministic LCG so the matrix is reproducible without Math.random.
    let state = 0x51de2026;
    const nextInt = (mod) => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state % mod;
    };
    const types = ['client_ingress', 'app_server', 'redis_cache', 'primary_db', 'llm_router', 'worker_pool'];
    for (let iter = 0; iter < 300; iter++) {
        const nodeCount = nextInt(12); // 0..11 nodes, often zero or no ingress
        const nodes = [];
        for (let i = 0; i < nodeCount; i++) {
            const rawId = nextInt(5) === 0 ? String(i) : i;
            nodes.push({ id: i % 4 === 0 && nodeCount > 4 ? '0' + i : rawId, type: types[nextInt(types.length)] });
        }
        // Ensure some cases have explicit client_ingress.
        if (iter % 2 === 0 && nodes.length > 0) nodes[0] = { id: 'ing_' + iter, type: 'client_ingress' };
        const edges = [];
        const edgeCount = nextInt(20);
        for (let e = 0; e < edgeCount; e++) {
            const from = nodes.length ? nodes[nextInt(nodes.length)].id : 'dangling';
            const to = nextInt(5) === 0 ? 'missing_target' : (nodes.length ? nodes[nextInt(nodes.length)].id : 'missing_target');
            edges.push({ from: nextInt(2) === 0 ? from : String(from), to: nextInt(2) === 0 ? to : String(to) });
        }
        const topology = { nodes, edges };
        const strictGot = [...computeReachableIds(topology)];
        const strictExpected = [...headStrictBfs(topology)];
        assert.deepEqual(strictGot, strictExpected, `strict mismatch at iteration ${iter}`);

        // Lenient caller policy using shared helper must match pre-refactor lenient BFS on clean node sets.
        const cleanNodes = [];
        const seenClean = new Set();
        for (const n of nodes) {
            if (!seenClean.has(String(n.id))) {
                seenClean.add(String(n.id));
                cleanNodes.push(n);
            }
        }
        const cleanEdges = edges.filter((e) => seenClean.has(String(e.from)) && seenClean.has(String(e.to)));
        const lenientGot = (() => {
            const ingressIds = cleanNodes.filter((n) => n.type === 'client_ingress').map((n) => String(n.id));
            const starts = ingressIds.length > 0 ? ingressIds : [...new Set(cleanNodes.map((n) => String(n.id)))];
            return [...traverseReachableFromStarts(cleanNodes, cleanEdges, starts)];
        })();
        const lenientExpected = [...headLenientBfs({ nodes: cleanNodes, edges: cleanEdges })];
        assert.deepEqual(lenientGot, lenientExpected, `lenient mismatch at iteration ${iter}`);
    }
});

test('U17.B rag.mjs stays lenient without ingress and follows BFS reachability when ingress exists', () => {
    const waves = [{ id: 'pub-w1', visibility: 'public', rps: 100, aiRatio: 0.5, avgTokensPerReq: 1000 }];
    const allowed = ['client_ingress', 'app_server', 'llm_router', 'vector_db', 'redis_cache'];
    const noIngressTopo = {
        nodes: [
            { id: 'llm', type: 'llm_router', tier: 't1_starter', replicas: 1, config: { tieredRouting: true } },
            { id: 'vec', type: 'vector_db', tier: 't1_starter', replicas: 1 },
            { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 1, config: { semanticCache: true } },
            { id: 'unrelated_app', type: 'app_server' },
        ],
        edges: [{ from: 'llm', to: 'vec' }, { from: 'llm', to: 'cache' }],
    };
    const r1 = estimateRagReadiness({ topology: noIngressTopo, waves, allowedComponents: allowed });
    assert.equal(r1.metrics.semanticHit, 0.52, 'semantic cache still active under lenient policy without ingress');
    for (const checkId of ['vector_db', 'llm_router', 'semantic_cache', 'tiered_routing']) {
        const check = r1.checks.find((c) => c.id === checkId);
        assert.ok(check && check.ok, `expected ${checkId} ok under lenient no-ingress policy`);
    }

    // With client_ingress present, disconnected AI island is no longer treated as reachable by rag.mjs.
    const withIngressDisconnected = {
        nodes: [{ id: 'ing', type: 'client_ingress' }, ...noIngressTopo.nodes],
        edges: noIngressTopo.edges,
    };
    const r2 = estimateRagReadiness({ topology: withIngressDisconnected, waves, allowedComponents: allowed });
    assert.equal(r2.metrics.semanticHit, 0, 'unreachable Redis must not activate semantic cache once ingress exists');
    for (const checkId of ['vector_db', 'llm_router', 'semantic_cache']) {
        assert.equal(r2.checks.find((c) => c.id === checkId)?.ok, false, `${checkId} must be unreachable from ingress`);
    }
    assert.equal(computeReachableIds(withIngressDisconnected).size, 1, 'strict preflight only reaches ingress');

    // Empty node list guard preserved.
    assert.doesNotThrow(() => estimateRagReadiness({ topology: { nodes: [], edges: [] }, waves: [], allowedComponents: allowed }));
});

test('U17.B delegation source checks and pure browser-safe dependency direction', () => {
    const preflightSrc = readFileSync(new URL('../../apps/web/src/domain/sysdesign/preflight.mjs', import.meta.url), 'utf8');
    const ragSrc = readFileSync(new URL('../../apps/web/src/domain/sysdesign/rag.mjs', import.meta.url), 'utf8');
    const workbenchSrc = readFileSync(new URL('../../apps/web/src/components/system-design/workbench.mjs', import.meta.url), 'utf8');
    const helperSrc = readFileSync(new URL('../../apps/web/src/domain/sysdesign/graph-traversal.mjs', import.meta.url), 'utf8');

    assert.match(preflightSrc, /import \{ traverseReachableFromStarts \} from '\.\/graph-traversal\.mjs';/);
    assert.match(preflightSrc, /export function computeReachableIds\(topology\) \{[\s\S]*?return traverseReachableFromStarts\(nodes, edges, starts\);/);
    assert.match(ragSrc, /import \{ traverseReachableFromStarts \} from '\.\/graph-traversal\.mjs';/);
    assert.match(ragSrc, /function reachableIds\(nodes, edges\) \{[\s\S]*?return traverseReachableFromStarts\(nodes, edges, starts\);/);
    assert.match(workbenchSrc, /import \{ traverseReachableFromStarts \} from '\.\.\/\.\.\/domain\/sysdesign\/graph-traversal\.mjs';/);
    assert.match(workbenchSrc, /function reachableNodeIds\(\) \{[\s\S]*?const starts = ingressIds\.length > 0 \? ingressIds : allIds;[\s\S]*?return traverseReachableFromStarts\(nodes, edges, starts\);/);

    // graph-traversal.mjs must be leaf-pure (no reverse import to callers/topology or Node built-ins).
    assert.doesNotMatch(helperSrc, /\bfrom\s+['"][^'"]*['"]/);
    assert.doesNotMatch(helperSrc, /node:(fs|path|crypto|child_process)/);
});

test('U17.B official engine rules remain independent and byte-identical against golden vectors', () => {
    const problem = readJsonUrl('../../content/problems/system-design/01-viral-blog-launch/problem.json');
    const spec = validateSystemDesignSpec(problem.systemDesign);
    const ref = problem.referenceSolutions.sysdesign_sim;
    const r1 = simulateArchitecture(spec, ref, { purpose: 'submit' });
    const r2 = simulateArchitecture(spec, ref, { purpose: 'submit' });
    assert.equal(JSON.stringify(r1), JSON.stringify(r2));
    const vec = readJsonUrl('../../tests/sysdesign/golden-vectors.json').vectors.find((v) => v.slug === '01-viral-blog-launch');
    assert.ok(vec, 'golden vector for level 41 exists');
    assert.equal(contracts.sha256(r1.systemDesignPreview), vec.reference.previewDigest);
    assert.equal(r1.verdict, 'AC');

    // Official engine strict reachability is untouched: topology without client_ingress is CE on validateTopologySource.
    const invalidRes = simulateArchitecture(spec, { nodes: [{ id: 'a', type: 'app_server' }], edges: [] }, { purpose: 'run' });
    assert.equal(invalidRes.verdict, 'CE');
    assert.equal(invalidRes.reasonCode, 'MISSING_INGRESS');
});

test('U17.B evidence JSON matches live reachability outcomes and has valid LF sha256 payload digest', () => {
    const evidence = readJsonUrl('../../infra/release/sysdesign-learning-evidence-v1.json');
    assert.equal(evidence.u17b.missingIngressTwoPolicies.preflightComputeReachableIds.length, 0);
    assert.equal(evidence.u17b.missingIngressTwoPolicies.helperLenientStartsAllIdsResult.length, 3);
    assert.equal(evidence.u17b.missingIngressTwoPolicies.preflightNoIngressIssue.severity, 'error');
    assert.equal(evidence.u17b.officialJudgeEngineIndependence.byteIdenticalAcrossTwoRuns, true);
    assert.equal(evidence.u17b.officialJudgeEngineIndependence.previewDigestMatchesGoldenVector, true);

    const { payloadSha256, ...rest } = evidence;
    const stable = (v) => {
        if (v === null || typeof v !== 'object') return JSON.stringify(v);
        if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
        const keys = Object.keys(v).sort();
        return `{${keys.map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
    };
    const crypto = require('node:crypto');
    const digest = crypto.createHash('sha256').update(stable(rest).replace(/\r\n/g, '\n'), 'utf8').digest('hex');
    assert.equal(digest, payloadSha256, 'evidence payloadSha256 must verify over LF-normalized canonical JSON');
});
