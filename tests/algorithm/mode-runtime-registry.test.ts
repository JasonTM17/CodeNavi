import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { validateRuntimeAttestation } from '../../apps/api/src/executors/algorithm/executor-attestation.ts';

const require = createRequire(import.meta.url);
const root = resolve(import.meta.dirname, '../..');
const contracts = require(join(root, 'packages/contracts/index.cjs'));
const domain = require(join(root, 'apps/api/src/domain/validation.cjs'));

const { MODE_RUNTIMES, EXECUTION_MODES, RUNTIMES, ALGORITHM_MODES } = contracts;
const { runtimesForMode, assertModeRuntimePair, algorithmModeRuntimePairs, ContractError } = contracts;

const ALGORITHM_RUNTIMES = ['cpp', 'python', 'java', 'javascript'];
const ALGORITHM_MODE_ORDER = ['stdin_stdout', 'function', 'class_sequence'];
const EVIDENCE_KINDS = ['reference', 'mutant'];
// A candidate contract version that declares a runtime for stdin/stdout only.
const STDIN_ONLY_RUNTIME = 'stdin_only_fixture';
const CANDIDATE_TABLE = Object.freeze({
    ...MODE_RUNTIMES,
    stdin_stdout: Object.freeze([...MODE_RUNTIMES.stdin_stdout, STDIN_ONLY_RUNTIME]),
});

const isMismatch = (error: any) => error instanceof ContractError && error.code === 'RUNTIME_MODE_MISMATCH';

function manifest({ mode, runtimes }: { mode: string; runtimes: string[] }) {
    return {
        contractVersion: 1,
        title: 'Cộng hai số',
        statement: { vi: 'Tính tổng hai số nguyên.', en: 'Add two integers.' },
        mode,
        runtimes,
        difficulty: 'easy',
        tags: ['arithmetic'],
        limits: { cpuMs: 1000, wallMs: 2000, memoryMb: 128, pids: 16, outputBytes: 100000, compileMs: 10000, maxSourceBytes: 10000 },
        algorithm: mode === 'stdin_stdout'
            ? { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } }
            : {
                  version: 1,
                  mode: 'function',
                  invocation: { kind: 'function', functionName: 'add' },
                  parameters: [{ name: 'a', type: 'int32' }, { name: 'b', type: 'int32' }],
                  returns: 'int32',
                  comparison: { kind: 'exact' },
              },
        samples: mode === 'stdin_stdout' ? [{ input: '1 2', expected: '3' }] : [{ input: [1, 2], expected: 3 }],
        testcases: mode === 'stdin_stdout'
            ? [{ id: 'private-1', input: '2 3', expected: '5', hidden: true }]
            : [{ id: 'private-1', input: [2, 3], expected: 5, hidden: true }],
        starterCode: Object.fromEntries(runtimes.map((runtime) => [runtime, '# write a solution'])),
        referenceSolutions: Object.fromEntries(runtimes.map((runtime) => [runtime, 'print(0)'])),
        mutantSolutions: Object.fromEntries(runtimes.map((runtime) => [runtime, ['print(1)']])),
        provenance: { author: 'CodeNavi', license: 'CC-BY-4.0', origin: 'original' },
    };
}

test('the canonical table keeps exactly the twelve algorithm mode-runtime pairs', () => {
    assert.equal(Object.isFrozen(MODE_RUNTIMES), true);
    assert.deepEqual([...EXECUTION_MODES], Object.keys(MODE_RUNTIMES), 'the table must declare every execution mode and nothing extra');
    assert.deepEqual([...RUNTIMES], ['cpp', 'python', 'java', 'javascript', 'postgresql', 'mysql', 'sysdesign_sim']);
    for (const mode of [...ALGORITHM_MODE_ORDER, 'design_pattern']) {
        assert.equal(Object.isFrozen(MODE_RUNTIMES[mode]), true);
        assert.deepEqual([...MODE_RUNTIMES[mode]], ALGORITHM_RUNTIMES, `${mode} must map to the four algorithm runtimes`);
    }
    assert.deepEqual([...MODE_RUNTIMES.sql_query], ['postgresql', 'mysql']);
    assert.deepEqual([...MODE_RUNTIMES.system_design], ['sysdesign_sim']);
    assert.throws(() => MODE_RUNTIMES.stdin_stdout.push('c'), TypeError, 'the table cannot grow at runtime');
    assert.throws(() => {
        MODE_RUNTIMES.sql_query = ['cpp'];
    }, TypeError, 'the table cannot be reassigned at runtime');

    const pairs = algorithmModeRuntimePairs();
    assert.equal(Object.isFrozen(pairs), true);
    assert.ok(pairs.every((pair) => Object.isFrozen(pair)));
    assert.equal(pairs.length, 12);
    assert.deepEqual(
        pairs.map((pair) => `${pair.mode}:${pair.runtime}`),
        ALGORITHM_MODE_ORDER.flatMap((mode) => ALGORITHM_RUNTIMES.map((runtime) => `${mode}:${runtime}`)),
        'registration order is the documented four-runtime order for each mode',
    );
    assert.deepEqual([...ALGORITHM_MODES], ALGORITHM_MODE_ORDER);
});

test('every undeclared mode-runtime pair fails with the contract error code', () => {
    for (const [mode, runtime] of [
        ['stdin_stdout', 'postgresql'],
        ['function', 'mysql'],
        ['class_sequence', 'sysdesign_sim'],
        ['sql_query', 'cpp'],
        ['sql_query', 'javascript'],
        ['system_design', 'python'],
        ['design_pattern', 'postgresql'],
        ['stdin_stdout', 'c'],
        ['function', 'c'],
        ['class_sequence', 'c'],
        ['stdin_stdout', 'CPP'],
        ['function', ''],
        ['function', 'python '],
        ['function', undefined],
    ]) {
        assert.throws(() => assertModeRuntimePair(mode, runtime), isMismatch, `${mode}:${runtime} must be rejected`);
    }
    assert.throws(() => runtimesForMode('assignment'), (error: any) => error.code === 'UNKNOWN_MODE');
    assert.throws(() => assertModeRuntimePair('assignment', 'cpp'), (error: any) => error.code === 'UNKNOWN_MODE');
    assert.throws(() => runtimesForMode('function', { sql_query: ['postgresql'] }), (error: any) => error.code === 'UNKNOWN_MODE');
    assert.throws(
        () => runtimesForMode('function', { function: ['python', 'python'] }),
        (error: any) => error.code === 'INVALID_MODE_RUNTIMES',
    );
    for (const [mode, runtime] of [
        ['stdin_stdout', 'cpp'],
        ['function', 'python'],
        ['class_sequence', 'java'],
        ['design_pattern', 'javascript'],
        ['sql_query', 'mysql'],
        ['system_design', 'sysdesign_sim'],
    ]) {
        assertModeRuntimePair(mode, runtime);
    }
});

test('a runtime declared for stdin_stdout only registers for stdin_stdout', () => {
    assert.ok(runtimesForMode('stdin_stdout', CANDIDATE_TABLE).includes(STDIN_ONLY_RUNTIME));
    assertModeRuntimePair('stdin_stdout', STDIN_ONLY_RUNTIME, CANDIDATE_TABLE);
    for (const mode of ['function', 'class_sequence', 'design_pattern']) {
        assert.ok(!runtimesForMode(mode, CANDIDATE_TABLE).includes(STDIN_ONLY_RUNTIME));
        assert.throws(
            () => assertModeRuntimePair(mode, STDIN_ONLY_RUNTIME, CANDIDATE_TABLE),
            isMismatch,
            `${STDIN_ONLY_RUNTIME} must not be scored for ${mode}`,
        );
    }
    // The executor registration loop consumes this exact derivation, so a
    // stdin-only runtime yields one registration instead of three.
    const candidatePairs = algorithmModeRuntimePairs(CANDIDATE_TABLE);
    assert.equal(candidatePairs.length, 13);
    assert.deepEqual(
        candidatePairs.filter((pair: any) => pair.runtime === STDIN_ONLY_RUNTIME).map((pair: any) => `${pair.mode}:${pair.runtime}`),
        [`stdin_stdout:${STDIN_ONLY_RUNTIME}`],
    );
    // The published table the server registers today never gains the fixture.
    assert.equal(algorithmModeRuntimePairs().filter((pair: any) => pair.runtime === STDIN_ONLY_RUNTIME).length, 0);
    assert.throws(() => assertModeRuntimePair('stdin_stdout', STDIN_ONLY_RUNTIME), isMismatch);
});

test('the contracts schema, TypeScript declarations and the frozen table agree', () => {
    const schema = JSON.parse(readFileSync(join(root, 'packages/contracts/schema/protocol-v1.schema.json'), 'utf8'));
    const schemaModes: string[] = schema.$defs.mode.enum;
    const schemaRuntimes: string[] = schema.$defs.runtime.enum;
    assert.deepEqual(Object.keys(MODE_RUNTIMES), schemaModes, 'the table must declare exactly the schema modes');
    for (const mode of schemaModes) {
        for (const runtime of MODE_RUNTIMES[mode]) {
            assert.ok(schemaRuntimes.includes(runtime), `${runtime} must be a schema runtime for ${mode}`);
        }
    }
    const declarations = readFileSync(join(root, 'packages/contracts/index.d.ts'), 'utf8');
    const union = (name: string) => {
        const match = new RegExp(`export type ${name} = (.*?);`).exec(declarations);
        assert.ok(match, `index.d.ts must declare ${name}`);
        return [...match[1].matchAll(/'([^']+)'/g)].map((item) => item[1]);
    };
    assert.deepEqual(union('ExecutionMode'), schemaModes, 'the declared execution modes must equal the schema enum');
    assert.deepEqual(union('RuntimeId'), schemaRuntimes, 'the declared runtime ids must equal the schema enum');
    for (const runtimes of Object.values(MODE_RUNTIMES)) {
        for (const runtime of runtimes) assert.ok(union('RuntimeId').includes(runtime));
    }
    assert.match(
        declarations,
        /MODE_RUNTIMES: Readonly<Record<ExecutionMode, readonly RuntimeId\[\]>>/,
        'the table type must be pinned to the declared unions',
    );
});

test('manifest validation reads the same table and keeps the RUNTIME_MODE_MISMATCH code', () => {
    const accepted = domain.validateManifest(manifest({ mode: 'function', runtimes: ['python', 'cpp'] }));
    assert.deepEqual(accepted.runtimes, ['python', 'cpp']);
    const stdio = domain.validateManifest(manifest({ mode: 'stdin_stdout', runtimes: ['python'] }));
    assert.deepEqual(stdio.runtimes, ['python']);
    for (const declared of [
        { mode: 'function', runtimes: ['python', 'postgresql'] },
        { mode: 'function', runtimes: ['sysdesign_sim'] },
        { mode: 'stdin_stdout', runtimes: ['mysql'] },
        { mode: 'class_sequence', runtimes: ['cpp', 'sysdesign_sim'] },
    ]) {
        assert.throws(
            () => domain.validateManifest(manifest(declared)),
            (error: any) => error.code === 'RUNTIME_MODE_MISMATCH',
            `${declared.mode} must reject ${declared.runtimes.join(',')} with the unchanged error code`,
        );
    }
});

test('the thirty-two catalog problems declare only table pairs', () => {
    const base = join(root, 'content/problems/algorithms');
    const folders = readdirSync(base).filter((name) => /^\d\d-/.test(name));
    assert.equal(folders.length, 32);
    let declaredPairs = 0;
    for (const folder of folders) {
        const problem = JSON.parse(readFileSync(join(base, folder, 'problem.json'), 'utf8'));
        assert.ok(ALGORITHM_MODE_ORDER.includes(problem.mode), `${folder} must use an algorithm mode`);
        assert.deepEqual([...problem.runtimes].sort(), [...ALGORITHM_RUNTIMES].sort(), `${folder} must declare the four algorithm runtimes`);
        for (const runtime of problem.runtimes) {
            assertModeRuntimePair(problem.mode, runtime);
            declaredPairs++;
        }
    }
    assert.equal(declaredPairs, 128);
});

const COMMIT = 'a'.repeat(40);
const DIGEST = `sha256:${'b'.repeat(64)}`;
const evidenceCell = (runtime: string, mode: string, kind: string, extra: Record<string, unknown> = {}) => ({
    runtime,
    mode,
    kind,
    status: 'pass',
    testcases: 2,
    ...extra,
});
const customCell = (runtime: string, mode: string) => ({
    runtime,
    mode,
    status: 'pass',
    executions: 2,
    completedWithoutOracle: true,
    wrongAnswerUngraded: true,
});
function baselineEvidence(pairs: ReadonlyArray<{ readonly mode: string; readonly runtime: string }> = algorithmModeRuntimePairs()) {
    return {
        gate: 'P04_ALGORITHM_MATRIX',
        status: 'pass',
        dirty: false,
        commit: COMMIT,
        runtimeImageDigest: DIGEST,
        harnessVersion: 'codenavi-harness/1',
        contractVersion: 1,
        cancellation: { status: 'pass', acknowledged: true, elapsedMs: 100 },
        resources: { status: 'pass' },
        sandbox: { seccomp: true, fixSymlinkEscape: true },
        runs: pairs.flatMap((pair) => EVIDENCE_KINDS.map((kind) => evidenceCell(pair.runtime, pair.mode, kind))),
    };
}
function verify(data: any, config: any = {}, table?: any) {
    const bytes = Buffer.from(JSON.stringify(data));
    return validateRuntimeAttestation(
        bytes,
        {
            runtimeImageDigest: DIGEST,
            sourceCommit: COMMIT,
            evidenceSha256: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
            ...config,
        },
        table,
    );
}

test('attestation certifies only complete cells from the declared table', () => {
    const evidence = baselineEvidence();
    assert.equal(evidence.runs.length, 24);
    assert.equal(verify(evidence).customRunVerified, false);
    const mutations: Array<[string, (data: any) => void]> = [
        ['a stdin-only runtime claiming function', (data) => data.runs.push(evidenceCell(STDIN_ONLY_RUNTIME, 'function', 'reference'))],
        ['a stdin-only runtime claiming class_sequence', (data) => data.runs.push(evidenceCell(STDIN_ONLY_RUNTIME, 'class_sequence', 'mutant'))],
        ['a pair outside the table', (data) => {
            data.runs[0] = evidenceCell('postgresql', data.runs[0].mode, data.runs[0].kind);
        }],
        ['a non-algorithm mode pair', (data) => data.runs.push(evidenceCell('cpp', 'system_design', 'reference'))],
        ['a missing pair', (data) => {
            data.runs.splice(data.runs.findIndex((run: any) => run.runtime === 'cpp' && run.mode === 'function'), 2);
        }],
        ['an undeclared kind', (data) => data.runs.push(evidenceCell('python', 'function', 'soak'))],
    ];
    for (const [label, mutate] of mutations) {
        const invalid = structuredClone(evidence);
        mutate(invalid);
        assert.throws(() => verify(invalid), `attestation must reject ${label}`);
    }
});

test('repeated run cells are per-solution evidence, not duplicate certification', () => {
    // Two mutants of one problem+runtime emit the same {problem,title,runtime,
    // mode,kind,testcases,status} cell because the mutant index is not recorded,
    // so predicate-based duplicate detection would reject a real report.
    const perProblem = baselineEvidence();
    perProblem.runs = algorithmModeRuntimePairs().flatMap((pair: any) =>
        ['01-warehouse-totals', '08-first-threshold'].flatMap((problem) =>
            EVIDENCE_KINDS.map((kind) => evidenceCell(pair.runtime, pair.mode, kind, { problem, testcases: 3 })),
        ),
    );
    const repeated = structuredClone(perProblem);
    repeated.runs.push({ ...repeated.runs[0] }, { ...repeated.runs[0] }, { ...repeated.runs[0] });
    assert.equal(verify(repeated).customRunVerified, false);
    const generator = readFileSync(new URL('./live-matrix.ts', import.meta.url), 'utf8');
    assert.equal((generator.match(/cells\.push\(/g) ?? []).length, 1, 'custom Run cells are emitted once per runtime, not per mutant');
    assert.match(generator, /manifest\.mutantSolutions\[runtime\]\[0\]/, 'custom Run samples a single mutant per runtime');
});

test('custom Run requires exactly one cell per declared pair', () => {
    const pairs = algorithmModeRuntimePairs();
    const evidence: any = baselineEvidence();
    evidence.customRun = {
        version: 'codenavi-custom-run/1',
        status: 'pass',
        cells: pairs.map((pair) => customCell(pair.runtime, pair.mode)),
    };
    assert.equal(evidence.customRun.cells.length, 12);
    assert.equal(verify(evidence).customRunVerified, true);
    const duplicate = structuredClone(evidence);
    duplicate.customRun.cells[1] = { ...duplicate.customRun.cells[0] };
    assert.throws(() => verify(duplicate), /Custom Run matrix has an uncertified cell/);
    const short = structuredClone(evidence);
    short.customRun.cells.pop();
    assert.throws(() => verify(short), /Custom Run evidence is incomplete/);
});

test('a thirteen-pair contract version is certificable and demands the C cell', () => {
    const cTable = Object.freeze({
        ...MODE_RUNTIMES,
        stdin_stdout: Object.freeze([...MODE_RUNTIMES.stdin_stdout, 'c']),
    });
    const pairs = algorithmModeRuntimePairs(cTable);
    assert.equal(pairs.length, 13);
    assert.deepEqual(pairs.filter((pair: any) => pair.runtime === 'c').map((pair: any) => pair.mode), ['stdin_stdout']);
    assert.deepEqual([...cTable.design_pattern], [...MODE_RUNTIMES.design_pattern], 'design_pattern is unaffected by the C pair');
    const evidence: any = baselineEvidence(pairs);
    assert.equal(evidence.runs.length, 26);
    evidence.customRun = {
        version: 'codenavi-custom-run/1',
        status: 'pass',
        cells: pairs.map((pair) => customCell(pair.runtime, pair.mode)),
    };
    assert.equal(evidence.customRun.cells.length, 13);
    assert.equal(verify(evidence, {}, cTable).customRunVerified, true, 'a thirteen-pair certificate is accepted');
    const withoutC = structuredClone(evidence);
    withoutC.customRun.cells = withoutC.customRun.cells.filter((cell: any) => !(cell.runtime === 'c' && cell.mode === 'stdin_stdout'));
    assert.equal(withoutC.customRun.cells.length, 12);
    assert.throws(() => verify(withoutC, {}, cTable), /Custom Run/);
    // The published table never silently gains C: without the pinned version the
    // same report is rejected, which is the "old app refuses new IDs" rule.
    assert.throws(() => verify(evidence), /undeclared certification cell/);
    assert.throws(() => verify(evidence, {}, MODE_RUNTIMES), /undeclared certification cell/);
    // A complete twelve-pair version still certifies with the canonical table.
    const twelve: any = baselineEvidence();
    twelve.customRun = {
        version: 'codenavi-custom-run/1',
        status: 'pass',
        cells: twelve.runs.filter((run: any) => run.kind === 'reference').map((run: any) => customCell(run.runtime, run.mode)),
    };
    assert.equal(verify(twelve).customRunVerified, true);
});

test('production call sites never pass a pinned table', () => {
    const executor = readFileSync(new URL('../../apps/api/src/executors/algorithm/executor.ts', import.meta.url), 'utf8');
    const registration = readFileSync(new URL('../../apps/api/src/executors/algorithm/registration.ts', import.meta.url), 'utf8');
    const attestation = readFileSync(new URL('../../apps/api/src/executors/algorithm/executor-attestation.ts', import.meta.url), 'utf8');
    assert.equal((registration.match(/algorithmModeRuntimePairs\(\)/g) ?? []).length, 2, 'declaration and registration call pass no table');
    assert.equal((registration.match(/algorithmModeRuntimePairs\([^)]/g) ?? []).length, 0, 'registration.ts must never pass a table');
    assert.equal((executor.match(/algorithmModeRuntimePairs/g) ?? []).length, 0, 'executor.ts must not reach the contracts table directly');
    assert.match(registration, /validateRuntimeAttestation\(readFileSync\(config\.attestationFile\), \{/);
    assert.match(registration, /runtimeImageDigest: config\.runtimeImageDigest,\s*\}\);/, 'certification receives no third argument');
    assert.match(attestation, /algorithmModeRuntimePairs\(table\)/, 'attestation forwards only the pinned replay version');
});
