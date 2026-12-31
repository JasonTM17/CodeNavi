package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"codenavi.dev/workers/go-runner/internal/algorithm"
	"codenavi.dev/workers/go-runner/internal/patterns"
	"codenavi.dev/workers/go-runner/internal/springclient"
	"codenavi.dev/workers/go-runner/internal/sysdesign"
)

const (
	localEngineWaitDelay  = 12 * time.Second
	defaultCleanupTimeout = localEngineWaitDelay + 3*time.Second
	maxLocalResultBytes   = 256 * 1024
)

var (
	reSHA256Hex       = regexp.MustCompile(`^[a-f0-9]{64}$`)
	reSingleLabelHost = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$`)
)

func resolveLocalCleanupTimeout(configured time.Duration) time.Duration {
	if configured == 0 {
		return defaultCleanupTimeout
	}
	if configured > 0 && configured < localEngineWaitDelay {
		return localEngineWaitDelay
	}
	return configured
}

// taskSystemErrorResult finalizes a task the local engine could not execute at
// all. It always carries an approved infraErrorCode so Spring records the
// failure as worker infrastructure instead of an unattributed SE.
func taskSystemErrorResult(task springclient.ClaimedTask) springclient.ResultPayload {
	return taskFailureResult(task, nil)
}

// taskFailureResult classifies a local engine failure: an unconfirmed sandbox
// cleanup is CLEANUP_FAILED, anything else is GOJUDGE_UNAVAILABLE.
func taskFailureResult(task springclient.ClaimedTask, cause error) springclient.ResultPayload {
	reasonCode, infraCode := "LOCAL_ENGINE_ERROR", "GOJUDGE_UNAVAILABLE"
	if cause != nil && errors.Is(cause, springclient.ErrSandboxCleanupUnconfirmed) {
		reasonCode, infraCode = "CLEANUP_FAILED", "CLEANUP_FAILED"
	}
	revisionID, _ := task.JobPayload["revisionId"].(string)
	return springclient.ResultPayload{
		TaskID:         task.TaskID,
		Attempt:        task.Attempt,
		LeaseHash:      task.LeaseHash,
		Generation:     task.Generation,
		RevisionID:     revisionID,
		Verdict:        "SE",
		InfraErrorCode: infraCode,
		PublicResult:   map[string]any{"reasonCode": reasonCode},
		PrivateResult:  map[string]any{},
	}
}

type boundedResult struct{ buffer bytes.Buffer }

func (b *boundedResult) Write(p []byte) (int, error) {
	if b.buffer.Len()+len(p) > maxLocalResultBytes {
		return 0, errors.New("local judge result exceeded its size limit")
	}
	return b.buffer.Write(p)
}

// allowedServiceURL validates Spring and SQL service endpoints: allows loopback
// (127.0.0.1, ::1, localhost), single-label internal Docker Compose service DNS
// names (e.g. spring-server, sql-worker), and hosts explicitly listed in
// CODENAVI_ALLOWED_SERVICE_HOSTS, while rejecting link-local/metadata IPs,
// public IPs/domains, userinfo, paths, queries, and fragments.
func allowedServiceURL(raw string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Port() == "" ||
		u.User != nil || (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" {
		return nil, errors.New("service URL requires http(s)://host:port without userinfo, path, query, or fragment")
	}
	host := strings.ToLower(u.Hostname())
	if host == "" {
		return nil, errors.New("service URL missing hostname")
	}
	if host == "127.0.0.1" || host == "::1" || host == "localhost" {
		return u, nil
	}
	if ip := net.ParseIP(host); ip != nil {
		return nil, fmt.Errorf("non-loopback IP literal %q is disallowed", host)
	}
	for _, allowed := range strings.Split(os.Getenv("CODENAVI_ALLOWED_SERVICE_HOSTS"), ",") {
		if strings.EqualFold(strings.TrimSpace(allowed), host) && host != "" {
			return u, nil
		}
	}
	if reSingleLabelHost.MatchString(host) {
		return u, nil
	}
	return nil, fmt.Errorf("service host %q is not loopback or allowlisted internal DNS", host)
}

type nativeEngine struct {
	capability    string
	mode          string
	runtimeID     string
	workspaceRoot string
	contentRoot   string
	springBaseURL *url.URL
	workerToken   string
	workerID      string
	algoRunner    *algorithm.Runner
	patRunner     *patterns.Runner
	httpClient    *http.Client

	// digest -> decoded published manifest, so a hot problem is hashed once
	// instead of re-walking the whole content tree for every attempt.
	manifestMu     sync.RWMutex
	manifests      map[string]*problemManifest
	manifestHits   atomic.Int64
	manifestMisses atomic.Int64
}

// setSpringControl binds the single resolved Spring URL, service token, and
// worker identity from startup configuration so task-input fetches never
// re-read mutable process environment variables.
func (e *nativeEngine) setSpringControl(springURL, token, workerID string) error {
	base, err := allowedServiceURL(springURL)
	if err != nil {
		return fmt.Errorf("task input endpoint: %w", err)
	}
	trimmedToken := strings.TrimSpace(token)
	if trimmedToken == "" {
		return errors.New("worker token is required to fetch task input")
	}
	trimmedWorkerID := strings.TrimSpace(workerID)
	if trimmedWorkerID == "" {
		return errors.New("worker identity is required to fetch task input")
	}
	e.springBaseURL = base
	e.workerToken = trimmedToken
	e.workerID = trimmedWorkerID
	return nil
}

func newNativeEngine(capability, workspaceRoot, contentRoot string) (*nativeEngine, error) {
	parts := strings.SplitN(capability, ":", 2)
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return nil, fmt.Errorf("invalid capability %q: expected <mode>:<runtimeId>", capability)
	}
	if workspaceRoot == "" {
		workspaceRoot = filepath.Join(os.TempDir(), "codenavi-go-runner-ws")
	}
	if contentRoot == "" {
		contentRoot = defaultContentRoot()
	}
	eng := &nativeEngine{
		capability:    capability,
		mode:          parts[0],
		runtimeID:     parts[1],
		workspaceRoot: workspaceRoot,
		contentRoot:   contentRoot,
		manifests:     make(map[string]*problemManifest, 8),
		httpClient: &http.Client{
			Timeout: 15 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}
	switch eng.mode {
	case "stdin_stdout", "function", "class_sequence":
		switch eng.runtimeID {
		case "cpp", "python", "java", "javascript":
		default:
			return nil, fmt.Errorf("unsupported %s runtime %q", eng.mode, eng.runtimeID)
		}
		r, err := algorithm.NewRunner(filepath.Join(workspaceRoot, "algorithm"))
		if err != nil {
			return nil, err
		}
		eng.algoRunner = r
	case "design_pattern":
		switch eng.runtimeID {
		case "cpp", "python", "java", "javascript":
		default:
			return nil, fmt.Errorf("unsupported design_pattern runtime %q", eng.runtimeID)
		}
		r, err := patterns.NewRunner(filepath.Join(workspaceRoot, "patterns"))
		if err != nil {
			return nil, err
		}
		eng.patRunner = r
	case "system_design":
		if eng.runtimeID != "sysdesign_sim" {
			return nil, fmt.Errorf("unsupported system_design runtime %q", eng.runtimeID)
		}
	case "sql_query":
		return nil, fmt.Errorf("capability %q is retired from go-runner; sql_query is owned exclusively by workers/sql pull-worker", capability)
	default:
		return nil, fmt.Errorf("unsupported capability mode %q", eng.mode)
	}
	return eng, nil
}

func (e *nativeEngine) probe(ctx context.Context) error {
	switch e.mode {
	case "stdin_stdout", "function", "class_sequence":
		if e.algoRunner == nil {
			return errors.New("algorithm runner not initialized")
		}
		if e.runtimeID == "java" && (e.algoRunner.Toolchain.Javac == "" || e.algoRunner.Toolchain.Java == "") {
			return errors.New("java runtime requested but javac/java toolchain is unavailable")
		}
		return e.verifyContentRootReady()
	case "design_pattern":
		if e.patRunner == nil {
			return errors.New("patterns runner not initialized")
		}
		if e.runtimeID == "java" {
			// A java pattern attempt needs javac AND java; without the JDK
			// every submission would fail closed at run time instead of at
			// startup.
			if err := e.patRunner.RequireJavaToolchain(); err != nil {
				return err
			}
		}
		return e.verifyContentRootReady()
	case "system_design":
		return e.verifyContentRootReady()
	case "sql_query":
		return errors.New("sql_query is owned exclusively by workers/sql pull-worker")
	default:
		return fmt.Errorf("unsupported capability %q", e.capability)
	}
}

func stringField(m map[string]any, keys ...string) string {
	for _, k := range keys {
		if v, ok := m[k].(string); ok {
			return v
		}
	}
	return ""
}

func (e *nativeEngine) execute(ctx context.Context, task springclient.ClaimedTask) (springclient.ResultPayload, error) {
	var empty springclient.ResultPayload
	payload := task.JobPayload
	if payload == nil {
		return empty, errors.New("missing jobPayload")
	}
	mode := stringField(payload, "mode")
	runtimeID := stringField(payload, "runtimeId")
	purpose := stringField(payload, "purpose")
	if purpose == "" {
		purpose = "submit"
	}
	revisionID := stringField(payload, "revisionId")
	source := stringField(payload, "source", "sourceCode")
	if mode != e.mode || runtimeID != e.runtimeID || (purpose != "run" && purpose != "submit") || revisionID == "" {
		return empty, errors.New("invalid or mismatched job payload fields")
	}
	if _, hasCustom := payload["customInput"]; hasCustom && payload["customInput"] != nil {
		// Inline learner input is gone for good: the only path is the
		// lease-bound /input endpoint, so no payload copy can leak into
		// judging.tasks.job_payload.
		return empty, errors.New("inline customInput is not accepted; use the lease-bound /input endpoint")
	}
	customInput := ""
	hasCustomInput := false
	if source == "" {
		input, err := e.fetchTaskInput(ctx, task)
		if err != nil {
			return empty, err
		}
		source = input.SourceCode
		if input.CustomInput != nil {
			customInput = *input.CustomInput
			hasCustomInput = true
		}
		if digest := stringField(payload, "manifestDigest"); digest == "" && input.ManifestDigest != "" {
			payload["manifestDigest"] = input.ManifestDigest
		}
	}

	var manifest *problemManifest
	if digest := stringField(payload, "manifestDigest"); digest != "" && e.mode != "sql_query" {
		m, err := e.loadPublishedManifest(digest)
		if err != nil {
			return empty, err
		}
		manifest = m
	}

	switch e.mode {
	case "stdin_stdout", "function", "class_sequence":
		return e.execAlgorithm(ctx, task, revisionID, runtimeID, purpose, source, hasCustomInput, customInput, payload, manifest)
	case "design_pattern":
		return e.execPattern(ctx, task, revisionID, runtimeID, purpose, source, payload, manifest)
	case "system_design":
		return e.execSysDesign(revisionID, purpose, source, payload, manifest)
	case "sql_query":
		return empty, errors.New("sql_query execution is owned exclusively by workers/sql pull-worker")
	default:
		return empty, fmt.Errorf("unsupported mode %q", e.mode)
	}
}

func (e *nativeEngine) execAlgorithm(ctx context.Context, task springclient.ClaimedTask, revisionID, runtimeID, purpose, source string, hasCustomInput bool, customInput string, payload map[string]any, manifest *problemManifest) (springclient.ResultPayload, error) {
	customRun := purpose == "run" && hasCustomInput
	jobID := fmt.Sprintf("task-%s-%d", task.TaskID, task.Attempt)
	if jobID == "task--0" {
		jobID = "native-algo-job"
	}
	limits := manifestLimitsOf(manifest)

	var res algorithm.Result
	var err error
	if e.mode == "function" || e.mode == "class_sequence" {
		var spec *algorithm.AlgorithmSpec
		var allCases []algorithm.StructuredTestcase
		if manifest != nil {
			spec = manifest.AlgorithmSpec
			allCases = manifest.StructuredTestcases
		} else {
			if rawAlg, ok := payload["algorithm"]; ok {
				b, _ := json.Marshal(rawAlg)
				s, serr := algorithm.ValidateAlgorithmSpec(b)
				if serr != nil {
					return springclient.ResultPayload{}, serr
				}
				spec = s
			}
			if rawTC, ok := payload["testcases"]; ok {
				b, _ := json.Marshal(rawTC)
				if uerr := json.Unmarshal(b, &allCases); uerr != nil {
					return springclient.ResultPayload{}, uerr
				}
			}
		}
		if spec == nil {
			return springclient.ResultPayload{}, fmt.Errorf("missing algorithm contract for %s", e.mode)
		}
		var selected []algorithm.StructuredTestcase
		if !customRun {
			selected, err = selectStructuredTestcases(purpose, allCases)
			if err != nil {
				return springclient.ResultPayload{}, err
			}
		}
		res, err = e.algoRunner.RunStructured(ctx, algorithm.StructuredJobSpec{
			JobID:          jobID,
			RuntimeID:      runtimeID,
			Source:         source,
			Spec:           *spec,
			Testcases:      selected,
			MaxOutputBytes: limits.OutputBytes,
			WallTimeout:    limits.wallDuration(),
			CompileTimeout: limits.compileDuration(),
			MaxSourceBytes: int(limits.MaxSourceBytes),
			CustomRun:      customRun,
			CustomInput:    customInput,
		})
	} else {
		var cmp algorithm.Comparison
		var allCases []algorithm.Testcase
		if manifest != nil {
			if manifest.Comparison != nil {
				cmp = *manifest.Comparison
			}
			allCases = manifest.StdioTestcases
		} else {
			if rawAlg, ok := payload["algorithm"]; ok {
				b, _ := json.Marshal(rawAlg)
				if spec, serr := algorithm.ValidateAlgorithmSpec(b); serr == nil {
					cmp = algorithm.Comparison{
						Kind:       spec.Comparison.Kind,
						Absolute:   spec.Comparison.Absolute,
						Relative:   spec.Comparison.Relative,
						SignedZero: spec.Comparison.SignedZero,
					}
				}
			}
			if cmp.Kind == "" {
				if rawCmp, ok := payload["comparison"]; ok {
					b, _ := json.Marshal(rawCmp)
					_ = json.Unmarshal(b, &cmp)
				}
			}
			if rawTC, ok := payload["testcases"]; ok {
				b, _ := json.Marshal(rawTC)
				if uerr := json.Unmarshal(b, &allCases); uerr != nil {
					return springclient.ResultPayload{}, uerr
				}
			}
		}
		if cmp.Kind == "" {
			if customRun {
				cmp.Kind = "tokens"
			} else {
				return springclient.ResultPayload{}, errors.New("stdin_stdout job missing required comparison configuration")
			}
		}
		var selected []algorithm.Testcase
		if !customRun {
			selected, err = selectStdioTestcases(purpose, allCases)
			if err != nil {
				return springclient.ResultPayload{}, err
			}
		}
		res, err = e.algoRunner.Run(ctx, algorithm.JobSpec{
			JobID:          jobID,
			RuntimeID:      runtimeID,
			Source:         source,
			Comparison:     cmp,
			Testcases:      selected,
			MaxOutputBytes: limits.OutputBytes,
			WallTimeout:    limits.wallDuration(),
			CompileTimeout: limits.compileDuration(),
			MaxSourceBytes: int(limits.MaxSourceBytes),
			CustomRun:      customRun,
			CustomInput:    customInput,
		})
	}
	if err != nil {
		return springclient.ResultPayload{}, err
	}
	if !res.CleanupConfirmed {
		return springclient.ResultPayload{}, fmt.Errorf("%w: algorithm workspace removal was not confirmed", springclient.ErrSandboxCleanupUnconfirmed)
	}
	if customRun {
		// Learner-input runs expose observables only: no score, no stars, so
		// nothing can reach a leaderboard from an arbitrary custom execution.
		pub := map[string]any{
			"reasonCode": res.ReasonCode,
			"exitCode":   0,
			"timeMs":     float64(0),
		}
		if res.CustomOutput != nil {
			pub["stdout"] = res.CustomOutput.Stdout
			pub["stderr"] = res.CustomOutput.Stderr
			if res.CustomOutput.Result != "" {
				pub["result"] = res.CustomOutput.Result
			}
			pub["exitCode"] = res.CustomOutput.ExitCode
			pub["timedOut"] = res.CustomOutput.TimedOut
			pub["timeMs"] = res.CustomOutput.TimeMs
			if res.CustomOutput.MemoryKiB > 0 {
				pub["memoryKiB"] = res.CustomOutput.MemoryKiB
			}
		}
		return springclient.ResultPayload{
			RevisionID:    revisionID,
			Verdict:       res.Verdict,
			PublicResult:  pub,
			PrivateResult: map[string]any{},
		}, nil
	}
	pub := map[string]any{
		"reasonCode": res.ReasonCode,
		"passed":     res.Passed,
		"total":      res.Total,
	}
	if res.CompileStderr != "" {
		pub["compileStderr"] = res.CompileStderr
	}
	out := springclient.ResultPayload{
		RevisionID:    revisionID,
		Verdict:       res.Verdict,
		PublicResult:  pub,
		PrivateResult: map[string]any{},
	}
	return out, nil
}

func (e *nativeEngine) execPattern(ctx context.Context, task springclient.ClaimedTask, revisionID, runtimeID, purpose, source string, payload map[string]any, manifest *problemManifest) (springclient.ResultPayload, error) {
	var spec patterns.DesignPatternSpec
	if manifest != nil && manifest.DesignPattern != nil {
		spec = *manifest.DesignPattern
	} else if rawSpec, ok := payload["designPattern"]; ok {
		b, _ := json.Marshal(rawSpec)
		if err := json.Unmarshal(b, &spec); err != nil {
			return springclient.ResultPayload{}, err
		}
	} else {
		return springclient.ResultPayload{}, errors.New("missing designPattern specification")
	}
	jobID := fmt.Sprintf("task-%s-%d", task.TaskID, task.Attempt)
	if jobID == "task--0" {
		jobID = "native-pat-job"
	}
	limits := manifestLimitsOf(manifest)
	res, err := e.patRunner.Run(ctx, patterns.Job{
		JobID:     jobID,
		RuntimeID: runtimeID,
		Source:    source,
		Purpose:   purpose,
		Spec:      spec,
		Limits: patterns.Limits{
			WallMs:         limits.WallMs,
			CompileMs:      limits.CompileMs,
			MaxSourceBytes: limits.MaxSourceBytes,
			OutputBytes:    limits.OutputBytes,
		},
	})
	if err != nil {
		return springclient.ResultPayload{}, err
	}
	if !res.CleanupConfirmed {
		return springclient.ResultPayload{}, fmt.Errorf("%w: pattern workspace removal was not confirmed", springclient.ErrSandboxCleanupUnconfirmed)
	}
	return springclient.ResultPayload{
		RevisionID: revisionID,
		Verdict:    res.Verdict,
		PublicResult: map[string]any{
			"reasonCode": res.ReasonCode,
			"passed":     res.Passed,
			"total":      res.Total,
		},
		PrivateResult: map[string]any{},
	}, nil
}

func (e *nativeEngine) execSysDesign(revisionID, purpose, source string, payload map[string]any, manifest *problemManifest) (springclient.ResultPayload, error) {
	var specBytes []byte
	if manifest != nil && len(manifest.SystemDesign) > 0 {
		specBytes = manifest.SystemDesign
	} else if rawSD, ok := payload["systemDesign"]; ok {
		specBytes, _ = json.Marshal(rawSD)
	} else {
		return springclient.ResultPayload{}, errors.New("missing systemDesign specification")
	}
	limits := manifestLimitsOf(manifest)
	res, err := sysdesign.SimulateWithLimits(specBytes, source, purpose, limits.MaxSourceBytes)
	if err != nil {
		return springclient.ResultPayload{}, err
	}
	pub := map[string]any{
		"reasonCode":          res.ReasonCode,
		"passed":              res.Passed,
		"total":               res.Total,
		"timeMs":              res.TimeMs,
		"memoryKiB":           res.MemoryKiB,
		"systemDesignPreview": res.SystemDesignPreview,
		"crashes":             res.Crashes,
		"monthlyCostUsd":      res.MonthlyCostUsd,
		"sloMet":              res.SloMet,
	}
	if len(res.Crashes) == 0 {
		// Always emit a concrete list so the Web/Android preview never sees a
		// missing key (null vs empty array).
		pub["crashes"] = []sysdesign.CrashDiagnostic{}
	}
	out := springclient.ResultPayload{
		RevisionID:    revisionID,
		Verdict:       res.Verdict,
		PublicResult:  pub,
		PrivateResult: map[string]any{},
	}
	if purpose == "submit" && res.Stars >= 0 && res.Stars <= 3 {
		stars := res.Stars
		out.Stars = &stars
	}
	return out, nil
}
