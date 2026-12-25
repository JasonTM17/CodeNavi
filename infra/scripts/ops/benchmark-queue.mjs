#!/usr/bin/env node
/**
 * Scheduler/queue benchmark using a trusted no-op executor fixture.
 * This measures CodeNavi queue/dispatch/finalization overhead only. It is not a
 * GoJudge, language-runtime, sandbox, or production judge performance certification.
 */
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';
import { MongoClient } from 'mongodb';
import { MemoryStore, MongoStore } from '../../../apps/api/src/platform/store.ts';
import { CodeNaviService } from '../../../apps/api/src/application/codenavi-service.ts';

const require = createRequire(import.meta.url);
const domain = require('../../../apps/api/src/domain/validation.cjs');

function argValue(name, fallback) {
    const prefix = `--${name}=`;
    const found = process.argv.find((arg) => arg.startsWith(prefix));
    return found ? found.slice(prefix.length) : fallback;
}

const samples = Math.max(8, Math.min(512, Number(argValue('samples', '64')) || 64));
const concurrencies = String(argValue('concurrencies', '1,2,4'))
    .split(',')
    .map((value) => Math.max(1, Math.min(8, Number(value) || 0)))
    .filter(Boolean);
const executorDelayMs = Math.max(0, Math.min(1000, Number(argValue('executor-delay-ms', '1')) || 0));
const storeMode = argValue('store', 'mongo');
const userCount = Math.max(1, Math.min(32, Number(argValue('users', '8')) || 8));

function percentile(sorted, p) {
    if (!sorted.length) return 0;
    const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
    return sorted[index];
}

function revision() {
    const manifest = {
        contractVersion: 1,
        title: 'Queue benchmark fixture',
        mode: 'stdin_stdout',
        runtimes: ['python'],
        algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
        limits: { maxSourceBytes: 10000 },
        samples: [{ input: '1 2', expected: '3' }],
        testcases: [{ id: 'hidden', input: '4 5', expected: '9', hidden: true }],
    };
    const digest = domain.digest(manifest);
    return {
        _id: 'queue-benchmark-revision',
        problemId: 1,
        status: 'published',
        manifest,
        digest,
        certificate: {
            contractVersion: 1,
            manifestDigest: digest,
            runtimes: {
                python: {
                    referencePassed: true,
                    mutantsRejected: true,
                    executorVersion: 'queue-benchmark-trusted-v1',
                    runtimeDigest: `sha256:${'b'.repeat(64)}`,
                },
            },
        },
    };
}

async function createStore() {
    if (storeMode === 'memory') return { store: new MemoryStore(), close: async () => {} };
    if (storeMode !== 'mongo') throw new Error(`Unsupported --store=${storeMode}; expected mongo or memory`);
    const { MongoMemoryServer } = await import('mongodb-memory-server');
    const mongod = await MongoMemoryServer.create({
        binary: { version: process.env.MONGOMS_VERSION || '7.0.24' },
        instance: { dbName: 'codenavi_queue_benchmark' },
    });
    const client = await MongoClient.connect(mongod.getUri());
    return {
        store: new MongoStore(client.db('codenavi_queue_benchmark'), client),
        close: async () => {
            await client.close();
            await mongod.stop();
        },
    };
}

async function runScenario(store, concurrency) {
    const domainId = `bench-c${concurrency}-${Date.now()}`;
    const service = new CodeNaviService(store, {
        worker: true,
        concurrency,
        leaseMs: 10000,
        maxPending: samples * 2,
        maxPendingPerUser: samples,
    });
    await service.initialize();
    await service.registerExecutor('stdin_stdout', 'python', {
        verified: true,
        cancellationSafe: true,
        version: 'queue-benchmark-trusted-v1',
        runtimeDigest: `sha256:${'b'.repeat(64)}`,
        evidenceRef: 'benchmark:trusted-noop-executor',
        execute: async () => {
            if (executorDelayMs) await delay(executorDelayMs);
            return { verdict: 'AC', reasonCode: 'QUEUE_BENCHMARK_TRUSTED', timeMs: executorDelayMs, memoryKiB: 1 };
        },
    });
    const rev = { ...revision(), _id: `queue-benchmark-revision-${domainId}` };
    await store.collection('codenavi.revisions').insertOne({ ...rev, domainId });
    await store.collection('codenavi.publications').insertOne({ domainId, problemId: rev.problemId, revisionId: rev._id });

    const startedAt = performance.now();
    const submissionStartedAt = new Map();
    const submitResults = await Promise.allSettled(Array.from({ length: samples }, (_, index) => {
        const uid = (index % userCount) + 1;
        const submitStarted = performance.now();
        return service.submit(domainId, uid, 'submit', {
            problemId: rev.problemId,
            revisionId: rev._id,
            runtimeId: 'python',
            source: 'print(3)',
            idempotencyKey: `bench-operation-c${concurrency}-${index}`,
        }).then((record) => {
            submissionStartedAt.set(record.recordId, submitStarted);
            return record;
        });
    }));
    const rejected = submitResults.filter((result) => result.status === 'rejected');
    assert.equal(rejected.length, 0, JSON.stringify(rejected.map((result) => result.reason?.message || String(result.reason))));

    const deadline = performance.now() + 30000;
    const completedAt = new Map();
    for (;;) {
        const finished = await service.records.find({ domainId, 'codenavi.purpose': 'submit', 'codenavi.lifecycle': 'finished' }).toArray();
        const observedAt = performance.now();
        for (const record of finished) {
            const id = String(record._id);
            if (!completedAt.has(id)) completedAt.set(id, observedAt);
        }
        const active = await service.records.countDocuments({ domainId, 'codenavi.lifecycle': { $in: domain.ACTIVE } });
        if (active === 0) break;
        if (performance.now() > deadline) throw new Error(`Benchmark timed out with ${active} active records`);
        await delay(10);
    }
    const wallMs = performance.now() - startedAt;
    const records = await service.records.find({ domainId, 'codenavi.purpose': 'submit' }).toArray();
    assert.equal(records.length, samples);
    assert.ok(records.every((record) => record.codenavi.lifecycle === 'finished' && record.codenavi.verdict === 'AC'));
    const latencies = records
        .map((record) => {
            const id = String(record._id);
            const started = submissionStartedAt.get(id);
            const finishedAt = completedAt.get(id);
            if (started !== undefined && finishedAt !== undefined) return finishedAt - started;
            return new Date(record.codenavi.updatedAt).getTime() - new Date(record.codenavi.createdAt).getTime();
        })
        .filter((value) => Number.isFinite(value) && value >= 0)
        .sort((a, b) => a - b);
    await service.destroy();
    return {
        concurrency,
        samples,
        users: userCount,
        executorDelayMs,
        wallMs: Number(wallMs.toFixed(2)),
        throughputPerSecond: Number((samples / (wallMs / 1000)).toFixed(2)),
        endToEndLatencyMs: {
            p50: Number((percentile(latencies, 50) || 0).toFixed(2)),
            p95: Number((percentile(latencies, 95) || 0).toFixed(2)),
            p99: Number((percentile(latencies, 99) || 0).toFixed(2)),
            max: Number((latencies.at(-1) || 0).toFixed(2)),
        },
    };
}

const { store, close } = await createStore();
try {
    const results = [];
    for (const concurrency of concurrencies) results.push(await runScenario(store, concurrency));
    console.log(JSON.stringify({
        classification: 'scheduler queue/dispatch/finalization overhead benchmark with trusted no-op executor; NOT runtime or sandbox certification',
        store: store.kind,
        mongodbVersion: store.kind === 'mongo' ? process.env.MONGOMS_VERSION || '7.0.24' : null,
        timestamp: new Date().toISOString(),
        results,
    }, null, 2));
} finally {
    await close();
}
