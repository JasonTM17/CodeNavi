import { createHash } from 'node:crypto';
import { checkLocalSandbox } from './spring-sandbox-check.mjs';
import { once } from 'node:events';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import domain from '../../../apps/api/src/domain/bridge.ts';
import { createAlgorithmExecutor } from '../../../apps/api/src/executors/algorithm/executor.ts';
import { GoJudgeClient } from '../../../apps/api/src/executors/algorithm/gojudge-client.ts';
import { createSqlExecutor } from '../../../apps/api/src/executors/sql/executor.ts';
import { createSysDesignExecutor } from '../../../apps/api/src/executors/sysdesign/executor.ts';
import { buildExecutionSpec } from '../../../apps/api/src/platform/execution/execution-spec.ts';
import { createPatternExecutor, GoJudgePatternClient } from '../../../packages/judge-patterns/src/executor.ts';

const profiles = new Map([
    ['stdin_stdout:javascript', ['algorithms', 'problem.json']],
    ['stdin_stdout:python', ['algorithms', 'problem.json']],
    ['design_pattern:javascript', ['design-patterns', 'problem.json']],
    ['sql_query:postgresql', ['sql', 'manifest.json']],
    ['sql_query:mysql', ['sql', 'manifest.json']],
    ['system_design:sysdesign_sim', ['system-design', 'problem.json']],
]);
const problems = fileURLToPath(new URL('../../../content/problems/', import.meta.url));
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

function loopback(raw) {
    const url = new URL(raw);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port ||
        url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
        throw new Error('local judge services require dedicated loopback endpoints');
    }
    return url.origin;
}

async function publishedManifest([directory, file], digest) {
    if (!/^[a-f0-9]{64}$/.test(digest ?? '')) throw new Error('missing published manifest digest');
    const track = join(problems, directory);
    for (const folder of await readdir(track, { withFileTypes: true })) {
        if (!folder.isDirectory() || !/^\d{2}-/.test(folder.name)) continue;
        const raw = await readFile(join(track, folder.name, file));
        if (sha256(raw) === digest) return domain.validateManifest(JSON.parse(raw.toString('utf8')));
    }
    throw new Error('published manifest digest does not match the worker checkout');
}

async function openEngine(capability, probeOnly) {
    if (capability === 'system_design:sysdesign_sim') return { execute: createSysDesignExecutor() };
    if (capability === 'sql_query:postgresql' || capability === 'sql_query:mysql') {
        const dialect = capability.split(':')[1];
        const endpoint = loopback(process.env.CODENAVI_SQL_URL);
        const token = process.env.CODENAVI_SQL_TOKEN;
        const runtimeDigest = dialect === 'mysql'
            ? process.env.CODENAVI_MYSQL_IMAGE_DIGEST : process.env.CODENAVI_SQL_IMAGE_DIGEST;
        if (!/^sha256:[a-f0-9]{64}$/.test(runtimeDigest ?? '')) throw new Error('SQL image digest is required');
        const adapter = createSqlExecutor({ endpoint, token, dialect, runtimeDigest, evidenceRef: 'local-spring' });
        if (probeOnly) {
            const probe = await fetch(endpoint + '/healthz', {
                headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(12000),
            });
            if (!probe.ok) throw new Error('SQL worker failed readiness probe');
            const live = (await probe.json()).capabilities?.[dialect];
            if (!live?.available || !live.image?.endsWith('@' + runtimeDigest)) {
                throw new Error('SQL dialect or pinned image unavailable');
            }
        }
        return { execute: adapter.execute };
    }
    const endpoint = loopback(process.env.GO_JUDGE_URL);
    const isAlgorithm = capability.startsWith('stdin_stdout:');
    const client = isAlgorithm ? new GoJudgeClient(endpoint) : new GoJudgePatternClient(endpoint);
    let port;
    try {
        await client.inspect();
        port = client.port(await checkLocalSandbox(client));
    } catch (error) {
        await client.close();
        throw error;
    }
    return {
        execute: isAlgorithm ? createAlgorithmExecutor(port) : createPatternExecutor({ port }),
        close: () => client.close(),
    };
}

function makeJob(task, manifest) {
    const { mode, runtimeId, purpose, revisionId, source, customInput } = task.jobPayload;
    if (manifest.mode !== mode || !manifest.runtimes.includes(runtimeId) || !['run', 'submit'].includes(purpose) ||
        typeof source !== 'string' || customInput != null || !/^[a-f0-9-]{36}$/.test(revisionId ?? '')) {
        throw new Error('unsupported local judge task');
    }
    return {
        recordId: sha256(task.recordId).slice(0, 24),
        attemptId: sha256(task.taskId + '/' + task.attempt),
        domainId: task.domainId, generation: task.generation, leaseToken: task.leaseHash, sequence: 1,
        mode, runtimeId, purpose, source, revisionId,
        execution: buildExecutionSpec(domain, manifest, purpose),
    };
}

function projectResult(job, result) {
    const { verdict } = result;
    if (!['AC', 'WA', 'CE', 'RE', 'TLE', 'MLE', 'OLE', 'SE'].includes(verdict)) {
        throw new Error('unexpected judge verdict');
    }
    const reason = result.reasonCode ?? result.reason;
    const reasonCode = /^[A-Z0-9_]{1,80}$/.test(reason ?? '') ? reason : verdict;
    if (reasonCode.includes('CLEANUP')) throw new Error('judge cleanup was not confirmed');
    const publicResult = { reasonCode };
    for (const key of ['passed', 'total', 'timeMs', 'memoryKiB']) {
        if (Number.isFinite(result[key]) && result[key] >= 0) publicResult[key] = result[key];
    }
    return {
        revisionId: job.revisionId, verdict, publicResult, privateResult: {},
        ...(job.purpose === 'submit' && Number.isInteger(result.stars) && result.stars >= 0 && result.stars <= 3
            ? { stars: result.stars } : {}),
    };
}

async function main() {
    const [action, capability] = process.argv.slice(2);
    const profile = profiles.get(capability);
    if (!profile || !['probe', 'execute'].includes(action)) throw new Error('unsupported local capability');
    if (action === 'probe') {
        const engine = await openEngine(capability, true);
        await engine.close?.();
        return;
    }
    const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
    const abort = new AbortController();
    input.once('close', () => abort.abort());
    try {
        const line = await Promise.race([
            once(input, 'line').then(([value]) => value),
            once(input, 'close').then(() => { throw new Error('adapter input closed'); }),
        ]);
        const task = JSON.parse(line);
        const payload = task.jobPayload;
        if (!payload || capability !== payload.mode + ':' + payload.runtimeId) {
            throw new Error('Spring gave this worker a mismatched capability');
        }
        const manifest = await publishedManifest(profile, payload.manifestDigest);
        const job = makeJob(task, manifest);
        // Free editing is an explicit local worker option. Never resolve a
        // runner or a manifest from user-supplied paths, even with this option.
        const fixtures = [manifest.referenceSolutions?.[job.runtimeId], ...(manifest.mutantSolutions?.[job.runtimeId] ?? [])];
        if (Buffer.byteLength(job.source, 'utf8') > manifest.limits.maxSourceBytes) {
            process.stdout.write(JSON.stringify(projectResult(job, { verdict: 'CE', reasonCode: 'SOURCE_TOO_LARGE' })) + '\n');
            return;
        }
        if (process.env.CODENAVI_LOCAL_FREE_SOURCE !== '1' && !fixtures.includes(job.source)) {
            process.stdout.write(JSON.stringify(projectResult(job, { verdict: 'SE', reasonCode: 'LOCAL_FIXTURE_ONLY' })) + '\n');
            return;
        }
        abort.signal.throwIfAborted();
        const engine = await openEngine(capability, false);
        let result;
        try {
            result = await engine.execute(job, abort.signal);
        } finally {
            await engine.close?.();
        }
        abort.signal.throwIfAborted();
        process.stdout.write(JSON.stringify(projectResult(job, result)) + '\n');
    } finally {
        input.close();
        process.stdin.pause();
    }
}

main().catch((error) => {
    const message = error instanceof Error ? error.message : 'local judge engine failed';
    process.stderr.write(`spring-judge-engine: ${message}\n`);
    process.exitCode = 1;
});
