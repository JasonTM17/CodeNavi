#!/usr/bin/env node
// Regenerate tests/sysdesign/golden-vectors.json.
//
// These vectors freeze what the deterministic system-design engine currently decides for every
// published level, so an engine edit that silently moves a star, a cost or a crash point turns the
// build red instead of quietly re-grading campaign history. Rewriting them is a deliberate act:
// run with --update, read the printed diff, and land the new file in its own commit together with
// the EXECUTOR_VERSION bump it implies.
import { createRequire } from 'node:module';
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { simulateArchitecture } from '../../../packages/judge-sysdesign/src/index.ts';

const require = createRequire(import.meta.url);
const contracts = require('../../../packages/contracts/index.cjs');

const ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const TRACK = join(ROOT, 'content', 'problems', 'system-design');
const OUT = join(ROOT, 'tests', 'sysdesign', 'golden-vectors.json');
const UPDATE = process.argv.includes('--update');

function freeze(result, purpose) {
    const preview = result.systemDesignPreview || {};
    const firstCrash = (result.crashReport?.crashes || [])[0] || null;
    return {
        verdict: result.verdict,
        reasonCode: result.reasonCode,
        stars: result.stars,
        monthlyCostUsd: result.monthlyCostUsd,
        sloMet: result.sloMet,
        previewDigest: contracts.sha256(preview),
        crashDigest: result.crashReport?.digest ?? null,
        nodeCount: (preview.nodeLoad || []).length,
        overloadedCount: (preview.nodeLoad || []).filter((n) => n.overloaded).length,
        firstCrash: firstCrash
            ? {
                reasonCode: firstCrash.reasonCode,
                nodeId: firstCrash.nodeId,
                ...(firstCrash.metric !== undefined ? { metric: firstCrash.metric } : {}),
                ...(firstCrash.threshold !== undefined ? { threshold: firstCrash.threshold } : {}),
            }
            : null,
        purpose,
    };
}

function vectorFor(dir) {
    const problem = JSON.parse(readFileSync(join(dir, 'problem.json'), 'utf8'));
    const spec = problem.systemDesign;
    const run = (topology) => {
        const first = simulateArchitecture(spec, topology, { purpose: 'submit' });
        const second = simulateArchitecture(spec, topology, { purpose: 'submit' });
        if (first.crashReport.digest !== second.crashReport.digest) {
            throw new Error(`${problem.title}: replay digest drift within one process`);
        }
        if (contracts.canonicalJson(first.systemDesignPreview) !== contracts.canonicalJson(second.systemDesignPreview)) {
            throw new Error(`${problem.title}: preview drift within one process`);
        }
        return freeze(first, 'submit');
    };
    const preview = simulateArchitecture(spec, problem.referenceSolutions.sysdesign_sim, { purpose: 'run' });
    return {
        slug: dir.split(/[\\/]/).pop(),
        sla: {
            hardBudgetUsd: spec.sla.hardBudgetUsd ?? null,
            silverBudgetUsd: spec.sla.silverBudgetUsd ?? null,
            goldBudgetUsd: spec.sla.goldBudgetUsd ?? null,
        },
        reference: run(problem.referenceSolutions.sysdesign_sim),
        referenceRunPurpose: freeze(preview, 'run'),
        starter: run(problem.starterCode.sysdesign_sim),
        mutants: problem.mutantSolutions.sysdesign_sim.map(run),
    };
}

const dirs = readdirSync(TRACK, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\d{2}-/.test(entry.name))
    .map((entry) => join(TRACK, entry.name))
    .sort();

const vectors = dirs.filter((dir) => existsSync(join(dir, 'problem.json'))).map(vectorFor);
const next = `${JSON.stringify({ contractVersion: 1, generator: 'infra/scripts/certify/golden-vectors.mjs', vectors }, null, 2)}\n`;
const previous = existsSync(OUT) ? readFileSync(OUT, 'utf8').replace(/\r\n/g, '\n') : '';

if (previous && previous !== next) {
    if (!UPDATE) {
        console.error('golden-vectors.json is stale. Rerun with --update after reviewing the diff:');
        const before = JSON.parse(previous).vectors;
        for (const vector of next ? JSON.parse(next).vectors : []) {
            const old = before.find((entry) => entry.slug === vector.slug);
            if (!old) continue;
            for (const key of ['reference', 'starter']) {
                if (old[key].stars !== vector[key].stars || old[key].monthlyCostUsd !== vector[key].monthlyCostUsd) {
                    console.error(`  ${vector.slug}.${key}: stars ${old[key].stars}->${vector[key].stars}, cost ${old[key].monthlyCostUsd}->${vector[key].monthlyCostUsd}`);
                }
            }
        }
        process.exit(1);
    }
}
if (UPDATE) writeFileSync(OUT, next);
else if (!previous) writeFileSync(OUT, next);
console.log(`GOLDEN_VECTORS_WRITTEN levels=${vectors.length} updates=${UPDATE ? 'yes' : 'initial'}`);
