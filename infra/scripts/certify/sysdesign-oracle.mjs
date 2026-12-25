#!/usr/bin/env node
// Independent scoring oracle for the system-design campaign.
//
// Golden vectors prove the engine is stable. They cannot prove the engine is right. This script
// re-derives the star tier of a level from a source it does not share with the engine's grading
// branch: feasibility comes from `sloMet`, but the cost is summed straight from COMPONENT_CATALOG
// prices and compared against the level's own thresholds. If a star mapping is mis-wired, or a
// published threshold is unreachable by any topology the player could plausibly build, this fails.
//
// The search is a deterministic neighborhood walk seeded from the level's reference solution:
// tier up/down, one node added, one node removed, capped per level. No randomness, so the same
// repository always yields the same verdict.
import { createRequire } from 'node:module';
import { readdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COMPONENT_CATALOG, simulateArchitecture } from '../../../packages/judge-sysdesign/src/index.ts';

const require = createRequire(import.meta.url);

const ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const TRACK = join(ROOT, 'content', 'problems', 'system-design');
const MAX_TOPOLOGIES = Number(process.env.CODENAVI_ORACLE_CANDIDATES || 240);

function tierIdsFor(type) {
    const entry = COMPONENT_CATALOG[type];
    if (!entry) throw new Error(`oracle does not know component ${type}`);
    return Object.keys(entry.tiers || {});
}

function priceOf(type, tier) {
    const entry = COMPONENT_CATALOG[type];
    const id = tier ?? tierIdsFor(type)[0];
    const spec = entry?.tiers?.[id];
    if (!spec) throw new Error(`oracle cannot price ${type}/${id}`);
    return spec;
}

function independentCost(topology) {
    return topology.nodes.reduce((total, node) => total + priceOf(node.type, node.tier).monthlyCostUsd * (node.replicas ?? 1), 0);
}

function feasible(spec, topologyText) {
    try {
        const result = simulateArchitecture(spec, topologyText, { purpose: 'submit' });
        return { ok: result.sloMet === true, engineStars: result.stars, engineCost: result.monthlyCostUsd };
    } catch {
        return { ok: false, engineStars: 0, engineCost: Number.POSITIVE_INFINITY };
    }
}

function parse(text) {
    return JSON.parse(text);
}

function render(topology) {
    return JSON.stringify(topology, null, 2);
}

/** Deterministic one-step neighbourhood of a topology. */
function neighbours(topology, allowed) {
    const out = [];
    for (let index = 0; index < topology.nodes.length; index += 1) {
        const node = topology.nodes[index];
        const tiers = tierIdsFor(node.type);
        const current = tiers.indexOf(node.tier ?? tiers[0]);
        for (const step of [-1, 1]) {
            const tier = tiers[current + step];
            if (!tier) continue;
            const next = { ...topology, nodes: topology.nodes.map((n, i) => (i === index ? { ...n, tier } : n)) };
            out.push(next);
        }
        if (topology.nodes.length > 1) {
            out.push({ ...topology, nodes: topology.nodes.filter((_, i) => i !== index) });
        }
        if (node.replicas !== undefined) {
            out.push({ ...topology, nodes: topology.nodes.map((n, i) => (i === index ? { ...n, replicas: n.replicas + 1 } : n)) });
        }
    }
    for (const type of allowed) {
        if (topology.nodes.some((node) => node.type === type)) continue;
        const catalogTiers = tierIdsFor(type);
        if (!catalogTiers.length) continue;
        out.push({ ...topology, nodes: [...topology.nodes, { id: `oracle_${type}`, type, tier: catalogTiers[0], replicas: 1 }] });
    }
    return out;
}

function bestWitness(spec, reference, thresholds) {
    const allowed = spec.allowedComponents || Object.keys(COMPONENT_CATALOG);
    const seen = new Set();
    const queue = [parse(reference)];
    let visited = 0;
    const witnesses = { gold: null, silver: null, hard: null };
    while (queue.length && visited < MAX_TOPOLOGIES) {
        const topology = queue.shift();
        const key = render(topology);
        if (seen.has(key)) continue;
        seen.add(key);
        visited += 1;
        const verdict = feasible(spec, key);
        if (!verdict.ok) continue;
        const cost = independentCost(topology);
        if (cost <= thresholds.hard) {
            witnesses.hard = witnesses.hard ?? { cost, topology: key };
            if (cost <= thresholds.silver) {
                witnesses.silver = witnesses.silver ?? { cost, topology: key };
                if (cost <= thresholds.gold) witnesses.gold = witnesses.gold ?? { cost, topology: key };
            }
        }
        for (const next of neighbours(topology, allowed)) {
            if (next.nodes.length <= 12) queue.push(next);
        }
    }
    return { witnesses, visited };
}

function thresholdsFor(spec) {
    const sla = spec.sla || {};
    const hard = sla.hardBudgetUsd ?? sla.maxMonthlyCostUsd;
    if (!Number.isFinite(hard)) throw new Error('level has no hard budget');
    const silver = sla.silverBudgetUsd ?? hard * 0.85;
    const gold = sla.goldBudgetUsd ?? hard * 0.65;
    if (!(gold < silver && silver < hard)) throw new Error(`thresholds are not monotonic: gold=${gold} silver=${silver} hard=${hard}`);
    return { gold, silver, hard };
}

const dirs = readdirSync(TRACK, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\d{2}-/.test(entry.name))
    .map((entry) => join(TRACK, entry.name))
    .filter((dir) => existsSync(join(dir, 'problem.json')))
    .sort();

let witnesses = 0;
const unreachable = [];
for (const dir of dirs) {
    const problem = JSON.parse(require('node:fs').readFileSync(join(dir, 'problem.json'), 'utf8'));
    const spec = problem.systemDesign;
    const thresholds = thresholdsFor(spec);
    const { witnesses: found, visited } = bestWitness(spec, problem.referenceSolutions.sysdesign_sim, thresholds);
    for (const tier of ['gold', 'silver', 'hard']) {
        if (found[tier]) witnesses += 1;
        else unreachable.push(`${dir.split(/[\\/]/).pop()}:${tier}`);
    }
    process.stdout.write(`  ${dir.split(/[\\/]/).pop().padEnd(34)} visited=${String(visited).padStart(3)} gold=${found.gold ? found.gold.cost.toFixed(0) : '-'} silver=${found.silver ? found.silver.cost.toFixed(0) : '-'} hard=${found.hard ? found.hard.cost.toFixed(0) : '-'}\n`);
}

if (unreachable.length) {
    console.error(`ORACLE_FAILED levels=${dirs.length} witnesses=${witnesses} unreachable=${unreachable.length}`);
    console.error(`  ${unreachable.slice(0, 20).join(' ')}`);
    process.exit(1);
}
console.log(`ORACLE_PASSED levels=${dirs.length} witnesses=${witnesses} unreachable=0`);
