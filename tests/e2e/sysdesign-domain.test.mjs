import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import ts from 'typescript';

import * as legacyState from '../../apps/web/src/core/state/state.mjs';
import * as legacyDomain from '../../apps/web/src/domain/sysdesign.mjs';
import {
    CATALOG_BY_TYPE,
    SYSDESIGN_CATALOG,
    SYSDESIGN_COMPONENT_COSTS,
} from '../../apps/web/src/domain/sysdesign/catalog.mjs';
import * as topology from '../../apps/web/src/domain/sysdesign/topology.mjs';
import { CRASH_DIAGNOSES, diagnoseSysDesignReason, reasonLabel } from '../../apps/web/src/domain/sysdesign/diagnoses.mjs';
import { CONFIG_HELP, CONFIG_LABELS } from '../../apps/web/src/domain/sysdesign/labels.mjs';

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

function browserReferences(source) {
    const tree = ts.createSourceFile('domain.mjs', source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
    const forbidden = new Set(['document', 'window', 'fetch', 'localStorage', 'sessionStorage']);
    const found = new Set();
    function visit(node) {
        if (ts.isIdentifier(node) && forbidden.has(node.text)) found.add(node.text);
        if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression)
            && forbidden.has(node.argumentExpression.text)) found.add(node.argumentExpression.text);
        ts.forEachChild(node, visit);
    }
    visit(tree);
    return [...found];
}

test('domain check distinguishes filenames and comments from browser operations', () => {
    assert.deepEqual(browserReferences("import './graph-document.mjs'; // window.location"), []);
    assert.deepEqual(browserReferences("document?.body; window.location; fetch('/'); globalThis['localStorage']; sessionStorage.clear()"),
        ['document', 'window', 'fetch', 'localStorage', 'sessionStorage']);
});

test('System Design domain modules stay free of DOM, fetch and storage side effects', () => {
    const directory = resolve(import.meta.dirname, '../../apps/web/src/domain/sysdesign');
    const files = readdirSync(directory).filter((file) => file.endsWith('.mjs'));
    assert.ok(files.length >= 5);
    assert.ok(files.includes('rag.mjs'), 'pure RAG readiness helper must live in domain/sysdesign');
    for (const file of files) {
        const source = readFileSync(resolve(directory, file), 'utf8');
        assert.deepEqual(browserReferences(source), [], file);
    }
});

test('llm_router token capacity mirrors backend tiers and AI components carry localized descriptions', () => {
    const expectedTokenCapacity = {
        t1_starter: 250000,
        t2_standard: 900000,
        t3_scale: 3000000,
        t4_enterprise: 9000000,
    };
    for (const [tierId, tokenCapacity] of Object.entries(expectedTokenCapacity)) {
        assert.equal(CATALOG_BY_TYPE.llm_router.tiers[tierId].tokenCapacityPerSec, tokenCapacity, tierId);
    }
    for (const type of ['vector_db', 'llm_router', 'guardrail_waf', 'redis_cache']) {
        const component = CATALOG_BY_TYPE[type];
        assert.ok(component.title && component.viTitle, `${type} titles`);
        assert.ok(component.description?.vi && component.description?.en, `${type} localized description`);
    }
    // Dead app-level retry/circuit controls and default token caps must not be injected into new AI routers.
    assert.equal(Object.hasOwn(CATALOG_BY_TYPE.llm_router.defaultConfig, 'retryPolicy'), false);
    assert.equal(Object.hasOwn(CATALOG_BY_TYPE.llm_router.defaultConfig, 'circuitBreaker'), false);
    assert.equal(Object.hasOwn(CATALOG_BY_TYPE.llm_router.defaultConfig, 'maxTokensPerReq'), false);
    assert.equal(CATALOG_BY_TYPE.llm_router.tiers.t1_starter.monthlyCostUsd, 40);
    assert.deepEqual(SYSDESIGN_COMPONENT_COSTS.llm_router, {
        t1_starter: 40,
        t2_standard: 95,
        t3_scale: 220,
        t4_enterprise: 480,
    });
    assert.deepEqual(SYSDESIGN_COMPONENT_COSTS.vector_db, {
        t1_starter: 45,
        t2_standard: 110,
        t3_scale: 260,
        t4_enterprise: 580,
    });
});

test('config labels are clean while CONFIG_HELP explains every effect and mentions raw keys separately', () => {
    const requiredKeys = [
        'dbPoolSize', 'retryPolicy', 'circuitBreaker', 'singleflightLock', 'semanticCache',
        'ttlSeconds', 'tieredRouting', 'maxTokensPerReq', 'botBlockRatio', 'rateLimitRps',
        'queueMaxDepth', 'readReplicaRatio', 'replicaLagMs', 'standbyMultiAz',
        'staticOffloadRatio', 'shardCount', 'shardKeyQuality',
    ];
    for (const key of requiredKeys) {
        assert.ok(CONFIG_LABELS[key]?.vi && CONFIG_LABELS[key]?.en, `label ${key}`);
        assert.ok(CONFIG_HELP[key]?.vi && CONFIG_HELP[key]?.en, `help ${key}`);
        assert.equal(CONFIG_LABELS[key].en.includes(key), false, `visible label should not duplicate raw key ${key}`);
        assert.equal(CONFIG_HELP[key].en.includes(key), false, `help text is separate from raw key suffix ${key}`);
    }
    assert.match(CONFIG_HELP.semanticCache.en, /\+\$45\/mo/i);
    assert.match(CONFIG_HELP.tieredRouting.en, /small model/i);
    assert.match(CONFIG_HELP.tieredRouting.en, /0\.70|\$0\.95/i);
    assert.match(CONFIG_HELP.maxTokensPerReq.en, /truncat/i);
});

test('AI reason labels and CONTEXT_BUDGET_TRUNCATED diagnosis are localized without raw enum headlines', () => {
    assert.ok(CRASH_DIAGNOSES.CONTEXT_BUDGET_TRUNCATED?.vi);
    assert.ok(CRASH_DIAGNOSES.CONTEXT_BUDGET_TRUNCATED?.en);
    assert.match(diagnoseSysDesignReason('CONTEXT_BUDGET_TRUNCATED', 'en'), /maxTokensPerReq/);
    assert.doesNotMatch(diagnoseSysDesignReason('CONTEXT_BUDGET_TRUNCATED', 'en'), /^Simulation failed with reason code/);
    assert.match(diagnoseSysDesignReason('TOKEN_CAPACITY_SATURATED', 'en'), /tieredRouting/);
    assert.match(diagnoseSysDesignReason('TOKEN_CAPACITY_SATURATED', 'en'), /semanticCache/);
    assert.equal(reasonLabel('CONTEXT_BUDGET_TRUNCATED', 'en'), 'Context budget truncated');
    assert.equal(reasonLabel('TOKEN_BUDGET_BLOWOUT', 'vi'), 'Vượt ngân sách token AI');
    assert.equal(reasonLabel('UNMAPPED_REASON', 'en').includes('UNMAPPED_REASON'), false);
    assert.equal(reasonLabel('UNMAPPED_REASON', 'vi').includes('UNMAPPED_REASON'), false);
    for (const code of Object.keys(CRASH_DIAGNOSES)) {
        assert.ok(reasonLabel(code, 'vi') && reasonLabel(code, 'en'), `missing reason label ${code}`);
        assert.notEqual(reasonLabel(code, 'en'), code);
    }
});
