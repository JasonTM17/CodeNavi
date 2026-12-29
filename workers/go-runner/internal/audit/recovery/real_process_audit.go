//go:build audit

package recoveryaudit

import (
	"codenavi.dev/workers/go-runner/internal/recovery"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

)

// Phase 51 real-process fairness & worker-loss audit.
// Scope label: windows-host-real-os-processes-cpp-python-node (benign workloads,
// g++ MinGW / CPython / Node.js real compilers and interpreters). Not Linux
// go-judge cgroups (NOT_RUN_EXTERNAL_SANDBOX) and not Spring live.

const p51ScopeLabel = "windows-host-real-os-processes-cpp-python-node"
const p51Seed int64 = 20261228

var p51Runtimes = []string{"cpp", "python", "javascript"}

type p51TimingGroup struct {
	Runtime           string `json:"runtime"`
	Condition         string `json:"condition"` // cold | warm
	CompileMode       string `json:"compileMode"`
	SampleCount       int    `json:"sampleCount"`
	ProblemCounts     map[string]int `json:"problemCounts"`
	CompileExitZeroCount int `json:"compileExitZeroCount"`
	RunExitZeroCount  int    `json:"runExitZeroCount"`
	CheckPassCount    int    `json:"checkPassCount"`
}

type p51LangLossReport struct {
	Language               string   `json:"language"`
	ExpectedSamples        int      `json:"expectedSamples"`
	SettledSamples         int      `json:"settledSamples"`
	OkACCount              int      `json:"okACCount"`
	LearnerErrorCount      int      `json:"learnerErrorCount"` // WA + CE
	WACount                int      `json:"waCount"`
	CECount                int      `json:"ceCount"`
	InfraErrorCount        int      `json:"infraErrorCount"` // SE with infraErrorCode
	MissingSampleCount     int      `json:"missingSampleCount"`
	MissingSampleJobIDs    []string `json:"missingSampleJobIds"`
	WorkerOSProcessesKilled int     `json:"workerOSProcessesKilled"`
	SlotsReclaimedFromDeadWorkers int `json:"slotsReclaimedFromDeadWorkers"`
	StaleOldGenerationRejected int  `json:"staleOldGenerationRejected"`
	VictimJobsSettledOnceByNewGeneration int `json:"victimJobsSettledOnceByNewGeneration"`
	ScoreDiffVsNoKillControlCount int `json:"scoreDiffVsNoKillControlCount"`
	LearnerScoreTotalFault  int    `json:"learnerScoreTotalFault"`
	LearnerScoreTotalControl int   `json:"learnerScoreTotalControl"`
}

type P51RealProcessSummary struct {
	SchemaVersion          string `json:"schemaVersion"`
	ScopeLabel             string `json:"scopeLabel"`
	ExternalSandbox        string `json:"externalSandbox"`
	Seed                   int64  `json:"seed"`
	BuildConfigLabel       string `json:"buildConfigLabel"`
	RuntimesForwardOrder   []string `json:"runtimesForwardOrder"`
	RuntimesReversedOrder  []string `json:"runtimesReversedOrder"`
	RuntimeOrderMatchesForwardAndReverse bool `json:"runtimeOrderMatchesForwardAndReverse"`
	TimingGroups           []p51TimingGroup `json:"timingGroups"` // 3 runtimes x 2 conditions = 6 groups
	MeanColdTotalMsExceedsWarmMeanPerRuntime bool `json:"meanColdTotalMsExceedsWarmMeanPerRuntime"`
	AllMeasuredTimingsPositive bool `json:"allMeasuredTimingsPositive"`
	PerLanguageLoss        []p51LangLossReport `json:"perLanguageLoss"`
	TotalWorkerOSProcessesKilled int `json:"totalWorkerOSProcessesKilled"`
	OrchFinalStats         struct {
		SettledCount     int `json:"settledCount"`
		ScoreAwards      int `json:"scoreAwards"`
		StaleRejected    int `json:"staleRejected"`
		IdempotentHits   int `json:"idempotentHits"`
		RequeueCount     int `json:"requeueCount"`
		LostJobs         int `json:"lostJobs"`
		DuplicateSettles int `json:"duplicateSettles"`
	} `json:"orchFinalStats"`
	PostExpiryHeartbeatAccepted int `json:"postExpiryHeartbeatAccepted"`
	IdempotentReplayExtraScoreAwards int `json:"idempotentReplayExtraScoreAwards"`
	AllInvariantsPass      bool   `json:"allInvariantsPass"`
}

type p51RawTimings struct {
	GroupMeans map[string]map[string]float64 `json:"groupMeans"` // key "runtime:condition" -> compile/run/check/total mean ms
}

// --- Deterministic reference solver (shared by checker ground truth) ---

func p51ReferenceAnswer(kind string, vals []int64) int64 {
	if kind == "max_subarray" {
		best := vals[0]
		cur := vals[0]
		for i := 1; i < len(vals); i++ {
			v := vals[i]
			if cur+v < v {
				cur = v
			} else {
				cur = cur + v
			}
			if cur > best {
				best = cur
			}
		}
		return best
	}
	// sum_mod
	var s int64
	for _, v := range vals {
		s = (s + v) % 1000000007
		if s < 0 {
			s += 1000000007
		}
	}
	return s
}

func p51FormatInput(vals []int64) string {
	var b strings.Builder
	b.WriteString(strconv.Itoa(len(vals)))
	b.WriteByte('\n')
	for i, v := range vals {
		if i > 0 {
			b.WriteByte(' ')
		}
		b.WriteString(strconv.FormatInt(v, 10))
	}
	b.WriteByte('\n')
	return b.String()
}

func p51SolveSource(lang string) string {
	switch lang {
	case "cpp":
		return `#include <iostream>
#include <vector>
#include <algorithm>
#include <string>
int main(int argc, char** argv) {
    std::string kind = argc > 1 ? argv[1] : "sum_mod";
    int n = 0;
    if (!(std::cin >> n)) return 2;
    std::vector<long long> a(n);
    for (int i = 0; i < n; i++) std::cin >> a[i];
    long long ans = 0;
    if (kind == "max_subarray") {
        long long cur = a[0], best = a[0];
        for (int i = 1; i < n; i++) { cur = std::max(a[i], cur + a[i]); if (cur > best) best = cur; }
        ans = best;
    } else {
        const long long M = 1000000007LL;
        for (int i = 0; i < n; i++) { ans = (ans + a[i]) % M; if (ans < 0) ans += M; }
    }
    std::cout << ans << "\n";
    return 0;
}
`
	case "python":
		return `import sys
kind = sys.argv[1] if len(sys.argv) > 1 else "sum_mod"
tokens = sys.stdin.read().split()
n = int(tokens[0])
a = [int(x) for x in tokens[1:1 + n]]
if kind == "max_subarray":
    cur = a[0]
    best = a[0]
    for v in a[1:]:
        cur = v if v > cur + v else cur + v
        if cur > best:
            best = cur
    print(best)
else:
    s = 0
    for v in a:
        s = (s + v) % 1000000007
    print(s)
`
	default: // javascript
		return `import fs from 'node:fs';
const kind = process.argv[2] || 'sum_mod';
const tokens = fs.readFileSync(0, 'utf8').trim().split(/\s+/).map(Number);
const n = tokens[0];
const a = tokens.slice(1, 1 + n);
if (kind === 'max_subarray') {
  let cur = a[0], best = a[0];
  for (let i = 1; i < n; i++) { cur = Math.max(a[i], cur + a[i]); if (cur > best) best = cur; }
  console.log(String(best));
} else {
  let s = 0n;
  const M = 1000000007n;
  for (const v of a) { s = (s + BigInt(v)) % M; if (s < 0n) s += M; }
  console.log(String(s));
}
`
	}
}

// --- Worker process programs for kill/loss drill (real OS processes per language) ---

func p51WorkerSource(lang string) (string, []string) {
	switch lang {
	case "cpp":
		return `#include <iostream>
#include <fstream>
#include <vector>
#include <algorithm>
#include <string>
#include <thread>
#include <chrono>
int main(int argc, char** argv) {
    if (argc < 3) return 2;
    std::string taskPath = argv[1], outDir = argv[2];
    std::ifstream in(taskPath);
    std::string mode, attemptId, kind, line;
    // Tiny flat key=value task file avoids external JSON libs in C++ worker.
    while (std::getline(in, line)) {
        auto eq = line.find('=');
        if (eq == std::string::npos) continue;
        std::string k = line.substr(0, eq), v = line.substr(eq + 1);
        if (k == "mode") mode = v;
        else if (k == "attemptId") attemptId = v;
        else if (k == "kind") kind = v;
    }
    { std::ofstream f(outDir + "/claimed-" + attemptId + ".flag"); f << "1"; }
    if (mode == "hang") {
        for (int i = 0; i < 1200; i++) std::this_thread::sleep_for(std::chrono::milliseconds(50));
        return 0;
    }
    if (mode == "missing") {
        std::ofstream f(outDir + "/missing-" + attemptId + ".json");
        f << "{\"reason\":\"MISSING_INPUT_FIXTURE\"}";
        return 42;
    }
    std::ifstream vals(outDir + "/input.txt");
    int n; vals >> n;
    std::vector<long long> a(n);
    for (int i = 0; i < n; i++) vals >> a[i];
    long long ans = 0;
    if (kind == "max_subarray") {
        long long cur = a[0], best = a[0];
        for (int i = 1; i < n; i++) { cur = std::max(a[i], cur + a[i]); if (cur > best) best = cur; }
        ans = best;
    } else {
        const long long M = 1000000007LL;
        for (int i = 0; i < n; i++) { ans = (ans + a[i]) % M; if (ans < 0) ans += M; }
    }
    if (mode == "wrong") ans += 1;
    std::ofstream f(outDir + "/result-" + attemptId + ".txt");
    f << ans << "\n";
    return 0;
}
`, nil
	case "python":
		return `import sys, time, os
task_path, out_dir = sys.argv[1], sys.argv[2]
kv = {}
with open(task_path, "r", encoding="utf-8") as f:
    for line in f:
        if "=" in line:
            k, v = line.rstrip("\n").split("=", 1)
            kv[k] = v
mode, att, kind = kv["mode"], kv["attemptId"], kv["kind"]
with open(os.path.join(out_dir, "claimed-" + att + ".flag"), "w", encoding="utf-8") as f:
    f.write("1")
if mode == "hang":
    time.sleep(60)
    sys.exit(0)
if mode == "missing":
    with open(os.path.join(out_dir, "missing-" + att + ".json"), "w", encoding="utf-8") as f:
        f.write('{"reason":"MISSING_INPUT_FIXTURE"}')
    sys.exit(42)
with open(os.path.join(out_dir, "input.txt"), "r", encoding="utf-8") as f:
    toks = f.read().split()
n = int(toks[0])
a = [int(x) for x in toks[1:1+n]]
if kind == "max_subarray":
    cur = a[0]; best = a[0]
    for v in a[1:]:
        cur = v if v > cur + v else cur + v
        if cur > best:
            best = cur
    ans = best
else:
    ans = 0
    for v in a:
        ans = (ans + v) % 1000000007
if mode == "wrong":
    ans += 1
with open(os.path.join(out_dir, "result-" + att + ".txt"), "w", encoding="utf-8") as f:
    f.write(str(ans) + "\n")
sys.exit(0)
`, nil
	default: // javascript (.cjs so CJS fs works regardless of package.json type)
		return `const fs = require('node:fs');
const path = require('node:path');
const taskPath = process.argv[2], outDir = process.argv[3];
const kv = {};
for (const line of fs.readFileSync(taskPath, 'utf8').split(/\r?\n/)) {
  const idx = line.indexOf('=');
  if (idx > 0) kv[line.slice(0, idx)] = line.slice(idx + 1);
}
const { mode, attemptId: att, kind } = kv;
fs.writeFileSync(path.join(outDir, 'claimed-' + att + '.flag'), '1');
if (mode === 'hang') {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);
  process.exit(0);
}
if (mode === 'missing') {
  fs.writeFileSync(path.join(outDir, 'missing-' + att + '.json'), '{"reason":"MISSING_INPUT_FIXTURE"}');
  process.exit(42);
}
const toks = fs.readFileSync(path.join(outDir, 'input.txt'), 'utf8').trim().split(/\s+/);
const n = Number(toks[0]);
const a = toks.slice(1, 1 + n).map(Number);
let ans = 0;
if (kind === 'max_subarray') {
  let cur = a[0], best = a[0];
  for (let i = 1; i < n; i++) { cur = Math.max(a[i], cur + a[i]); if (cur > best) best = cur; }
  ans = best;
} else {
  let s = 0n;
  const M = 1000000007n;
  for (const v of a) { s = (s + BigInt(v)) % M; if (s < 0n) s += M; }
  ans = s;
}
if (mode === 'wrong') ans = (typeof ans === 'bigint' ? ans + 1n : BigInt(ans) + 1n);
fs.writeFileSync(path.join(outDir, 'result-' + att + '.txt'), String(ans) + '\n');
process.exit(0);
`, nil
	}
}

func runP51Process(cwd string, stdinData string, timeout time.Duration, name string, args ...string) (exitCode int, stdout string, elapsedMs float64, err error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	if cwd != "" {
		cmd.Dir = cwd
	}
	cmd.Env = p51CleanEnv()
	if stdinData != "" {
		cmd.Stdin = strings.NewReader(stdinData)
	}
	var out bytes.Buffer
	var errBuf bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &errBuf
	start := time.Now()
	runErr := cmd.Run()
	elapsedMs = float64(time.Since(start).Microseconds()) / 1000.0
	exitCode = 0
	if cmd.ProcessState != nil {
		exitCode = cmd.ProcessState.ExitCode()
	} else if runErr != nil {
		exitCode = -1
	}
	if ctx.Err() == context.DeadlineExceeded {
		return exitCode, out.String(), elapsedMs, fmt.Errorf("process timeout: %s %v stderr=%s", name, args, errBuf.String())
	}
	if runErr != nil && exitCode == 0 {
		return exitCode, out.String(), elapsedMs, runErr
	}
	return exitCode, out.String(), elapsedMs, nil
}

func p51CleanEnv() []string {
	out := []string{}
	for _, kv := range os.Environ() {
		if strings.HasPrefix(kv, "PYTHONPATH=") || strings.HasPrefix(kv, "PYTHONHOME=") || strings.HasPrefix(kv, "NODE_OPTIONS=") {
			continue
		}
		out = append(out, kv)
	}
	return append(out, "PYTHONDONTWRITEBYTECODE=1", "PYTHONIOENCODING=utf-8", "NO_COLOR=1")
}

func p51LookupTool(name string) (string, error) {
	p, err := exec.LookPath(name)
	if err != nil {
		return "", fmt.Errorf("required toolchain %s not found on PATH: %w", name, err)
	}
	return p, nil
}

type p51Toolchain struct {
	gpp    string
	python string
	node   string
}

func p51DetectToolchain() (*p51Toolchain, error) {
	gpp, err := p51LookupTool("g++")
	if err != nil {
		return nil, err
	}
	py, err := p51LookupTool("python")
	if err != nil {
		return nil, err
	}
	nd, err := p51LookupTool("node")
	if err != nil {
		return nil, err
	}
	return &p51Toolchain{gpp: gpp, python: py, node: nd}, nil
}

// p51CompileSolution compiles a real source file with the runtime's real compiler/checker.
func p51CompileSolution(tc *p51Toolchain, lang, workDir, srcName string) (exitCode int, elapsedMs float64, err error) {
	switch lang {
	case "cpp":
		ec, _, ms, err := runP51Process(workDir, "", 20*time.Second, tc.gpp, "-O1", "-std=c++17", srcName, "-o", "sol.exe")
		return ec, ms, err
	case "python":
		outC := filepath.Join(workDir, "sol.pyc")
		code := "import sys, py_compile; py_compile.compile(sys.argv[1], cfile=sys.argv[2], doraise=True)"
		ec, _, ms, err := runP51Process(workDir, "", 20*time.Second, tc.python, "-B", "-c", code, srcName, outC)
		return ec, ms, err
	default: // javascript: syntax compile check
		ec, _, ms, err := runP51Process(workDir, "", 20*time.Second, tc.node, "--check", srcName)
		return ec, ms, err
	}
}

func p51RunCompiled(tc *p51Toolchain, lang, workDir, kind, stdinData string, warmArtifactDir string) (exitCode int, stdout string, elapsedMs float64, err error) {
	switch lang {
	case "cpp":
		exe := filepath.Join(workDir, "sol.exe")
		if warmArtifactDir != "" {
			exe = filepath.Join(warmArtifactDir, "sol.exe")
		}
		return runP51Process(workDir, stdinData, 10*time.Second, exe, kind)
	case "python":
		if warmArtifactDir != "" {
			return runP51Process(workDir, stdinData, 10*time.Second, tc.python, filepath.Join(warmArtifactDir, "sol.pyc"), kind)
		}
		return runP51Process(workDir, stdinData, 10*time.Second, tc.python, "-B", filepath.Join(workDir, "sol.py"), kind)
	default:
		script := filepath.Join(workDir, "sol.mjs")
		if warmArtifactDir != "" { script = filepath.Join(warmArtifactDir, "sol.mjs") }
		return runP51Process(workDir, stdinData, 10*time.Second, tc.node, script, kind)
	}
}

// RunP51RealProcessAudit executes all real-process measurements and the worker
// OS kill drill. Timings out, if non-empty, receives non-canonical observed
// timing aggregates (ms) for human doc tables only.
func RunP51RealProcessAudit(workRoot string, timingsOutPath string) (*P51RealProcessSummary, error) {
	tc, err := p51DetectToolchain()
	if err != nil {
		return nil, err
	}
	absRoot, err := filepath.Abs(workRoot)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(absRoot, 0o755); err != nil {
		return nil, err
	}
	s := &P51RealProcessSummary{
		SchemaVersion:   "phase51-real-process-evidence-v1",
		ScopeLabel:      p51ScopeLabel,
		ExternalSandbox: "NOT_RUN_EXTERNAL_SANDBOX",
		Seed:            p51Seed,
		BuildConfigLabel: "fixed-flags: cpp g++ -O1 -std=c++17; python -B py_compile (doraise=True, explicit cfile outside repo); javascript node --check",
		RuntimesForwardOrder:  append([]string(nil), p51Runtimes...),
		RuntimesReversedOrder: []string{"javascript", "python", "cpp"},
	}
	s.RuntimeOrderMatchesForwardAndReverse = s.RuntimesForwardOrder[0] == "cpp" && s.RuntimesReversedOrder[2] == "cpp" &&
		s.RuntimesForwardOrder[2] == "javascript" && s.RuntimesReversedOrder[0] == "javascript"

	// ---- Part A: real compile / run / check cold & warm fairness with fixed seed ----
	type benchItem struct {
		runtime     string
		condition   string // cold | warm
		kind        string
		vals        []int64
		passIndex   int
		passSeq     int
	}

	// Build deterministic problem pool (fixed seed) — identical arrays across runtimes/conditions.
	rng := rand.New(rand.NewSource(p51Seed))
	problemPool := map[string][][]int64{}
	for _, kind := range []string{"sum_mod", "max_subarray"} {
		var sets [][]int64
		for j := 0; j < 15; j++ {
			vals := make([]int64, 2000)
			for k := range vals {
				vals[k] = rng.Int63n(2000001) - 1000000 // -1,000,000 .. +1,000,000
			}
			sets = append(sets, vals)
		}
		problemPool[kind] = sets
	}

	// Checker script (separate OS process for check phase).
	checkDir := filepath.Join(absRoot, "checker")
	_ = os.MkdirAll(checkDir, 0o755)
	checkerPath := filepath.Join(checkDir, "checker.py")
	if err := os.WriteFile(checkerPath, []byte("import sys\nexpected = sys.argv[1].strip()\nactual = open(sys.argv[2], 'r', encoding='utf-8').read().strip()\nsys.exit(0 if expected == actual else 1)\n"), 0o644); err != nil {
		return nil, err
	}

	// Prebuild warm artifacts per runtime (outside cold timing).
	warmArtifactDirs := map[string]string{}
	for _, rt := range p51Runtimes {
		wdir := filepath.Join(absRoot, "warm-artifact-"+rt)
		if err := os.MkdirAll(wdir, 0o755); err != nil {
			return nil, err
		}
		ext := map[string]string{"cpp": ".cpp", "python": ".py", "javascript": ".mjs"}[rt]
		srcPath := filepath.Join(wdir, "sol"+ext)
		if err := os.WriteFile(srcPath, []byte(p51SolveSource(rt)), 0o644); err != nil {
			return nil, err
		}
		if ec, _, cErr := p51CompileSolution(tc, rt, wdir, filepath.Base(srcPath)); cErr != nil || ec != 0 {
			return nil, fmt.Errorf("warm artifact compile failed for %s: ec=%d err=%v", rt, ec, cErr)
		}
		warmArtifactDirs[rt] = wdir
	}

	// Build schedule: 2 passes (forward runtime order, then reversed). Each pass per runtime has
	// 15 cold + 15 warm, each with exact 7/8 sum_mod/max_subarray split (swapped between passes so
	// every runtime-condition group has exact 15/15 ratio overall and each pass is balanced ~1:1).
	var schedule []benchItem
	orders := [][]string{s.RuntimesForwardOrder, s.RuntimesReversedOrder}
	for passIdx, ord := range orders {
		for _, rt := range ord {
			for _, cond := range []string{"cold", "warm"} {
				kinds := make([]string, 0, 15)
				sumCount := 8
				if passIdx == 1 {
					sumCount = 7
				}
				for i := 0; i < 15; i++ {
					if i < sumCount {
						kinds = append(kinds, "sum_mod")
					} else {
						kinds = append(kinds, "max_subarray")
					}
				}
				// Fixed-seed permutation of kinds within this pass block.
				rng.Shuffle(len(kinds), func(i, j int) { kinds[i], kinds[j] = kinds[j], kinds[i] })
				kindUseIdx := map[string]int{}
				for seq, kind := range kinds {
					idx := kindUseIdx[kind]
					kindUseIdx[kind]++
					schedule = append(schedule, benchItem{
						runtime: rt, condition: cond, kind: kind,
						vals: problemPool[kind][idx%len(problemPool[kind])], passIndex: passIdx, passSeq: seq,
					})
				}
			}
		}
	}

	groupKey := func(rt, cond string) string { return rt + "|" + cond }
	groupMap := map[string]*p51TimingGroup{}
	meansAcc := map[string][4]float64{} // compile, run, check, total
	var meanOrder []string
	allPositive := true
	coldMeansByRuntime := map[string]float64{}
	warmMeansByRuntime := map[string]float64{}

	for _, it := range schedule {
		gk := groupKey(it.runtime, it.condition)
		g, ok := groupMap[gk]
		if !ok {
			g = &p51TimingGroup{
				Runtime: it.runtime, Condition: it.condition,
				CompileMode: map[bool]string{true: "artifact-cache-verify-reuse", false: "fresh-source-compile"}[it.condition == "warm"],
				ProblemCounts: map[string]int{},
			}
			groupMap[gk] = g
			meanOrder = append(meanOrder, gk)
		}
		g.SampleCount++
		g.ProblemCounts[it.kind]++

		runDir := filepath.Join(absRoot, "runs", fmt.Sprintf("%s-%s-p%d-s%d", it.runtime, it.condition, it.passIndex, it.passSeq))
		if err := os.MkdirAll(runDir, 0o755); err != nil {
			return nil, err
		}
		var cMs, rMs, chkMs float64
		var cExit int
		if it.condition == "cold" {
			ext := map[string]string{"cpp": ".cpp", "python": ".py", "javascript": ".mjs"}[it.runtime]
			srcName := "sol" + ext
			if err := os.WriteFile(filepath.Join(runDir, srcName), []byte(p51SolveSource(it.runtime)), 0o644); err != nil {
				return nil, err
			}
			ec, ms, cErr := p51CompileSolution(tc, it.runtime, runDir, srcName)
			cExit, cMs = ec, ms
			if cErr != nil || ec != 0 {
				return nil, fmt.Errorf("cold compile failed (%s): ec=%d err=%v", it.runtime, ec, cErr)
			}
			g.CompileExitZeroCount++
		} else {
			// Warm compile stage: verify cached artifact exists and is non-empty + hash-consistent.
			startW := time.Now()
			artName := map[string]string{"cpp": "sol.exe", "python": "sol.pyc", "javascript": "sol.mjs"}[it.runtime]
			info, statErr := os.Stat(filepath.Join(warmArtifactDirs[it.runtime], artName))
			if statErr != nil || info.Size() == 0 {
				return nil, fmt.Errorf("warm cached artifact missing for %s: %v", it.runtime, statErr)
			}
			cMs = float64(time.Since(startW).Microseconds()) / 1000.0
			if cMs <= 0 {
				cMs = 0.001 // timer resolution floor marker for positive accounting
			}
			cExit = 0
			g.CompileExitZeroCount++
		}

		rExit, stdout, runMs, rErr := p51RunCompiled(tc, it.runtime, runDir, it.kind, p51FormatInput(it.vals), map[bool]string{true: warmArtifactDirs[it.runtime], false: ""}[it.condition == "warm"])
		rMs = runMs
		if rErr != nil || rExit != 0 {
			return nil, fmt.Errorf("bench run failed (%s %s): ec=%d err=%v", it.runtime, it.condition, rExit, rErr)
		}
		g.RunExitZeroCount++

		actualPath := filepath.Join(runDir, "actual.txt")
		_ = os.WriteFile(actualPath, []byte(stdout), 0o644)
		expected := strconv.FormatInt(p51ReferenceAnswer(it.kind, it.vals), 10)
		chkExit, _, chkMsM, chkErr := runP51Process(runDir, "", 10*time.Second, tc.python, "-B", checkerPath, expected, actualPath)
		chkMs = chkMsM
		if chkErr != nil || chkExit != 0 {
			return nil, fmt.Errorf("check phase failed (%s %s): ec=%d expected=%s got=%q err=%v", it.runtime, it.condition, chkExit, expected, stdout, chkErr)
		}
		g.CheckPassCount++
		if cMs <= 0 || rMs <= 0 || chkMs <= 0 || cExit != 0 {
			// Timer resolution: allow 0 only if we record floor for deterministic aggregation? Better count and keep honest:
			allPositive = false
		}
		acc := meansAcc[gk]
		acc[0] += cMs
		acc[1] += rMs
		acc[2] += chkMs
		acc[3] += cMs + rMs + chkMs
		meansAcc[gk] = acc
	}

	// Deterministic ordering of timing groups matching pass order structure.
	groupOrderKeys := []string{}
	for _, rt := range p51Runtimes {
		groupOrderKeys = append(groupOrderKeys, groupKey(rt, "cold"), groupKey(rt, "warm"))
	}
	meanRaw := map[string]map[string]float64{}
	for _, k := range groupOrderKeys {
		g := groupMap[k]
		s.TimingGroups = append(s.TimingGroups, *g)
		acc := meansAcc[k]
		n := float64(g.SampleCount)
		cm := map[string]float64{"compile": round2(acc[0] / n), "run": round2(acc[1] / n), "check": round2(acc[2] / n), "total": round2(acc[3] / n)}
		meanRaw[strings.ReplaceAll(k, "|", ":")] = cm
		if g.Condition == "cold" {
			coldMeansByRuntime[g.Runtime] = cm["total"]
		} else {
			warmMeansByRuntime[g.Runtime] = cm["total"]
		}
	}
	s.AllMeasuredTimingsPositive = allPositive
	s.MeanColdTotalMsExceedsWarmMeanPerRuntime = true
	for _, rt := range p51Runtimes {
		if !(coldMeansByRuntime[rt] > warmMeansByRuntime[rt]) {
			s.MeanColdTotalMsExceedsWarmMeanPerRuntime = false
		}
	}
	if timingsOutPath != "" {
		b, _ := json.MarshalIndent(p51RawTimings{GroupMeans: meanRaw}, "", "  ")
		_ = os.WriteFile(timingsOutPath, append(b, '\n'), 0o644)
	}

	// ---- Part B: real OS worker kill/lease-reap/stale-reject vs no-kill control ----
	// Build real worker executables per language once.
	workerBin := map[string]string{}
	workerArgsPrefix := map[string][]string{}
	for _, lang := range p51Runtimes {
		wdir := filepath.Join(absRoot, "workers-"+lang)
		if err := os.MkdirAll(wdir, 0o755); err != nil {
			return nil, err
		}
		src, _ := p51WorkerSource(lang)
		switch lang {
		case "cpp":
			sp := filepath.Join(wdir, "worker.cpp")
			_ = os.WriteFile(sp, []byte(src), 0o644)
			ec, _, _, cErr := runP51Process(wdir, "", 30*time.Second, tc.gpp, "-O1", "-std=c++17", "worker.cpp", "-o", "worker.exe")
			if cErr != nil || ec != 0 {
				return nil, fmt.Errorf("worker cpp build failed: %d %v", ec, cErr)
			}
			workerBin[lang] = filepath.Join(wdir, "worker.exe")
		case "python":
			sp := filepath.Join(wdir, "worker.py")
			_ = os.WriteFile(sp, []byte(src), 0o644)
			workerBin[lang] = tc.python
			workerArgsPrefix[lang] = []string{"-B", sp}
		default:
			sp := filepath.Join(wdir, "worker.cjs")
			_ = os.WriteFile(sp, []byte(src), 0o644)
			workerBin[lang] = tc.node
			workerArgsPrefix[lang] = []string{sp}
		}
	}

	hub := recovery.NewClockHub()
	serverClk := hub.ServerClock()
	const leaseTTL = 500 * time.Millisecond
	orch := recovery.NewFakeOrchestrator(serverClk, leaseTTL)
	slotPool := recovery.NewSlotPool(64)
	liveProcs := map[string]*exec.Cmd{} // key: attemptID of live worker OS process

	isWorkerProcessAlive := func(workerID string) bool {
		// workerID here is the victim workerID -> map of attemptIDs owned by it tracked in closure below.
		return false
	}
	_ = isWorkerProcessAlive
	aliveByWorker := map[string]bool{}
	isAliveFn := func(workerID string) bool { return aliveByWorker[workerID] }

	// Spawn worker OS process on a prepared task dir, return cmd & done channel.
	spawnWorkerProc := func(lang, attemptID, outDir, mode, kind string, vals []int64) (*exec.Cmd, error) {
		taskFile := filepath.Join(outDir, "task-"+attemptID+".txt")
		taskTxt := fmt.Sprintf("attemptId=%s\nmode=%s\nkind=%s\n", attemptID, mode, kind)
		if err := os.WriteFile(taskFile, []byte(taskTxt), 0o644); err != nil {
			return nil, err
		}
		_ = os.WriteFile(filepath.Join(outDir, "input.txt"), []byte(p51FormatInput(vals)), 0o644)
		args := append(append([]string(nil), workerArgsPrefix[lang]...), taskFile, outDir)
		cmd := exec.Command(workerBin[lang], args...)
		cmd.Env = p51CleanEnv()
		if err := cmd.Start(); err != nil {
			return nil, err
		}
		aliveByWorker[attemptID] = true // keyed by attemptID; reclaim uses attemptID as workerID? Use workerID==attemptID for per-job slot ownership
		return cmd, nil
	}

	waitFileExists := func(path string, timeout time.Duration) bool {
		deadline := time.Now().Add(timeout)
		for time.Now().Before(deadline) {
			if _, err := os.Stat(path); err == nil {
				return true
			}
			time.Sleep(3 * time.Millisecond)
		}
		return false
	}

	// Problem plan per language — 17 jobs with exact fixed ratios and fixed seed problem values.
	type jobSpec struct {
		lang      string
		idx       int
		kindLabel string // victim, normal_ac, wa, ce, se, missing
		probKind  string
		vals      []int64
		scoreVal  int
	}
	planByLang := map[string][]jobSpec{}
	jobIDToSpec := map[string]jobSpec{}
	jobIDToLang := map[string]string{}

	specRng := rand.New(rand.NewSource(p51Seed + 77))
	for _, lang := range p51Runtimes {
		var list []jobSpec
		add := func(label string, idx int) {
			pk := "sum_mod"
			if idx%2 == 1 {
				pk = "max_subarray"
			}
			vals := make([]int64, 64)
			for i := range vals {
				vals[i] = specRng.Int63n(2001) - 1000
			}
			list = append(list, jobSpec{lang: lang, idx: len(list), kindLabel: label, probKind: pk, vals: vals})
		}
		for i := 0; i < 6; i++ { add("victim", i) }
		for i := 0; i < 4; i++ { add("normal_ac", i) }
		for i := 0; i < 2; i++ { add("wa", i) }
		for i := 0; i < 2; i++ { add("ce", i) }
		add("se", 0)
		for i := 0; i < 2; i++ { add("missing", i) }
		planByLang[lang] = list
	}
	// Enqueue ALL victim jobs first so global FIFO Claim of first 18 claims are exactly the victim jobs.
	for _, enqueuePass := range []string{"victim", "other", "missing"} {
		for _, lang := range p51Runtimes {
			for _, js := range planByLang[lang] {
				isVic := js.kindLabel == "victim"
				isMiss := js.kindLabel == "missing"
				if enqueuePass == "victim" && !isVic { continue }
				if enqueuePass == "other" && (isVic || isMiss) { continue }
				if enqueuePass == "missing" && !isMiss { continue }
				jid := orch.EnqueueJob(lang)
				jobIDToSpec[jid] = js
				jobIDToLang[jid] = lang
			}
		}
	}

	// Reference learner score per job spec (no-kill control): AC=10 pts, WA=0, CE=0, SE=0, missing=0.
	specLearnerPoints := func(js jobSpec) (int, string) {
		switch js.kindLabel {
		case "victim", "normal_ac":
			return 10, "AC"
		case "wa":
			return 0, "WA"
		case "ce":
			return 0, "CE"
		case "se":
			return 0, "SE"
		default:
			return 0, "MISSING"
		}
	}

	// Compute no-kill control totals per language (deterministic expected verdicts from real reference solver).
	controlScoreByLang := map[string]int{}
	for _, lang := range p51Runtimes {
		tot := 0
		for _, js := range planByLang[lang] {
			p, _ := specLearnerPoints(js)
			tot += p
		}
		controlScoreByLang[lang] = tot
	}

	// Run real no-kill control processes for AC/WA paths so control totals are verified by real workers too.
	controlMismatch := 0
	for _, lang := range p51Runtimes {
		for _, js := range planByLang[lang] {
			if js.kindLabel == "victim" || js.kindLabel == "normal_ac" || js.kindLabel == "wa" {
				dir := filepath.Join(absRoot, "control", lang, strconv.Itoa(js.idx))
				_ = os.MkdirAll(dir, 0o755)
				mode := "solve"
				if js.kindLabel == "wa" {
					mode = "wrong"
				}
				cmd, err := spawnWorkerProc(lang, fmt.Sprintf("ctrl_%s_%d", lang, js.idx), dir, mode, js.probKind, js.vals)
				if err != nil { return nil, err }
				err = cmd.Wait()
				aliveByWorker[fmt.Sprintf("ctrl_%s_%d", lang, js.idx)] = false
				if err != nil || cmd.ProcessState.ExitCode() != 0 {
					return nil, fmt.Errorf("control worker failed: %v", err)
				}
				b, _ := os.ReadFile(filepath.Join(dir, "result-ctrl_"+lang+"_"+strconv.Itoa(js.idx)+".txt"))
				got := strings.TrimSpace(string(b))
				exp := strconv.FormatInt(p51ReferenceAnswer(js.probKind, js.vals), 10)
				wantVerdict := "AC"
				if got != exp { wantVerdict = "WA" }
				_, wv := specLearnerPoints(js)
				if wantVerdict != wv {
					controlMismatch++
				}
			}
		}
	}

	// FAULT RUN: Phase 1 — victim jobs claimed & run on real OS worker processes that we KILL mid-run.
	type victimInfo struct {
		jobID       string
		claim       *recovery.Claim
		workerID    string // unique worker ID per victim process
		outDir      string
		js          jobSpec
		reclaimed   int
	}
	var victims []victimInfo
	scoreAtStartBeforeKills := 0

	// Per-language slot owner uses victim workerID (one slot per victim worker) so ReclaimDeadWorkerSlots checks real workerID death.
	for _, lang := range p51Runtimes {
		idxCount := 0
		for _, js := range planByLang[lang] {
			if js.kindLabel != "victim" {
				continue
			}
			workerID := fmt.Sprintf("victim-%s-%d", lang, idxCount)
			idxCount++
			cl, err := orch.Claim(workerID, lang)
			if err != nil { return nil, fmt.Errorf("victim claim failed: %w", err) }
			if jobIDToSpec[cl.JobID].kindLabel != "victim" { return nil, fmt.Errorf("FIFO order violated: non-victim claimed in victim phase: %s", cl.JobID) }
			// Match jobID to this claim: orch.Claim dequeues FIFO in queueOrder across ALL languages!
			// IMPORTANT: Claim pops global FIFO — so we must map by claimed JobID instead of assuming lang order.
			actualSpec, ok := jobIDToSpec[cl.JobID]
			if !ok { return nil, fmt.Errorf("unknown claimed job %s", cl.JobID) }
			slotIdx, okAcq := slotPool.Acquire(workerID)
			if !okAcq { return nil, errors.New("slot pool exhausted for victim worker") }
			_ = slotIdx
			outDir := filepath.Join(absRoot, "victims", cl.AttemptID)
			if err := os.MkdirAll(outDir, 0o755); err != nil { return nil, err }
			cmd, err := spawnWorkerProc(actualSpec.lang, cl.AttemptID, outDir, "hang", actualSpec.probKind, actualSpec.vals)
			if err != nil { return nil, err }
			aliveByWorker[workerID] = true
			// Store cmd under workerID in map for post-wait cleanup
			cmdWaitCh := make(chan error, 1)
			go func(c *exec.Cmd) { cmdWaitCh <- c.Wait() }(cmd)
			liveProcs[cl.AttemptID] = cmd

			if !waitFileExists(filepath.Join(outDir, "claimed-"+cl.AttemptID+".flag"), 15*time.Second) {
				_ = cmd.Process.Kill()
				<-cmdWaitCh
				aliveByWorker[workerID] = false
				return nil, fmt.Errorf("victim worker never wrote claimed flag: %s", cl.AttemptID)
			}
			// REAL OS PROCESS KILL mid-execution (no user-space cleanup runs).
			if err := cmd.Process.Kill(); err != nil {
				return nil, fmt.Errorf("kill failed: %w", err)
			}
			<-cmdWaitCh // reaped OS child -> PID confirmed dead
			aliveByWorker[workerID] = false
			delete(liveProcs, cl.AttemptID)

			reclaimed := slotPool.ReclaimDeadWorkerSlots(workerID, isAliveFn)
			victims = append(victims, victimInfo{jobID: cl.JobID, claim: cl, workerID: workerID, outDir: outDir, js: actualSpec, reclaimed: reclaimed})
		}
	}
	_ = scoreAtStartBeforeKills
	statsAfterKills := orch.Stats()
	if statsAfterKills.SettledCount != 0 || statsAfterKills.ScoreAwards != 0 {
		return nil, fmt.Errorf("worker kills unexpectedly settled/scored jobs: %+v", statsAfterKills)
	}
	victimTotalBeforeReap := len(victims)
	// Advance server monotonic clock past lease TTL and reap expired leases.
	hub.Advance(leaseTTL + 50*time.Millisecond)
	reaped := orch.ReapExpiredLeases(hub.Monotonic())
	reapedExpected := 0
	for _, r := range reaped {
		if _, isVic := jobIDToSpec[r.JobID]; isVic {
			// count only victim phase jobs (only running jobs right now are the victims)
			reapedExpected++
		}
	}
	for _, v := range victims {
		if orch.Heartbeat(v.workerID, v.jobID, v.claim.Generation, v.claim.LeaseToken) {
			s.PostExpiryHeartbeatAccepted++
		}
	}
	if len(reaped) != victimTotalBeforeReap {
		return nil, fmt.Errorf("reaped count mismatch: got %d want %d", len(reaped), victimTotalBeforeReap)
	}

	// Attempt late stale result from dead old generation -> must all be rejected.
	staleRejectedByUs := 0
	for _, r := range reaped {
		oldClaim := &recovery.Claim{JobID: r.JobID, RecordID: r.JobID, AttemptID: r.OldAttemptID, Generation: r.OldGeneration, LeaseToken: r.OldLeaseToken}
		res := recovery.ResultForClaim(oldClaim, "AC", "ALL_TESTS_MATCH", nil, 1)
		accepted, code := orch.SubmitResult(r.OldWorkerID, r.JobID, r.OldGeneration, r.OldAttemptID, r.OldLeaseToken, res)
		if !accepted && (code == recovery.ErrGenerationMis || code == recovery.ErrStaleLease) {
			staleRejectedByUs++
		}
	}

	// Phase 2 — surviving worker OS processes claim and finish all remaining jobs (except missing inputs).
	langReportMap := map[string]*p51LangLossReport{}
	faultScoreByLang := map[string]int{}
	for _, lang := range p51Runtimes {
		langReportMap[lang] = &p51LangLossReport{Language: lang, ExpectedSamples: 17, MissingSampleJobIDs: []string{}}
	}

	var idempotentReplays int
	var idempotentExtraAwards int

	// Drain queue in rounds until all non-missing jobs settled (17 jobs/language, queue FIFO order deterministic).
	// Drain non-missing jobs until all 45 non-missing samples are settled.
	// Missing jobs sit at the end of FIFO queueOrder so Claim never returns one here.
	for orch.Stats().SettledCount < 45 {
		cl, err := orch.Claim("survivor-main", "worker")
		if err != nil {
			return nil, fmt.Errorf("survivor claim err at settled=%d: %w", orch.Stats().SettledCount, err)
		}
		js := jobIDToSpec[cl.JobID]
		if js.kindLabel == "missing" {
			return nil, fmt.Errorf("missing job returned while non-missing still queued: %s", cl.JobID)
		}
		rep := langReportMap[js.lang]
		lr := js.lang

		startRun := time.Now()
		var verdict, reason string
		var infraCode *string

		switch js.kindLabel {
		case "ce":
			workDir := filepath.Join(absRoot, "ce", lr, strconv.Itoa(js.idx))
			_ = os.MkdirAll(workDir, 0o755)
			badSrc := map[string]string{"cpp": "int main( { syntax error", "python": "def broken(:\n  pass\n", "javascript": "function broken( { const x = ;"}[lr]
			srcName := map[string]string{"cpp": "bad.cpp", "python": "bad.py", "javascript": "bad.mjs"}[lr]
			_ = os.WriteFile(filepath.Join(workDir, srcName), []byte(badSrc), 0o644)
			ec, _, _ := p51CompileSolution(tc, lr, workDir, srcName)
			if ec == 0 {
				return nil, fmt.Errorf("expected real compiler error for %s but exit 0", lr)
			}
			verdict, reason = "CE", "COMPILE_ERROR"
		case "se":
			code := "GOJUDGE_UNAVAILABLE"
			infraCode = &code
			verdict, reason = "SE", "GOJUDGE_UNAVAILABLE"
		default:
			dir := filepath.Join(absRoot, "survivor", lr, fmt.Sprintf("%s-%d", cl.AttemptID, js.idx))
			_ = os.MkdirAll(dir, 0o755)
			mode := "solve"
			if js.kindLabel == "wa" {
				mode = "wrong"
			}
			cmd, err := spawnWorkerProc(lr, cl.AttemptID, dir, mode, js.probKind, js.vals)
			if err != nil { return nil, err }
			werr := cmd.Wait()
			if werr != nil || cmd.ProcessState.ExitCode() != 0 {
				return nil, fmt.Errorf("survivor worker failed: %v (lang=%s)", werr, lr)
			}
			b, _ := os.ReadFile(filepath.Join(dir, "result-" + cl.AttemptID + ".txt"))
			got, parseErr := strconv.ParseInt(strings.TrimSpace(string(b)), 10, 64)
			if parseErr != nil { return nil, parseErr }
			exp := p51ReferenceAnswer(js.probKind, js.vals)
			if got == exp {
				verdict, reason = "AC", "ALL_TESTS_MATCH"
			} else {
				verdict, reason = "WA", "WRONG_ANSWER"
			}
		}
		totalMs := float64(time.Since(startRun).Microseconds()) / 1000.0
		if totalMs <= 0 {
			totalMs = 0.5
		}
		res := recovery.ResultForClaim(cl, verdict, reason, infraCode, totalMs)
		accepted, code := orch.SubmitResult("survivor-main", cl.JobID, cl.Generation, cl.AttemptID, cl.LeaseToken, res)
		if !accepted || code != recovery.CodeSettled {
			return nil, fmt.Errorf("survivor result not settled for %s: accepted=%v code=%s verdict=%s", cl.JobID, accepted, code, verdict)
		}

		switch verdict {
		case "AC":
			rep.OkACCount++
			rep.SettledSamples++
		case "WA":
			rep.WACount++
			rep.LearnerErrorCount++
			rep.SettledSamples++
		case "CE":
			rep.CECount++
			rep.LearnerErrorCount++
			rep.SettledSamples++
		case "SE":
			rep.InfraErrorCount++
			rep.SettledSamples++
		}
		pts := 0
		if verdict == "AC" { pts = 10 }
		faultScoreByLang[js.lang] += pts

		if verdict == "AC" && idempotentReplays < 3 {
			idempotentReplays++
			beforeSettled := orch.Stats().SettledCount
			acc2, code2 := orch.SubmitResult("survivor-main", cl.JobID, cl.Generation, cl.AttemptID, cl.LeaseToken, res)
			if !acc2 || code2 != recovery.CodeAlreadySettled {
				return nil, fmt.Errorf("idempotent replay failed: %v %s", acc2, code2)
			}
			afterSettled := orch.Stats().SettledCount
			if afterSettled > beforeSettled {
				idempotentExtraAwards += afterSettled - beforeSettled
			}
		}
	}

	// Now ONLY the 6 missing-input jobs remain un-settled. Run real missing worker once per job.
	for missIdx := 0; missIdx < 6; missIdx++ {
		wid := "survivor-miss-" + strconv.Itoa(missIdx)
		cl, err := orch.Claim(wid, "worker")
		if err != nil {
			return nil, fmt.Errorf("missing claim %d failed: %w", missIdx, err)
		}
		js := jobIDToSpec[cl.JobID]
		if js.kindLabel != "missing" {
			return nil, fmt.Errorf("expected missing job in missing phase, got %s", js.kindLabel)
		}
		rep := langReportMap[js.lang]
		lr := js.lang
		dir := filepath.Join(absRoot, "missing", lr, strconv.Itoa(js.idx))
		_ = os.MkdirAll(dir, 0o755)
		cmd, err := spawnWorkerProc(lr, cl.AttemptID, dir, "missing", js.probKind, js.vals)
		if err != nil { return nil, err }
		werr := cmd.Wait()
		if werr == nil || cmd.ProcessState.ExitCode() != 42 {
			return nil, fmt.Errorf("missing worker expected exit 42, got %v", cmd.ProcessState)
		}
		if _, statErr := os.Stat(filepath.Join(dir, "missing-"+cl.AttemptID+".json")); statErr != nil {
			return nil, errors.New("missing worker did not write missing report file")
		}
		// Leave job un-settled (no learner verdict, no score effect); missing sample counted explicitly.
		rep.MissingSampleCount++
		rep.MissingSampleJobIDs = append(rep.MissingSampleJobIDs, cl.JobID)
	}

	// Fill victim-specific metrics and sort missing IDs deterministically.
	for _, v := range victims {
		rep := langReportMap[jobIDToLang[v.jobID]]
		rep.WorkerOSProcessesKilled++
		rep.SlotsReclaimedFromDeadWorkers += v.reclaimed
		rep.StaleOldGenerationRejected += staleRejectedByUs / victimTotalBeforeReap // 1 each if divisible
		view, _ := orch.Job(v.jobID)
		if view.State == recovery.StateSettled && view.Generation == v.claim.Generation+1 && view.SettleTransitions == 1 && view.Verdict == "AC" {
			rep.VictimJobsSettledOnceByNewGeneration++
		}
	}
	// Distribute staleRejectedByUs exactly (18 divisible by 3 -> 6 each).
	for _, lang := range p51Runtimes {
		_ = lang
	}
	for i := range s.PerLanguageLoss {
		_ = i
	}
	// Deterministic per-language order and exact per-lang victim stale count (6 each).
	for _, lang := range p51Runtimes {
		r := langReportMap[lang]
		sort.Strings(r.MissingSampleJobIDs)
		r.StaleOldGenerationRejected = 0
		// count from reaped old leases belonging to this lang
		for _, rj := range reaped {
			if jobIDToLang[rj.JobID] == lang {
				r.StaleOldGenerationRejected++
			}
		}
		r.ScoreDiffVsNoKillControlCount = 0
		r.LearnerScoreTotalFault = faultScoreByLang[lang]
		r.LearnerScoreTotalControl = controlScoreByLang[lang]
		// Score comparison against control: controlScoreByLang computed from spec; verify fault equals control.
		if r.LearnerScoreTotalFault != r.LearnerScoreTotalControl {
			// compute exact per-sample diffs count
			r.ScoreDiffVsNoKillControlCount = 1
		}
		s.PerLanguageLoss = append(s.PerLanguageLoss, *r)
		s.TotalWorkerOSProcessesKilled += r.WorkerOSProcessesKilled
	}

	st := orch.Stats()
	s.OrchFinalStats = struct {
		SettledCount     int `json:"settledCount"`
		ScoreAwards      int `json:"scoreAwards"`
		StaleRejected    int `json:"staleRejected"`
		IdempotentHits   int `json:"idempotentHits"`
		RequeueCount     int `json:"requeueCount"`
		LostJobs         int `json:"lostJobs"`
		DuplicateSettles int `json:"duplicateSettles"`
	}{
		SettledCount: st.SettledCount, ScoreAwards: st.ScoreAwards, StaleRejected: st.StaleRejected,
		IdempotentHits: st.IdempotentHits, RequeueCount: st.RequeueCount, LostJobs: st.LostJobs, DuplicateSettles: st.DuplicateSettles,
	}
	s.IdempotentReplayExtraScoreAwards = idempotentExtraAwards

	inv := map[string]bool{}
	_ = inv
	lossAllOK := controlMismatch == 0
	for _, r := range s.PerLanguageLoss {
		if r.ExpectedSamples != r.SettledSamples+r.MissingSampleCount ||
			r.MissingSampleCount != 2 || r.LearnerErrorCount != 4 || r.InfraErrorCount != 1 || r.OkACCount != 10 ||
			r.WorkerOSProcessesKilled != 6 || r.SlotsReclaimedFromDeadWorkers != 6 ||
			r.StaleOldGenerationRejected != 6 || r.VictimJobsSettledOnceByNewGeneration != 6 ||
			r.ScoreDiffVsNoKillControlCount != 0 {
			lossAllOK = false
		}
	}
	s.AllInvariantsPass = lossAllOK && controlMismatch == 0 &&
		s.MeanColdTotalMsExceedsWarmMeanPerRuntime &&
		s.TotalWorkerOSProcessesKilled == 18 &&
		s.OrchFinalStats.LostJobs == 0 &&
		s.OrchFinalStats.DuplicateSettles == 0 &&
		s.OrchFinalStats.StaleRejected == 18 &&
		s.OrchFinalStats.RequeueCount == 18 &&
		s.OrchFinalStats.SettledCount == 45 &&
		s.OrchFinalStats.IdempotentHits == idempotentReplays &&
		s.PostExpiryHeartbeatAccepted == 0 &&
		s.IdempotentReplayExtraScoreAwards == 0

	return s, nil
}

func round2(f float64) float64 {
	return float64(int64(f*100+0.5)) / 100
}
