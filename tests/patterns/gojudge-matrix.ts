import assert from 'node:assert/strict';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createPatternExecutor, GoJudgePatternClient } from '@codenavi/patterns';
import { PATTERN_RUNTIMES } from '../../packages/judge-patterns/src/types.ts';

const root = process.env.CODENAVI_REPO_ROOT || process.cwd();
const patternRoot = join(root, 'content/problems/design-patterns');
const endpoint = process.env.GO_JUDGE_URL;
const evidencePath = process.env.CODENAVI_PATTERN_EVIDENCE || join(root, '.codenavi/certificates/pattern-evidence.json');
const runtimeImageDigest = process.env.CODENAVI_RUNTIME_IMAGE_DIGEST || '';
const sourceCommit = process.env.CODENAVI_SOURCE_COMMIT || git(['rev-parse', 'HEAD']);
const dirty = process.env.CODENAVI_WORKTREE_DIRTY
    ? process.env.CODENAVI_WORKTREE_DIRTY !== '0'
    : git(['status', '--porcelain']).length > 0;
const parallelism = Math.max(1, Math.min(6, Number(process.env.CODENAVI_PATTERN_MATRIX_WORKERS || 4)));
const dryRun = process.env.CODENAVI_PATTERN_MATRIX_DRY_RUN === '1';

function git(args: string[]): string {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

function loadProblems() {
    return readdirSync(patternRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && /^\d\d-/.test(entry.name))
        .map((entry) => ({ id: entry.name, manifest: JSON.parse(readFileSync(join(patternRoot, entry.name, 'problem.json'), 'utf8')) }))
        .sort((a, b) => a.id.localeCompare(b.id));
}

async function mapLimit<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
    const results: R[] = new Array(items.length);
    let index = 0;
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (index < items.length) {
            const current = index;
            index += 1;
            results[current] = await worker(items[current]);
        }
    }));
    return results;
}

function jobFor(manifest: any, runtimeId: string, source: string, purpose: 'run' | 'submit') {
    return {
        mode: 'design_pattern' as const,
        runtimeId,
        source,
        purpose,
        execution: {
            designPattern: JSON.parse(JSON.stringify(manifest.designPattern)),
            limits: manifest.limits,
            testcases: manifest.testcases,
        },
    };
}

function compactResult(result: any) {
    return {
        verdict: result.verdict,
        reasonCode: result.reasonCode,
        passed: result.passed,
        total: result.total,
        timeMs: result.timeMs,
        memoryKiB: result.memoryKiB,
    };
}

async function main() {
    const started = performance.now();
    assert.match(endpoint || '', /^https?:\/\//, 'GO_JUDGE_URL must be an isolated sandbox endpoint');
    if (!dryRun) {
        assert.match(sourceCommit, /^[0-9a-f]{40}$/, 'exact source commit required');
        assert.equal(dirty, false, 'worktree must be clean for certified evidence');
        assert.match(runtimeImageDigest, /^sha256:[0-9a-f]{64}$/, 'runtime image digest required');
    }

    const client = new GoJudgePatternClient(endpoint!);
    let pairResults: any[] = [];
    let resources: any = { status: 'pending', cases: [] };
    let cancellation: any = { status: 'pending', preDispatch: 'pending', inFlight: 'pending', artifactsAfter: -1 };
    let sandbox: any = {};
    let summary = { referenceSubmitAC: 0, referenceRunAC: 0, mutantsWA: 0 };
    try {
        sandbox = await client.inspect();
        assert.match(String(sandbox.buildVersion), /(?:^|\s|\/)v?1\.14\.0(?:$|\s|[+-])/, 'unexpected GoJudge build');
        assert.ok(sandbox.controllers.includes('memory') && sandbox.controllers.includes('pids'), 'incomplete cgroup controllers');
        assert.equal(sandbox.seccomp, true, 'seccomp evidence is required');
        assert.equal(sandbox.fixSymlinkEscape, true, 'symlink-escape fix evidence is required');

        const execute = createPatternExecutor({ port: client.port({ cancellationVerified: true, resourceLimitsVerified: true }) });
        const problems = loadProblems();
        assert.equal(problems.length, 15, 'certified catalog must contain exactly 15 design-pattern problems');
        const pairs = problems.flatMap((problem) => PATTERN_RUNTIMES.map((runtimeId) => ({ problem, runtimeId })));
        assert.equal(pairs.length, 60, 'certified matrix must contain 60 problem/runtime pairs');

        pairResults = await mapLimit(pairs, parallelism, async ({ problem, runtimeId }) => {
            const { manifest } = problem;
            try {
                assert.deepEqual([...manifest.runtimes].sort(), [...PATTERN_RUNTIMES].sort(), `${problem.id}: incomplete runtime set`);
                for (const runtime of PATTERN_RUNTIMES) {
                    assert.equal(typeof manifest.referenceSolutions[runtime], 'string', `${problem.id}: missing ${runtime} reference`);
                    assert.equal(manifest.mutantSolutions[runtime].length, 2, `${problem.id}: expected two ${runtime} mutants`);
                }
                const referenceSubmit = await execute(jobFor(manifest, runtimeId, manifest.referenceSolutions[runtimeId], 'submit'));
                assert.equal(referenceSubmit.verdict, 'AC', `${problem.id}/${runtimeId} reference submit: ${referenceSubmit.verdict}/${referenceSubmit.reasonCode}`);
                const referenceRun = await execute(jobFor(manifest, runtimeId, manifest.referenceSolutions[runtimeId], 'run'));
                assert.equal(referenceRun.verdict, 'AC', `${problem.id}/${runtimeId} reference run: ${referenceRun.verdict}/${referenceRun.reasonCode}`);
                const mutants = [];
                for (const [index, source] of manifest.mutantSolutions[runtimeId].entries()) {
                    const mutant = await execute(jobFor(manifest, runtimeId, source, 'submit'));
                    assert.equal(mutant.verdict, 'WA', `${problem.id}/${runtimeId} mutant ${index + 1}: ${mutant.verdict}/${mutant.reasonCode}`);
                    mutants.push(compactResult(mutant));
                }
                return { status: 'pass', problem: problem.id, runtimeId, referenceSubmit: compactResult(referenceSubmit), referenceRun: compactResult(referenceRun), mutants };
            } catch (error) {
                return { status: 'fail', problem: problem.id, runtimeId, error: error instanceof Error ? error.message.slice(0, 500) : 'unknown matrix error' };
            }
        });

        const failedPairs = pairResults.filter((entry) => entry.status !== 'pass');
        summary = {
            referenceSubmitAC: pairResults.filter((entry) => entry.referenceSubmit?.verdict === 'AC').length,
            referenceRunAC: pairResults.filter((entry) => entry.referenceRun?.verdict === 'AC').length,
            mutantsWA: pairResults.reduce((count, entry) => count + (entry.mutants || []).filter((mutant) => mutant.verdict === 'WA').length, 0),
        };
        assert.equal(failedPairs.length, 0, `matrix failures: ${failedPairs.map((entry) => `${entry.problem}/${entry.runtimeId}: ${entry.error}`).join(' | ').slice(0, 2000)}`);
        assert.equal(summary.referenceSubmitAC, 60);
        assert.equal(summary.referenceRunAC, 60);
        assert.equal(summary.mutantsWA, 120);
        assert.equal(client.trackedArtifactCount(), 0, 'catalog matrix leaked sandbox artifacts');

        const resourceManifest = problems.find((problem) => problem.id === '10-strategy-dynamic-pricing')!.manifest;
        const resourceCases = [
            ['python time limit is enforced', 'python', `${resourceManifest.referenceSolutions.python}\nwhile True:\n    pass\n`, 'TLE'],
            ['python memory limit is enforced', 'python', `${resourceManifest.referenceSolutions.python}\nx = [0] * (512 * 1024 * 1024)\n`, 'MLE'],
            ['python output limit is enforced', 'python', `${resourceManifest.referenceSolutions.python}\nprint("A" * (2 * 1024 * 1024))\n`, 'OLE'],
            ['python runtime failure is reported', 'python', `${resourceManifest.referenceSolutions.python}\nraise RuntimeError("boom")\n`, 'RE'],
            ['c++ compile failure is contained', 'cpp', `${resourceManifest.referenceSolutions.cpp}\nthis is not valid c++\n`, 'CE'],
        ] as const;
        for (const [name, runtimeId, source, expected] of resourceCases) {
            const result = await execute(jobFor(resourceManifest, runtimeId, source, 'submit'));
            assert.equal(result.verdict, expected, `${name}: ${result.verdict}/${result.reasonCode}`);
            resources.cases.push({ name, runtimeId, verdict: result.verdict, reasonCode: result.reasonCode });
            assert.equal(client.trackedArtifactCount(), 0, `${name} leaked sandbox artifacts`);
        }
        resources.status = 'pass';

        const preController = new AbortController();
        preController.abort(new Error('pre-dispatch cancellation'));
        await assert.rejects(
            execute(jobFor(resourceManifest, 'python', resourceManifest.referenceSolutions.python, 'submit'), preController.signal),
            /pre-dispatch cancellation|Canceled|Abort/,
        );
        cancellation.preDispatch = 'rejected';

        const flightController = new AbortController();
        const inFlight = execute(
            jobFor(resourceManifest, 'python', `${resourceManifest.referenceSolutions.python}\nwhile True:\n    pass\n`, 'submit'),
            flightController.signal,
        );
        setTimeout(() => flightController.abort(new Error('operator cancellation')), 500);
        await assert.rejects(inFlight, /operator cancellation|Canceled|Abort/);
        cancellation.inFlight = 'rejected';
        await new Promise((resolve) => setTimeout(resolve, 1000));
        cancellation.artifactsAfter = client.trackedArtifactCount();
        assert.equal(cancellation.artifactsAfter, 0, 'cancellation leaked sandbox artifacts');
        cancellation.status = 'pass';

        const evidence = {
            contractVersion: 1,
            gate: 'P04_PATTERN_MATRIX',
            status: 'pass',
            commit: sourceCommit,
            dirty,
            runtimeImageDigest,
            generatedAt: new Date().toISOString(),
            sandbox,
            catalog: { problems: problems.length, runtimes: PATTERN_RUNTIMES.length, parallelism, ...summary },
            runs: pairResults,
            resources,
            cancellation,
            timingMs: Math.round(performance.now() - started),
        };
        if (!dryRun) {
            await mkdir(dirname(evidencePath), { recursive: true });
            writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
        }
        console.log(JSON.stringify({ status: evidence.status, dryRun, ...summary, resourceCases: resources.cases.length, cancellation: cancellation.status, timingMs: evidence.timingMs }));
    } catch (error) {
        const evidence = {
            contractVersion: 1,
            gate: 'P04_PATTERN_MATRIX',
            status: 'fail',
            commit: sourceCommit,
            dirty,
            runtimeImageDigest,
            generatedAt: new Date().toISOString(),
            sandbox,
            catalog: { parallelism, ...summary },
            runs: pairResults,
            resources,
            cancellation,
            failure: error instanceof Error ? error.message.slice(0, 2000) : String(error),
            timingMs: Math.round(performance.now() - started),
        };
        if (!dryRun) {
            await mkdir(dirname(evidencePath), { recursive: true });
            writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
        }
        throw error;
    } finally {
        try { await client.close(); } catch { /* best-effort artifact reconciliation */ }
    }
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
