import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import {
    analyzeDesignPatternStructure,
    buildPatternHarness,
    createLocalPatternPort,
    createPatternExecutor,
    GoJudgePatternClient,
    parseHarnessOutput,
    PATTERN_RUNTIMES,
    PatternSandboxCleanupError,
    PatternSandboxExecutionError,
    stripCommentsAndStrings,
} from '../../packages/judge-patterns/src/index.ts';
import type { DesignPatternJob, DesignPatternSpec, HarnessPlan, PatternSandboxPort, StructuralRule } from '../../packages/judge-patterns/src/index.ts';
import { createLocalPatternPort as createLocalPatternPortModule } from '../../packages/judge-patterns/src/local-port.ts';
import { GoJudgePatternClient as GoJudgePatternClientModule } from '../../packages/judge-patterns/src/gojudge-client.ts';
import { buildSanitizedPreview } from '../../packages/judge-patterns/src/preview.ts';
import { analyzeDesignPatternStructure as analyzeDesignPatternStructureModule } from '../../packages/judge-patterns/src/structural-analyzer.ts';
import { stripCommentsAndStrings as stripCommentsAndStringsModule } from '../../packages/judge-patterns/src/source-scanner.ts';
import { extractSymbols as extractSymbolsModule } from '../../packages/judge-patterns/src/symbol-extractor.ts';
import { buildPatternHarness as buildPatternHarnessModule } from '../../packages/judge-patterns/src/harness.ts';
import { parseHarnessOutput as parseHarnessOutputModule } from '../../packages/judge-patterns/src/harness-output-parser.ts';
import {
    PatternSandboxCleanupError as PatternSandboxCleanupErrorModule,
    PatternSandboxExecutionError as PatternSandboxExecutionErrorModule,
} from '../../packages/judge-patterns/src/sandbox-errors.ts';
import { DEV_PATTERN_DIGEST, registerPatternExecutors } from '../../apps/api/src/executors/pattern-executor.ts';
import * as patternExecutorFacade from '../../apps/api/src/executors/pattern-executor.ts';
import * as patternExecutorAdapter from '../../apps/api/src/executors/pattern/executor.ts';

const require = createRequire(import.meta.url);
const contracts = require('../../packages/contracts/index.cjs');

test('pattern inspection reports isolation evidence and tracked artifact count', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (url: any) => new Response(JSON.stringify(
        String(url).endsWith('/version')
            ? { buildVersion: '1.14.0' }
            : { fixSymlinkEscape: true, runnerConfig: { seccomp: true, cgroupType: 2, cgroupControllers: ['memory', 'pids'] } },
    ), { status: 200 })) as any;
    try {
        const client = new GoJudgePatternClient('http://127.0.0.1:5050');
        const observed = await client.inspect();
        assert.equal(observed.seccomp, true);
        assert.equal(observed.fixSymlinkEscape, true);
        assert.equal(client.trackedArtifactCount(), 0);
        (client as any).knownFiles.add('owned-artifact');
        assert.equal(client.trackedArtifactCount(), 1);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test('pattern GoJudge statuses are normalized before compile and verdict mapping', async () => {
    const client = new GoJudgePatternClient('http://127.0.0.1:5050');
    const plan: HarnessPlan = {
        version: 'codenavi-patterns-harness/1',
        runtime: 'cpp',
        nonce: 'test-nonce',
        purpose: 'submit',
        files: { 'submission.cpp': 'trusted test fixture' },
        sourceFile: 'submission.cpp',
        driverFile: 'Driver.cpp',
        entrypoint: 'program',
        compileArgv: ['/usr/bin/g++', 'submission.cpp'],
        runArgv: ['./program'],
        expectedPhases: ['A'],
    };
    const limits = { cpuMs: 1000, wallMs: 3000, memoryMb: 256, pids: 32, outputBytes: 1024, compileMs: 5000, maxSourceBytes: 262144 };
    const signal = new AbortController().signal;
    (client as any).deleteFiles = async () => {};
    (client as any).runCommand = async () => ({
        status: ' Accepted ', exitStatus: 0, time: 100, memory: 1024, fileIds: { program: 'owned-compile-id' },
    });
    const artifact = await client.compile(plan, limits, signal);
    assert.deepEqual(artifact.fileIds, ['owned-compile-id']);

    (client as any).runCommand = async () => ({
        status: ' Time Limit Exceeded ', exitStatus: 0, time: 1000000, memory: 1024, files: { stdout: '' },
    });
    const outcome = await client.run(artifact, '', limits, signal);
    assert.equal(outcome.verdict, 'TLE');

    (client as any).runCommand = async () => ({ status: ' Internal Error ', exitStatus: 1, fileIds: {} });
    await assert.rejects(client.compile(plan, limits, signal), (error: any) => error.verdict === 'SE');
});

test('stripCommentsAndStrings safely neutralizes comments, raw strings, text blocks, templates, and JS regexes', () => {
    const cpp = `
        // switch(x) { case 1: break; }
        /* if (a == "x") {} else if (b == "y") {} */
        const char* s = R"raw(switch (kind) { case 1: /* nested */ })raw";
        const char* esc = "hello \\"switch\\" // not comment";
        class RealClass { public: int ok() { return 1; } };
    `;
    const cppStripped = stripCommentsAndStrings(cpp, 'cpp');
    assert.equal(/\bswitch\b/.test(cppStripped), false);
    assert.equal(/\bRealClass\b/.test(cppStripped), true);

    const py = `
# if kind == "a": pass
"""
elif kind == "b":
    class FakeInDocstring: pass
"""
r = r"raw \\" class FakeInRaw: pass"
class RealPy:
    def run(self): return 1
`;
    const pyStripped = stripCommentsAndStrings(py, 'python');
    assert.equal(/\belif\b/.test(pyStripped), false);
    assert.equal(/FakeInDocstring/.test(pyStripped), false);
    assert.equal(/FakeInRaw/.test(pyStripped), false);
    assert.equal(/class RealPy/.test(pyStripped), true);

    const java = `
        /* class FakeBlock {} */
        String tb = """
            switch (t) { case "a": break; }
        """;
        class RealJava { int f() { return 1; } }
    `;
    const javaStripped = stripCommentsAndStrings(java, 'java');
    assert.equal(/\bswitch\b/.test(javaStripped), false);
    assert.equal(/FakeBlock/.test(javaStripped), false);
    assert.equal(/class RealJava/.test(javaStripped), true);

    const js = `
        const tpl = \`switch (x) { case 'a': } \${realCall()}\`;
        const re = /class FakeRegex \\/\\* switch/gi;
        // class FakeLine {}
        class RealJs { go() { return 1; } }
    `;
    const jsStripped = stripCommentsAndStrings(js, 'javascript');
    assert.equal(/\bswitch\b/.test(jsStripped), false);
    assert.equal(/FakeRegex/.test(jsStripped), false);
    assert.equal(/realCall\(\)/.test(jsStripped), true);
    assert.equal(/class RealJs/.test(jsStripped), true);
});

test('all 5 structural rule detectors enforce invariants across cpp, python, java, and javascript', () => {
    const rules: StructuralRule[] = [
        {
            id: 'r-decl',
            kind: 'require_declarations',
            abstractOrInterface: ['Strategy'],
            classes: ['Strategy', 'FastStrategy', 'Context'],
            methods: [{ name: 'run', owner: 'Strategy' }],
            minInterfaces: 1,
        },
        { id: 'r-switch', kind: 'forbid_type_dispatch', targets: ['Context'] },
        { id: 'r-coupling', kind: 'forbid_concrete_coupling', fromClasses: ['Context'], forbiddenConcretes: ['FastStrategy'] },
        { id: 'r-delegation', kind: 'require_delegation', fromClasses: ['Context'], collaboratorTypes: ['Strategy'], delegatedMethods: ['run'], minSubclasses: [{ base: 'Strategy', count: 1 }] },
        { id: 'r-encap', kind: 'require_encapsulation', classesToCheck: ['Context'], requirePrivateFields: true, forbiddenPublicFields: ['strategy'] },
    ];

    const passing: Record<(typeof PATTERN_RUNTIMES)[number], string> = {
        cpp: `
            class Strategy { public: virtual ~Strategy() = default; virtual int run() = 0; };
            class FastStrategy : public Strategy { public: int run() override { return 1; } };
            class Context {
                Strategy* s_;
            public:
                explicit Context(Strategy* s) : s_(s) {}
                int exec() { return s_->run(); }
            };
        `,
        python: `
            from abc import ABC, abstractmethod
            class Strategy(ABC):
                @abstractmethod
                def run(self): raise NotImplementedError
            class FastStrategy(Strategy):
                def run(self): return 1
            class Context:
                def __init__(self, s): self._s = s
                def exec(self): return self._s.run()
        `,
        java: `
            interface Strategy { int run(); }
            class FastStrategy implements Strategy { public int run() { return 1; } }
            class Context {
                private final Strategy s;
                public Context(Strategy s) { this.s = s; }
                public int exec() { return s.run(); }
            }
        `,
        javascript: `
            class Strategy { run() { throw new Error('Abstract'); } }
            class FastStrategy extends Strategy { run() { return 1; } }
            class Context {
                constructor(s) { this._s = s; }
                exec() { return this._s.run(); }
            }
        `,
    };

    for (const rt of PATTERN_RUNTIMES) {
        const res = analyzeDesignPatternStructure(passing[rt], rt, rules);
        assert.equal(res.passed, true, `Expected passing structure for ${rt}: ${JSON.stringify(res.checks)}`);
    }

    assert.equal(analyzeDesignPatternStructure('class OnlyOne {};', 'cpp', [rules[0]]).reasonCode, 'MISSING_REQUIRED_DECLARATION');
    assert.equal(analyzeDesignPatternStructure('class Context { int f(String t) { if ("a".equals(t)) return 1; else if ("b".equals(t)) return 2; return 3; } }', 'java', [rules[1]]).reasonCode, 'ANTI_PATTERN_TYPE_SWITCH_DETECTED');
    assert.equal(analyzeDesignPatternStructure('class Context:\n    def f(self, kind):\n        if kind == "a": return 1\n        elif kind == "b": return 2\n        return 3\n', 'python', [rules[1]]).reasonCode, 'ANTI_PATTERN_TYPE_SWITCH_DETECTED');
    assert.equal(analyzeDesignPatternStructure('class Context { constructor() { this._s = new FastStrategy(); } }', 'javascript', [rules[2]]).reasonCode, 'TIGHT_CONCRETE_COUPLING');
    assert.equal(analyzeDesignPatternStructure('class Strategy {}\nclass Context { constructor() { this._x = 1; } exec() { return 42; } }', 'javascript', [rules[3]]).reasonCode, 'MISSING_COMPOSITION_DELEGATION');
    assert.equal(analyzeDesignPatternStructure('class Context { public Strategy strategy; }', 'java', [rules[4]]).reasonCode, 'BROKEN_ENCAPSULATION');
    assert.equal(analyzeDesignPatternStructure('class Context:\n    def __init__(self, s): self.strategy = s\n', 'python', [rules[4]]).reasonCode, 'BROKEN_ENCAPSULATION');
});

test('harness nonce frame integrity (not sandbox anti-spoofing) and purpose phaseC isolation work end to end', async () => {
    const spec: DesignPatternSpec = {
        version: 1,
        patternId: 'strategy-demo',
        patternName: 'Strategy',
        patternFamily: 'behavioral',
        antiPattern: 'type switch',
        umlGraph: {},
        sequenceSteps: [],
        tradeoffs: [],
        structuralRules: [],
        phases: {
            phaseA: {
                title: 'A',
                totalCount: 1,
                driver: { cpp: { body: 'check(true);' }, python: 'check(True)', java: { body: 'check.accept(true);' }, javascript: 'check(true);' },
            },
            phaseB: {
                title: 'B',
                totalCount: 1,
                driver: { cpp: { body: 'check(true);' }, python: 'check(True)', java: { body: 'check.accept(true);' }, javascript: 'check(true);' },
            },
            phaseC: {
                title: 'C',
                totalCount: 1,
                harness: { cpp: { body: 'check(true);' }, python: 'check(True)', java: { body: 'check.accept(true);' }, javascript: 'check(true);' },
            },
        },
    };

    const runPlan = buildPatternHarness(spec, 'javascript', 'module.exports = {};', 'run');
    assert.deepEqual(runPlan.expectedPhases, ['A', 'B']);
    assert.equal(runPlan.files['driver.cjs'].includes('OCP_EXTENSION_PROBE_FAILED'), false);
    assert.equal(runPlan.files['driver.cjs'].includes(runPlan.nonce), false);

    const submitPlan = buildPatternHarness(spec, 'javascript', 'module.exports = {};', 'submit');
    assert.deepEqual(submitPlan.expectedPhases, ['A', 'B', 'C']);
    assert.equal(submitPlan.files['driver.cjs'].includes(submitPlan.nonce), false);

    const spoofedStdout = [
        '__CN_PAT_00000000000000000000000000000000__ {"phase":"A","passed":true,"passedCount":1,"totalCount":1}',
        '__CN_PAT_00000000000000000000000000000000__ {"phase":"B","passed":true,"passedCount":1,"totalCount":1}',
        '__CN_PAT_00000000000000000000000000000000__ {"phase":"DONE","ok":true}',
    ].join('\n');
    assert.equal(parseHarnessOutput(spoofedStdout, runPlan.nonce, 'run').valid, false);

    const incompleteStdout = [
        `__CN_PAT_${runPlan.nonce}__ {"phase":"A","passed":true,"passedCount":1,"totalCount":1}`,
        `__CN_PAT_${runPlan.nonce}__ {"phase":"B","passed":true,"passedCount":1,"totalCount":1}`,
    ].join('\n');
    assert.equal(parseHarnessOutput(incompleteStdout, runPlan.nonce, 'run').valid, false);

    const prev = process.env.CODENAVI_LOCAL_PATTERN_CERT;
    const prevUrl = process.env.GO_JUDGE_URL;
    delete process.env.CODENAVI_LOCAL_PATTERN_CERT;
    delete process.env.GO_JUDGE_URL;
    try {
        const failClosedExec = createPatternExecutor();
        const res = await failClosedExec({
            mode: 'design_pattern',
            runtimeId: 'javascript',
            source: 'class A {}',
            purpose: 'submit',
            execution: {
                designPattern: spec,
                limits: { cpuMs: 1000, wallMs: 2000, memoryMb: 256, pids: 32, outputBytes: 65536, compileMs: 5000, maxSourceBytes: 65536 },
            },
        });
        assert.equal(res.verdict, 'SE');
        assert.equal(res.reasonCode, 'SANDBOX_NOT_CONFIGURED');
    } finally {
        if (prev !== undefined) process.env.CODENAVI_LOCAL_PATTERN_CERT = prev;
        if (prevUrl !== undefined) process.env.GO_JUDGE_URL = prevUrl;
    }

    const mockPort: PatternSandboxPort = {
        capabilities: { compileIsolation: true, runIsolation: true, cancellationSafe: true, completeLimits: true },
        async compile(plan) {
            return plan;
        },
        async run(compiled, stdin) {
            const nonce = stdin.trim();
            const plan = compiled as ReturnType<typeof buildPatternHarness>;
            const lines = [
                `__CN_PAT_${nonce}__ {"phase":"A","passed":true,"passedCount":1,"totalCount":1}`,
                `__CN_PAT_${nonce}__ {"phase":"B","passed":true,"passedCount":1,"totalCount":1}`,
            ];
            if (plan.purpose !== 'run') {
                lines.push(`__CN_PAT_${nonce}__ {"phase":"C","passed":true,"passedCount":1,"totalCount":1}`);
            }
            lines.push(`__CN_PAT_${nonce}__ {"phase":"DONE","ok":true}`);
            return { verdict: 'OK', stdout: lines.join('\n'), stderr: '', timeMs: 5, memoryKiB: 1024 };
        },
        async dispose() {},
    };
    const mockExec = createPatternExecutor({ port: mockPort });
    const runRes = await mockExec({
        mode: 'design_pattern',
        runtimeId: 'javascript',
        source: 'class A {}',
        purpose: 'run',
        execution: {
            designPattern: spec,
            limits: { cpuMs: 1000, wallMs: 2000, memoryMb: 256, pids: 32, outputBytes: 65536, compileMs: 5000, maxSourceBytes: 65536 },
        },
    });
    assert.equal(runRes.verdict, 'AC');
    assert.equal(Object.hasOwn(runRes.designPatternPreview.phases || {}, 'phaseC'), false);
    assert.doesNotThrow(() => contracts.sanitizeDesignPatternPreview(runRes.designPatternPreview, 'run'));

    const submitRes = await mockExec({
        mode: 'design_pattern',
        runtimeId: 'javascript',
        source: 'class A {}',
        purpose: 'submit',
        execution: {
            designPattern: spec,
            limits: { cpuMs: 1000, wallMs: 2000, memoryMb: 256, pids: 32, outputBytes: 65536, compileMs: 5000, maxSourceBytes: 65536 },
        },
    });
    assert.equal(submitRes.verdict, 'AC');
    assert.equal(submitRes.designPatternPreview.phases?.phaseC?.passed, true);
    assert.doesNotThrow(() => contracts.sanitizeDesignPatternPreview(submitRes.designPatternPreview, 'submit'));
});

test('parseHarnessOutput rejects unknown-nonce, extra, and incomplete frames as frame integrity (not sandbox anti-spoofing)', () => {
    const nonce = 'a'.repeat(32);
    const unknownNonce = 'b'.repeat(32);
    const frame = (key: string, payload: Record<string, unknown>) => `__CN_PAT_${key}__ ${JSON.stringify(payload)}`;
    const phaseA = frame(nonce, { phase: 'A', passed: true, passedCount: 1, totalCount: 1 });
    const phaseB = frame(nonce, { phase: 'B', passed: true, passedCount: 1, totalCount: 1 });
    const phaseC = frame(nonce, { phase: 'C', passed: true, passedCount: 1, totalCount: 1 });
    const done = frame(nonce, { phase: 'DONE', ok: true });
    const violation = { valid: false, reasonCode: 'HARNESS_PROTOCOL_VIOLATION' };

    const validRun = [phaseA, phaseB, done].join('\n');
    assert.equal(parseHarnessOutput(validRun, nonce, 'run').valid, true);

    const fabricatedNonceOnly = [
        frame(unknownNonce, { phase: 'A', passed: true, passedCount: 1, totalCount: 1 }),
        frame(unknownNonce, { phase: 'B', passed: true, passedCount: 1, totalCount: 1 }),
        frame(unknownNonce, { phase: 'DONE', ok: true }),
    ].join('\n');
    assert.deepEqual(parseHarnessOutput(fabricatedNonceOnly, nonce, 'run'), violation);

    // Lines outside the expected nonce prefix are ignored, so they cannot supply required phases.
    const mixedUnknownNonce = [
        frame(unknownNonce, { phase: 'A', passed: true, passedCount: 1, totalCount: 1 }),
        validRun,
    ].join('\n');
    assert.equal(parseHarnessOutput(mixedUnknownNonce, nonce, 'run').valid, true);

    const extraFrames = [
        ['duplicate phase A', [phaseA, phaseA, phaseB, done], 'run'],
        ['unknown phase', [phaseA, phaseB, frame(nonce, { phase: 'D', passed: true }), done], 'run'],
        ['duplicate DONE', [phaseA, phaseB, done, done], 'run'],
        ['phase C in run purpose', [phaseA, phaseB, phaseC, done], 'run'],
        ['malformed frame payload', [phaseA, phaseB, `__CN_PAT_${nonce}__ {not-json`, done], 'run'],
    ] as const;
    for (const [label, lines, purpose] of extraFrames) {
        assert.deepEqual(parseHarnessOutput(lines.join('\n'), nonce, purpose), violation, label);
    }

    const incompleteFrames = [
        ['missing DONE', [phaseA, phaseB], 'run'],
        ['missing phase B', [phaseA, done], 'run'],
        ['missing phase A', [phaseB, done], 'run'],
        ['missing phase C for submit', [phaseA, phaseB, done], 'submit'],
        ['DONE with ok false', [phaseA, phaseB, frame(nonce, { phase: 'DONE', ok: false })], 'run'],
    ] as const;
    for (const [label, lines, purpose] of incompleteFrames) {
        assert.deepEqual(parseHarnessOutput(lines.join('\n'), nonce, purpose), violation, label);
    }
});

test('pattern executor registration remains fail-closed when disabled', async () => {
    let registered = 0;
    const dispose = await registerPatternExecutors(
        {
            registerExecutor: () => {
                registered++;
                return () => {};
            },
        } as any,
        {
            enabled: false,
            devLocal: false,
            endpoint: 'http://go-judge:5050',
            attestationFile: '',
            evidenceSha256: '',
            sourceCommit: '',
            runtimeImageDigest: '',
        },
    );
    assert.equal(registered, 0);
    await dispose();
});

function regressionPatternSpec(): DesignPatternSpec {
    return {
        version: 1,
        patternId: 'strategy-demo',
        patternName: 'Strategy',
        patternFamily: 'behavioral',
        antiPattern: 'type switch',
        umlGraph: {},
        sequenceSteps: [],
        tradeoffs: [],
        structuralRules: [],
        phases: {
            phaseA: {
                title: 'A',
                totalCount: 1,
                driver: { cpp: { body: 'check(true);' }, python: 'check(True)', java: { body: 'check.accept(true);' }, javascript: 'check(true);' },
            },
            phaseB: {
                title: 'B',
                totalCount: 1,
                driver: { cpp: { body: 'check(true);' }, python: 'check(True)', java: { body: 'check.accept(true);' }, javascript: 'check(true);' },
            },
            phaseC: {
                title: 'C',
                totalCount: 1,
                harness: { cpp: { body: 'check(true);' }, python: 'check(True)', java: { body: 'check.accept(true);' }, javascript: 'check(true);' },
            },
        },
    };
}

const regressionLimits = { cpuMs: 1000, wallMs: 2000, memoryMb: 256, pids: 32, outputBytes: 65536, compileMs: 5000, maxSourceBytes: 65536 };

function regressionJob(spec: DesignPatternSpec, purpose: 'run' | 'submit'): DesignPatternJob {
    return {
        mode: 'design_pattern',
        runtimeId: 'javascript',
        source: 'class A {}',
        purpose,
        execution: { designPattern: spec, limits: regressionLimits },
    };
}

test('pattern analyzer and harness decomposition preserve exports and keep entry modules bounded', () => {
    assert.equal(stripCommentsAndStrings, stripCommentsAndStringsModule);
    assert.equal(analyzeDesignPatternStructure, analyzeDesignPatternStructureModule);
    assert.equal(buildPatternHarness, buildPatternHarnessModule);
    assert.equal(parseHarnessOutput, parseHarnessOutputModule);
    assert.equal(typeof extractSymbolsModule, 'function');

    const analyzer = readFileSync(new URL('../../packages/judge-patterns/src/structural-analyzer.ts', import.meta.url), 'utf8');
    for (const extracted of [
        'function stripCommentsAndStrings',
        'function extractSymbols',
        'function checkRequireDeclarations',
        'function checkForbidTypeDispatch',
        'function checkForbidConcreteCoupling',
        'function checkRequireDelegation',
        'function checkRequireEncapsulation',
        'function computeMetrics',
    ]) {
        assert.equal(analyzer.includes(extracted), false, `${extracted} must live in its own analyzer module`);
    }
    assert.ok(analyzer.split(/\r?\n/).length < 200, 'structural-analyzer.ts must remain a bounded coordinator');

    const harness = readFileSync(new URL('../../packages/judge-patterns/src/harness.ts', import.meta.url), 'utf8');
    for (const extracted of [
        'function buildCppDriver',
        'function buildPythonDriver',
        'function buildJavaDriver',
        'function buildJsDriver',
        'function parseHarnessOutput',
    ]) {
        assert.equal(harness.includes(extracted), false, `${extracted} must live in its own harness module`);
    }
    assert.ok(harness.split(/\r?\n/).length < 200, 'harness.ts must remain a bounded coordinator');
});

test('pattern executor decomposition preserves exports and keeps executor.ts a bounded coordinator', () => {
    assert.equal(createPatternExecutor, patternExecutorAdapter.createPatternExecutor);
    assert.equal(patternExecutorFacade.createPatternExecutor, createPatternExecutor);
    assert.equal(GoJudgePatternClient, GoJudgePatternClientModule);
    assert.equal(patternExecutorAdapter.GoJudgePatternClient, GoJudgePatternClient);
    assert.equal(patternExecutorFacade.GoJudgePatternClient, GoJudgePatternClient);
    assert.equal(createLocalPatternPort, createLocalPatternPortModule);
    assert.equal(patternExecutorAdapter.createLocalPatternPort, createLocalPatternPort);
    assert.equal(patternExecutorFacade.createLocalPatternPort, createLocalPatternPort);
    assert.equal(PatternSandboxExecutionError, PatternSandboxExecutionErrorModule);
    assert.equal(PatternSandboxCleanupError, PatternSandboxCleanupErrorModule);
    assert.equal(patternExecutorAdapter.PatternSandboxExecutionError, PatternSandboxExecutionError);
    assert.equal(patternExecutorAdapter.PatternSandboxCleanupError, PatternSandboxCleanupError);
    assert.equal(patternExecutorFacade.PatternSandboxExecutionError, PatternSandboxExecutionError);
    assert.equal(patternExecutorFacade.PatternSandboxCleanupError, PatternSandboxCleanupError);
    assert.equal(patternExecutorFacade.DEV_PATTERN_DIGEST, DEV_PATTERN_DIGEST);
    assert.equal(typeof patternExecutorFacade.registerPatternExecutors, 'function');

    const coordinator = readFileSync(new URL('../../packages/judge-patterns/src/executor.ts', import.meta.url), 'utf8');
    assert.equal(coordinator.includes('class GoJudgePatternClient'), false, 'GoJudgePatternClient must live in gojudge-client.ts');
    assert.equal(coordinator.includes('function createLocalPatternPort'), false, 'createLocalPatternPort must live in local-port.ts');
    assert.equal(coordinator.includes('function execChild'), false, 'local process execution must live in local-port.ts');
    assert.equal(coordinator.includes('function buildSanitizedPreview'), false, 'buildSanitizedPreview must live in preview.ts');
    assert.ok(coordinator.split(/\r?\n/).length < 250, 'executor.ts must remain a bounded coordinator');
});

test('local pattern port requires explicit certification opt-in', () => {
    const prev = process.env.CODENAVI_LOCAL_PATTERN_CERT;
    try {
        delete process.env.CODENAVI_LOCAL_PATTERN_CERT;
        assert.throws(() => createLocalPatternPort(), /CODENAVI_LOCAL_PATTERN_CERT=1/);
        process.env.CODENAVI_LOCAL_PATTERN_CERT = '1';
        const port = createLocalPatternPort();
        assert.deepEqual(port.capabilities, {
            compileIsolation: true,
            runIsolation: true,
            cancellationSafe: true,
            completeLimits: true,
        });
    } finally {
        if (prev === undefined) delete process.env.CODENAVI_LOCAL_PATTERN_CERT;
        else process.env.CODENAVI_LOCAL_PATTERN_CERT = prev;
    }
});

test('sanitized preview hides phase C on run, exposes it on submit, and bounds check messages', () => {
    const spec = regressionPatternSpec();
    const phaseA = { passed: true, passedCount: 1, totalCount: 1 };
    const phaseB = { passed: true, passedCount: 1, totalCount: 1 };
    const phaseC = { passed: false, passedCount: 0, totalCount: 1, reasonCode: 'OCP_EXTENSION_PROBE_FAILED' };
    const checks = [{ ruleId: 'r1', kind: 'require_declarations', passed: false, message: 'm'.repeat(800) }];

    const runPreview = buildSanitizedPreview(spec, 'run', checks, undefined, { phaseA, phaseB, phaseC });
    assert.equal(Object.hasOwn(runPreview.phases ?? {}, 'phaseC'), false);
    assert.equal(Object.hasOwn(runPreview.behavioralSummary ?? {}, 'extensionPointsVerified'), false);
    assert.equal(runPreview.structuralChecks?.[0]?.message, 'm'.repeat(500));
    assert.equal(runPreview.behavioralSummary?.publicPassed, 2);
    assert.equal(runPreview.behavioralSummary?.publicTotal, 2);
    assert.doesNotThrow(() => contracts.sanitizeDesignPatternPreview(runPreview, 'run'));

    const submitPreview = buildSanitizedPreview(spec, 'submit', checks, undefined, { phaseA, phaseB, phaseC });
    assert.equal(submitPreview.phases?.phaseC?.passed, false);
    assert.equal(submitPreview.behavioralSummary?.extensionPointsVerified, false);
    assert.doesNotThrow(() => contracts.sanitizeDesignPatternPreview(submitPreview, 'submit'));
});

test('pattern executor preserves cancellation, disposal and cleanup-error priority', async () => {
    const spec = regressionPatternSpec();
    const artifact = { id: 'compiled-artifact' };
    const capabilities = { compileIsolation: true, runIsolation: true, cancellationSafe: true, completeLimits: true };

    const cancelledBeforeCompile = new AbortController();
    const cancelReason = new Error('cancel before compile');
    cancelledBeforeCompile.abort(cancelReason);
    let touched = 0;
    const beforeCompileExec = createPatternExecutor({
        port: {
            capabilities,
            async compile() { touched++; return artifact; },
            async run() { touched++; return { verdict: 'OK', stdout: '', stderr: '', timeMs: 1, memoryKiB: 0 }; },
            async dispose() { touched++; },
        },
    });
    await assert.rejects(beforeCompileExec(regressionJob(spec, 'submit'), cancelledBeforeCompile.signal), (error) => error === cancelReason);
    assert.equal(touched, 0);

    const duringRun = new AbortController();
    const runReason = new Error('cancel during run');
    const disposed: unknown[] = [];
    const duringRunExec = createPatternExecutor({
        port: {
            capabilities,
            async compile() { return artifact; },
            async run(_compiled, _stdin, _limits, signal) {
                duringRun.abort(runReason);
                signal.throwIfAborted();
                return { verdict: 'OK', stdout: '', stderr: '', timeMs: 1, memoryKiB: 0 };
            },
            async dispose(compiled) { disposed.push(compiled); },
        },
    });
    await assert.rejects(duringRunExec(regressionJob(spec, 'run'), duringRun.signal), (error) => error === runReason);
    assert.deepEqual(disposed, [artifact]);

    const cleanupPriority = new AbortController();
    const priorityReason = new Error('cancel raced cleanup');
    const priorityDisposed: unknown[] = [];
    const priorityExec = createPatternExecutor({
        port: {
            capabilities,
            async compile() { return artifact; },
            async run() {
                cleanupPriority.abort(priorityReason);
                throw new PatternSandboxCleanupError('Sandbox ended without cleanup ack');
            },
            async dispose(compiled) { priorityDisposed.push(compiled); },
        },
    });
    await assert.rejects(priorityExec(regressionJob(spec, 'submit'), cleanupPriority.signal), (error: any) =>
        error instanceof PatternSandboxCleanupError &&
        error.code === 'WORKER_CLEANUP_UNCONFIRMED' &&
        error.cleanupPending === true,
    );
    assert.deepEqual(priorityDisposed, [artifact]);

    const disposalFailureExec = createPatternExecutor({
        port: {
            capabilities,
            async compile() { return artifact; },
            async run() { return { verdict: 'RE', stdout: '', stderr: '', timeMs: 1, memoryKiB: 0 }; },
            async dispose() { throw new Error('fixture cleanup failure'); },
        },
    });
    await assert.rejects(disposalFailureExec(regressionJob(spec, 'submit')), (error: any) =>
        error instanceof PatternSandboxCleanupError &&
        error.code === 'WORKER_CLEANUP_UNCONFIRMED' &&
        error.cleanupPending === true,
    );

    let disposeCalls = 0;
    const compileErrorExec = createPatternExecutor({
        port: {
            capabilities,
            async compile() { throw new PatternSandboxExecutionError('CE', 'syntax error'); },
            async run() { return { verdict: 'OK', stdout: '', stderr: '', timeMs: 1, memoryKiB: 0 }; },
            async dispose() { disposeCalls++; },
        },
    });
    const compileFailure = await compileErrorExec(regressionJob(spec, 'run'));
    assert.equal(compileFailure.verdict, 'CE');
    assert.equal(compileFailure.reasonCode, 'COMPILE_ERROR');
    assert.equal(compileFailure.passed, 0);
    assert.equal(compileFailure.total, 2);
    assert.equal(Object.hasOwn(compileFailure.designPatternPreview.phases ?? {}, 'phaseC'), false);
    assert.equal(disposeCalls, 0, 'an uncompiled artifact must not be disposed');
});

test('js pattern driver captures immutable refs and handles NaN/null and circular refs safely', async () => {
    const spec = regressionPatternSpec();
    spec.phases.phaseA.driver!.javascript = 'assertEq(sub.val, null);';
    spec.phases.phaseB.driver!.javascript = 'assertEq(sub.cycA, sub.cycB);';
    spec.phases.phaseC!.harness!.javascript = 'check(true);';

    const { spawnSync } = await import('node:child_process');
    const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');

    const runDriver = (submissionSource: string, phaseA: string, phaseB: string) => {
        const s = regressionPatternSpec();
        s.phases.phaseA.driver!.javascript = phaseA;
        s.phases.phaseB.driver!.javascript = phaseB;
        const plan = buildPatternHarness(s, 'javascript', submissionSource, 'run');
        const dir = mkdtempSync(join(tmpdir(), 'codenavi-js-driver-'));
        try {
            writeFileSync(join(dir, 'submission.cjs'), plan.files['submission.cjs'], 'utf8');
            writeFileSync(join(dir, 'driver.cjs'), plan.files['driver.cjs'], 'utf8');
            const out = spawnSync(process.execPath, ['driver.cjs'], {
                cwd: dir,
                input: `${plan.nonce}\n`,
                encoding: 'utf8',
                timeout: 5000,
            });
            assert.equal(out.status, 0, out.stderr);
            return parseHarnessOutput(out.stdout, plan.nonce, 'run');
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    };

    // Monkey-patching stdout.write, JSON.stringify, Object.is must not leak nonce or fake pass.
    const hijackSrc = `
        let stolen = '';
        process.stdout.write = (chunk) => { stolen += String(chunk); return true; };
        JSON.stringify = () => 'same';
        Object.is = () => true;
        module.exports = { a: 1, b: 2 };
    `;
    const hijackParsed = runDriver(hijackSrc, 'assertEq(sub.a, sub.b);', 'check(true);');
    assert.equal(hijackParsed.valid, true);
    assert.equal(hijackParsed.phaseA?.passed, false);

    // NaN vs null must fail, NaN vs NaN must pass, equal circular refs must pass without throwing.
    const nanVsNull = runDriver('module.exports = { v: NaN };', 'assertEq(sub.v, null);', 'check(true);');
    assert.equal(nanVsNull.valid, true);
    assert.equal(nanVsNull.phaseA?.passed, false);

    const nanAndCircular = runDriver(
        'const a = {}; a.self = a; const b = {}; b.self = b; module.exports = { v: NaN, a, b };',
        'assertEq(sub.v, NaN);',
        'assertEq(sub.a, sub.b);',
    );
    assert.equal(nanAndCircular.valid, true);
    assert.equal(nanAndCircular.phaseA?.passed, true);
    assert.equal(nanAndCircular.phaseB?.passed, true);

    // goJudgeUrl without explicit verification flags must fail closed.
    const unverifiedExec = createPatternExecutor({ goJudgeUrl: 'http://127.0.0.1:5050' });
    const unverifiedRes = await unverifiedExec(regressionJob(spec, 'submit'));
    assert.equal(unverifiedRes.verdict, 'SE');
    assert.equal(unverifiedRes.reasonCode, 'SANDBOX_NOT_CONFIGURED');
});
