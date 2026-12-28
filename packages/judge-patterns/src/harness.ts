import { randomBytes } from 'node:crypto';
import type { Purpose } from '@codenavi/contracts';
import type {
    CppDriverSnippet,
    DesignPatternSpec,
    HarnessPlan,
    JavaDriverSnippet,
    PatternRuntime,
} from './types.ts';
import { buildCppDriver, normalizeCppSnippet } from './harness-cpp-driver.ts';
import { buildPythonDriver } from './harness-python-driver.ts';
import { buildJavaDriver, normalizeJavaSnippet } from './harness-java-driver.ts';
import { buildJsDriver } from './harness-js-driver.ts';
import { parseHarnessOutput } from './harness-output-parser.ts';
import type { ParsedHarnessResult } from './harness-output-parser.ts';

export { parseHarnessOutput };
export type { ParsedHarnessResult };

export function buildPatternHarness(
    spec: DesignPatternSpec,
    runtime: PatternRuntime,
    source: string,
    purpose: Purpose = 'submit',
): HarnessPlan {
    if (typeof source !== 'string' || !source.length || source.includes('\u0000')) {
        throw new Error('Invalid pattern source');
    }
    const nonce = randomBytes(16).toString('hex');
    const includePhaseC = purpose !== 'run';
    const expectedCounts = {
        phaseA: Math.max(1, spec.phases.phaseA.totalCount || 1),
        phaseB: Math.max(1, spec.phases.phaseB.totalCount || 1),
        phaseC: Math.max(1, spec.phases.phaseC?.totalCount || 1),
    };
    const expectedPhases: Array<'A' | 'B' | 'C'> = includePhaseC ? ['A', 'B', 'C'] : ['A', 'B'];

    const rawA = spec.phases.phaseA.driver?.[runtime] ?? spec.phases.phaseA.harness?.[runtime];
    const rawB = spec.phases.phaseB.driver?.[runtime] ?? spec.phases.phaseB.harness?.[runtime];
    const rawC = includePhaseC
        ? (spec.phases.phaseC?.harness?.[runtime] ?? spec.ocpProbeHarnesses?.[runtime] ?? spec.phases.phaseC?.driver?.[runtime])
        : undefined;

    if (!rawA || !rawB || (includePhaseC && !rawC)) {
        throw new Error(`Missing pattern driver for runtime=${runtime}, includePhaseC=${includePhaseC}`);
    }

    if (runtime === 'cpp') {
        const driver = buildCppDriver(
            normalizeCppSnippet(rawA as string | CppDriverSnippet),
            normalizeCppSnippet(rawB as string | CppDriverSnippet),
            includePhaseC ? normalizeCppSnippet(rawC as string | CppDriverSnippet) : null,
            expectedCounts,
        );
        return {
            version: 'codenavi-patterns-harness/1',
            runtime,
            nonce,
            purpose,
            files: { 'submission.cpp': source, 'driver.cpp': driver },
            sourceFile: 'submission.cpp',
            driverFile: 'driver.cpp',
            entrypoint: 'program',
            compileArgv: ['/usr/bin/g++', '-std=c++17', '-O2', '-pipe', '-o', 'program', 'driver.cpp'],
            runArgv: ['./program'],
            expectedPhases,
        };
    }

    if (runtime === 'python') {
        const driver = buildPythonDriver(
            String(rawA),
            String(rawB),
            includePhaseC ? String(rawC) : null,
            expectedCounts,
        );
        return {
            version: 'codenavi-patterns-harness/1',
            runtime,
            nonce,
            purpose,
            files: { 'submission.py': source, 'driver.py': driver },
            sourceFile: 'submission.py',
            driverFile: 'driver.py',
            entrypoint: 'driver.py',
            runArgv: ['/usr/bin/python3', '-I', 'driver.py'],
            expectedPhases,
        };
    }

    if (runtime === 'java') {
        const driver = buildJavaDriver(
            normalizeJavaSnippet(rawA as string | JavaDriverSnippet),
            normalizeJavaSnippet(rawB as string | JavaDriverSnippet),
            includePhaseC ? normalizeJavaSnippet(rawC as string | JavaDriverSnippet) : null,
            expectedCounts,
        );
        const compileSh = '#!/bin/sh\nset -eu\n/usr/bin/javac -encoding UTF-8 Driver.java Solution.java\n/usr/bin/jar -J-Djava.io.tmpdir=. --create --file program.jar --main-class Driver ./*.class\n';
        return {
            version: 'codenavi-patterns-harness/1',
            runtime,
            nonce,
            purpose,
            files: { 'Solution.java': source, 'Driver.java': driver, 'compile.sh': compileSh },
            sourceFile: 'Solution.java',
            driverFile: 'Driver.java',
            entrypoint: 'program.jar',
            compileArgv: ['/bin/sh', 'compile.sh'],
            runArgv: ['/usr/bin/java', '-XX:+UseSerialGC', '-Xmx256m', '-jar', 'program.jar'],
            expectedPhases,
        };
    }

    const driver = buildJsDriver(
        String(rawA),
        String(rawB),
        includePhaseC ? String(rawC) : null,
        expectedCounts,
    );
    return {
        version: 'codenavi-patterns-harness/1',
        runtime,
        nonce,
        purpose,
        files: { 'submission.cjs': source, 'driver.cjs': driver },
        sourceFile: 'submission.cjs',
        driverFile: 'driver.cjs',
        entrypoint: 'driver.cjs',
        runArgv: ['/usr/bin/node', 'driver.cjs'],
        expectedPhases,
    };
}
