package perf

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"runtime/pprof"
	"strconv"
	"strings"
	"testing"
	"time"
)

func BenchmarkPureContractBatch(b *testing.B) {
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		_ = RunBatch(1)
	}
}

func BenchmarkNonSandboxDispatch(b *testing.B) {
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		_ = NonSandboxDispatch(64)
	}
	runtime.KeepAlive(b.N)
}

type PhaseBenchStat struct {
	Name        string  `json:"name"`
	NsPerOpReps []int64 `json:"nsPerOpReps"`
	MeanNsPerOp float64 `json:"meanNsPerOp"`
	P95NsPerOp  float64 `json:"p95NsPerOp"`
	AllocsPerOp float64 `json:"allocsPerOp"`
	BytesPerOp  float64 `json:"bytesPerOp"`
}

type PprofTopRow struct {
	FlatNs  int64  `json:"flatNs"`
	FlatPct string `json:"flatPct"`
	CumNs   int64  `json:"cumNs"`
	CumPct  string `json:"cumPct"`
	Name    string `json:"name"`
}

type ProfileSummary struct {
	ProfileName       string         `json:"profileName"`
	GoToolPprofCmd    string         `json:"goToolPprofCmd"`
	TotalFlatNs       int64          `json:"totalFlatNs"`
	PureFlatNs        int64          `json:"pureFlatNs"`
	PureCpuSharePct   float64        `json:"pureCpuSharePct"`
	TopRows           []PprofTopRow  `json:"topRows"` // top 25 raw parsed rows
	TopPureFunctions  []PprofTopRow  `json:"topPureFunctions"`
	RawTopText        string         `json:"rawTopText"`
}

type PerfStats struct {
	ModelNote           string           `json:"modelNote"`
	PureBench           PhaseBenchStat   `json:"pureBench"`
	DispatchBench       PhaseBenchStat   `json:"dispatchBench"`
	OutputMatchPct      float64          `json:"outputMatchPct"`
	PureOnlyProfile     ProfileSummary   `json:"pureOnlyProfile"`
	MixedProfile        ProfileSummary   `json:"mixedProfile"`
	HeapAllocPeakBytes  uint64           `json:"heapAllocPeakBytes"`
	RustToolchain       string           `json:"rustToolchain"`
}

func measurePhaseNs(name string, opsPerRep int, work func()) PhaseBenchStat {
	// Warmup, then 5 measured repetitions; report per-op ns mean & nearest-rank p95.
	for i := 0; i < 3; i++ {
		work()
	}
	st := PhaseBenchStat{Name: name}
	perOp := make([]float64, 0, 5)
	var sum float64
	for i := 0; i < 5; i++ {
		start := time.Now()
		work()
		nsOp := float64(time.Since(start).Nanoseconds()) / float64(opsPerRep)
		st.NsPerOpReps = append(st.NsPerOpReps, int64(nsOp))
		perOp = append(perOp, nsOp)
		sum += nsOp
	}
	st.MeanNsPerOp = sum / float64(len(perOp))
	sorted := append([]float64(nil), perOp...)
	for i := 1; i < len(sorted); i++ {
		for j := i; j > 0 && sorted[j-1] > sorted[j]; j-- {
			sorted[j-1], sorted[j] = sorted[j], sorted[j-1]
		}
	}
	rank := (95*len(sorted) + 99) / 100
	if rank < 1 {
		rank = 1
	}
	st.P95NsPerOp = sorted[rank-1]
	return st
}

func captureProfile(path string, work func()) error {
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	defer f.Close()
	if err := pprof.StartCPUProfile(f); err != nil {
		return err
	}
	work()
	pprof.StopCPUProfile()
	return f.Sync()
}

// parsePprofTop runs `go tool pprof -top -nodecount=500 -flat` for the raw report
// table AND an unbounded -nodecount=1000000 listing to compute exact full-profile
// flat denominators (so top-500 row truncation never biases the share).
func parsePprofTop(exe, profPath string) (ProfileSummary, error) {
	s := ProfileSummary{ProfileName: filepath.Base(profPath)}
	args500 := []string{"tool", "pprof", "-top", "-nodecount=500", "-flat", "-unit=ns", exe, profPath}
	s.GoToolPprofCmd = "go " + strings.Join(args500, " ")
	out500, err := exec.Command("go", args500...).CombinedOutput()
	if err != nil {
		return s, fmt.Errorf("go tool pprof -nodecount=500 failed: %w: %s", err, string(out500))
	}
	s.RawTopText = string(out500)

	argsAll := []string{"tool", "pprof", "-top", "-nodecount=1000000", "-flat", "-unit=ns", exe, profPath}
	outAll, err := exec.Command("go", argsAll...).CombinedOutput()
	if err != nil {
		return s, fmt.Errorf("go tool pprof full failed: %w: %s", err, string(outAll))
	}

	// Exact denominator from ALL flat rows.
	for _, row := range parseRows(string(outAll)) {
		s.TotalFlatNs += row.FlatNs
		if strings.Contains(row.Name, "internal/contract.") {
			s.PureFlatNs += row.FlatNs
		}
	}
	// Display top-25 and top pure functions from the canonical -nodecount=500 report.
	rows500 := parseRows(string(out500))
	for i, row := range rows500 {
		if i < 25 {
			s.TopRows = append(s.TopRows, row)
		}
	}
	// Top pure functions from full listing (highest flat first, as emitted by -top).
	allRows := parseRows(string(outAll))
	for _, row := range allRows {
		if strings.Contains(row.Name, "internal/contract.") && row.FlatNs > 0 {
			s.TopPureFunctions = append(s.TopPureFunctions, row)
			if len(s.TopPureFunctions) >= 15 {
				break
			}
		}
	}
	if s.TotalFlatNs > 0 {
		s.PureCpuSharePct = 100.0 * float64(s.PureFlatNs) / float64(s.TotalFlatNs)
	}
	return s, nil
}

func parseRows(text string) []PprofTopRow {
	var rows []PprofTopRow
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 6 {
			continue
		}
		flatNs, err1 := strconv.ParseInt(strings.TrimSuffix(fields[0], "ns"), 10, 64)
		if err1 != nil {
			continue
		}
		cumNs, err2 := parseCum(fields[3])
		if err2 != nil {
			continue
		}
		rows = append(rows, PprofTopRow{
			FlatNs:  flatNs,
			FlatPct: fields[1],
			CumNs:   cumNs,
			CumPct:  fields[4],
			Name:    strings.Join(fields[5:], " "),
		})
	}
	return rows
}

func parseCum(v string) (int64, error) {
	if strings.HasSuffix(v, "ns") {
		return strconv.ParseInt(strings.TrimSuffix(v, "ns"), 10, 64)
	}
	return strconv.ParseInt(v, 10, 64)
}

// TestExportProfileAndStats always verifies pure output determinism (so plain
// `go test ./...` runs a real non-skipped test) and additionally writes full
// benchmark + `go tool pprof` stats JSON when CN_PERF_STATS_JSON is set.
func TestExportProfileAndStats(t *testing.T) {
	// Deterministic output self-check (never skipped).
	r1 := RunBatch(64)
	r2 := RunBatch(64)
	if len(r1) != 64 || len(r2) != 64 {
		t.Fatalf("RunBatch produced wrong count: %d %d", len(r1), len(r2))
	}
	match := 0
	for i := range r1 {
		if r1[i] == r2[i] {
			match++
		}
	}
	matchPct := 100.0 * float64(match) / float64(len(r1))
	if matchPct != 100 {
		t.Fatalf("pure batch determinism mismatch: %f%%", matchPct)
	}

	outPath := os.Getenv("CN_PERF_STATS_JSON")
	if outPath == "" {
		return
	}
	profDir := os.Getenv("CN_PERF_PROFILE_DIR")
	if profDir == "" {
		profDir = filepath.Dir(outPath)
	}
	if err := os.MkdirAll(profDir, 0o700); err != nil {
		t.Fatal(err)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}

	// 5 measured repetitions after warmup + official -benchmem numbers via testing.Benchmark.
	const opsPerRep = 64
	pureStat := measurePhaseNs("BenchmarkPureContractBatch", opsPerRep, func() {
		_ = RunBatch(opsPerRep)
	})
	bmRes := testing.Benchmark(BenchmarkPureContractBatch)
	pureStat.BytesPerOp = float64(bmRes.AllocedBytesPerOp())
	pureStat.AllocsPerOp = float64(bmRes.AllocsPerOp())

	const dispBatchOps = 2048 // large enough per rep to avoid Windows coarse-timer quantization
	dispStat := measurePhaseNs("BenchmarkNonSandboxDispatch", dispBatchOps, func() {
		_ = NonSandboxDispatch(dispBatchOps)
	})
	dispBm := testing.Benchmark(BenchmarkNonSandboxDispatch)
	dispStat.AllocsPerOp = float64(dispBm.AllocsPerOp()) / 64.0
	dispStat.BytesPerOp = float64(dispBm.AllocedBytesPerOp()) / 64.0

	// Profile 1: pure-only workload (best-case upper bound for pure share).
	pureProf := filepath.Join(profDir, "pure_cpu.prof")
	if err := captureProfile(pureProf, func() {
		for i := 0; i < 250; i++ {
			_ = RunBatch(300)
		}
	}); err != nil {
		t.Fatal(err)
	}

	// Profile 2: mixed non-sandbox workload (pure codec + dispatch/IPC handoff).
	mixedProf := filepath.Join(profDir, "mixed_cpu.prof")
	if err := captureProfile(mixedProf, func() {
		for i := 0; i < 150; i++ {
			_ = RunBatch(100)
			_ = NonSandboxDispatch(100)
		}
	}); err != nil {
		t.Fatal(err)
	}

	pureSummary, err := parsePprofTop(exe, pureProf)
	if err != nil {
		t.Fatal(err)
	}
	mixedSummary, err := parsePprofTop(exe, mixedProf)
	if err != nil {
		t.Fatal(err)
	}

	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)

	rustOut := "absent"
	if b1, err1 := exec.Command("rustc", "--version").CombinedOutput(); err1 == nil {
		if b2, err2 := exec.Command("cargo", "--version").CombinedOutput(); err2 == nil {
			rustOut = strings.TrimSpace(string(b1)) + " | " + strings.TrimSpace(string(b2))
		}
	}

	stats := PerfStats{
		ModelNote:          "outside-sandbox Go process CPU only; sandbox/container compile & spawn are external and NOT included; NonSandboxDispatch explicitly models slot bookkeeping + goroutine/channel + framing cost",
		PureBench:          pureStat,
		DispatchBench:      dispStat,
		OutputMatchPct:     matchPct,
		PureOnlyProfile:    pureSummary,
		MixedProfile:       mixedSummary,
		HeapAllocPeakBytes: ms.HeapSys,
		RustToolchain:      rustOut,
	}
	raw, err := json.MarshalIndent(stats, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(outPath, raw, 0o600); err != nil {
		t.Fatal(err)
	}
}
