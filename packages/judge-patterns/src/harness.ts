import { randomBytes } from 'node:crypto';
import type { DesignPatternPhasePreview, Purpose } from '@codenavi/contracts';
import type {
    CppDriverSnippet,
    DesignPatternSpec,
    HarnessPlan,
    JavaDriverSnippet,
    PatternRuntime,
} from './types.ts';

function normalizeCppSnippet(raw: string | CppDriverSnippet | undefined): CppDriverSnippet {
    if (!raw) return { decl: '', body: '' };
    if (typeof raw === 'string') return { decl: '', body: raw };
    return { decl: raw.decl || '', body: raw.body || '' };
}

function normalizeJavaSnippet(raw: string | JavaDriverSnippet | undefined): JavaDriverSnippet {
    if (!raw) return { decl: '', body: '' };
    if (typeof raw === 'string') return { decl: '', body: raw };
    return { decl: raw.decl || '', body: raw.body || '' };
}

function buildCppDriver(
    phaseA: CppDriverSnippet,
    phaseB: CppDriverSnippet,
    phaseC: CppDriverSnippet | null,
    expectedCounts: { phaseA: number; phaseB: number; phaseC: number },
): string {
    return `#include <algorithm>
#include <cassert>
#include <cmath>
#include <cstdint>
#include <functional>
#include <iostream>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <sstream>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <variant>
#include <vector>

#include "submission.cpp"

namespace __cn_rt {
struct PhaseState {
    int passed = 0;
    int total = 0;
    bool errored = false;
    void check(bool cond) {
        total++;
        if (cond) passed++;
    }
    template <typename A, typename B>
    void assertEq(const A& a, const B& b) {
        total++;
        if (a == b) passed++;
    }
};

inline void emit(const std::string& nonce, const std::string& phase, bool passed, int passedCount, int totalCount, const std::string& reasonCode) {
    std::cout << "__CN_PAT_" << nonce << "__ "
              << "{\\"phase\\":\\"" << phase << "\\",\\"passed\\":" << (passed ? "true" : "false")
              << ",\\"passedCount\\":" << passedCount << ",\\"totalCount\\":" << totalCount;
    if (!reasonCode.empty()) {
        std::cout << ",\\"reasonCode\\":\\"" << reasonCode << "\\"";
    }
    std::cout << "}\\n";
}
} // namespace __cn_rt

${phaseA.decl || ''}
${phaseB.decl || ''}
${phaseC?.decl || ''}

int main() {
    std::string __cn_nonce;
    if (!std::getline(std::cin, __cn_nonce)) return 2;
    while (!__cn_nonce.empty() && (__cn_nonce.back() == '\\r' || __cn_nonce.back() == '\\n' || __cn_nonce.back() == ' ')) {
        __cn_nonce.pop_back();
    }
    if (__cn_nonce.empty()) return 2;

    bool __cn_okA = false;
    {
        __cn_rt::PhaseState __st;
        auto check = [&](bool cond) { __st.check(cond); };
        auto assertEq = [&](const auto& a, const auto& b) { __st.assertEq(a, b); };
        (void)check; (void)assertEq;
        try {
${phaseA.body}
        } catch (...) {
            __st.errored = true;
        }
        int tot = __st.total > 0 ? __st.total : ${expectedCounts.phaseA};
        bool ok = !__st.errored && __st.total > 0 && __st.passed == __st.total;
        __cn_rt::emit(__cn_nonce, "A", ok, __st.passed, tot, ok ? "" : "FUNCTIONAL_PARITY_FAILED");
        __cn_okA = ok;
    }

    bool __cn_okB = false;
    if (__cn_okA) {
        __cn_rt::PhaseState __st;
        auto check = [&](bool cond) { __st.check(cond); };
        auto assertEq = [&](const auto& a, const auto& b) { __st.assertEq(a, b); };
        (void)check; (void)assertEq;
        try {
${phaseB.body}
        } catch (...) {
            __st.errored = true;
        }
        int tot = __st.total > 0 ? __st.total : ${expectedCounts.phaseB};
        bool ok = !__st.errored && __st.total > 0 && __st.passed == __st.total;
        __cn_rt::emit(__cn_nonce, "B", ok, __st.passed, tot, ok ? "" : "PATTERN_INVARIANT_FAILED");
        __cn_okB = ok;
    } else {
        __cn_rt::emit(__cn_nonce, "B", false, 0, ${expectedCounts.phaseB}, "SKIPPED_PHASE_A_FAILED");
    }
${phaseC ? `
    if (__cn_okB) {
        __cn_rt::PhaseState __st;
        auto check = [&](bool cond) { __st.check(cond); };
        auto assertEq = [&](const auto& a, const auto& b) { __st.assertEq(a, b); };
        (void)check; (void)assertEq;
        try {
${phaseC.body}
        } catch (...) {
            __st.errored = true;
        }
        int tot = __st.total > 0 ? __st.total : ${expectedCounts.phaseC};
        bool ok = !__st.errored && __st.total > 0 && __st.passed == __st.total;
        __cn_rt::emit(__cn_nonce, "C", ok, __st.passed, tot, ok ? "" : "OCP_EXTENSION_PROBE_FAILED");
    } else {
        __cn_rt::emit(__cn_nonce, "C", false, 0, ${expectedCounts.phaseC}, __cn_okA ? "SKIPPED_PHASE_B_FAILED" : "SKIPPED_PHASE_A_FAILED");
    }
` : ''}
    std::cout << "__CN_PAT_" << __cn_nonce << "__ {\\"phase\\":\\"DONE\\",\\"ok\\":true}\\n";
    std::cout.flush();
    return 0;
}
`;
}

function indentPython(code: string, spaces: number): string {
    const pad = ' '.repeat(spaces);
    return code
        .split('\n')
        .map((line) => (line.trim().length ? `${pad}${line}` : ''))
        .join('\n');
}

function buildPythonDriver(
    phaseA: string,
    phaseB: string,
    phaseC: string | null,
    expectedCounts: { phaseA: number; phaseB: number; phaseC: number },
): string {
    return `import importlib.util
import json
import sys

__cn_nonce = sys.stdin.readline().strip()
if not __cn_nonce:
    sys.exit(2)

__cn_spec = importlib.util.spec_from_file_location("submission", "submission.py")
sub = importlib.util.module_from_spec(__cn_spec)
sys.modules["submission"] = sub
__cn_spec.loader.exec_module(sub)

def __cn_emit(phase, passed, passed_count, total_count, reason_code=None):
    payload = {
        "phase": phase,
        "passed": bool(passed),
        "passedCount": int(passed_count),
        "totalCount": int(total_count),
    }
    if reason_code:
        payload["reasonCode"] = reason_code
    print(f"__CN_PAT_{__cn_nonce}__ " + json.dumps(payload, separators=(",", ":")))

def __cn_run_phase(phase, fn, fallback_total, fail_code):
    state = {"passed": 0, "total": 0, "errored": False}
    def check(cond):
        state["total"] += 1
        if cond:
            state["passed"] += 1
    def assertEq(a, b):
        state["total"] += 1
        if a == b:
            state["passed"] += 1
    try:
        fn(sub, check, assertEq)
    except Exception:
        state["errored"] = True
    tot = state["total"] if state["total"] > 0 else fallback_total
    ok = (not state["errored"]) and state["total"] > 0 and state["passed"] == state["total"]
    __cn_emit(phase, ok, state["passed"], tot, None if ok else fail_code)
    return ok

def __cn_phase_a(sub, check, assertEq):
${indentPython(phaseA || 'pass', 4)}

def __cn_phase_b(sub, check, assertEq):
${indentPython(phaseB || 'pass', 4)}

__cn_ok_a = __cn_run_phase("A", __cn_phase_a, ${expectedCounts.phaseA}, "FUNCTIONAL_PARITY_FAILED")
if __cn_ok_a:
    __cn_ok_b = __cn_run_phase("B", __cn_phase_b, ${expectedCounts.phaseB}, "PATTERN_INVARIANT_FAILED")
else:
    __cn_ok_b = False
    __cn_emit("B", False, 0, ${expectedCounts.phaseB}, "SKIPPED_PHASE_A_FAILED")
${phaseC !== null ? `
def __cn_phase_c(sub, check, assertEq):
${indentPython(phaseC || 'pass', 4)}

if __cn_ok_b:
    __cn_run_phase("C", __cn_phase_c, ${expectedCounts.phaseC}, "OCP_EXTENSION_PROBE_FAILED")
else:
    __cn_emit("C", False, 0, ${expectedCounts.phaseC}, "SKIPPED_PHASE_B_FAILED" if __cn_ok_a else "SKIPPED_PHASE_A_FAILED")
` : ''}
print(f"__CN_PAT_{__cn_nonce}__ " + json.dumps({"phase": "DONE", "ok": True}, separators=(",", ":")), flush=True)
`;
}

function buildJavaDriver(
    phaseA: JavaDriverSnippet,
    phaseB: JavaDriverSnippet,
    phaseC: JavaDriverSnippet | null,
    expectedCounts: { phaseA: number; phaseB: number; phaseC: number },
): string {
    return `import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.*;

public class Driver {
    static final class PhaseState {
        int passed = 0;
        int total = 0;
        boolean errored = false;
        void check(boolean cond) {
            total++;
            if (cond) passed++;
        }
        void assertEq(Object a, Object b) {
            total++;
            if (Objects.equals(a, b)) passed++;
        }
    }

    static void emit(String nonce, String phase, boolean passed, int passedCount, int totalCount, String reasonCode) {
        StringBuilder sb = new StringBuilder();
        sb.append("__CN_PAT_").append(nonce).append("__ ")
          .append("{\\"phase\\":\\"").append(phase).append("\\",\\"passed\\":").append(passed)
          .append(",\\"passedCount\\":").append(passedCount).append(",\\"totalCount\\":").append(totalCount);
        if (reasonCode != null && !reasonCode.isEmpty()) {
            sb.append(",\\"reasonCode\\":\\"").append(reasonCode).append("\\"");
        }
        sb.append("}");
        System.out.println(sb.toString());
    }

${phaseA.decl || ''}
${phaseB.decl || ''}
${phaseC?.decl || ''}

    static void runPhaseA(PhaseState st) throws Exception {
        final java.util.function.Consumer<Boolean> check = st::check;
        final java.util.function.BiConsumer<Object, Object> assertEq = st::assertEq;
${phaseA.body}
    }

    static void runPhaseB(PhaseState st) throws Exception {
        final java.util.function.Consumer<Boolean> check = st::check;
        final java.util.function.BiConsumer<Object, Object> assertEq = st::assertEq;
${phaseB.body}
    }
${phaseC ? `
    static void runPhaseC(PhaseState st) throws Exception {
        final java.util.function.Consumer<Boolean> check = st::check;
        final java.util.function.BiConsumer<Object, Object> assertEq = st::assertEq;
${phaseC.body}
    }
` : ''}

    public static void main(String[] args) throws Exception {
        BufferedReader br = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        String nonce = br.readLine();
        if (nonce == null) System.exit(2);
        nonce = nonce.trim();
        if (nonce.isEmpty()) System.exit(2);

        boolean okA = false;
        {
            PhaseState st = new PhaseState();
            try { runPhaseA(st); } catch (Throwable t) { st.errored = true; }
            int tot = st.total > 0 ? st.total : ${expectedCounts.phaseA};
            boolean ok = !st.errored && st.total > 0 && st.passed == st.total;
            emit(nonce, "A", ok, st.passed, tot, ok ? null : "FUNCTIONAL_PARITY_FAILED");
            okA = ok;
        }
        boolean okB = false;
        if (okA) {
            PhaseState st = new PhaseState();
            try { runPhaseB(st); } catch (Throwable t) { st.errored = true; }
            int tot = st.total > 0 ? st.total : ${expectedCounts.phaseB};
            boolean ok = !st.errored && st.total > 0 && st.passed == st.total;
            emit(nonce, "B", ok, st.passed, tot, ok ? null : "PATTERN_INVARIANT_FAILED");
            okB = ok;
        } else {
            emit(nonce, "B", false, 0, ${expectedCounts.phaseB}, "SKIPPED_PHASE_A_FAILED");
        }
${phaseC ? `
        if (okB) {
            PhaseState st = new PhaseState();
            try { runPhaseC(st); } catch (Throwable t) { st.errored = true; }
            int tot = st.total > 0 ? st.total : ${expectedCounts.phaseC};
            boolean ok = !st.errored && st.total > 0 && st.passed == st.total;
            emit(nonce, "C", ok, st.passed, tot, ok ? null : "OCP_EXTENSION_PROBE_FAILED");
        } else {
            emit(nonce, "C", false, 0, ${expectedCounts.phaseC}, okA ? "SKIPPED_PHASE_B_FAILED" : "SKIPPED_PHASE_A_FAILED");
        }
` : ''}
        System.out.println("__CN_PAT_" + nonce + "__ {\\"phase\\":\\"DONE\\",\\"ok\\":true}");
        System.out.flush();
    }
}
`;
}

function buildJsDriver(
    phaseA: string,
    phaseB: string,
    phaseC: string | null,
    expectedCounts: { phaseA: number; phaseB: number; phaseC: number },
): string {
    return `'use strict';
const fs = require('node:fs');
const __cn_nonce = fs.readFileSync(0, 'utf8').trim();
if (!__cn_nonce) process.exit(2);

const sub = require('./submission.cjs');

function __cn_emit(phase, passed, passedCount, totalCount, reasonCode) {
    const payload = { phase, passed: !!passed, passedCount, totalCount };
    if (reasonCode) payload.reasonCode = reasonCode;
    process.stdout.write(\`__CN_PAT_\${__cn_nonce}__ \${JSON.stringify(payload)}\\n\`);
}

function __cn_runPhase(phase, fn, fallbackTotal, failCode) {
    const state = { passed: 0, total: 0, errored: false };
    const check = (cond) => { state.total++; if (cond) state.passed++; };
    const assertEq = (a, b) => { state.total++; if (Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b)) state.passed++; };
    try {
        fn(sub, check, assertEq);
    } catch {
        state.errored = true;
    }
    const tot = state.total > 0 ? state.total : fallbackTotal;
    const ok = !state.errored && state.total > 0 && state.passed === state.total;
    __cn_emit(phase, ok, state.passed, tot, ok ? undefined : failCode);
    return ok;
}

const __okA = __cn_runPhase('A', (sub, check, assertEq) => {
${phaseA}
}, ${expectedCounts.phaseA}, 'FUNCTIONAL_PARITY_FAILED');

let __okB = false;
if (__okA) {
    __okB = __cn_runPhase('B', (sub, check, assertEq) => {
${phaseB}
    }, ${expectedCounts.phaseB}, 'PATTERN_INVARIANT_FAILED');
} else {
    __cn_emit('B', false, 0, ${expectedCounts.phaseB}, 'SKIPPED_PHASE_A_FAILED');
}
${phaseC !== null ? `
if (__okB) {
    __cn_runPhase('C', (sub, check, assertEq) => {
${phaseC}
    }, ${expectedCounts.phaseC}, 'OCP_EXTENSION_PROBE_FAILED');
} else {
    __cn_emit('C', false, 0, ${expectedCounts.phaseC}, __okA ? 'SKIPPED_PHASE_B_FAILED' : 'SKIPPED_PHASE_A_FAILED');
}
` : ''}
process.stdout.write(\`__CN_PAT_\${__cn_nonce}__ \${JSON.stringify({ phase: 'DONE', ok: true })}\\n\`);
`;
}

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

export interface ParsedHarnessResult {
    valid: boolean;
    reasonCode?: string;
    phaseA?: DesignPatternPhasePreview;
    phaseB?: DesignPatternPhasePreview;
    phaseC?: DesignPatternPhasePreview;
}

export function parseHarnessOutput(
    stdout: string,
    nonce: string,
    purpose: Purpose,
): ParsedHarnessResult {
    const prefix = `__CN_PAT_${nonce}__ `;
    const seen = new Map<string, any>();
    let sawDone = false;

    for (const rawLine of stdout.split(/\r?\n/)) {
        if (!rawLine.startsWith(prefix)) continue;
        const jsonPart = rawLine.slice(prefix.length).trim();
        let obj: any;
        try {
            obj = JSON.parse(jsonPart);
        } catch {
            return { valid: false, reasonCode: 'HARNESS_PROTOCOL_VIOLATION' };
        }
        if (!obj || typeof obj !== 'object' || typeof obj.phase !== 'string') {
            return { valid: false, reasonCode: 'HARNESS_PROTOCOL_VIOLATION' };
        }
        if (obj.phase === 'DONE') {
            if (sawDone || obj.ok !== true) return { valid: false, reasonCode: 'HARNESS_PROTOCOL_VIOLATION' };
            sawDone = true;
            continue;
        }
        if (!['A', 'B', 'C'].includes(obj.phase) || seen.has(obj.phase)) {
            return { valid: false, reasonCode: 'HARNESS_PROTOCOL_VIOLATION' };
        }
        seen.set(obj.phase, obj);
    }

    if (!sawDone || !seen.has('A') || !seen.has('B')) {
        return { valid: false, reasonCode: 'HARNESS_PROTOCOL_VIOLATION' };
    }
    if (purpose === 'run' && seen.has('C')) {
        return { valid: false, reasonCode: 'HARNESS_PROTOCOL_VIOLATION' };
    }
    if (purpose !== 'run' && !seen.has('C')) {
        return { valid: false, reasonCode: 'HARNESS_PROTOCOL_VIOLATION' };
    }

    const toPhasePreview = (raw: any): DesignPatternPhasePreview => ({
        passed: Boolean(raw.passed),
        ...(Number.isSafeInteger(raw.passedCount) && raw.passedCount >= 0 ? { passedCount: raw.passedCount } : {}),
        ...(Number.isSafeInteger(raw.totalCount) && raw.totalCount >= 0 ? { totalCount: raw.totalCount } : {}),
        ...(typeof raw.reasonCode === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(raw.reasonCode)
            ? { reasonCode: raw.reasonCode }
            : {}),
    });

    return {
        valid: true,
        phaseA: toPhasePreview(seen.get('A')),
        phaseB: toPhasePreview(seen.get('B')),
        ...(purpose !== 'run' && seen.has('C') ? { phaseC: toPhasePreview(seen.get('C')) } : {}),
    };
}