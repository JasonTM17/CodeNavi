package patterns

import (
	"fmt"
	"strings"
)

func indentPython(code string, spaces int) string {
	pad := strings.Repeat(" ", spaces)
	lines := strings.Split(code, "\n")
	out := make([]string, len(lines))
	for i, line := range lines {
		if strings.TrimSpace(line) != "" {
			out[i] = pad + line
		}
	}
	return strings.Join(out, "\n")
}

const pythonDriverTemplate = `import importlib.util
import io
import json
import socket
import sys

def __cn_main():
    addr = sys.stdin.readline().strip()
    nonce = sys.stdin.readline().strip()
    sys.stdin = io.StringIO("")
    if not addr or not nonce or ":" not in addr:
        sys.exit(2)
    host, port_s = addr.rsplit(":", 1)
    dumps = json.dumps
    sock = socket.create_connection((host, int(port_s)), timeout=5.0)

    def __cn_emit(phase, passed, passed_count, total_count, reason_code=None):
        payload = {
            "phase": phase,
            "passed": bool(passed),
            "passedCount": int(passed_count),
            "totalCount": int(total_count),
        }
        if reason_code:
            payload["reasonCode"] = reason_code
        line = f"__CN_PAT_{nonce}__ " + dumps(payload, separators=(",", ":")) + "\n"
        sock.sendall(line.encode("utf-8"))

    try:
        spec = importlib.util.spec_from_file_location("submission", "submission.py")
        sub = importlib.util.module_from_spec(spec)
        sys.modules["submission"] = sub
        spec.loader.exec_module(sub)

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
__PHASE_A__

        def __cn_phase_b(sub, check, assertEq):
__PHASE_B__

        __cn_ok_a = __cn_run_phase("A", __cn_phase_a, __COUNT_A__, "FUNCTIONAL_PARITY_FAILED")
        if __cn_ok_a:
            __cn_ok_b = __cn_run_phase("B", __cn_phase_b, __COUNT_B__, "PATTERN_INVARIANT_FAILED")
        else:
            __cn_ok_b = False
            __cn_emit("B", False, 0, __COUNT_B__, "SKIPPED_PHASE_A_FAILED")
__PHASE_C_BLOCK__        sock.sendall((f"__CN_PAT_{nonce}__ " + dumps({"phase": "DONE", "ok": True}, separators=(",", ":")) + "\n").encode("utf-8"))
    finally:
        try:
            sock.close()
        except Exception:
            pass

__cn_main()
`

const pythonPhaseCBlock = `        def __cn_phase_c(sub, check, assertEq):
__PHASE_C__

        if __cn_ok_b:
            __cn_run_phase("C", __cn_phase_c, __COUNT_C__, "OCP_EXTENSION_PROBE_FAILED")
        else:
            __cn_emit("C", False, 0, __COUNT_C__, "SKIPPED_PHASE_B_FAILED" if __cn_ok_a else "SKIPPED_PHASE_A_FAILED")
`

const jsDriverTemplate = `'use strict';
(() => {
    const fs = require('node:fs');
    const net = require('node:net');
    const rawStdin = fs.readFileSync(0, 'utf8');
    const lines = rawStdin.split(/\r?\n/);
    const addr = (lines[0] || '').trim();
    const nonce = (lines[1] || '').trim();
    if (!addr || !nonce || !addr.includes(':')) process.exit(2);
    const sep = addr.lastIndexOf(':');
    const host = addr.slice(0, sep);
    const port = Number(addr.slice(sep + 1));
    const stringify = JSON.stringify;
__JS_ASSERT_EQ_HELPER__
    const sock = net.createConnection({ host, port }, () => {
        const emit = (phase, passed, passedCount, totalCount, reasonCode) => {
            const payload = { phase, passed: !!passed, passedCount, totalCount };
            if (reasonCode) payload.reasonCode = reasonCode;
            sock.write(` + "`__CN_PAT_${nonce}__ ${stringify(payload)}\\n`" + `);
        };
        try {
            const sub = require('./submission.cjs');
            const runPhase = (phase, fn, fallbackTotal, failCode) => {
                const state = { passed: 0, total: 0, errored: false };
                const check = (cond) => { state.total++; if (cond) state.passed++; };
                const assertEq = (a, b) => {
                    state.total++;
                    let eq = false;
                    try { eq = __cn_deepEq(a, b, new __cn_WeakMap()); } catch { eq = false; }
                    if (eq) state.passed++;
                };
                try {
                    fn(sub, check, assertEq);
                } catch {
                    state.errored = true;
                }
                const tot = state.total > 0 ? state.total : fallbackTotal;
                const ok = !state.errored && state.total > 0 && state.passed === state.total;
                emit(phase, ok, state.passed, tot, ok ? undefined : failCode);
                return ok;
            };
            const __okA = runPhase('A', (sub, check, assertEq) => {
__PHASE_A__
            }, __COUNT_A__, 'FUNCTIONAL_PARITY_FAILED');
            let __okB = false;
            if (__okA) {
                __okB = runPhase('B', (sub, check, assertEq) => {
__PHASE_B__
                }, __COUNT_B__, 'PATTERN_INVARIANT_FAILED');
            } else {
                emit('B', false, 0, __COUNT_B__, 'SKIPPED_PHASE_A_FAILED');
            }
__PHASE_C_BLOCK__            sock.write(` + "`__CN_PAT_${nonce}__ ${stringify({ phase: 'DONE', ok: true })}\\n`" + `);
        } finally {
            sock.end();
        }
    });
    sock.on('error', () => process.exit(2));
})();
`

const jsPhaseCBlock = `            if (__okB) {
                runPhase('C', (sub, check, assertEq) => {
__PHASE_C__
                }, __COUNT_C__, 'OCP_EXTENSION_PROBE_FAILED');
            } else {
                emit('C', false, 0, __COUNT_C__, __okA ? 'SKIPPED_PHASE_B_FAILED' : 'SKIPPED_PHASE_A_FAILED');
            }
`

const cppTraceHeader = `#pragma once
#include <string>

namespace __cn_rt {
struct PhaseState {
    int passed = 0;
    int total = 0;
    bool errored = false;
    void check(bool cond);
    template <typename A, typename B>
    void assertEq(const A& a, const B& b) {
        total++;
        if (a == b) passed++;
    }
};
bool init_trace();
void emit(const std::string& phase, bool passed, int passedCount, int totalCount, const std::string& reasonCode);
void emit_done();
void close_trace();
} // namespace __cn_rt
`

const cppTraceSource = `#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#else
#include <arpa/inet.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <unistd.h>
#endif

#include <cstdlib>
#include <iostream>
#include <sstream>
#include <string>
#include "cn_trace.h"

namespace {
std::string g_nonce;
#ifdef _WIN32
SOCKET g_sock = INVALID_SOCKET;
#else
int g_sock = -1;
#endif

void trim_line(std::string& s) {
    while (!s.empty() && (s.back() == '\r' || s.back() == '\n' || s.back() == ' ')) {
        s.pop_back();
    }
}

void write_all(const std::string& msg) {
    const char* data = msg.data();
    size_t rem = msg.size();
    while (rem > 0) {
#ifdef _WIN32
        int n = send(g_sock, data, static_cast<int>(rem), 0);
#else
        ssize_t n = send(g_sock, data, rem, 0);
#endif
        if (n <= 0) break;
        data += n;
        rem -= static_cast<size_t>(n);
    }
}
} // namespace

namespace __cn_rt {
void PhaseState::check(bool cond) {
    total++;
    if (cond) passed++;
}

bool init_trace() {
    std::string addr;
    if (!std::getline(std::cin, addr) || !std::getline(std::cin, g_nonce)) return false;
    std::cin.setstate(std::ios::eofbit);
    trim_line(addr);
    trim_line(g_nonce);
    size_t colon = addr.rfind(':');
    if (addr.empty() || g_nonce.empty() || colon == std::string::npos) return false;
    std::string host = addr.substr(0, colon);
    int port = std::atoi(addr.substr(colon + 1).c_str());
    if (port <= 0) return false;

#ifdef _WIN32
    WSADATA wsa;
    if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) return false;
    g_sock = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (g_sock == INVALID_SOCKET) return false;
#else
    g_sock = socket(AF_INET, SOCK_STREAM, 0);
    if (g_sock < 0) return false;
#endif

    sockaddr_in sa{};
    sa.sin_family = AF_INET;
    sa.sin_port = htons(static_cast<unsigned short>(port));
    if (inet_pton(AF_INET, host.c_str(), &sa.sin_addr) != 1) return false;
    if (connect(g_sock, reinterpret_cast<sockaddr*>(&sa), sizeof(sa)) != 0) return false;
    return true;
}

void emit(const std::string& phase, bool passed, int passedCount, int totalCount, const std::string& reasonCode) {
    std::ostringstream os;
    os << "__CN_PAT_" << g_nonce << "__ "
       << "{\"phase\":\"" << phase << "\",\"passed\":" << (passed ? "true" : "false")
       << ",\"passedCount\":" << passedCount << ",\"totalCount\":" << totalCount;
    if (!reasonCode.empty()) {
        os << ",\"reasonCode\":\"" << reasonCode << "\"";
    }
    os << "}\n";
    write_all(os.str());
}

void emit_done() {
    write_all("__CN_PAT_" + g_nonce + "__ {\"phase\":\"DONE\",\"ok\":true}\n");
}

void close_trace() {
#ifdef _WIN32
    if (g_sock != INVALID_SOCKET) {
        closesocket(g_sock);
        g_sock = INVALID_SOCKET;
    }
    WSACleanup();
#else
    if (g_sock >= 0) {
        close(g_sock);
        g_sock = -1;
    }
#endif
}
} // namespace __cn_rt
`

const cppDriverTemplate = `#include <algorithm>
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

#line 1 "submission.cpp"
#include "submission.ii"
#line 1 "driver.cpp"

#undef check
#undef assertEq
#undef __st
#undef __cn_okA
#undef __cn_okB
#undef PhaseState
#undef init_trace
#undef emit
#undef emit_done
#undef close_trace
#undef __cn_rt
#include "cn_trace.h"

__PHASE_A_DECL__
__PHASE_B_DECL__
__PHASE_C_DECL__

int main() {
    if (!__cn_rt::init_trace()) return 2;

    bool __cn_okA = false;
    {
        __cn_rt::PhaseState __st;
        auto check = [&](bool cond) { __st.check(cond); };
        auto assertEq = [&](const auto& a, const auto& b) { __st.assertEq(a, b); };
        (void)check; (void)assertEq;
        try {
__PHASE_A_BODY__
        } catch (...) {
            __st.errored = true;
        }
        int tot = __st.total > 0 ? __st.total : __COUNT_A__;
        bool ok = !__st.errored && __st.total > 0 && __st.passed == __st.total;
        __cn_rt::emit("A", ok, __st.passed, tot, ok ? "" : "FUNCTIONAL_PARITY_FAILED");
        __cn_okA = ok;
    }

    bool __cn_okB = false;
    if (__cn_okA) {
        __cn_rt::PhaseState __st;
        auto check = [&](bool cond) { __st.check(cond); };
        auto assertEq = [&](const auto& a, const auto& b) { __st.assertEq(a, b); };
        (void)check; (void)assertEq;
        try {
__PHASE_B_BODY__
        } catch (...) {
            __st.errored = true;
        }
        int tot = __st.total > 0 ? __st.total : __COUNT_B__;
        bool ok = !__st.errored && __st.total > 0 && __st.passed == __st.total;
        __cn_rt::emit("B", ok, __st.passed, tot, ok ? "" : "PATTERN_INVARIANT_FAILED");
        __cn_okB = ok;
    } else {
        __cn_rt::emit("B", false, 0, __COUNT_B__, "SKIPPED_PHASE_A_FAILED");
    }
__PHASE_C_BLOCK__
    __cn_rt::emit_done();
    __cn_rt::close_trace();
    return 0;
}
`

const cppPhaseCBlock = `
    if (__cn_okB) {
        __cn_rt::PhaseState __st;
        auto check = [&](bool cond) { __st.check(cond); };
        auto assertEq = [&](const auto& a, const auto& b) { __st.assertEq(a, b); };
        (void)check; (void)assertEq;
        try {
__PHASE_C_BODY__
        } catch (...) {
            __st.errored = true;
        }
        int tot = __st.total > 0 ? __st.total : __COUNT_C__;
        bool ok = !__st.errored && __st.total > 0 && __st.passed == __st.total;
        __cn_rt::emit("C", ok, __st.passed, tot, ok ? "" : "OCP_EXTENSION_PROBE_FAILED");
    } else {
        __cn_rt::emit("C", false, 0, __COUNT_C__, __cn_okA ? "SKIPPED_PHASE_B_FAILED" : "SKIPPED_PHASE_A_FAILED");
    }
`

func maxCount(v int) int {
	if v > 0 {
		return v
	}
	return 1
}

type harnessPlan struct {
	Runtime       string
	Nonce         string
	Purpose       string
	ExpectedCount [3]int
	Files         map[string]string
}

func buildHarness(runtime, source string, spec DesignPatternSpec, purpose, nonce string) (harnessPlan, error) {
	includeC := purpose != "run"
	counts := [3]int{maxCount(spec.Phases.PhaseA.TotalCount), maxCount(spec.Phases.PhaseB.TotalCount), maxCount(1)}
	if spec.Phases.PhaseC != nil {
		counts[2] = maxCount(spec.Phases.PhaseC.TotalCount)
	}
	rawA, okA := spec.Phases.PhaseA.Driver[runtime]
	if !okA {
		rawA, okA = spec.Phases.PhaseA.Harness[runtime]
	}
	rawB, okB := spec.Phases.PhaseB.Driver[runtime]
	if !okB {
		rawB, okB = spec.Phases.PhaseB.Harness[runtime]
	}
	var rawC DriverSnippet
	okC := false
	if includeC {
		if spec.Phases.PhaseC != nil {
			rawC, okC = spec.Phases.PhaseC.Harness[runtime]
			if !okC {
				rawC, okC = spec.Phases.PhaseC.Driver[runtime]
			}
		}
		if !okC {
			rawC, okC = spec.OcpProbeHarnesses[runtime]
		}
	}
	if !okA || !okB || (includeC && !okC) {
		return harnessPlan{}, fmt.Errorf("%w: missing pattern driver for runtime=%s includePhaseC=%t", ErrInvalidJob, runtime, includeC)
	}
	plan := harnessPlan{Runtime: runtime, Nonce: nonce, Purpose: purpose, ExpectedCount: counts, Files: map[string]string{}}
	replace := func(tpl string, pairs ...string) string {
		for i := 0; i+1 < len(pairs); i += 2 {
			tpl = strings.ReplaceAll(tpl, pairs[i], pairs[i+1])
		}
		return tpl
	}
	switch runtime {
	case "python":
		phaseA := rawA.Body
		if phaseA == "" {
			phaseA = "pass"
		}
		phaseB := rawB.Body
		if phaseB == "" {
			phaseB = "pass"
		}
		block := ""
		if includeC {
			phaseC := rawC.Body
			if phaseC == "" {
				phaseC = "pass"
			}
			block = replace(pythonPhaseCBlock, "__PHASE_C__", indentPython(phaseC, 12), "__COUNT_C__", itoa(counts[2]))
		}
		driver := replace(pythonDriverTemplate,
			"__PHASE_A__", indentPython(phaseA, 12),
			"__PHASE_B__", indentPython(phaseB, 12),
			"__COUNT_A__", itoa(counts[0]),
			"__COUNT_B__", itoa(counts[1]),
			"__PHASE_C_BLOCK__", block,
		)
		plan.Files["submission.py"] = source
		plan.Files["driver.py"] = driver
	case "javascript":
		block := ""
		if includeC {
			block = replace(jsPhaseCBlock, "__PHASE_C__", rawC.Body, "__COUNT_C__", itoa(counts[2]))
		}
		driver := replace(jsDriverTemplate,
			"__JS_ASSERT_EQ_HELPER__", jsAssertEqHelper,
			"__PHASE_A__", rawA.Body,
			"__PHASE_B__", rawB.Body,
			"__COUNT_A__", itoa(counts[0]),
			"__COUNT_B__", itoa(counts[1]),
			"__PHASE_C_BLOCK__", block,
		)
		plan.Files["submission.cjs"] = source
		plan.Files["driver.cjs"] = driver
	case "cpp":
		block := ""
		cDecl := ""
		if includeC {
			cDecl = rawC.Decl
			block = replace(cppPhaseCBlock,
				"__PHASE_C_BODY__", rawC.Body,
				"__COUNT_C__", itoa(counts[2]),
			)
		}
		driver := replace(cppDriverTemplate,
			"__PHASE_A_DECL__", rawA.Decl,
			"__PHASE_B_DECL__", rawB.Decl,
			"__PHASE_C_DECL__", cDecl,
			"__PHASE_A_BODY__", rawA.Body,
			"__PHASE_B_BODY__", rawB.Body,
			"__COUNT_A__", itoa(counts[0]),
			"__COUNT_B__", itoa(counts[1]),
			"__PHASE_C_BLOCK__", block,
		)
		plan.Files["submission.cpp"] = source
		plan.Files["cn_trace.h"] = cppTraceHeader
		plan.Files["cn_trace.cpp"] = cppTraceSource
		plan.Files["driver.cpp"] = driver
	case "java":
		block := ""
		cDecl := ""
		cMethod := ""
		if includeC {
			cDecl = rawC.Decl
			cMethod = replace(javaPhaseCMethod,
				"__PHASE_C_BODY__", rawC.Body,
				"__COUNT_C__", itoa(counts[2]),
			)
			block = replace(javaPhaseCBlock, "__COUNT_C__", itoa(counts[2]))
		}
		driver := replace(javaDriverTemplate,
			"__PHASE_A_DECL__", rawA.Decl,
			"__PHASE_B_DECL__", rawB.Decl,
			"__PHASE_C_DECL__", cDecl,
			"__PHASE_C_METHOD__", cMethod,
			"__PHASE_A_BODY__", rawA.Body,
			"__PHASE_B_BODY__", rawB.Body,
			"__COUNT_A__", itoa(counts[0]),
			"__COUNT_B__", itoa(counts[1]),
			"__PHASE_C_BLOCK__", block,
			"__DONE_EMIT__", javaDoneEmitDefault,
		)
		plan.Files["Submission.java"] = source
		plan.Files["Driver.java"] = driver
	default:
		return harnessPlan{}, fmt.Errorf("%w: %s", ErrUnknownRuntime, runtime)
	}
	return plan, nil
}
