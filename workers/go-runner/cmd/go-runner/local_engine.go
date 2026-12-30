package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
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

func taskSystemErrorResult(task springclient.ClaimedTask) springclient.ResultPayload {
	revisionID, _ := task.JobPayload["revisionId"].(string)
	return springclient.ResultPayload{
		TaskID:        task.TaskID,
		Attempt:       task.Attempt,
		LeaseHash:     task.LeaseHash,
		Generation:    task.Generation,
		RevisionID:    revisionID,
		Verdict:       "SE",
		PublicResult:  map[string]any{"reasonCode": "LOCAL_ENGINE_ERROR"},
		PrivateResult: map[string]any{},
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
	algoRunner    *algorithm.Runner
	patRunner     *patterns.Runner
	httpClient    *http.Client
}

func defaultContentRoot() string {
	if env := strings.TrimSpace(os.Getenv("CODENAVI_CONTENT_ROOT")); env != "" {
		return env
	}
	candidates := []string{
		filepath.Join("content", "problems"),
		filepath.Join("..", "..", "content", "problems"),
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
		httpClient: &http.Client{
			Timeout: 15 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}
	switch eng.mode {
	case "stdin_stdout":
		r, err := algorithm.NewRunner(filepath.Join(workspaceRoot, "algorithm"))
		if err != nil {
			return nil, err
		}
		eng.algoRunner = r
	case "design_pattern":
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
		if eng.runtimeID != "postgresql" && eng.runtimeID != "mysql" {
			return nil, fmt.Errorf("unsupported sql_query runtime %q", eng.runtimeID)
		}
	default:
		return nil, fmt.Errorf("unsupported capability mode %q", eng.mode)
	}
	return eng, nil
}

func (e *nativeEngine) probe(ctx context.Context) error {
	switch e.mode {
	case "stdin_stdout":
		if e.algoRunner == nil {
			return errors.New("algorithm runner not initialized")
		}
		return nil
	case "design_pattern":
		if e.patRunner == nil {
			return errors.New("patterns runner not initialized")
		}
		return nil
	case "system_design":
		return nil
	case "sql_query":
		sqlURL, err := allowedServiceURL(os.Getenv("CODENAVI_SQL_URL"))
		if err != nil {
			return fmt.Errorf("SQL worker probe URL invalid: %w", err)
		}
		token := strings.TrimSpace(os.Getenv("CODENAVI_SQL_TOKEN"))
		if token == "" {
			return errors.New("CODENAVI_SQL_TOKEN is required for sql_query capability")
		}
		pctx, cancel := context.WithTimeout(ctx, 12*time.Second)
		defer cancel()
		req, err := http.NewRequestWithContext(pctx, http.MethodGet, strings.TrimRight(sqlURL.String(), "/")+"/healthz", nil)
		if err != nil {
			return err
		}
		req.Header.Set("Authorization", "Bearer "+token)
		resp, err := e.httpClient.Do(req)
		if err != nil {
			return err
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			return fmt.Errorf("SQL worker /healthz returned HTTP %d", resp.StatusCode)
		}
		return nil
	default:
		return fmt.Errorf("unsupported capability %q", e.capability)
	}
}

type problemManifest struct {
	Mode          string                      `json:"mode"`
	Runtimes      []string                    `json:"runtimes"`
	Limits        json.RawMessage             `json:"limits"`
	Comparison    *algorithm.Comparison       `json:"comparison"`
	Testcases     []algorithm.Testcase        `json:"testcases"`
	DesignPattern *patterns.DesignPatternSpec `json:"designPattern"`
	SystemDesign  json.RawMessage             `json:"systemDesign"`
}

func (e *nativeEngine) loadPublishedManifest(digest string) (*problemManifest, error) {
	if !reSHA256Hex.MatchString(digest) {
		return nil, errors.New("missing or invalid manifestDigest")
	}
	if e.contentRoot == "" {
		return nil, errors.New("content root not configured for manifestDigest lookup")
	}
	var track, fileName string
	switch e.mode {
	case "stdin_stdout":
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
		if hex.EncodeToString(sum[:]) == digest {
			var m problemManifest
			if err := json.Unmarshal(raw, &m); err != nil {
				return nil, err
			}
			return &m, nil
		}
	}
	return nil, errors.New("published manifest digest not found in content root")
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
	case "stdin_stdout":
		return e.execAlgorithm(ctx, task, revisionID, runtimeID, purpose, source, hasCustomInput, customInput, payload, manifest)
	case "design_pattern":
		return e.execPattern(ctx, task, revisionID, runtimeID, purpose, source, payload, manifest)
	case "system_design":
		return e.execSysDesign(revisionID, purpose, source, payload, manifest)
	case "sql_query":
		return e.execSQL(ctx, task, revisionID, runtimeID, purpose, source)
	default:
		return empty, fmt.Errorf("unsupported mode %q", e.mode)
	}
}

func (e *nativeEngine) execAlgorithm(ctx context.Context, task springclient.ClaimedTask, revisionID, runtimeID, purpose, source string, hasCustomInput bool, customInput string, payload map[string]any, manifest *problemManifest) (springclient.ResultPayload, error) {
	var cmp algorithm.Comparison
	var testcases []algorithm.Testcase
	customRun := purpose == "run" && hasCustomInput
	if manifest != nil {
		if manifest.Comparison != nil {
			cmp = *manifest.Comparison
		} else {
			cmp = algorithm.Comparison{Kind: "tokens"}
		}
		testcases = manifest.Testcases
	} else {
		if rawCmp, ok := payload["comparison"]; ok {
			b, _ := json.Marshal(rawCmp)
			_ = json.Unmarshal(b, &cmp)
		}
		if cmp.Kind == "" {
			cmp.Kind = "tokens"
		}
		if rawTC, ok := payload["testcases"]; ok {
			b, _ := json.Marshal(rawTC)
			_ = json.Unmarshal(b, &testcases)
		}
	}
	jobID := fmt.Sprintf("task-%s-%d", task.TaskID, task.Attempt)
	if jobID == "task--0" {
		jobID = "native-algo-job"
	}
	res, err := e.algoRunner.Run(ctx, algorithm.JobSpec{
		JobID:       jobID,
		RuntimeID:   runtimeID,
		Source:      source,
		Comparison:  cmp,
		Testcases:   testcases,
		CustomRun:   customRun,
		CustomInput: customInput,
	})
	if err != nil {
		return springclient.ResultPayload{}, err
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
	res, err := e.patRunner.Run(ctx, patterns.Job{
		JobID:     jobID,
		RuntimeID: runtimeID,
		Source:    source,
		Purpose:   purpose,
		Spec:      spec,
	})
	if err != nil {
		return springclient.ResultPayload{}, err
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
	res, err := sysdesign.Simulate(specBytes, source, purpose)
	if err != nil {
		return springclient.ResultPayload{}, err
	}
	pub := map[string]any{
		"reasonCode": res.ReasonCode,
		"passed":     res.Passed,
		"total":      res.Total,
		"timeMs":     res.TimeMs,
		"memoryKiB":  res.MemoryKiB,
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

func (e *nativeEngine) execSQL(ctx context.Context, task springclient.ClaimedTask, revisionID, runtimeID, purpose, source string) (springclient.ResultPayload, error) {
	sqlURL, err := allowedServiceURL(os.Getenv("CODENAVI_SQL_URL"))
	if err != nil {
		return springclient.ResultPayload{}, err
	}
	token := strings.TrimSpace(os.Getenv("CODENAVI_SQL_TOKEN"))
	if token == "" {
		return springclient.ResultPayload{}, errors.New("CODENAVI_SQL_TOKEN missing")
	}
	bodyBytes, err := json.Marshal(map[string]any{
		"taskId":     task.TaskID,
		"attempt":    task.Attempt,
		"generation": task.Generation,
		"dialect":    runtimeID,
		"purpose":    purpose,
		"source":     source,
		"revisionId": revisionID,
	})
	if err != nil {
		return springclient.ResultPayload{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(sqlURL.String(), "/")+"/v1/execute", bytes.NewReader(bodyBytes))
	if err != nil {
		return springclient.ResultPayload{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := e.httpClient.Do(req)
	if err != nil {
		return springclient.ResultPayload{}, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxLocalResultBytes+1))
	if err != nil {
		return springclient.ResultPayload{}, err
	}
	if len(raw) > maxLocalResultBytes {
		return springclient.ResultPayload{}, errors.New("SQL worker result exceeded max size")
	}
	var out springclient.ResultPayload
	if err := json.Unmarshal(raw, &out); err != nil {
		return springclient.ResultPayload{}, err
	}
	out.RevisionID = revisionID
	out.TaskID = ""
	out.Attempt = 0
	out.LeaseHash = ""
	return out, nil
}
