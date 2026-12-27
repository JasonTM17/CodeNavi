/** Real sandbox gate. No mocks and no host execution of contestant/reference code. */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import {
    checkStructured,
    generateHarness,
    parseBoundedJSON,
    stringifyWire,
    validateInput,
} from '../../packages/judge-algorithm/src/index.ts';
import {
    GoJudgeClient,
    createAlgorithmExecutor,
    SandboxExecutionError,
} from '../../apps/api/src/executors/algorithm-executor.ts';
import type { ExecutionLimits } from '../../apps/api/src/executors/algorithm-executor.ts';
import {
    describeScope,
    describeScopeLabel,
    listProblemFolders,
    selectProblemFolders,
} from './matrix-scope.ts';
import type { MatrixScopeRun } from './matrix-scope.ts';

const require = createRequire(import.meta.url);
// The scored runtime set is derived from the same versioned contracts table
// that manifest validation, registration and attestation read. There is no
// second runtime declaration here, so a future stdin/stdout-only id is scored
// exactly where the table declares it.
const contracts = require('../../packages/contracts/index.cjs') as {
    runtimesForMode(mode: string): readonly string[];
    algorithmModeRuntimePairs(): ReadonlyArray<{ readonly mode: string; readonly runtime: string }>;
};
const MODE_RUNTIME_SEPARATOR = ':';

/** Runtimes the problem declares, ordered by the contracts table. */
function runtimesForManifest(manifest: any): string[] {
    const declared = new Set<string>(Array.isArray(manifest.runtimes) ? manifest.runtimes : []);
    const allowed = new Set(contracts.runtimesForMode(manifest.mode));
    for (const runtime of declared) {
        if (!allowed.has(runtime)) {
            throw new Error(`${manifest.title || 'manifest'}: ${runtime} is not a declared ${manifest.mode} runtime`);
        }
    }
    return [...contracts.runtimesForMode(manifest.mode)].filter((runtime) => declared.has(runtime));
}

const endpoint = process.env.GO_JUDGE_URL;
if (!endpoint) {
    console.error('BLOCKED: GO_JUDGE_URL must identify an isolated Linux go-judge v1.14.0 with the runtimes the selected problems declare. No judge verdict has been fabricated.');
    process.exit(2);
}
const outputPath = resolve(process.env.CODENAVI_ALGORITHM_EVIDENCE || '/tmp/codenavi-algorithm-evidence.json');
const gitOutput = (args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const sourceCommit = process.env.CODENAVI_SOURCE_COMMIT || gitOutput(['rev-parse', 'HEAD']);
const worktreeDirty = process.env.CODENAVI_WORKTREE_DIRTY !== undefined
    ? process.env.CODENAVI_WORKTREE_DIRTY === '1'
    : gitOutput(['status', '--porcelain']) !== '';
const report: any = {
    gate: 'P04_ALGORITHM_MATRIX',
    status: 'running',
    timestamp: new Date().toISOString(),
    commit: sourceCommit,
    dirty: worktreeDirty,
    command: 'node tests/algorithm/live-matrix.ts',
    runs: [],
    harnessVersion: 'codenavi-harness/1',
    contractVersion: 1,
    runtimeImageDigest: process.env.CODENAVI_RUNTIME_IMAGE_DIGEST || null,
    limitations: ['This gate exercises the sandbox/codec/checker boundary. Platform storage, RBAC, queue fencing and UI need separate integration gates.'],
};
const client = new GoJudgeClient(endpoint);
const controller = new AbortController();
const limits: ExecutionLimits = { cpuMs: 2000, wallMs: 6000, memoryMb: 512, pids: 64, outputBytes: 1048576, compileMs: 20000, maxSourceBytes: 262144 };
const customExecutor = createAlgorithmExecutor(client.port({ cancellationVerified: true, resourceLimitsVerified: true, customRunVerified: true }));
let selectedProblems: string[] = [];
const selectedManifests = new Map<string, any>();
const selectedRuntimes = new Map<string, string[]>();
const scopeRuntimeIds = new Set<string>();
const fullScan = process.argv.includes('--all') || process.env.CODENAVI_ALGORITHM_ALL === '1';

async function verifySolution(manifest: any, runtime: any, source: string, kind: string, problem: string) {
    const artifact = await client.compile(generateHarness(manifest.algorithm, runtime, source), manifest.limits, controller.signal);
    let rejected = false;
    let executed = 0;
    try {
        for (const testcase of manifest.testcases) {
            const input = validateInput(manifest.algorithm, testcase.input);
            const wire = manifest.mode === 'stdin_stdout' ? input : stringifyWire(input, manifest.algorithm.limits);
            const actual = await client.run(artifact, wire, manifest.limits, controller.signal);
            const checked =
                actual.verdict === 'OK'
                    ? checkStructured(manifest.algorithm, input, manifest.mode === 'stdin_stdout' ? actual.stdout : actual.actual || '', testcase.expected)
                    : { verdict: actual.verdict, reason: `SANDBOX_${actual.verdict}` };
            executed++;
            if (kind === 'reference') assert.equal(checked.verdict, 'AC', `${manifest.title}/${runtime}/${testcase.id}: ${checked.reason}`);
            else if (checked.verdict === 'SE' || checked.verdict === 'CE') throw new Error('Mutant must fail for its answer behavior, not infrastructure or compilation');
            else if (checked.verdict !== 'AC') rejected = true;
        }
        if (kind === 'mutant') assert.ok(rejected, `${manifest.title}/${runtime}: test suite did not reject its mutant`);
        report.runs.push({ problem, title: manifest.title, runtime, mode: manifest.mode, kind, testcases: executed, status: 'pass' });
        console.log(`PASS ${runtime}/${manifest.mode} ${kind}: ${manifest.title}`);
    } finally {
        await client.dispose(artifact);
    }
}

async function rawPython(source: string, expectedVerdict: string, custom: Partial<ExecutionLimits> = {}, expectedOutput?: string) {
    const spec = { version: 1, mode: 'stdin_stdout', comparison: { kind: 'exact' } } as const;
    const actualLimits = { ...limits, ...custom };
    const result = await customExecutor(
        { purpose: 'run', mode: 'stdin_stdout', runtimeId: 'python', source, execution: { algorithm: spec, limits: actualLimits, runKind: 'custom', customInput: '' } },
        controller.signal,
    );
    assert.equal(result.verdict, expectedVerdict === 'OK' ? null : expectedVerdict);
    assert.ok('executionStatus' in result);
    assert.equal(result.executionStatus, expectedVerdict === 'OK' ? 'completed' : 'failed');
    if (expectedOutput !== undefined) {
        assert.ok('runOutput' in result);
        assert.equal(result.runOutput.stdout.truncated, false);
        assert.equal(result.runOutput.stdout.text, expectedOutput);
    }
}

async function verifyCustomMatrix(root: string) {
    const cells: any[] = [];
    for (const folder of ['01-warehouse-totals', '08-first-threshold', '17-bounded-cache']) {
        const manifest = JSON.parse(readFileSync(resolve(root, folder, 'problem.json'), 'utf8'));
        const sample = manifest.samples[0];
        for (const runtime of runtimesForManifest(manifest)) {
            for (const kind of ['reference', 'mutant']) {
                const source = kind === 'reference' ? manifest.referenceSolutions[runtime] : manifest.mutantSolutions[runtime][0];
                const result = await customExecutor(
                    {
                        purpose: 'run',
                        mode: manifest.mode,
                        runtimeId: runtime,
                        source,
                        execution: { algorithm: manifest.algorithm, limits: manifest.limits, runKind: 'custom', customInput: sample.input },
                    },
                    controller.signal,
                );
                assert.equal(result.verdict, null, 'Custom execution must never fabricate a correctness verdict');
                assert.ok('executionStatus' in result && result.executionStatus === 'completed' && 'runOutput' in result);
                assert.ok(!('passed' in result) && !('total' in result));
                assert.equal(result.runOutput.stdout.truncated, false);
                if (manifest.mode !== 'stdin_stdout') assert.equal(result.runOutput.result?.truncated, false);
                const actual =
                    manifest.mode === 'stdin_stdout'
                        ? result.runOutput.stdout.text
                        : stringifyWire({ protocol: 1, ...(parseBoundedJSON(result.runOutput.result!.text) as object) });
                assert.equal(checkStructured(manifest.algorithm, sample.input, actual, sample.expected).verdict, kind === 'reference' ? 'AC' : 'WA');
            }
            cells.push({ runtime, mode: manifest.mode, status: 'pass', executions: 2, completedWithoutOracle: true, wrongAnswerUngraded: true });
            console.log(`PASS ${runtime}/${manifest.mode} custom Run: reference and wrong value remain ungraded`);
        }
    }
    // Attestation requires exactly one custom cell per declared pair, so the
    // gate must prove it covered every pair of the contracts table instead of
    // failing later at boot with an opaque certificate error.
    const covered = new Set(cells.map((cell) => `${cell.mode}${MODE_RUNTIME_SEPARATOR}${cell.runtime}`));
    const missing = contracts.algorithmModeRuntimePairs().filter((pair) => !covered.has(`${pair.mode}${MODE_RUNTIME_SEPARATOR}${pair.runtime}`));
    if (missing.length) {
        throw new Error(`Custom Run matrix must cover every declared pair: ${missing.map((pair) => `${pair.mode}${MODE_RUNTIME_SEPARATOR}${pair.runtime}`).join(', ')}`);
    }
    if (cells.length !== covered.size) throw new Error('Custom Run matrix repeats a declared pair');
    report.customRun = { version: 'codenavi-custom-run/1', status: 'pass', cells };
}

async function workerRunning(): Promise<number> {
    const url = process.env.GO_JUDGE_METRICS_URL || `${client.endpoint}/metrics`;
    const response = await fetch(url, { signal: AbortSignal.timeout(3000), redirect: 'error' });
    if (!response.ok) throw new Error('Cancellation gate requires metrics from this isolated go-judge instance');
    const match = /^go_judge_worker_running_count(?:\{[^}]*\})?\s+(\d+)/m.exec(await response.text());
    if (!match) throw new Error('go_judge_worker_running_count is missing');
    return Number(match[1]);
}

async function verifyCancellation() {
    assert.equal(await workerRunning(), 0, 'Use a dedicated disposable gate instance');
    const signal = new AbortController();
    const spec = { version: 1, mode: 'stdin_stdout', comparison: { kind: 'exact' } } as const;
    const longLimits = { ...limits, cpuMs: 10000, wallMs: 30000 };
    let executionError: unknown;
    const running = customExecutor(
        {
            purpose: 'run',
            mode: 'stdin_stdout',
            runtimeId: 'python',
            source: 'import time\ntime.sleep(25)\n',
            execution: { algorithm: spec, limits: longLimits, runKind: 'custom', customInput: '' },
        },
        signal.signal,
    ).catch((error) => {
        executionError = error;
    });
    try {
        const until = Date.now() + 5000;
        while ((await workerRunning()) === 0 && Date.now() < until) await delay(50);
        assert.equal(await workerRunning(), 1, 'The guest must be running before cancellation');
        const cancelReason = new Error('Controlled acceptance cancellation');
        const canceledAt = Date.now();
        const deadline = canceledAt + 5000;
        signal.abort(cancelReason);
        await running;
        assert.equal(executionError, cancelReason);
        assert.ok(Date.now() < deadline);
        while ((await workerRunning()) !== 0 && Date.now() < deadline) await delay(50);
        assert.equal(await workerRunning(), 0);
        const elapsedMs = Date.now() - canceledAt;
        assert.ok(elapsedMs < 5000);
        report.cancellation = { status: 'pass', acknowledged: true, elapsedMs };
    } finally {
        signal.abort();
        await running;
    }
}

try {
    const root = resolve('content/problems/algorithms');
    selectedProblems = selectProblemFolders(listProblemFolders(readdirSync(root)), fullScan);
    for (const folder of selectedProblems) {
        const manifest = JSON.parse(readFileSync(resolve(root, folder, 'problem.json'), 'utf8'));
        const runtimes = runtimesForManifest(manifest);
        selectedManifests.set(folder, manifest);
        selectedRuntimes.set(folder, runtimes);
        for (const runtime of runtimes) scopeRuntimeIds.add(runtime);
    }
    report.scope = describeScopeLabel(fullScan, selectedProblems.length, scopeRuntimeIds.size);
    report.sandbox = await client.inspect();
    for (const [folder, manifest] of selectedManifests) {
        for (const runtime of selectedRuntimes.get(folder)!) {
            await verifySolution(manifest, runtime, manifest.referenceSolutions[runtime], 'reference', folder);
            for (const mutant of manifest.mutantSolutions[runtime]) await verifySolution(manifest, runtime, mutant, 'mutant', folder);
        }
    }
    await verifyCustomMatrix(root);
    await rawPython('while True: pass\n', 'TLE', { cpuMs: 200, wallMs: 3000 });
    await rawPython('import time\ntime.sleep(3)\n', 'TLE', { cpuMs: 200, wallMs: 250 });
    await rawPython('print("x"*10000000)\n', 'OLE', { outputBytes: 65536 });
    await rawPython('a=[bytearray(1024*1024) for _ in range(1000)]\n', 'MLE', { memoryMb: 64 });
    await rawPython('raise ValueError("PRIVATE_TEST_MARKER")\n', 'RE');
    await rawPython('import os\nassert set(os.environ).issubset({"PATH","LANG","LC_ALL","PYTHONHASHSEED","LC_CTYPE"})\nprint("clean")\n', 'OK', {}, 'clean\n');
    await rawPython('import socket\ntry:\n socket.create_connection(("1.1.1.1",53),timeout=0.3)\n print("network-open")\nexcept OSError:\n print("blocked")\n', 'OK', {}, 'blocked\n');
    await rawPython('open("job-marker","w").write("private")\n', 'OK');
    await rawPython('import os\nprint("isolated" if not os.path.exists("job-marker") else "leak")\n', 'OK', {}, 'isolated\n');
    await verifyCancellation();
    report.resources = { status: 'pass', tested: ['cpu-timeout', 'wall-timeout', 'memory', 'output', 'exception', 'environment', 'egress', 'case-reset'] };
    report.status = 'pass';
} catch (error) {
    report.status = 'fail';
    report.failure = error instanceof SandboxExecutionError ? { code: error.verdict, reason: 'SANDBOX_EXECUTION' } : { code: 'GATE_FAILURE', reason: String((error as Error).message).slice(0, 1000) };
    console.error(`FAIL: ${report.failure.reason}`);
    process.exitCode = 1;
} finally {
    controller.abort();
    try {
        await client.close();
    } catch {
        report.status = 'fail';
        report.cleanup = 'failed';
        process.exitCode = 1;
    }
    const expectedPairs = selectedProblems.reduce(
        (sum, folder) => sum + (selectedRuntimes.get(folder)?.length ?? 0),
        0,
    );
    const scope = describeScope(selectedProblems, report.runs as MatrixScopeRun[], scopeRuntimeIds.size, report.status !== 'pass');
    // Pair accounting is per selected manifest because the contracts table may
    // declare a runtime for one mode only (for example stdin_stdout/c). The
    // helper's single runtime count cannot express that, so the exact expected
    // pairs are applied here instead of assuming a uniform count.
    scope.expectedPairs = expectedPairs;
    scope.missingPairs = Math.max(0, expectedPairs - scope.executedPairs);
    scope.reason = report.status !== 'pass' ? 'gate-failed' : scope.missingPairs > 0 ? 'pairs-missing' : 'complete';
    report.scopeDetail = scope;
    if (scope.missingPairs > 0) {
        console.error(`FAIL: incomplete matrix scope: ${scope.missingPairs} of ${scope.expectedPairs} problem/runtime pairs missing (${scope.reason})`);
        process.exitCode = 1;
        if (report.status === 'pass') {
            report.status = 'fail';
            report.failure = { code: 'SCOPE_INCOMPLETE', reason: `${scope.missingPairs}/${scope.expectedPairs} problem/runtime pairs missing` };
        }
    }
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`Evidence: ${outputPath}`);
}
