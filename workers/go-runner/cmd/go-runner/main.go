// Command go-runner is the standalone native Go judging worker daemon
// speaking the /internal/judging/* HTTP protocol with Spring Boot.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"codenavi.dev/workers/go-runner/internal/springclient"
)

func envInt64From(getenv func(string) string, name string, def int64) int64 {
	raw := strings.TrimSpace(getenv(name))
	if raw == "" {
		return def
	}
	v, err := strconv.ParseInt(raw, 10, 64)
	if err != nil {
		return -1 // fail NewClient config validation
	}
	return v
}

func envDurationFrom(getenv func(string) string, name string, def time.Duration) time.Duration {
	raw := strings.TrimSpace(getenv(name))
	if raw == "" {
		return def
	}
	v, err := time.ParseDuration(raw)
	if err != nil {
		return -1 // fail NewClient config validation
	}
	return v
}

type workerCLIConfig struct {
	SpringURL        string
	Token            string
	WorkerID         string
	Capability       string
	Capabilities     []string
	ContentRoot      string
	WorkspaceRoot    string
	LegacyEnginePath string
	LegacyNodePath   string
	ExecutorVersion  string
	RuntimeDigest    string
	ProfileDigest    string
	Slots            int
	LeaseTTLSeconds  int64
	HostMemoryBytes  int64
	TaskMemoryBytes  int64
	RunBudget        int64
	TaskWeight       int64
	TaskDeadline     time.Duration
	CleanupTimeout   time.Duration
}

// splitCapabilities parses the deployment capability list. A single worker
// process serving several judging capabilities registers one heartbeat per
// capability; the legacy single -capability/-CODENAVI_CAPABILITY form stays a
// one-element list. Blank entries are rejected instead of silently dropped so a
// typo cannot shrink the advertised capability set.
func splitCapabilities(raw string) ([]string, error) {
	seen := make(map[string]struct{})
	var out []string
	for _, entry := range strings.Split(raw, ",") {
		capability := strings.TrimSpace(entry)
		if capability == "" {
			return nil, errors.New("capability list contains an empty entry")
		}
		parts := strings.SplitN(capability, ":", 2)
		if len(parts) != 2 || strings.TrimSpace(parts[0]) == "" || strings.TrimSpace(parts[1]) == "" {
			return nil, fmt.Errorf("invalid capability %q: expected <mode>:<runtimeId>", capability)
		}
		if _, dup := seen[capability]; dup {
			continue
		}
		seen[capability] = struct{}{}
		out = append(out, capability)
	}
	return out, nil
}

func parseWorkerCLI(args []string, getenv func(string) string) (workerCLIConfig, error) {
	if getenv == nil {
		getenv = func(string) string { return "" }
	}
	fs := flag.NewFlagSet("go-runner", flag.ContinueOnError)
	var cfg workerCLIConfig
	fs.StringVar(&cfg.SpringURL, "spring-url", getenv("CODENAVI_SPRING_URL"), "Spring Boot base URL")
	fs.StringVar(&cfg.Token, "token", getenv("CODENAVI_WORKER_TOKEN"), "Service auth token for X-CodeNavi-Worker-Token")
	fs.StringVar(&cfg.WorkerID, "worker-id", getenv("CODENAVI_WORKER_ID"), "Unique worker identifier")
	fs.StringVar(&cfg.Capability, "capability", getenv("CODENAVI_CAPABILITY"), "Capability key (e.g. stdin_stdout:cpp)")
	capabilitiesRaw := fs.String("capabilities", getenv("CODENAVI_CAPABILITIES"), "Comma-separated capability keys this worker claims for (overrides -capability)")
	fs.StringVar(&cfg.ContentRoot, "content-root", getenv("CODENAVI_CONTENT_ROOT"), "Path to content/problems directory")
	fs.StringVar(&cfg.WorkspaceRoot, "workspace-root", getenv("CODENAVI_WORKSPACE_ROOT"), "Path to sandbox attempt workspaces")
	fs.StringVar(&cfg.LegacyEnginePath, "local-engine", "", "Deprecated (ignored): go-runner executes natively in Go without Node")
	fs.StringVar(&cfg.LegacyNodePath, "node", "", "Deprecated (ignored): go-runner executes natively in Go without Node")
	fs.StringVar(&cfg.ExecutorVersion, "executor-version", "go-runner-v1", "Executor version tag")
	fs.StringVar(&cfg.RuntimeDigest, "runtime-digest", "sha256:unattested", "Runtime image digest")
	fs.StringVar(&cfg.ProfileDigest, "profile-digest", "sha256:unattested", "Sandbox profile digest")
	fs.IntVar(&cfg.Slots, "slots", 1, "Local concurrent slot limit")
	fs.Int64Var(&cfg.LeaseTTLSeconds, "lease-ttl-seconds", 30, "Local lease duration for each claim (2–120 seconds)")
	fs.Int64Var(&cfg.HostMemoryBytes, "host-memory-bytes", envInt64From(getenv, "CODENAVI_HOST_MEMORY_BYTES", 0), "Host-wide task RAM budget in bytes (0 uses bounded default)")
	fs.Int64Var(&cfg.TaskMemoryBytes, "task-memory-bytes", envInt64From(getenv, "CODENAVI_TASK_MEMORY_BYTES", 0), "Per-task RAM reservation in bytes (0 uses bounded default)")
	fs.Int64Var(&cfg.RunBudget, "run-budget-weight", envInt64From(getenv, "CODENAVI_RUN_BUDGET_WEIGHT", 0), "Weighted run-budget capacity (0 uses slots)")
	fs.Int64Var(&cfg.TaskWeight, "task-weight", envInt64From(getenv, "CODENAVI_TASK_WEIGHT", 0), "Weighted run-budget weight per task (0 uses 1)")
	fs.DurationVar(&cfg.TaskDeadline, "task-deadline", envDurationFrom(getenv, "CODENAVI_TASK_DEADLINE", 0), "Per-task execution deadline (0 uses bounded default)")
	fs.DurationVar(&cfg.CleanupTimeout, "cleanup-timeout", envDurationFrom(getenv, "CODENAVI_CLEANUP_TIMEOUT", 0), "Cleanup confirmation grace before quarantine (0 uses native engine default 15s)")
	if err := fs.Parse(args); err != nil {
		return cfg, err
	}
	tokenFlagSet := false
	fs.Visit(func(f *flag.Flag) {
		if f.Name == "token" {
			tokenFlagSet = true
		}
	})
	if !tokenFlagSet {
		if tokenFile := strings.TrimSpace(getenv("CODENAVI_WORKER_TOKEN_FILE")); tokenFile != "" {
			token, err := loadWorkerTokenFromSource(tokenFile)
			if err != nil {
				return cfg, fmt.Errorf("worker token file: %w", err)
			}
			cfg.Token = token
		}
	}
	cfg.SpringURL = strings.TrimSpace(cfg.SpringURL)
	cfg.Token = strings.TrimSpace(cfg.Token)
	cfg.WorkerID = strings.TrimSpace(cfg.WorkerID)
	cfg.Capability = strings.TrimSpace(cfg.Capability)
	cfg.ContentRoot = strings.TrimSpace(cfg.ContentRoot)
	cfg.WorkspaceRoot = strings.TrimSpace(cfg.WorkspaceRoot)

	if cfg.LeaseTTLSeconds < 2 || cfg.LeaseTTLSeconds > 120 {
		return cfg, fmt.Errorf("local lease duration must be between 2 and 120 seconds")
	}
	if _, err := allowedServiceURL(cfg.SpringURL); err != nil {
		return cfg, fmt.Errorf("invalid -spring-url: %w", err)
	}
	if cfg.Token == "" {
		return cfg, fmt.Errorf("worker token is required (-token, CODENAVI_WORKER_TOKEN or CODENAVI_WORKER_TOKEN_FILE)")
	}
	if cfg.WorkerID == "" {
		return cfg, fmt.Errorf("worker identity is required (-worker-id or CODENAVI_WORKER_ID)")
	}
	rawCapabilities := strings.TrimSpace(*capabilitiesRaw)
	if rawCapabilities == "" {
		rawCapabilities = cfg.Capability
	}
	if rawCapabilities == "" {
		return cfg, fmt.Errorf("capability is required (-capability/CODENAVI_CAPABILITY or -capabilities/CODENAVI_CAPABILITIES)")
	}
	capabilities, err := splitCapabilities(rawCapabilities)
	if err != nil {
		return cfg, err
	}
	cfg.Capabilities = capabilities
	cfg.Capability = capabilities[0]
	return cfg, nil
}

func newWorkerRuntime(cfg workerCLIConfig) (*nativeEngine, *springclient.Client, error) {
	engine, err := newNativeEngine(cfg.Capability, cfg.WorkspaceRoot, cfg.ContentRoot)
	if err != nil {
		return nil, nil, err
	}
	if err := engine.setSpringControl(cfg.SpringURL, cfg.Token, cfg.WorkerID); err != nil {
		return nil, nil, err
	}
	resolvedCleanupTimeout := resolveLocalCleanupTimeout(cfg.CleanupTimeout)
	client, err := springclient.NewClient(springclient.Config{
		BaseURL:                cfg.SpringURL,
		Token:                  cfg.Token,
		WorkerID:               cfg.WorkerID,
		CapabilityKey:          cfg.Capability,
		ExecutorVersion:        cfg.ExecutorVersion,
		RuntimeDigest:          cfg.RuntimeDigest,
		ProfileDigest:          cfg.ProfileDigest,
		TotalSlots:             cfg.Slots,
		LeaseTTLSeconds:        cfg.LeaseTTLSeconds,
		PollInterval:           200 * time.Millisecond,
		HostMemoryLimitBytes:   cfg.HostMemoryBytes,
		TaskMemoryBytes:        cfg.TaskMemoryBytes,
		RunBudget:              cfg.RunBudget,
		TaskRunWeight:          cfg.TaskWeight,
		TaskDeadline:           cfg.TaskDeadline,
		CleanupTimeout:         resolvedCleanupTimeout,
		ReportInfraSEOnTimeout: true,
	})
	if err != nil {
		return nil, nil, fmt.Errorf("go-runner config error: %w", err)
	}
	return engine, client, nil
}

func engineExecutor(engine *nativeEngine) springclient.JobExecutor {
	return func(ctx context.Context, task springclient.ClaimedTask) (springclient.ResultPayload, error) {
		result, err := engine.execute(ctx, task)
		if err != nil && ctx.Err() == nil {
			fmt.Fprintln(os.Stderr, err)
			if errors.Is(err, springclient.ErrSandboxCleanupUnconfirmed) {
				// The worker loop quarantines this slot and reports an infra
				// CLEANUP_FAILED instead of a learner-visible result.
				return springclient.ResultPayload{}, err
			}
			return taskFailureResult(task, err), nil
		}
		return result, err
	}
}

// newCapabilityFleet builds one engine + client per declared judging capability
// and probes every one of them before the shared admission gate admits work. A
// capability whose toolchain or content track is missing fails the whole process
// closed instead of silently dropping out of the advertised capacity set.
func newCapabilityFleet(ctx context.Context, cfg workerCLIConfig) (*springclient.Fleet, error) {
	capabilities := cfg.Capabilities
	runners := make([]springclient.CapabilityRunner, 0, len(capabilities))
	for _, capability := range capabilities {
		one := cfg
		one.Capability = capability
		engine, client, err := newWorkerRuntime(one)
		if err != nil {
			return nil, fmt.Errorf("capability %q: %w", capability, err)
		}
		if err := engine.probe(ctx); err != nil {
			return nil, fmt.Errorf("capability %q: %w", capability, err)
		}
		runners = append(runners, springclient.CapabilityRunner{Client: client, Exec: engineExecutor(engine)})
	}
	return springclient.NewFleet(runners)
}

func main() {
	cfg, err := parseWorkerCLI(os.Args[1:], os.Getenv)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}
	// Scrub token env keys from the Go environment map after resolving the
	// token. Compose supplies CODENAVI_WORKER_TOKEN_FILE so the process also
	// starts without token bytes in /proc/self/environ.
	_ = os.Unsetenv("CODENAVI_WORKER_TOKEN")
	_ = os.Unsetenv("CODENAVI_WORKER_TOKEN_FILE")
	_ = os.Unsetenv("CODENAVI_CAPABILITIES")
	_ = os.Unsetenv("CODENAVI_CAPABILITY")
	if cfg.LegacyEnginePath != "" || cfg.LegacyNodePath != "" {
		fmt.Fprintln(os.Stderr, "warning: -local-engine and -node flags are deprecated and ignored; go-runner runs natively in Go")
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	if len(cfg.Capabilities) > 1 {
		fleet, fleetErr := newCapabilityFleet(ctx, cfg)
		if fleetErr != nil {
			fmt.Fprintln(os.Stderr, fleetErr)
			os.Exit(2)
		}
		defer fleet.Close()
		if err := fleet.Run(ctx); err != nil {
			fmt.Fprintf(os.Stderr, "go-runner exited with error: %v\n", err)
			os.Exit(1)
		}
		return
	}

	engine, client, err := newWorkerRuntime(cfg)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}

	if err := engine.probe(ctx); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}
	loop := springclient.NewWorkerLoop(client, engineExecutor(engine))
	if err := loop.Run(ctx); err != nil {
		fmt.Fprintf(os.Stderr, "go-runner exited with error: %v\n", err)
		os.Exit(1)
	}
}
