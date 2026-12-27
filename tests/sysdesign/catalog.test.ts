import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { createSysDesignExecutor } from '../../apps/api/src/executors/sysdesign-executor.ts';

const require = createRequire(import.meta.url);
const root = resolve(import.meta.dirname, '../..');
const domain = require(join(root, 'apps/api/src/domain/validation.cjs'));
const contracts = require(join(root, 'packages/contracts/index.cjs'));

const sysdesignRoot = join(root, 'content/problems/system-design');

test('sysdesign catalog.json lists all 20 multi-world campaign packs', () => {
    const catalog = JSON.parse(readFileSync(join(sysdesignRoot, 'catalog.json'), 'utf8'));
    assert.equal(catalog.contractVersion, 1);
    assert.equal(catalog.count, 20);
    assert.equal(catalog.problems.length, 20);

    const expectedSlugs = [
        '01-viral-blog-launch',
        '02-media-feed-bandwidth',
        '03-cache-stampede-midnight',
        '04-flash-sale-tsunami',
        '05-connection-pool-apocalypse',
        '06-order-outbox-reliability',
        '07-friday-primary-failover',
        '08-hot-tenant-sharding',
        '09-global-realtime-leaderboard',
        '10-rag-support-copilot',
        '11-prompt-flood-defense',
        '12-autonomous-agent-harness',
        '13-global-static-download-hub',
        '14-search-autocomplete-burst',
        '15-notification-fanout-burst',
        '16-payment-webhook-storm',
        '17-rolling-deploy-zero-downtime',
        '18-multitenant-sharded-analytics',
        '19-enterprise-vector-rag-scale',
        '20-codereview-agent-fleet',
    ];
    assert.deepEqual(catalog.problems.map((p: any) => p.slug), expectedSlugs);
    const dirs = readdirSync(sysdesignRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort();
    assert.deepEqual(dirs, expectedSlugs);
});

test('all 20 sysdesign problem packs pass validateManifest, publicProblem privacy, 3-star AC reference, and >=3 WA mutants', async () => {
    const exec = createSysDesignExecutor();
    const dirs = readdirSync(sysdesignRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort();

    assert.equal(dirs.length, 20);
    let totalMutants = 0;

    for (const slug of dirs) {
        const raw = JSON.parse(readFileSync(join(sysdesignRoot, slug, 'problem.json'), 'utf8'));
        const manifest = domain.validateManifest(raw);

        assert.equal(manifest.contractVersion, 1, slug);
        assert.equal(manifest.mode, 'system_design', slug);
        assert.deepEqual(manifest.runtimes, ['sysdesign_sim'], slug);
        assert.ok(manifest.statement.vi && manifest.statement.en, `${slug} requires vi and en statements`);
        assert.equal(manifest.provenance.license, 'CC0-1.0', slug);
        assert.ok(manifest.editorial, `${slug} requires editorial`);
        assert.ok(manifest.mutantSolutions.sysdesign_sim.length >= 3, `${slug} requires >= 3 mutants`);

        const pub = domain.publicProblem({ _id: `rev-${slug}`, manifest }, { docId: 1 });
        assert.equal(Object.hasOwn(pub.systemDesign, 'hiddenWaves'), false, slug);
        for (const hw of manifest.systemDesign.hiddenWaves) {
            assert.equal(JSON.stringify(pub).includes(hw.id), false, `${slug} leaked hidden wave ${hw.id}`);
        }

        const runRes = await exec(
            {
                mode: 'system_design',
                runtimeId: 'sysdesign_sim',
                purpose: 'run',
                source: manifest.referenceSolutions.sysdesign_sim,
                execution: { systemDesign: domain.publicSystemDesignSpec(manifest.systemDesign), limits: manifest.limits },
            },
            new AbortController().signal,
        );
        assert.equal(runRes.verdict, 'AC', `${slug} run reference should AC`);
        assert.doesNotThrow(() => contracts.sanitizeSystemDesignPreview(runRes.systemDesignPreview, 'run'));

        const subRes = await exec(
            {
                mode: 'system_design',
                runtimeId: 'sysdesign_sim',
                purpose: 'submit',
                source: manifest.referenceSolutions.sysdesign_sim,
                execution: { systemDesign: manifest.systemDesign, limits: manifest.limits },
            },
            new AbortController().signal,
        );
        assert.equal(subRes.verdict, 'AC', `${slug} submit reference failed: ${subRes.reasonCode}`);
        assert.equal(subRes.stars, 3, `${slug} reference expected 3 stars, got ${subRes.stars} ($${subRes.monthlyCostUsd})`);
        assert.ok(subRes.monthlyCostUsd <= manifest.systemDesign.sla.goldBudgetUsd, slug);
        assert.doesNotThrow(() => contracts.sanitizeSystemDesignPreview(subRes.systemDesignPreview, 'submit'));

        const valRes = await exec(
            {
                mode: 'system_design',
                runtimeId: 'sysdesign_sim',
                purpose: 'validate',
                source: manifest.referenceSolutions.sysdesign_sim,
                execution: { systemDesign: manifest.systemDesign, limits: manifest.limits },
            },
            new AbortController().signal,
        );
        assert.equal(valRes.verdict, 'AC', slug);
        assert.doesNotThrow(() => contracts.sanitizeSystemDesignPreview(valRes.systemDesignPreview, 'validate'));

        for (let i = 0; i < manifest.mutantSolutions.sysdesign_sim.length; i++) {
            totalMutants++;
            const mutRes = await exec(
                {
                    mode: 'system_design',
                    runtimeId: 'sysdesign_sim',
                    purpose: 'submit',
                    source: manifest.mutantSolutions.sysdesign_sim[i],
                    execution: { systemDesign: manifest.systemDesign, limits: manifest.limits },
                },
                new AbortController().signal,
            );
            assert.equal(mutRes.verdict, 'WA', `${slug} mutant #${i + 1} returned ${mutRes.verdict} (${mutRes.reasonCode}) instead of WA`);
        }
    }

    assert.ok(totalMutants >= 68, `Expected >= 68 mutants, got ${totalMutants}`);
});
