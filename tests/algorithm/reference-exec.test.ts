import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import {
    checkStructured,
    generateHarness,
    stringifyWire,
    validateAlgorithmSpec,
} from '../../packages/judge-algorithm/src/index.ts';

/**
 * End-to-end execution verification for all authored algorithm problems across
 * JavaScript and Python using the exact `generateHarness` contract files.
 * Proves every reference solution scores AC on every testcase (including hidden
 * boundary/int64 cases) and every mutant fails on at least one testcase.
 */

const BASE = new URL('../../content/problems/algorithms/', import.meta.url);
const FOLDERS = readdirSync(BASE).filter((name) => /^\d\d-/.test(name)).sort();
const VENV_PY = resolve('workers/sql/.venv/Scripts/python.exe');
const PYTHON = existsSync(VENV_PY) ? VENV_PY : 'python';

function runCase(dir: string, runtime: 'python' | 'javascript', spec: any, plan: any, input: any) {
    const isStdio = spec.mode === 'stdin_stdout';
    const stdin = isStdio ? String(input) : stringifyWire(input);
    const cmd = runtime === 'python' ? PYTHON : process.execPath;
    const args = runtime === 'python' ? ['-I', plan.entrypoint] : [plan.entrypoint];
    const res = spawnSync(cmd, args, {
        cwd: dir,
        input: stdin,
        encoding: 'utf8',
        timeout: 10_000,
    });
    if (res.status !== 0) {
        return { ok: false, stderr: res.stderr || res.error?.message || `exit ${res.status}`, actual: '' };
    }
    if (plan.resultFile) {
        const resultPath = join(dir, plan.resultFile);
        if (!existsSync(resultPath)) {
            return { ok: false, stderr: 'Missing result.json', actual: '' };
        }
        return { ok: true, stderr: '', actual: readFileSync(resultPath, 'utf8') };
    }
    return { ok: true, stderr: '', actual: res.stdout };
}

function materializeHarness(plan: any): string {
    const dir = mkdtempSync(join(tmpdir(), 'codenavi-algoverify-'));
    for (const [name, content] of Object.entries(plan.files)) {
        writeFileSync(join(dir, name), String(content), 'utf8');
    }
    return dir;
}

for (const folder of FOLDERS) {
    test(`${folder}: JS and Python references pass all cases and mutants fail`, () => {
        const manifest = JSON.parse(readFileSync(new URL(`${folder}/problem.json`, BASE), 'utf8'));
        const spec = validateAlgorithmSpec(manifest.algorithm);

        for (const runtime of ['javascript', 'python'] as const) {
            const refPlan = generateHarness(spec, runtime, manifest.referenceSolutions[runtime]);
            const refDir = materializeHarness(refPlan);
            try {
                for (const tc of manifest.testcases) {
                    const out = runCase(refDir, runtime, spec, refPlan, tc.input);
                    assert.equal(out.ok, true, `${folder} ${runtime} ref ${tc.id} crashed: ${out.stderr}`);
                    const verdict = checkStructured(spec, tc.input, out.actual, tc.expected);
                    assert.equal(
                        verdict.verdict,
                        'AC',
                        `${folder} ${runtime} ref ${tc.id} expected AC, got ${verdict.verdict} (${verdict.reasonCode ?? ''}) actual=${out.actual.slice(0, 200)}`,
                    );
                }
            } finally {
                rmSync(refDir, { recursive: true, force: true });
            }

            const mutantSource = manifest.mutantSolutions[runtime]?.[0];
            assert.ok(mutantSource, `${folder} ${runtime} missing mutant`);
            const mutPlan = generateHarness(spec, runtime, mutantSource);
            const mutDir = materializeHarness(mutPlan);
            try {
                let failed = false;
                for (const tc of manifest.testcases) {
                    const out = runCase(mutDir, runtime, spec, mutPlan, tc.input);
                    if (!out.ok) {
                        failed = true;
                        break;
                    }
                    const verdict = checkStructured(spec, tc.input, out.actual, tc.expected);
                    if (verdict.verdict !== 'AC') {
                        failed = true;
                        break;
                    }
                }
                assert.equal(failed, true, `${folder} ${runtime} mutant unexpectedly passed every testcase`);
            } finally {
                rmSync(mutDir, { recursive: true, force: true });
            }
        }
    });
}
