package main

// Digest-pinned content manifest loading, per-purpose testcase selection, and
// startup readiness for the published content/problems tree (B06, B07, B13).

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"codenavi.dev/workers/go-runner/internal/algorithm"
	"codenavi.dev/workers/go-runner/internal/patterns"
)

type rawManifestEnvelope struct {
	Mode          string          `json:"mode"`
	Runtimes      []string        `json:"runtimes"`
	Limits        json.RawMessage `json:"limits"`
	Algorithm     json.RawMessage `json:"algorithm"`
	Comparison    json.RawMessage `json:"comparison"`
	Testcases     json.RawMessage `json:"testcases"`
	DesignPattern json.RawMessage `json:"designPattern"`
	SystemDesign  json.RawMessage `json:"systemDesign"`
}

// manifestLimits is the typed form of the published `limits` block. Decoding it
// (instead of keeping raw JSON) is what makes an approved per-problem budget
// actually reach the runners.
type manifestLimits struct {
	CPUms          int64 `json:"cpuMs"`
	WallMs         int64 `json:"wallMs"`
	MemoryMb       int64 `json:"memoryMb"`
	Pids           int64 `json:"pids"`
	OutputBytes    int64 `json:"outputBytes"`
	CompileMs      int64 `json:"compileMs"`
	MaxSourceBytes int64 `json:"maxSourceBytes"`
}

// validate fails closed on a negative or malformed budget.
func (l manifestLimits) validate() error {
	for name, value := range map[string]int64{
		"cpuMs":          l.CPUms,
		"wallMs":         l.WallMs,
		"memoryMb":       l.MemoryMb,
		"pids":           l.Pids,
		"outputBytes":    l.OutputBytes,
		"compileMs":      l.CompileMs,
		"maxSourceBytes": l.MaxSourceBytes,
	} {
		if value < 0 {
			return fmt.Errorf("manifest limits.%s must not be negative (%d)", name, value)
		}
	}
	// compileMs may legitimately exceed wallMs (compilation runs before the
	// per-run wall), so no cross-field ordering is enforced.
	return nil
}

func (l *manifestLimits) wallDuration() time.Duration {
	if l == nil || l.WallMs <= 0 {
		return 0
	}
	return time.Duration(l.WallMs) * time.Millisecond
}

func (l *manifestLimits) compileDuration() time.Duration {
	if l == nil || l.CompileMs <= 0 {
		return 0
	}
	return time.Duration(l.CompileMs) * time.Millisecond
}

// manifestLimitsOf returns the published limits, or a zero value (which every
// runner interprets as "use its approved default").
func manifestLimitsOf(manifest *problemManifest) manifestLimits {
	if manifest == nil || manifest.Limits == nil {
		return manifestLimits{}
	}
	return *manifest.Limits
}

type problemManifest struct {
	Mode                string
	Runtimes            []string
	Limits              *manifestLimits
	Comparison          *algorithm.Comparison
	AlgorithmSpec       *algorithm.AlgorithmSpec
	StdioTestcases      []algorithm.Testcase
	StructuredTestcases []algorithm.StructuredTestcase
	RawTestcases        json.RawMessage
	DesignPattern       *patterns.DesignPatternSpec
	SystemDesign        json.RawMessage
}

func decodeProblemManifest(raw []byte, expectedMode string) (*problemManifest, error) {
	var env rawManifestEnvelope
	if err := json.Unmarshal(raw, &env); err != nil {
		return nil, fmt.Errorf("invalid manifest JSON: %w", err)
	}
	if env.Mode == "" {
		return nil, errors.New("manifest missing mode")
	}
	if expectedMode != "" && env.Mode != expectedMode {
		return nil, fmt.Errorf("manifest mode %q does not match expected mode %q", env.Mode, expectedMode)
	}
	out := &problemManifest{
		Mode:         env.Mode,
		Runtimes:     env.Runtimes,
		RawTestcases: env.Testcases,
	}
	if len(env.Limits) > 0 {
		var limits manifestLimits
		if err := json.Unmarshal(env.Limits, &limits); err != nil {
			return nil, fmt.Errorf("invalid manifest limits: %w", err)
		}
		if err := limits.validate(); err != nil {
			return nil, err
		}
		out.Limits = &limits
	}
	switch env.Mode {
	case "stdin_stdout":
		if len(env.Algorithm) > 0 {
			spec, err := algorithm.ValidateAlgorithmSpec(env.Algorithm)
			if err != nil {
				return nil, fmt.Errorf("invalid stdin_stdout algorithm contract: %w", err)
			}
			if spec.Mode != "stdin_stdout" {
				return nil, fmt.Errorf("algorithm contract mode %q mismatches manifest mode stdin_stdout", spec.Mode)
			}
			out.AlgorithmSpec = spec
			out.Comparison = &algorithm.Comparison{
				Kind:       spec.Comparison.Kind,
				Absolute:   spec.Comparison.Absolute,
				Relative:   spec.Comparison.Relative,
				SignedZero: spec.Comparison.SignedZero,
			}
		} else if len(env.Comparison) > 0 {
			var cmp algorithm.Comparison
			if err := json.Unmarshal(env.Comparison, &cmp); err != nil {
				return nil, fmt.Errorf("invalid stdin_stdout comparison: %w", err)
			}
			out.Comparison = &cmp
		}
		if out.Comparison == nil || out.Comparison.Kind == "" {
			return nil, errors.New("stdin_stdout manifest missing required comparison configuration")
		}
		if len(env.Testcases) == 0 {
			return nil, errors.New("stdin_stdout manifest missing testcases")
		}
		var tcs []algorithm.Testcase
		if err := json.Unmarshal(env.Testcases, &tcs); err != nil {
			return nil, fmt.Errorf("stdin_stdout testcases must use string input/expected: %w", err)
		}
		out.StdioTestcases = tcs
	case "function", "class_sequence":
		spec, err := algorithm.ValidateAlgorithmSpec(env.Algorithm)
		if err != nil {
			return nil, fmt.Errorf("invalid %s algorithm contract: %w", env.Mode, err)
		}
		if spec.Mode != env.Mode {
			return nil, fmt.Errorf("algorithm contract mode %q mismatches manifest mode %q", spec.Mode, env.Mode)
		}
		out.AlgorithmSpec = spec
		if len(env.Testcases) == 0 {
			return nil, fmt.Errorf("%s manifest missing testcases", env.Mode)
		}
		var tcs []algorithm.StructuredTestcase
		if err := json.Unmarshal(env.Testcases, &tcs); err != nil {
			return nil, fmt.Errorf("invalid %s testcases: %w", env.Mode, err)
		}
		for i, tc := range tcs {
			if len(tc.Input) == 0 || len(tc.Expected) == 0 {
				return nil, fmt.Errorf("%s testcase[%d] missing input or expected", env.Mode, i)
			}
		}
		out.StructuredTestcases = tcs
	case "design_pattern":
		if len(env.DesignPattern) == 0 {
			return nil, errors.New("design_pattern manifest missing designPattern spec")
		}
		var spec patterns.DesignPatternSpec
		if err := json.Unmarshal(env.DesignPattern, &spec); err != nil {
			return nil, fmt.Errorf("invalid designPattern spec: %w", err)
		}
		out.DesignPattern = &spec
	case "system_design":
		if len(env.SystemDesign) == 0 {
			return nil, errors.New("system_design manifest missing systemDesign spec")
		}
		var check map[string]any
		if err := json.Unmarshal(env.SystemDesign, &check); err != nil || len(check) == 0 {
			return nil, errors.New("system_design manifest systemDesign must be a non-empty JSON object")
		}
		out.SystemDesign = env.SystemDesign
	default:
		return nil, fmt.Errorf("unsupported manifest mode %q", env.Mode)
	}
	return out, nil
}
func selectStdioTestcases(purpose string, all []algorithm.Testcase) ([]algorithm.Testcase, error) {
	if purpose == "run" {
		samples := make([]algorithm.Testcase, 0, len(all))
		for _, tc := range all {
			if !tc.Hidden {
				samples = append(samples, tc)
			}
		}
		if len(samples) == 0 {
			return nil, errors.New("no public sample testcases available for run")
		}
		return samples, nil
	}
	if len(all) == 0 {
		return nil, errors.New("no testcases available for submit")
	}
	return all, nil
}

func selectStructuredTestcases(purpose string, all []algorithm.StructuredTestcase) ([]algorithm.StructuredTestcase, error) {
	if purpose == "run" {
		samples := make([]algorithm.StructuredTestcase, 0, len(all))
		for _, tc := range all {
			if !tc.Hidden {
				samples = append(samples, tc)
			}
		}
		if len(samples) == 0 {
			return nil, errors.New("no public sample testcases available for run")
		}
		return samples, nil
	}
	if len(all) == 0 {
		return nil, errors.New("no testcases available for submit")
	}
	return all, nil
}
func defaultContentRoot() string {
	if env := strings.TrimSpace(os.Getenv("CODENAVI_CONTENT_ROOT")); env != "" {
		return env
	}
	candidates := []string{
		filepath.Join("content", "problems"),
		filepath.Join("..", "..", "content", "problems"),
		filepath.Join("..", "..", "..", "..", "content", "problems"),
		"/app/content/problems",
	}
	for _, c := range candidates {
		if info, err := os.Stat(c); err == nil && info.IsDir() {
			if abs, aerr := filepath.Abs(c); aerr == nil {
				return abs
			}
			return c
		}
	}
	return ""
}
func (e *nativeEngine) verifyContentRootReady() error {
	if strings.TrimSpace(e.contentRoot) == "" {
		return errors.New("content root not configured; cannot serve digest-pinned manifests")
	}
	var track, fileName string
	switch e.mode {
	case "stdin_stdout", "function", "class_sequence":
		track, fileName = "algorithms", "problem.json"
	case "design_pattern":
		track, fileName = "design-patterns", "problem.json"
	case "system_design":
		track, fileName = "system-design", "problem.json"
	default:
		return fmt.Errorf("content root check unsupported for mode %q", e.mode)
	}
	trackDir := filepath.Join(e.contentRoot, track)
	entries, err := os.ReadDir(trackDir)
	if err != nil {
		return fmt.Errorf("content root missing track %q at %s: %w", track, trackDir, err)
	}
	found := 0
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		raw, rerr := os.ReadFile(filepath.Join(trackDir, entry.Name(), fileName))
		if rerr != nil {
			continue
		}
		var peek struct {
			Mode string `json:"mode"`
		}
		if json.Unmarshal(raw, &peek) == nil && peek.Mode == e.mode {
			found++
		}
	}
	if found == 0 {
		return fmt.Errorf("content root %s has 0 manifests for mode %q under %s", e.contentRoot, e.mode, track)
	}
	return nil
}
func (e *nativeEngine) loadPublishedManifest(digest string) (*problemManifest, error) {
	if !reSHA256Hex.MatchString(digest) {
		return nil, errors.New("missing or invalid manifestDigest")
	}
	if e.contentRoot == "" {
		return nil, errors.New("content root not configured for manifestDigest lookup")
	}
	e.manifestMu.RLock()
	cached, hit := e.manifests[digest]
	e.manifestMu.RUnlock()
	if hit {
		e.manifestHits.Add(1)
		return cached, nil
	}
	var track, fileName string
	switch e.mode {
	case "stdin_stdout", "function", "class_sequence":
		track, fileName = "algorithms", "problem.json"
	case "design_pattern":
		track, fileName = "design-patterns", "problem.json"
	case "system_design":
		track, fileName = "system-design", "problem.json"
	default:
		return nil, fmt.Errorf("manifest lookup unsupported for mode %q", e.mode)
	}
	trackDir := filepath.Join(e.contentRoot, track)
	entries, err := os.ReadDir(trackDir)
	if err != nil {
		return nil, err
	}
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(trackDir, entry.Name(), fileName))
		if err != nil {
			continue
		}
		sum := sha256.Sum256(raw)
		if hex.EncodeToString(sum[:]) != digest {
			continue
		}
		manifest, decodeErr := decodeProblemManifest(raw, e.mode)
		if decodeErr != nil {
			return nil, decodeErr
		}
		e.manifestMu.Lock()
		if e.manifests == nil {
			e.manifests = make(map[string]*problemManifest, 8)
		}
		e.manifests[digest] = manifest
		e.manifestMu.Unlock()
		e.manifestMisses.Add(1)
		return manifest, nil
	}
	return nil, errors.New("published manifest digest not found in content root")
}
