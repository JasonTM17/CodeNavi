import assert from 'node:assert/strict';
import test from 'node:test';

import {
    compactRps,
    buildNodeLoadMap,
    nodeLoadMetrics,
    wireBezier,
    computeEdgeOffsets,
    edgePathD,
    shortEdgeBadgeText,
} from '../../apps/web/src/components/system-design/canvas-geometry.mjs';
import {
    locateJsonParseError,
    parseAndValidateTopologyJson,
    addNodeCommand,
    duplicateNodeCommand,
    deleteNodeCommand,
    addEdgeCommand,
    updateEdgeCommand,
    reverseEdgeCommand,
    deleteEdgeCommand,
    toggleEdgeCommand,
} from '../../apps/web/src/components/system-design/workbench-commands.mjs';
import { estimateRagReadiness, recommendRagActions } from '../../apps/web/src/domain/sysdesign/rag.mjs';

test('U16.C canvas-geometry: pure load formatting, bezier path and multi-edge offsets', () => {
    assert.equal(compactRps(950), '950');
    assert.equal(compactRps(1500), '1.5k');
    assert.equal(compactRps(12000), '12k');

    const loadMap = buildNodeLoadMap({ nodeLoad: [{ nodeId: 'app_1', capacityRps: 100, peakRps: 80 }] });
    assert.equal(loadMap.size, 1);
    assert.deepEqual(nodeLoadMetrics(loadMap.get('app_1'), false), {
        cap: 100,
        peak: 80,
        util: 0.8,
        pct: 80,
        state: 'warn',
    });
    assert.equal(nodeLoadMetrics(loadMap.get('app_1'), true).state, 'crash');
    assert.equal(nodeLoadMetrics(null, false), null);

    assert.deepEqual(
        computeEdgeOffsets([
            { from: 'a', to: 'b' },
            { from: 'a', to: 'b' },
            { from: 'a', to: 'c' },
        ]),
        [-29, 29, 0],
    );
    assert.match(wireBezier(10, 20, 200, 20), /^M 10 20 C /);
    assert.match(wireBezier(200, 20, 10, 80), /^M 200 20 C /);
    assert.match(edgePathD({ x: 0, y: 0 }, { x: 300, y: 40 }, 0, 120, 60), /^M 120 30 C /);
    assert.equal(shortEdgeBadgeText({ kind: 'sync', weight: 2 }, (_vi, en) => en), 'Sync ×2');
});

test('U16.C workbench-commands: pure node/edge mutations and positioned JSON error recovery', () => {
    const baseTopology = {
        nodes: [
            { id: 'client', type: 'client_ingress', tier: 't1_starter', replicas: 1 },
            { id: 'app_1', type: 'app_server', tier: 't1_starter', replicas: 1 },
        ],
        edges: [{ from: 'client', to: 'app_1' }],
    };
    const basePositions = { client: { x: 40, y: 80 }, app_1: { x: 320, y: 80 } };
    const allowed = new Set(['client_ingress', 'app_server', 'redis_cache']);

    // Malformed JSON reports line/column without mutating prior topology.
    const badJson = '{\n  "nodes": [\n}';
    const syntaxFail = parseAndValidateTopologyJson(badJson, [...allowed], {
        previousTopology: baseTopology,
        previousPositions: basePositions,
    });
    assert.equal(syntaxFail.ok, false);
    assert.equal(syntaxFail.errorKind, 'syntax');
    assert.equal(syntaxFail.code, 'MALFORMED_JSON');
    assert.equal(locateJsonParseError(badJson, new SyntaxError('Unexpected token } in JSON at position 15'))?.line, 3);

    // Schema error also leaves prior topology intact.
    const schemaFail = parseAndValidateTopologyJson('{"nodes":[{"id":"x","type":"unknown_type"}],"edges":[]}', [...allowed], {
        previousTopology: baseTopology,
        previousPositions: basePositions,
    });
    assert.equal(schemaFail.ok, false);
    assert.equal(schemaFail.errorKind, 'schema');
    assert.equal(baseTopology.nodes.length, 2);

    // Add, duplicate, edge add/update/reverse/toggle/delete without mutating base.
    assert.equal(addNodeCommand({ topology: baseTopology, positions: basePositions, type: 'vector_db', allowedSet: allowed }).ok, false);
    const added = addNodeCommand({
        topology: baseTopology,
        positions: basePositions,
        type: 'redis_cache',
        allowedSet: allowed,
        options: { wireFromApp: true },
        reachableAppId: 'app_1',
    });
    assert.equal(added.ok, true);
    assert.equal(added.topology.nodes.length, 3);
    assert.equal(added.topology.edges.length, 2);
    assert.equal(baseTopology.nodes.length, 2, 'base topology stays immutable');

    const dup = duplicateNodeCommand({ topology: added.topology, positions: added.positions, nodeId: 'app_1' });
    assert.equal(dup.ok, true);
    assert.equal(dup.topology.nodes.length, 4);

    // Cycle rejected cleanly.
    const cycle = addEdgeCommand({ topology: baseTopology, fromId: 'app_1', toId: 'client' });
    assert.equal(cycle.ok, false);
    assert.equal(cycle.code, 'CYCLE_DETECTED');

    // Update, toggle, delete edge.
    const updated = updateEdgeCommand({ topology: added.topology, edgeKey: `app_1->${added.id}:sync`, patch: { weight: 1.5 } });
    assert.equal(updated.ok, true);
    assert.equal(updated.topology.edges[1].weight, 1.5);
    assert.equal(reverseEdgeCommand({ topology: baseTopology, edgeKey: 'client->app_1:sync' }).ok, true);
    const toggledOff = toggleEdgeCommand({ topology: added.topology, fromId: 'app_1', toId: added.id, selectedEdgeKey: null });
    assert.equal(toggledOff.action, 'removed');
    assert.equal(deleteEdgeCommand({ topology: added.topology, edgeKey: `app_1->${added.id}:sync`, selectedEdgeKey: null }).ok, true);

    // Cannot delete last client_ingress.
    assert.equal(
        deleteNodeCommand({ topology: baseTopology, positions: basePositions, nodeId: 'client', selectedNodeId: null, selectedEdgeKey: null, wiringFromId: null }).code,
        'LAST_INGRESS',
    );
    const delApp = deleteNodeCommand({
        topology: added.topology,
        positions: added.positions,
        nodeId: added.id,
        selectedNodeId: added.id,
        selectedEdgeKey: null,
        wiringFromId: added.id,
    });
    assert.equal(delApp.ok, true);
    assert.equal(delApp.wiringFromId, null);
    assert.equal(delApp.topology.nodes.length, 2);

    // Rag facade exports stay wired cleanly.
    assert.equal(typeof estimateRagReadiness, 'function');
    assert.equal(typeof recommendRagActions, 'function');
});
