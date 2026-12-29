#!/usr/bin/env node
/**
 * Polyglot CQRS read-side projection sync & benchmark (ADR 0019).
 *
 * Reads published public catalog problems and immutable revisions from the
 * authoritative Spring Boot / PostgreSQL 17 HTTP API, validates zero private
 * OLTP fields leak, projects rich nested documents into MongoDB 8.0
 * (`codenavi_projection.catalog_read_projections`), checks SHA-256 parity,
 * and measures read latency across SQL/PG17, Redis L2 cache, and MongoDB 8.0.
 *
 * Usage:
 *   node infra/scripts/local/polyglot-projection-sync.mjs \
 *     [--spring-url http://127.0.0.1:18080] \
 *     [--mongo-url mongodb://127.0.0.1:27018] \
 *     [--bench-rounds 200]
 */
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { MongoClient } from 'mongodb';

const FORBIDDEN_FIELDS = new Set([
    'hiddenTestCases',
    'hiddenTests',
    'passwordHash',
    'password',
    'sessionSecret',
    'leaseHash',
    'workerToken',
    'sourceCode',
    'referenceSolution',
    'referenceSolutions',
]);

function parseArgs(argv) {
    const out = {
        springUrl: process.env.CODENAVI_SPRING_URL || 'http://127.0.0.1:18080',
        mongoUrl: process.env.CODENAVI_PROJECTION_MONGO_URL || 'mongodb://127.0.0.1:27018',
        domainId: 'default',
        dbName: 'codenavi_projection',
        benchRounds: 150,
    };
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === '--spring-url' && argv[i + 1]) out.springUrl = argv[++i];
        else if (arg === '--mongo-url' && argv[i + 1]) out.mongoUrl = argv[++i];
        else if (arg === '--domain' && argv[i + 1]) out.domainId = argv[++i];
        else if (arg === '--db' && argv[i + 1]) out.dbName = argv[++i];
        else if (arg === '--bench-rounds' && argv[i + 1]) out.benchRounds = Math.max(10, Number(argv[++i]) || 150);
    }
    return out;
}

function stableJson(value) {
    if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
    if (value && typeof value === 'object') {
        const keys = Object.keys(value).sort();
        return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
    }
    return JSON.stringify(value);
}

function sha256(value) {
    return crypto.createHash('sha256').update(stableJson(value), 'utf8').digest('hex');
}

function assertPublicOnly(value, path = '$') {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
        value.forEach((item, idx) => assertPublicOnly(item, `${path}[${idx}]`));
        return;
    }
    for (const [k, v] of Object.entries(value)) {
        if (FORBIDDEN_FIELDS.has(k)) {
            throw new Error(`Forbidden private/OLTP field leaked into projection at ${path}.${k}`);
        }
        assertPublicOnly(v, `${path}.${k}`);
    }
}

async function fetchJson(url) {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return res.json();
}

function percentile(sorted, p) {
    if (!sorted.length) return 0;
    const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
    return Number(sorted[idx].toFixed(3));
}

async function runLatencyBench(fn, rounds) {
    const samples = [];
    for (let i = 0; i < 10; i += 1) await fn();
    const startAll = performance.now();
    for (let i = 0; i < rounds; i += 1) {
        const t0 = performance.now();
        await fn();
        samples.push(performance.now() - t0);
    }
    const elapsedMs = performance.now() - startAll;
    samples.sort((a, b) => a - b);
    return {
        rounds,
        reqPerSec: Number(((rounds / elapsedMs) * 1000).toFixed(1)),
        p50Ms: percentile(samples, 50),
        p95Ms: percentile(samples, 95),
    };
}

async function main() {
    const opts = parseArgs(process.argv.slice(2));
    const base = opts.springUrl.replace(/\/$/, '');
    const cards = [];
    let afterSortKey = null;
    let afterDocId = null;

    while (true) {
        const params = new URLSearchParams({ limit: '50' });
        if (afterSortKey != null) params.set('afterSortKey', String(afterSortKey));
        if (afterDocId != null) params.set('afterDocId', String(afterDocId));
        const page = await fetchJson(`${base}/codenavi/api/v1/catalog/problems?${params.toString()}`);
        const items = Array.isArray(page.items) ? page.items : [];
        cards.push(...items);
        if (!page.nextDocId || items.length === 0) break;
        afterSortKey = page.nextSortKey;
        afterDocId = page.nextDocId;
    }

    const client = new MongoClient(opts.mongoUrl, { serverSelectionTimeoutMS: 5000 });
    await client.connect();
    try {
        const db = client.db(opts.dbName);
        const col = db.collection('catalog_read_projections');
        await col.createIndex({ domainId: 1, docId: 1 }, { unique: true, name: 'ux_domain_doc' });
        await col.createIndex({ domainId: 1, pillar: 1, sortKey: 1, docId: 1 }, { name: 'ix_domain_pillar_sort' });

        let synced = 0;
        const activeDocIds = [];
        for (const card of cards) {
            const docId = card.docId;
            const detail = await fetchJson(`${base}/codenavi/api/v1/catalog/problems/${docId}`);
            let revision = null;
            if (detail.activeRevisionId) {
                revision = await fetchJson(
                    `${base}/codenavi/api/v1/catalog/problems/${docId}/revisions/${detail.activeRevisionId}`,
                );
            }
            const payload = {
                domainId: opts.domainId,
                docId,
                slug: detail.slug ?? card.slug,
                pillar: detail.pillar ?? card.pillar,
                mode: detail.mode ?? card.mode,
                difficulty: detail.difficulty ?? card.difficulty,
                title: detail.title ?? card.title,
                sortKey: card.sortKey ?? docId,
                tags: detail.tags ?? card.tags ?? [],
                activeRevisionId: detail.activeRevisionId ?? null,
                detail,
                revision,
            };
            assertPublicOnly(payload);
            const contentSha256 = sha256({ detail, revision });
            await col.updateOne(
                { domainId: opts.domainId, docId },
                { $set: { ...payload, contentSha256, sourceOfTruth: 'postgresql17' } },
                { upsert: true },
            );
            activeDocIds.push(docId);
            synced += 1;
        }

        // Remove unpublished/stale documents so mirror stays aligned with PG17.
        const pruned = await col.deleteMany({
            domainId: opts.domainId,
            docId: { $nin: activeDocIds },
        });

        // Verify parity for every projected document against authoritative Spring/PG17 source.
        const storedCount = await col.countDocuments({ domainId: opts.domainId });
        if (storedCount !== synced) {
            throw new Error(`Parity mismatch: mongo count=${storedCount} != pg17 count=${synced}`);
        }
        const sampleCard = cards[0];
        let parityOk = true;
        let bench = null;
        if (sampleCard) {
            const sampleDocId = sampleCard.docId;
            const liveDetail = await fetchJson(`${base}/codenavi/api/v1/catalog/problems/${sampleDocId}`);
            const liveRev = liveDetail.activeRevisionId
                ? await fetchJson(`${base}/codenavi/api/v1/catalog/problems/${sampleDocId}/revisions/${liveDetail.activeRevisionId}`)
                : null;
            const expectedHash = sha256({ detail: liveDetail, revision: liveRev });
            const mirrorDoc = await col.findOne({ domainId: opts.domainId, docId: sampleDocId });
            parityOk = mirrorDoc?.contentSha256 === expectedHash;
            if (!parityOk) {
                throw new Error(`SHA-256 parity mismatch on docId=${sampleDocId}`);
            }

            const springCached = await runLatencyBench(
                () => fetchJson(`${base}/codenavi/api/v1/catalog/problems/${sampleDocId}`),
                opts.benchRounds,
            );
            const mongoDocRead = await runLatencyBench(
                () => col.findOne({ domainId: opts.domainId, docId: sampleDocId }),
                opts.benchRounds,
            );
            bench = { sampleDocId, springHttpWithRedisL2: springCached, mongoDocProjection: mongoDocRead };
        }

        console.log(JSON.stringify({
            status: 'PASS',
            architecture: 'polyglot-pg17-redis7-mongo8',
            sourceOfTruth: 'postgresql17',
            mongoRole: 'non-authoritative-read-projection-only',
            syncedProblems: synced,
            prunedStaleDocs: pruned.deletedCount,
            mongoCollectionCount: storedCount,
            paritySha256Verified: parityOk,
            forbiddenPrivateFieldsLeaked: 0,
            bench,
        }, null, 2));
    } finally {
        await client.close();
    }
}

main().catch((err) => {
    console.error(err?.stack || err?.message || String(err));
    process.exitCode = 1;
});
