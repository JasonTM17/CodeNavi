import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';

import * as legacyState from '../../apps/web/src/core/state/state.mjs';
import * as legacyDomain from '../../apps/web/src/domain/sysdesign.mjs';
import {
    CATALOG_BY_TYPE,
    SYSDESIGN_CATALOG,
    SYSDESIGN_COMPONENT_COSTS,
} from '../../apps/web/src/domain/sysdesign/catalog.mjs';
import * as topology from '../../apps/web/src/domain/sysdesign/topology.mjs';
import { CRASH_DIAGNOSES, diagnoseSysDesignReason } from '../../apps/web/src/domain/sysdesign/diagnoses.mjs';
import { CONFIG_LABELS } from '../../apps/web/src/domain/sysdesign/labels.mjs';

const FUNCTION_EXPORTS = [
    'nodeMonthlyCost',
    'computeTopologyCost',
    'normalizeTopology',
    'autoLayoutTopology',
    'nextNonOverlappingPos',
    'validateLocalTopology',
];

test('core and domain facades preserve the exact pure function identities', () => {
    for (const name of FUNCTION_EXPORTS) {
        assert.equal(topology[name], legacyState[name], `${name} must be re-exported, not duplicated`);
    }
    assert.equal(legacyDomain.SYSDESIGN_CATALOG, SYSDESIGN_CATALOG);
    assert.equal(legacyDomain.CATALOG_BY_TYPE, CATALOG_BY_TYPE);
});

test('component costs derive from catalog tiers in the legacy key order', () => {
    const expectedOrder = [
        'client_ingress', 'dns_cdn', 'guardrail_waf', 'api_gateway', 'load_balancer',
        'app_server', 'worker_pool', 'pgbouncer_pooler', 'redis_cache', 'message_queue',
        'primary_db', 'read_replica', 'sharded_db', 'search_index', 'object_storage',
        'vector_db', 'llm_router',
    ];
    const expected = Object.fromEntries(expectedOrder.map((type) => [
        type,
        Object.fromEntries(
            Object.entries(CATALOG_BY_TYPE[type].tiers).map(([tierId, tier]) => [tierId, tier.monthlyCostUsd]),
        ),
    ]));
    assert.deepEqual(SYSDESIGN_COMPONENT_COSTS, expected);
    assert.deepEqual(Object.keys(SYSDESIGN_COMPONENT_COSTS), expectedOrder);
    assert.deepEqual(
        [...Object.keys(SYSDESIGN_COMPONENT_COSTS)].sort(),
        SYSDESIGN_CATALOG.map((component) => component.type).sort(),
        'legacy cost order must cover every catalog type exactly once',
    );
    assert.equal(Object.isFrozen(SYSDESIGN_COMPONENT_COSTS), true);
});

test('extended engine reason codes and replica-lag label are covered in pure browser domain', () => {
    for (const code of [
        'REPLICA_LAG_STALE_READS',
        'NODE_UNHEALTHY_OUTAGE',
        'DEPLOY_ROLLOUT_DOWNTIME',
        'TOKEN_CAPACITY_SATURATED',
    ]) {
        assert.ok(CRASH_DIAGNOSES[code], `missing diagnosis for ${code}`);
        assert.match(diagnoseSysDesignReason(code, 'en'), new RegExp(code === 'REPLICA_LAG_STALE_READS' ? 'replication lag' : '.'), code);
        assert.doesNotMatch(diagnoseSysDesignReason(code, 'en'), /^Simulation failed with reason code/);
    }
    assert.ok(CONFIG_LABELS.replicaLagMs?.vi && CONFIG_LABELS.replicaLagMs?.en);
});

test('System Design domain modules stay free of DOM, fetch and storage side effects', () => {
    const directory = resolve(import.meta.dirname, '../../apps/web/src/domain/sysdesign');
    const files = readdirSync(directory).filter((file) => file.endsWith('.mjs'));
    assert.ok(files.length >= 4);
    for (const file of files) {
        const source = readFileSync(resolve(directory, file), 'utf8');
        assert.doesNotMatch(source, /\bdocument\.|\bwindow\.|\bfetch\s*\(|\blocalStorage\b/, file);
    }
});
