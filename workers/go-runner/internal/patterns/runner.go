// Package patterns implements a Go-native runner for Design Patterns mode.
// It parses the clean designPattern contract, performs structural analysis in
// Go (require_declarations, forbid_type_dispatch, forbid_concrete_coupling,
// require_delegation, require_encapsulation), builds the runtime driver
// harness in Go (cpp/python/javascript) with a per-run nonce, executes the
// real learner source with real g++/python -B -I/node inside a per-attempt
// sandbox.WorkspaceManager workspace, parses Phase A/B/C behavioral traces and
// returns deterministic AC/WA/CE/RE/TLE/OLE/SE verdicts.
//
// Scope: benign local OS child processes on the Windows host; no cgroup
// isolation (NOT_RUN_EXTERNAL_SANDBOX). Java runtime execution is NOT_RUN.
package patterns

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"codenavi.dev/workers/go-runner/internal/sandbox"
)

const (
	ScopeLabel      = "windows-host-real-os-processes-go-patterns-runner-go-native-structure-harness-no-cgroup-isolation"
	ExternalSandbox = "NOT_RUN_EXTERNAL_SANDBOX"

	DefaultWallTimeout    = 12 * time.Second
	DefaultCompileTimeout = 20 * time.Second
	DefaultMaxOutputBytes = 1024 * 1024
	DefaultMaxSourceBytes = 131072
)

var (
	ErrInvalidJob       = errors.New("invalid design_pattern job specification")
	ErrUnsupportedRuntime = errors.New("pattern runtime is approved but NOT_RUN on this host runner")
	ErrUnknownRuntime   = errors.New("unknown pattern runtime")
	ErrMissingToolchain = errors.New("host toolchain missing executable")
)

type Limits struct {
	WallMs         int64
	CompileMs      int64
	MaxSourceBytes int64
	OutputBytes    int64
}

type Job struct {
	JobID     string
	RuntimeID string
	Source    string
	Purpose   string // submit (default) | run
	Spec      DesignPatternSpec
	Limits    Limits
}

type PhasePreview struct {
	Passed      bool   `json:"passed"`
	PassedCount int    `json:"passedCount"`
	TotalCount  int    `json:"totalCount"`
	ReasonCode  string `json:"reasonCode,omitempty"`
}

type Result struct {
	Verdict              string                   `json:"verdict"`
	ReasonCode           string                   `json:"reasonCode"`
	Passed               int                      `json:"passed"`
	Total                int                      `json:"total"`
	StructuralPassed     bool                     `json:"structuralPassed"`
	StructuralReasonCode string                   `json:"structuralReasonCode,omitempty"`
	StructuralChecks     []StructuralCheckOutcome `json:"structuralChecks"`
	Metrics              PatternStaticMetrics     `json:"metrics"`
	Phases               map[string]PhasePreview  `json:"phases"`
	CompileAttempted     bool                     `json:"compileAttempted"`
	RunAttempted         bool                     `json:"runAttempted"`
	CleanupConfirmed     bool                     `json:"cleanupConfirmed"`
	WorkspaceRemoved     bool                     `json:"workspaceRemoved"`
	PYCFileCount         int                      `json:"pycFileCount"`
	ExternalSandbox      string                   `json:"externalSandbox"`
}

type toolchain struct {
	GPP    string
	Python string
	Node   string
}

func detectToolchain() (*toolchain, error) {
	gpp, err := exec.LookPath("g++")
	if err != nil {
		return nil, fmt.Errorf("%w: g++", ErrMissingToolchain)
	}
	python, err := lookupFirst("python", "python3")
	if err != nil {
		return nil, fmt.Errorf("%w: python", ErrMissingToolchain)
	}
	node, err := exec.LookPath("node")
	if err != nil {
		return nil, fmt.Errorf("%w: node", ErrMissingToolchain)
	}
	return &toolchain{GPP: gpp, Python: python, Node: node}, nil
}

func lookupFirst(names ...string) (string, error) {
	for _, name := range names {
		if p, err := exec.LookPath(name); err == nil {
			return p, nil
		}
	}
	return "", errors.New("none of the candidate executables exist on PATH")
}

type Runner struct {
	Workspaces *sandbox.WorkspaceManager
	Toolchain  *toolchain
}

func NewRunner(workspaceRoot string) (*Runner, error) {
	wm, err := sandbox.NewWorkspaceManager(workspaceRoot)
	if err != nil {
		return nil, err
	}
	tc, err := detectToolchain()
	if err != nil {
		return nil, err
	}
	return &Runner{Workspaces: wm, Toolchain: tc}, nil
}

type phaseOutcome struct {
	ExitCode            int
	Stdout              string
	Stderr              string
	OutputLimitExceeded bool
	TimedOut            bool
	SpawnErr            error
}

type cappedWriter struct {
	mu      sync.Mutex
	buf     bytes.Buffer
	max     int64
	shared  *atomic.Bool
	onLimit func()
}

func (w *cappedWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	rem := w.max - int64(w.buf.Len())
	orig := len(p)
	if int64(orig) > rem {
		if rem > 0 {
			_, _ = w.buf.Write(p[:rem])
		}
		already := w.shared.Swap(true)
		w.mu.Unlock()
		if !already && w.onLimit != nil {
			w.onLimit()
		}
		return orig, nil
	}
	_, _ = w.buf.Write(p)
	w.mu.Unlock()
	return orig, nil
}

func (w *cappedWriter) String() string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.buf.String()
}

func childEnv() []string {
	allow := map[string]bool{
		"PATH": true, "PATHEXT": true, "SYSTEMROOT": true, "WINDIR": true,
		"SYSTEMDRIVE": true, "COMSPEC": true, "TEMP": true, "TMP": true,
		"TMPDIR": true, "HOME": true, "USERPROFILE": true, "LOCALAPPDATA": true,
		"LANG": true, "LC_ALL": true, "LC_CTYPE": true,
	}
	env := os.Environ()
	out := make([]string, 0, len(allow)+1)
	for _, entry := range env {
		eq := strings.IndexByte(entry, '=')
		if eq <= 0 {
			continue
		}
		if allow[strings.ToUpper(entry[:eq])] {
			out = append(out, entry)
		}
	}
	out = append(out, "PYTHONDONTWRITEBYTECODE=1")
	return out
}

func runPhase(parent context.Context, ws string, argv []string, stdin string, timeout time.Duration, maxOutputBytes int64) phaseOutcome {
	if timeout <= 0 {
		timeout = DefaultWallTimeout
	}
	if maxOutputBytes <= 0 {
		maxOutputBytes = DefaultMaxOutputBytes
	}
	ctx, cancel := context.WithTimeout(parent, timeout)
	defer cancel()
	limitExceeded := &atomic.Bool{}
	var killOnce sync.Once
	outBuf := &cappedWriter{max: maxOutputBytes, shared: limitExceeded, onLimit: func() { killOnce.Do(cancel) }}
	errBuf := &cappedWriter{max: maxOutputBytes, shared: limitExceeded, onLimit: func() { killOnce.Do(cancel) }}
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	cmd.Dir = ws
	cmd.Env = childEnv()
	cmd.Stdin = strings.NewReader(stdin)
	cmd.Stdout = outBuf
	cmd.Stderr = errBuf
	runErr := cmd.Run()
	timedOut := !limitExceeded.Load() && errors.Is(ctx.Err(), context.DeadlineExceeded) && parent.Err() == nil
	code := 0
	if cmd.ProcessState != nil {
		code = cmd.ProcessState.ExitCode()
	} else if runErr != nil {
		code = -1
	}
	var spawnErr error
	if runErr != nil && !timedOut && !limitExceeded.Load() {
		var exitErr *exec.ExitError
		if !errors.As(runErr, &exitErr) {
			spawnErr = runErr
		}
	}
	return phaseOutcome{ExitCode: code, Stdout: outBuf.String(), Stderr: errBuf.String(),
		OutputLimitExceeded: limitExceeded.Load(), TimedOut: timedOut, SpawnErr: spawnErr}
}

func newNonce() (string, error) {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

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
__PHASE_A__

def __cn_phase_b(sub, check, assertEq):
__PHASE_B__

__cn_ok_a = __cn_run_phase("A", __cn_phase_a, __COUNT_A__, "FUNCTIONAL_PARITY_FAILED")
if __cn_ok_a:
    __cn_ok_b = __cn_run_phase("B", __cn_phase_b, __COUNT_B__, "PATTERN_INVARIANT_FAILED")
else:
    __cn_ok_b = False
    __cn_emit("B", False, 0, __COUNT_B__, "SKIPPED_PHASE_A_FAILED")
__PHASE_C_BLOCK__print(f"__CN_PAT_{__cn_nonce}__ " + json.dumps({"phase": "DONE", "ok": True}, separators=(",", ":")), flush=True)
`

const pythonPhaseCBlock = `
def __cn_phase_c(sub, check, assertEq):
__PHASE_C__

if __cn_ok_b:
    __cn_run_phase("C", __cn_phase_c, __COUNT_C__, "OCP_EXTENSION_PROBE_FAILED")
else:
    __cn_emit("C", False, 0, __COUNT_C__, "SKIPPED_PHASE_B_FAILED" if __cn_ok_a else "SKIPPED_PHASE_A_FAILED")
`

const jsDriverTemplate = `'use strict';
const fs = require('node:fs');
const __cn_nonce = fs.readFileSync(0, 'utf8').trim();
if (!__cn_nonce) process.exit(2);

const sub = require('./submission.cjs');

function __cn_emit(phase, passed, passedCount, totalCount, reasonCode) {
    const payload = { phase, passed: !!passed, passedCount, totalCount };
    if (reasonCode) payload.reasonCode = reasonCode;
    process.stdout.write(` + "`__CN_PAT_${__cn_nonce}__ ${JSON.stringify(payload)}\\n`" + `);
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
__PHASE_A__
}, __COUNT_A__, 'FUNCTIONAL_PARITY_FAILED');

let __okB = false;
if (__okA) {
    __okB = __cn_runPhase('B', (sub, check, assertEq) => {
__PHASE_B__
    }, __COUNT_B__, 'PATTERN_INVARIANT_FAILED');
} else {
    __cn_emit('B', false, 0, __COUNT_B__, 'SKIPPED_PHASE_A_FAILED');
}
__PHASE_C_BLOCK__process.stdout.write(` + "`__CN_PAT_${__cn_nonce}__ ${JSON.stringify({ phase: 'DONE', ok: true })}\\n`" + `);
`

const jsPhaseCBlock = `
if (__okB) {
    __cn_runPhase('C', (sub, check, assertEq) => {
__PHASE_C__
    }, __COUNT_C__, 'OCP_EXTENSION_PROBE_FAILED');
} else {
    __cn_emit('C', false, 0, __COUNT_C__, __okA ? 'SKIPPED_PHASE_B_FAILED' : 'SKIPPED_PHASE_A_FAILED');
}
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
              << "{\"phase\":\"" << phase << "\",\"passed\":" << (passed ? "true" : "false")
              << ",\"passedCount\":" << passedCount << ",\"totalCount\":" << totalCount;
    if (!reasonCode.empty()) {
        std::cout << ",\"reasonCode\":\"" << reasonCode << "\"";
    }
    std::cout << "}\n";
}
} // namespace __cn_rt

__PHASE_A_DECL__
__PHASE_B_DECL__
__PHASE_C_DECL__

int main() {
    std::string __cn_nonce;
    if (!std::getline(std::cin, __cn_nonce)) return 2;
    while (!__cn_nonce.empty() && (__cn_nonce.back() == '\r' || __cn_nonce.back() == '\n' || __cn_nonce.back() == ' ')) {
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
__PHASE_A_BODY__
        } catch (...) {
            __st.errored = true;
        }
        int tot = __st.total > 0 ? __st.total : __COUNT_A__;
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
__PHASE_B_BODY__
        } catch (...) {
            __st.errored = true;
        }
        int tot = __st.total > 0 ? __st.total : __COUNT_B__;
        bool ok = !__st.errored && __st.total > 0 && __st.passed == __st.total;
        __cn_rt::emit(__cn_nonce, "B", ok, __st.passed, tot, ok ? "" : "PATTERN_INVARIANT_FAILED");
        __cn_okB = ok;
    } else {
        __cn_rt::emit(__cn_nonce, "B", false, 0, __COUNT_B__, "SKIPPED_PHASE_A_FAILED");
    }
__PHASE_C_BLOCK__
    std::cout << "__CN_PAT_" << __cn_nonce << "__ {\"phase\":\"DONE\",\"ok\":true}\n";
    std::cout.flush();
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
        __cn_rt::emit(__cn_nonce, "C", ok, __st.passed, tot, ok ? "" : "OCP_EXTENSION_PROBE_FAILED");
    } else {
        __cn_rt::emit(__cn_nonce, "C", false, 0, __COUNT_C__, __cn_okA ? "SKIPPED_PHASE_B_FAILED" : "SKIPPED_PHASE_A_FAILED");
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
			block = replace(pythonPhaseCBlock, "__PHASE_C__", indentPython(phaseC, 4), "__COUNT_C__", itoa(counts[2]))
		}
		driver := replace(pythonDriverTemplate,
			"__PHASE_A__", indentPython(phaseA, 4),
			"__PHASE_B__", indentPython(phaseB, 4),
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
		plan.Files["driver.cpp"] = driver
	default:
		return harnessPlan{}, fmt.Errorf("%w: %s", ErrUnknownRuntime, runtime)
	}
	return plan, nil
}

type parsedPhase struct {
	Passed      bool
	PassedCount int
	TotalCount  int
	ReasonCode  string
	HasCounts   bool
}

var reReasonCode = regexp.MustCompile(`^[A-Z][A-Z0-9_]{0,79}$`)

func parseHarnessOutput(stdout, nonce, purpose string) (valid bool, reasonCode string, phases map[string]parsedPhase) {
	phases = map[string]parsedPhase{}
	prefix := "__CN_PAT_" + nonce + "__ "
	seen := map[string]map[string]json.RawMessage{}
	sawDone := false
	for _, rawLine := range strings.Split(strings.ReplaceAll(stdout, "\r\n", "\n"), "\n") {
		if !strings.HasPrefix(rawLine, prefix) {
			continue
		}
		jsonPart := strings.TrimSpace(rawLine[len(prefix):])
		var obj map[string]json.RawMessage
		if err := json.Unmarshal([]byte(jsonPart), &obj); err != nil {
			return false, "HARNESS_PROTOCOL_VIOLATION", phases
		}
		var phase string
		if raw, ok := obj["phase"]; !ok || json.Unmarshal(raw, &phase) != nil {
			return false, "HARNESS_PROTOCOL_VIOLATION", phases
		}
		if phase == "DONE" {
			var okVal bool
			if sawDone || json.Unmarshal(obj["ok"], &okVal) != nil || !okVal {
				return false, "HARNESS_PROTOCOL_VIOLATION", phases
			}
			sawDone = true
			continue
		}
		if phase != "A" && phase != "B" && phase != "C" {
			return false, "HARNESS_PROTOCOL_VIOLATION", phases
		}
		if _, dup := seen[phase]; dup {
			return false, "HARNESS_PROTOCOL_VIOLATION", phases
		}
		seen[phase] = obj
	}
	if !sawDone || seen["A"] == nil || seen["B"] == nil {
		return false, "HARNESS_PROTOCOL_VIOLATION", phases
	}
	if purpose == "run" && seen["C"] != nil {
		return false, "HARNESS_PROTOCOL_VIOLATION", phases
	}
	if purpose != "run" && seen["C"] == nil {
		return false, "HARNESS_PROTOCOL_VIOLATION", phases
	}
	for key, obj := range seen {
		var passed bool
		_ = json.Unmarshal(obj["passed"], &passed)
		pp := parsedPhase{Passed: passed}
		var passedCount, totalCount int
		if raw, ok := obj["passedCount"]; ok && json.Unmarshal(raw, &passedCount) == nil && passedCount >= 0 {
			pp.PassedCount = passedCount
			pp.HasCounts = true
		}
		if raw, ok := obj["totalCount"]; ok && json.Unmarshal(raw, &totalCount) == nil && totalCount >= 0 {
			pp.TotalCount = totalCount
		}
		if raw, ok := obj["reasonCode"]; ok {
			var rc string
			if json.Unmarshal(raw, &rc) == nil && reReasonCode.MatchString(rc) {
				pp.ReasonCode = rc
			}
		}
		phases[key] = pp
	}
	return true, "", phases
}

func skippedPhase(reasonCode string, totalCount int) PhasePreview {
	return PhasePreview{Passed: false, PassedCount: 0, TotalCount: maxCount(totalCount), ReasonCode: reasonCode}
}

func skippedPhases(spec DesignPatternSpec, purpose, reasonCode string) map[string]PhasePreview {
	out := map[string]PhasePreview{
		"phaseA": skippedPhase(reasonCode, spec.Phases.PhaseA.TotalCount),
		"phaseB": skippedPhase(reasonCode, spec.Phases.PhaseB.TotalCount),
	}
	if purpose != "run" && spec.Phases.PhaseC != nil {
		out["phaseC"] = skippedPhase(reasonCode, spec.Phases.PhaseC.TotalCount)
	}
	return out
}

func phaseCount(purpose string, spec DesignPatternSpec) int {
	if purpose != "run" && spec.Phases.PhaseC != nil {
		return 3
	}
	return 2
}

func previewFromParsed(pp parsedPhase) PhasePreview {
	return PhasePreview{Passed: pp.Passed, PassedCount: pp.PassedCount, TotalCount: pp.TotalCount, ReasonCode: pp.ReasonCode}
}

func validateJob(job Job) error {
	if job.Spec.Version != 1 {
		return fmt.Errorf("%w: version", ErrInvalidJob)
	}
	switch job.RuntimeID {
	case "python", "javascript", "cpp":
	case "java":
		return fmt.Errorf("%w: java", ErrUnsupportedRuntime)
	default:
		return fmt.Errorf("%w: %s", ErrUnknownRuntime, job.RuntimeID)
	}
	if job.Source == "" || strings.ContainsRune(job.Source, '\x00') {
		return fmt.Errorf("%w: invalid pattern source", ErrInvalidJob)
	}
	if job.Purpose != "" && job.Purpose != "run" && job.Purpose != "submit" {
		return fmt.Errorf("%w: purpose", ErrInvalidJob)
	}
	if job.Purpose == "validate" {
		return fmt.Errorf("%w: purpose", ErrInvalidJob)
	}
	return nil
}

func countPyc(root string) int {
	count := 0
	_ = filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if !d.IsDir() && strings.EqualFold(filepath.Ext(d.Name()), ".pyc") {
			count++
		}
		return nil
	})
	return count
}

var reAttemptID = regexp.MustCompile(`^[a-zA-Z0-9_-]+$`)

func (r *Runner) Run(parent context.Context, job Job) (out Result, retErr error) {
	out = Result{StructuralChecks: []StructuralCheckOutcome{}, Phases: map[string]PhasePreview{}, ExternalSandbox: ExternalSandbox}
	if err := validateJob(job); err != nil {
		return out, err
	}
	purpose := job.Purpose
	if purpose == "" {
		purpose = "submit"
	}
	maxSource := job.Limits.MaxSourceBytes
	if maxSource <= 0 {
		maxSource = DefaultMaxSourceBytes
	}
	compileTimeout := DefaultCompileTimeout
	if job.Limits.CompileMs > 0 {
		compileTimeout = time.Duration(job.Limits.CompileMs) * time.Millisecond
	}
	wallTimeout := DefaultWallTimeout
	if job.Limits.WallMs > 0 {
		wallTimeout = time.Duration(job.Limits.WallMs) * time.Millisecond
	}
	maxOutput := job.Limits.OutputBytes
	if maxOutput <= 0 {
		maxOutput = DefaultMaxOutputBytes
	}

	// Source limit checked before structural analysis (matches executor.ts).
	if int64(len(job.Source)) > maxSource {
		out.Verdict = "CE"
		out.ReasonCode = "SOURCE_LIMIT"
		out.Passed = 0
		out.Total = 0
		out.Phases = skippedPhases(job.Spec, purpose, "SKIPPED_SOURCE_LIMIT")
		out.CleanupConfirmed = true
		out.WorkspaceRemoved = true
		return out, nil
	}

	analysis := AnalyzeDesignPatternStructure(job.Source, job.RuntimeID, job.Spec.StructuralRules)
	out.StructuralPassed = analysis.Passed
	out.StructuralReasonCode = analysis.ReasonCode
	out.StructuralChecks = analysis.Checks
	out.Metrics = analysis.Metrics
	totalChecks := len(analysis.Checks)
	totalWithPhases := totalChecks + phaseCount(purpose, job.Spec)

	if !analysis.Passed {
		passedChecks := 0
		for _, c := range analysis.Checks {
			if c.Passed {
				passedChecks++
			}
		}
		rc := analysis.ReasonCode
		if rc == "" {
			rc = "STRUCTURAL_RULE_FAILED"
		}
		out.Verdict = "WA"
		out.ReasonCode = rc
		out.Passed = passedChecks
		out.Total = totalWithPhases
		out.Phases = skippedPhases(job.Spec, purpose, "SKIPPED_STRUCTURAL_FAIL")
		out.CleanupConfirmed = true
		out.WorkspaceRemoved = true
		return out, nil
	}

	attemptID := "pat-" + job.JobID
	if !reAttemptID.MatchString(attemptID) {
		return out, fmt.Errorf("%w: attempt id", ErrInvalidJob)
	}
	if err := sandbox.ValidateAttemptID(attemptID); err != nil {
		return out, err
	}
	nonce, err := newNonce()
	if err != nil {
		return out, err
	}
	plan, err := buildHarness(job.RuntimeID, job.Source, job.Spec, purpose, nonce)
	if err != nil {
		return out, err
	}
	ws, err := r.Workspaces.Create(attemptID)
	if err != nil {
		out.Verdict = "SE"
		out.ReasonCode = "PATTERN_EXECUTION_ERROR"
		return out, nil
	}
	defer func() {
		out.PYCFileCount += countPyc(r.Workspaces.Root)
		_ = os.RemoveAll(ws)
		_, statErr := os.Stat(ws)
		out.WorkspaceRemoved = os.IsNotExist(statErr)
		leftover := 0
		if entries, rdErr := os.ReadDir(r.Workspaces.Root); rdErr == nil {
			for _, entry := range entries {
				if entry.Name() == "attempt-"+attemptID {
					leftover++
				}
			}
		}
		out.CleanupConfirmed = out.WorkspaceRemoved && leftover == 0
	}()

	for name, content := range plan.Files {
		if err := os.WriteFile(filepath.Join(ws, name), []byte(content), 0o600); err != nil {
			out.Verdict = "SE"
			out.ReasonCode = "PATTERN_EXECUTION_ERROR"
			return out, nil
		}
	}

	// Compile phase (real compiler or fixed syntax check).
	out.CompileAttempted = true
	var compileArgv []string
	switch job.RuntimeID {
	case "cpp":
		compileArgv = []string{r.Toolchain.GPP, "-std=c++17", "-O2", "-o", "program", "driver.cpp"}
	case "python":
		compileArgv = []string{r.Toolchain.Python, "-B", "-I", "-c", "import pathlib; compile(pathlib.Path('submission.py').read_text(encoding='utf-8'), 'submission.py', 'exec')"}
	case "javascript":
		compileArgv = []string{r.Toolchain.Node, "--check", "submission.cjs"}
	}
	comp := runPhase(parent, ws, compileArgv, "", compileTimeout, maxOutput)
	switch {
	case comp.OutputLimitExceeded:
		out.Verdict = "OLE"
		out.ReasonCode = "SANDBOX_OLE"
		out.Passed = totalChecks
		out.Total = totalWithPhases
		out.Phases = skippedPhases(job.Spec, purpose, "SKIPPED_COMPILE_ERROR")
		return out, nil
	case comp.TimedOut:
		out.Verdict = "TLE"
		out.ReasonCode = "SANDBOX_TLE"
		out.Passed = totalChecks
		out.Total = totalWithPhases
		out.Phases = skippedPhases(job.Spec, purpose, "SKIPPED_COMPILE_ERROR")
		return out, nil
	case comp.SpawnErr != nil:
		out.Verdict = "SE"
		out.ReasonCode = "PATTERN_EXECUTION_ERROR"
		return out, nil
	case comp.ExitCode != 0:
		out.Verdict = "CE"
		out.ReasonCode = "COMPILE_ERROR"
		out.Passed = totalChecks
		out.Total = totalWithPhases
		out.Phases = skippedPhases(job.Spec, purpose, "SKIPPED_COMPILE_ERROR")
		return out, nil
	}

	// Run phase with runtime driver and nonce handshake.
	out.RunAttempted = true
	var runArgv []string
	switch job.RuntimeID {
	case "cpp":
		exe := "./program"
		if _, statErr := os.Stat(filepath.Join(ws, "program.exe")); statErr == nil {
			exe = "./program.exe"
		}
		runArgv = []string{exe}
	case "python":
		runArgv = []string{r.Toolchain.Python, "-B", "-I", "driver.py"}
	case "javascript":
		runArgv = []string{r.Toolchain.Node, "driver.cjs"}
	}
	run := runPhase(parent, ws, runArgv, plan.Nonce+"\n", wallTimeout, maxOutput)
	switch {
	case run.OutputLimitExceeded:
		out.Verdict = "OLE"
		out.ReasonCode = "SANDBOX_OLE"
		out.Passed = totalChecks
		out.Total = totalWithPhases
		out.Phases = map[string]PhasePreview{}
		return out, nil
	case run.TimedOut:
		out.Verdict = "TLE"
		out.ReasonCode = "SANDBOX_TLE"
		out.Passed = totalChecks
		out.Total = totalWithPhases
		out.Phases = map[string]PhasePreview{}
		return out, nil
	case run.SpawnErr != nil:
		out.Verdict = "SE"
		out.ReasonCode = "PATTERN_EXECUTION_ERROR"
		out.Passed = totalChecks
		out.Total = totalWithPhases
		out.Phases = map[string]PhasePreview{}
		return out, nil
	case run.ExitCode != 0:
		out.Verdict = "RE"
		out.ReasonCode = "SANDBOX_RE"
		out.Passed = totalChecks
		out.Total = totalWithPhases
		out.Phases = map[string]PhasePreview{}
		return out, nil
	}

	valid, reasonCode, parsed := parseHarnessOutput(run.Stdout, plan.Nonce, purpose)
	if !valid || parsed["A"].TotalCount < 0 || (!phasesHas(parsed, "A") || !phasesHas(parsed, "B")) {
		rc := reasonCode
		if rc == "" {
			rc = "HARNESS_PROTOCOL_VIOLATION"
		}
		out.Verdict = "RE"
		out.ReasonCode = rc
		out.Passed = totalChecks
		out.Total = totalWithPhases
		out.Phases = map[string]PhasePreview{}
		return out, nil
	}

	phaseKeys := []string{"phaseA", "phaseB"}
	phaseValues := []PhasePreview{previewFromParsed(parsed["A"]), previewFromParsed(parsed["B"])}
	phasePassed := 0
	if parsed["A"].Passed {
		phasePassed++
	}
	if parsed["B"].Passed {
		phasePassed++
	}
	if purpose != "run" && phasesHas(parsed, "C") {
		phaseKeys = append(phaseKeys, "phaseC")
		phaseValues = append(phaseValues, previewFromParsed(parsed["C"]))
		if parsed["C"].Passed {
			phasePassed++
		}
	}
	for i, key := range phaseKeys {
		out.Phases[key] = phaseValues[i]
	}
	out.Total = totalChecks + len(phaseKeys)
	out.Passed = totalChecks + phasePassed
	out.Verdict = "AC"
	out.ReasonCode = "ALL_PATTERN_CHECKS_PASSED"
	if !parsed["A"].Passed {
		out.Verdict = "WA"
		out.ReasonCode = parsed["A"].ReasonCode
		if out.ReasonCode == "" {
			out.ReasonCode = "FUNCTIONAL_PARITY_FAILED"
		}
	} else if !parsed["B"].Passed {
		out.Verdict = "WA"
		out.ReasonCode = parsed["B"].ReasonCode
		if out.ReasonCode == "" {
			out.ReasonCode = "PATTERN_INVARIANT_FAILED"
		}
	} else if purpose != "run" && phasesHas(parsed, "C") && !parsed["C"].Passed {
		out.Verdict = "WA"
		out.ReasonCode = parsed["C"].ReasonCode
		if out.ReasonCode == "" {
			out.ReasonCode = "OCP_EXTENSION_PROBE_FAILED"
		}
	}
	return out, nil
}

func phasesHas(phases map[string]parsedPhase, key string) bool {
	_, ok := phases[key]
	return ok
}
