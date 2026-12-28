import type { ExpectedPhaseCounts } from './harness-driver-types.ts';

function indentPython(code: string, spaces: number): string {
    const pad = ' '.repeat(spaces);
    return code
        .split('\n')
        .map((line) => (line.trim().length ? `${pad}${line}` : ''))
        .join('\n');
}

export function buildPythonDriver(
    phaseA: string,
    phaseB: string,
    phaseC: string | null,
    expectedCounts: ExpectedPhaseCounts,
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
