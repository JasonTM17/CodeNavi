import { spawn, execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = path.resolve(__dirname, '../..');
export const EVIDENCE_FILENAME = 'pg17-read-scaling-evidence-v1.json';
const LEAK_CANARY = 'probe-cdn-leak-7744';

function findFreePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.unref();
        srv.on('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            srv.close(() => resolve(addr.port));
        });
    });
}

function findBootJar(repoRoot) {
    const libsDir = path.join(repoRoot, 'apps', 'server', 'app', 'build', 'libs');
    const jars = fs.readdirSync(libsDir)
        .filter((name) => name.endsWith('.jar') && !name.endsWith('-plain.jar'))
        .sort();
    if (!jars.length) throw new Error(`No bootJar found under ${libsDir}`);
    return path.join(libsDir, jars[jars.length - 1]);
}

function percentile(sorted, p) {
    if (!sorted.length) return 0;
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
    return Number(sorted[idx].toFixed(2));
}

function stats(latencies) {
    const sorted = [...latencies].sort((a, b) => a - b);
    return {
        count: sorted.length,
        p50Ms: percentile(sorted, 0.5),
        p95Ms: percentile(sorted, 0.95),
        p99Ms: percentile(sorted, 0.99),
        maxMs: sorted.length ? Number(sorted[sorted.length - 1].toFixed(2)) : 0,
    };
}

function dockerExecPsql(containerName, db, user, sql) {
    return execFileSync(
        'docker',
        ['exec', '-i', containerName, 'psql', '-U', user, '-d', db, '-tA', '-v', 'ON_ERROR_STOP=1'],
        { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
    ).trim();
}

function readDbCounters(containerName, db, user) {
    const raw = dockerExecPsql(
        containerName,
        db,
        user,
        "SELECT xact_commit || ',' || blks_read || ',' || blks_hit || ',' || tup_returned || ',' || tup_fetched FROM pg_stat_database WHERE datname = current_database();",
    );
    const [xactCommit, blksRead, blksHit, tupReturned, tupFetched] = raw.split(',').map(Number);
    return { xactCommit, blksRead, blksHit, tupReturned, tupFetched };
}

function deltaCounters(before, after) {
    return {
        xactCommit: after.xactCommit - before.xactCommit,
        blksRead: after.blksRead - before.blksRead,
        blksHit: after.blksHit - before.blksHit,
        tupReturned: after.tupReturned - before.tupReturned,
        tupFetched: after.tupFetched - before.tupFetched,
    };
}

async function waitForReady(baseUrl, timeoutMs = 45_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(`${baseUrl}/readyz`, { signal: AbortSignal.timeout(2000) });
            if (res.status === 200) return;
        } catch {
            // retry until ready
        }
        await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`Spring server did not become ready at ${baseUrl}/readyz within ${timeoutMs}ms`);
}

async function runPool(total, concurrency, workerFn) {
    let next = 0;
    const results = new Array(total);
    const start = performance.now();
    await Promise.all(
        Array.from({ length: Math.min(concurrency, total) }, async () => {
            while (true) {
                const idx = next++;
                if (idx >= total) return;
                results[idx] = await workerFn(idx);
            }
        }),
    );
    const durationMs = performance.now() - start;
    return { results, durationMs, rps: Number(((total / durationMs) * 1000).toFixed(1)) };
}

export async function runBenchmark({ repoRoot = DEFAULT_REPO_ROOT } = {}) {
    const suffix = randomBytes(4).toString('hex');
    const containerName = `codenavi-pgscale-${suffix}`;
    const pgPort = await findFreePort();
    const httpPort = await findFreePort();
    const pgUser = 'codenavi_migrator';
    const pgDb = 'codenavi_bench';
    const pgPass = randomBytes(16).toString('hex');
    const sessionSecret = randomBytes(24).toString('hex');
    const workerToken = randomBytes(24).toString('hex');
    const jarPath = findBootJar(repoRoot);
    const javaExe = fs.existsSync('C:\\Program Files\\Java\\jdk-24\\bin\\java.exe')
        ? 'C:\\Program Files\\Java\\jdk-24\\bin\\java.exe'
        : 'java';
    const baseUrl = `http://127.0.0.1:${httpPort}`;
    let springProc = null;
    const stderrBuf = [];

    try {
        execFileSync(
            'docker',
            [
                'run', '-d', '--name', containerName,
                '-p', `127.0.0.1:${pgPort}:5432`,
                '-e', `POSTGRES_DB=${pgDb}`,
                '-e', `POSTGRES_USER=${pgUser}`,
                '-e', `POSTGRES_PASSWORD=${pgPass}`,
                '-e', 'POSTGRES_INITDB_ARGS=--data-checksums --encoding=UTF8 --locale=C',
                'postgres:17-alpine',
                'postgres', '-c', 'fsync=on', '-c', 'max_connections=120',
            ],
            { stdio: 'pipe' },
        );

        const pgDeadline = Date.now() + 30_000;
        while (Date.now() < pgDeadline) {
            try {
                execFileSync('docker', ['exec', containerName, 'pg_isready', '-U', pgUser, '-d', pgDb], { stdio: 'pipe' });
                break;
            } catch {
                await new Promise((r) => setTimeout(r, 250));
            }
        }

        springProc = spawn(
            javaExe,
            [
                '-Xmx512m',
                '-jar', jarPath,
                '--spring.profiles.active=local',
                `--server.address=127.0.0.1`,
                `--server.port=${httpPort}`,
                `--spring.datasource.url=jdbc:postgresql://127.0.0.1:${pgPort}/${pgDb}?prepareThreshold=0`,
                `--spring.datasource.username=${pgUser}`,
                `--spring.datasource.password=${pgPass}`,
                '--spring.flyway.enabled=true',
                `--codenavi.session-secret=${sessionSecret}`,
                `--codenavi.worker-token=${workerToken}`,
                '--codenavi.secure-cookies=false',
                '--codenavi.cache.notify.enabled=false',
                '--codenavi.rate-limit.enabled=true',
                '--codenavi.rate-limit.max-requests=5',
                '--codenavi.rate-limit.window-seconds=60',
            ],
            { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true },
        );
        springProc.stderr.on('data', (chunk) => {
            if (stderrBuf.length < 40) stderrBuf.push(chunk.toString('utf8'));
        });

        await waitForReady(baseUrl, 45_000);

        const flywayCount = Number(
            dockerExecPsql(containerName, pgDb, pgUser, 'SELECT count(*) FROM public.flyway_schema_history WHERE success = true;'),
        );

        // Seed 99 deterministic published problems + 1 immutable published revision + 1 draft revision
        const pubRevId = randomUUID();
        const draftRevId = randomUUID();
        const manifestJson = JSON.stringify({
            title: 'Warehouse Totals Benchmark',
            mode: 'stdin_stdout',
            difficulty: 'easy',
            tags: ['arrays', 'prefix-sum'],
            runtimes: ['javascript', 'python'],
            statement: { vi: 'Tinh tong kho hang '.repeat(25), en: 'Compute warehouse totals '.repeat(25) },
            constraints: '1 <= N <= 100000',
            limits: { cpuMs: 1000, memoryMb: 256 },
            samples: [
                { input: '3\n1 2 3\n', expected: '6\n', hidden: false },
                { input: LEAK_CANARY, expected: LEAK_CANARY, hidden: true },
            ],
            starterCode: { javascript: '// code', python: '# code' },
            referenceSolutions: { javascript: LEAK_CANARY },
            mutantSolutions: { javascript: [LEAK_CANARY] },
            testcases: [{ input: LEAK_CANARY, expected: LEAK_CANARY }],
        }).replace(/'/g, "''");

        const seedSql = `
INSERT INTO authoring.revisions (id, domain_id, problem_id, status, schema_version, content_digest, author_uid, manifest, created_at)
VALUES
  ('${pubRevId}', 'default', 1, 'published', 1, '${'a'.repeat(64)}', 1, '${manifestJson}'::jsonb, now()),
  ('${draftRevId}', 'default', 1, 'draft', 1, '${'b'.repeat(64)}', 1, '${manifestJson}'::jsonb, now());
INSERT INTO catalog.problems (id, domain_id, doc_id, slug, pillar, mode, difficulty, title, tags, active_revision_id, visibility, sort_key, metadata, created_at, updated_at)
SELECT
  gen_random_uuid(),
  'default',
  gs,
  'bench-problem-' || gs,
  CASE (gs % 4) WHEN 0 THEN 'sysdesign' WHEN 1 THEN 'algorithm' WHEN 2 THEN 'sql' ELSE 'patterns' END,
  CASE (gs % 4) WHEN 0 THEN 'system_design' WHEN 1 THEN 'stdin_stdout' WHEN 2 THEN 'sql_query' ELSE 'design_pattern' END,
  CASE (gs % 3) WHEN 0 THEN 'hard' WHEN 1 THEN 'easy' ELSE 'medium' END,
  'Benchmark Problem ' || gs,
  ARRAY['bench', 'tier' || (gs % 5)],
  CASE WHEN gs = 1 THEN '${pubRevId}'::uuid ELSE gen_random_uuid() END,
  'published',
  gs,
  '{}'::jsonb,
  now(),
  now()
FROM generate_series(1, 99) AS gs;
ANALYZE catalog.problems;
`;
        dockerExecPsql(containerName, pgDb, pgUser, seedSql);

        // Allow PG stats collector to flush seed activity
        await new Promise((r) => setTimeout(r, 400));

        // Measure no-op pg_stat_database probe overhead on this same DB
        const probeBefore = readDbCounters(containerName, pgDb, pgUser);
        await new Promise((r) => setTimeout(r, 200));
        const probeAfter = readDbCounters(containerName, pgDb, pgUser);
        const statsProbeOverhead = deltaCounters(probeBefore, probeAfter);

        // 1. Cold stampede: 50 simultaneous requests to uncached detail #1
        const coldBefore = readDbCounters(containerName, pgDb, pgUser);
        const cold = await runPool(50, 50, async () => {
            const t0 = performance.now();
            const res = await fetch(`${baseUrl}/codenavi/api/v1/catalog/problems/1`);
            const text = await res.text();
            return { status: res.status, ms: performance.now() - t0, bytes: Buffer.byteLength(text), etag: res.headers.get('etag') };
        });
        await new Promise((r) => setTimeout(r, 200));
        const coldAfter = readDbCounters(containerName, pgDb, pgUser);
        const coldEtag = cold.results[0]?.etag;

        // 2. Warm L1 cache burst: 1000 requests at concurrency 50 across 4 endpoints
        const urls = [
            '/codenavi/api/v1/catalog/problems?limit=50',
            '/codenavi/api/v1/catalog/problems?pillar=algorithm&limit=20',
            '/codenavi/api/v1/catalog/problems/1',
            `/codenavi/api/v1/catalog/problems/1/revisions/${pubRevId}`,
        ];
        // Pre-warm each URL once
        for (const u of urls) {
            const r = await fetch(`${baseUrl}${u}`);
            await r.text();
        }
        await new Promise((r) => setTimeout(r, 200));
        const warmBefore = readDbCounters(containerName, pgDb, pgUser);
        const warm = await runPool(1000, 50, async (idx) => {
            const u = urls[idx % urls.length];
            const t0 = performance.now();
            const res = await fetch(`${baseUrl}${u}`);
            await res.arrayBuffer();
            return { status: res.status, ms: performance.now() - t0 };
        });
        await new Promise((r) => setTimeout(r, 200));
        const warmAfter = readDbCounters(containerName, pgDb, pgUser);
        const warmStatuses = {};
        for (const r of warm.results) warmStatuses[r.status] = (warmStatuses[r.status] || 0) + 1;

        // 3. Conditional If-None-Match -> 304 burst (500 reqs, concurrency 50)
        const condBefore = readDbCounters(containerName, pgDb, pgUser);
        const cond = await runPool(500, 50, async () => {
            const t0 = performance.now();
            const res = await fetch(`${baseUrl}/codenavi/api/v1/catalog/problems/1`, {
                headers: { 'If-None-Match': coldEtag },
            });
            const buf = await res.arrayBuffer();
            return { status: res.status, ms: performance.now() - t0, bytes: buf.byteLength };
        });
        await new Promise((r) => setTimeout(r, 200));
        const condAfter = readDbCounters(containerName, pgDb, pgUser);
        const condStatuses = {};
        let condTotalBytes = 0;
        for (const r of cond.results) {
            condStatuses[r.status] = (condStatuses[r.status] || 0) + 1;
            condTotalBytes += r.bytes;
        }

        // 4. Compression check on browse?limit=50 (raw vs gzip)
        const rawBrowseRes = await fetch(`${baseUrl}/codenavi/api/v1/catalog/problems?limit=50`, {
            headers: { 'Accept-Encoding': 'identity' },
        });
        const rawBrowseBuf = Buffer.from(await rawBrowseRes.arrayBuffer());
        const gzipBrowseRaw = await new Promise((resolve, reject) => {
            import('node:http').then(({ get }) => {
                get(`${baseUrl}/codenavi/api/v1/catalog/problems?limit=50`, {
                    headers: { 'Accept-Encoding': 'gzip' },
                }, (res) => {
                    const chunks = [];
                    res.on('data', (c) => chunks.push(c));
                    res.on('end', () => resolve({
                        encoding: res.headers['content-encoding'] || null,
                        bytes: Buffer.concat(chunks).length,
                        inflatedBytes: res.headers['content-encoding'] === 'gzip'
                            ? zlib.gunzipSync(Buffer.concat(chunks)).length
                            : Buffer.concat(chunks).length,
                    }));
                }).on('error', reject);
            });
        });

        // 5. Immutable revision & draft/leak probe
        const revRes = await fetch(`${baseUrl}/codenavi/api/v1/catalog/problems/1/revisions/${pubRevId}`);
        const revText = await revRes.text();
        const draftRes = await fetch(`${baseUrl}/codenavi/api/v1/catalog/problems/1/revisions/${draftRevId}`);
        await draftRes.text();

        // 6. Write rate limiter live probe (maxRequests=5 in this bench process)
        const rateStatuses = [];
        let retryAfterHeader = null;
        for (let i = 0; i < 6; i++) {
            const res = await fetch(`${baseUrl}/codenavi/api/v1/submissions`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: '{}',
            });
            await res.text();
            rateStatuses.push(res.status);
            if (res.status === 429) retryAfterHeader = res.headers.get('retry-after');
        }

        const coldStatuses = {};
        for (const r of cold.results) coldStatuses[r.status] = (coldStatuses[r.status] || 0) + 1;

        const evidence = {
            schemaVersion: 1,
            scope: 'local-loopback-docker',
            flywayMigrationsApplied: flywayCount,
            seededProblems: 99,
            statsProbeOverhead,
            coldStampede50: {
                statusCounts: coldStatuses,
                rps: cold.rps,
                latency: stats(cold.results.map((r) => r.ms)),
                dbDelta: deltaCounters(coldBefore, coldAfter),
            },
            warmCache1000x50: {
                statusCounts: warmStatuses,
                rps: warm.rps,
                latency: stats(warm.results.map((r) => r.ms)),
                dbDelta: deltaCounters(warmBefore, warmAfter),
            },
            conditional304x500: {
                statusCounts: condStatuses,
                totalBodyBytes: condTotalBytes,
                rps: cond.rps,
                latency: stats(cond.results.map((r) => r.ms)),
                dbDelta: deltaCounters(condBefore, condAfter),
            },
            compressionBrowse50: {
                uncompressedBytes: rawBrowseBuf.length,
                gzipEncoding: gzipBrowseRaw.encoding,
                gzipWireBytes: gzipBrowseRaw.bytes,
                savingsPct: Number(((1 - gzipBrowseRaw.bytes / rawBrowseBuf.length) * 100).toFixed(1)),
            },
            immutableRevision: {
                status: revRes.status,
                cacheControl: revRes.headers.get('cache-control'),
                vary: revRes.headers.get('vary'),
                draftStatus: draftRes.status,
                canaryLeaked: revText.includes(LEAK_CANARY),
            },
            writeRateLimiter: {
                configuredMaxPerWindow: 5,
                statuses: rateStatuses,
                saw429: rateStatuses.includes(429),
                retryAfterPresent: Boolean(retryAfterHeader && Number(retryAfterHeader) > 0),
            },
            boundaries: {
                staging1kTo10kVu: 'NOT_RUN_EXTERNAL_STAGING',
                redisL2Live: 'NOT_RUN_REDIS_OPTIONAL',
                asyncReplicaLive: 'NOT_RUN_SINGLE_NODE_LOCAL',
                caddyEdgeLive: 'NOT_RUN_IN_THIS_SCRIPT',
            },
        };
        return evidence;
    } catch (err) {
        if (stderrBuf.length) {
            err.message += `\n--- spring stderr ---\n${stderrBuf.join('').slice(-2000)}`;
        }
        throw err;
    } finally {
        if (springProc && !springProc.killed) {
            springProc.kill('SIGTERM');
            await new Promise((resolve) => {
                const t = setTimeout(() => {
                    try { springProc.kill('SIGKILL'); } catch { /* ignore */ }
                    resolve();
                }, 4000);
                springProc.once('exit', () => { clearTimeout(t); resolve(); });
            });
        }
        try {
            execFileSync('docker', ['rm', '-f', '-v', containerName], { stdio: 'pipe' });
        } catch {
            // already removed or never started
        }
    }
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
    const outPath = path.join(__dirname, EVIDENCE_FILENAME);
    const result = await runBenchmark();
    const text = `${JSON.stringify(result, null, 2)}\n`;
    if (process.argv.includes('--write')) {
        fs.writeFileSync(outPath, text, 'utf8');
    }
    process.stdout.write(text);
}
