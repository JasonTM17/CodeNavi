// Command go-runner is the standalone Go judging worker daemon entrypoint
// speaking the /internal/judging/* HTTP protocol with Spring Boot.
package main

import (
	"context"
	"flag"
	"fmt"
	"net/url"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"codenavi.dev/workers/go-runner/internal/springclient"
)

func envInt64(name string, def int64) int64 {
	raw := strings.TrimSpace(os.Getenv(name))
	if raw == "" {
		return def
	}
	v, err := strconv.ParseInt(raw, 10, 64)
	if err != nil {
		return -1 // fail NewClient config validation
	}
	return v
}

func envDuration(name string, def time.Duration) time.Duration {
	raw := strings.TrimSpace(os.Getenv(name))
	if raw == "" {
		return def
	}
	v, err := time.ParseDuration(raw)
	if err != nil {
		return -1 // fail NewClient config validation
	}
	return v
}

func main() {
	springURL := flag.String("spring-url", os.Getenv("CODENAVI_SPRING_URL"), "Spring Boot base URL")
	token := flag.String("token", os.Getenv("CODENAVI_WORKER_TOKEN"), "Service auth token for X-CodeNavi-Worker-Token")
	workerID := flag.String("worker-id", os.Getenv("CODENAVI_WORKER_ID"), "Unique worker identifier")
	capability := flag.String("capability", os.Getenv("CODENAVI_CAPABILITY"), "Capability key (e.g. algo:cpp)")
	enginePath := flag.String("local-engine", "", "Absolute path to the trusted local judge adapter")
	nodePath := flag.String("node", "node", "Node 24 executable for the local adapter")
	execVer := flag.String("executor-version", "go-runner-v1", "Executor version tag")
	rtDigest := flag.String("runtime-digest", "sha256:unattested", "Runtime image digest")
	profDigest := flag.String("profile-digest", "sha256:unattested", "Sandbox profile digest")
	slots := flag.Int("slots", 1, "Local concurrent slot limit")
	leaseTTL := flag.Int64("lease-ttl-seconds", 30, "Local lease duration for each claim (2–120 seconds)")
	hostMemory := flag.Int64("host-memory-bytes", envInt64("CODENAVI_HOST_MEMORY_BYTES", 0), "Host-wide task RAM budget in bytes (0 uses bounded default)")
	taskMemory := flag.Int64("task-memory-bytes", envInt64("CODENAVI_TASK_MEMORY_BYTES", 0), "Per-task RAM reservation in bytes (0 uses bounded default)")
	runBudget := flag.Int64("run-budget-weight", envInt64("CODENAVI_RUN_BUDGET_WEIGHT", 0), "Weighted run-budget capacity (0 uses slots)")
	taskWeight := flag.Int64("task-weight", envInt64("CODENAVI_TASK_WEIGHT", 0), "Weighted run-budget weight per task (0 uses 1)")
	taskDeadline := flag.Duration("task-deadline", envDuration("CODENAVI_TASK_DEADLINE", 0), "Per-task execution deadline (0 uses bounded default)")
	cleanupTimeout := flag.Duration("cleanup-timeout", envDuration("CODENAVI_CLEANUP_TIMEOUT", 0), "Cleanup confirmation grace before quarantine (0 uses 2s default; raise above local WaitDelay 12s / SQL cancel 5s to avoid premature quarantine)")
	flag.Parse()

	if *leaseTTL < 2 || *leaseTTL > 120 {
		fmt.Fprintln(os.Stderr, "local lease duration must be between 2 and 120 seconds")
		os.Exit(2)
	}

	base, err := url.Parse(*springURL)
	if err != nil || base.Scheme != "http" || base.Hostname() != "127.0.0.1" || base.Port() == "" ||
		base.User != nil || base.Path != "" || base.RawQuery != "" || base.Fragment != "" {
		fmt.Fprintln(os.Stderr, "local worker requires an explicit loopback Spring base URL")
		os.Exit(2)
	}
	engine, err := newLocalEngine(*nodePath, *enginePath, *capability)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}

	client, err := springclient.NewClient(springclient.Config{
		BaseURL:              *springURL,
		Token:                *token,
		WorkerID:             *workerID,
		CapabilityKey:        *capability,
		ExecutorVersion:      *execVer,
		RuntimeDigest:        *rtDigest,
		ProfileDigest:        *profDigest,
		TotalSlots:           *slots,
		LeaseTTLSeconds:      *leaseTTL,
		PollInterval:         200 * time.Millisecond,
		HostMemoryLimitBytes: *hostMemory,
		TaskMemoryBytes:      *taskMemory,
		RunBudget:            *runBudget,
		TaskRunWeight:        *taskWeight,
		TaskDeadline:         *taskDeadline,
		CleanupTimeout:       *cleanupTimeout,
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "go-runner config error: %v\n", err)
		os.Exit(2)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	if err := engine.probe(ctx); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}
	var engineFailed atomic.Bool
	loop := springclient.NewWorkerLoop(client, func(ctx context.Context, task springclient.ClaimedTask) (springclient.ResultPayload, error) {
		result, err := engine.execute(ctx, task)
		if err != nil && ctx.Err() == nil {
			engineFailed.Store(true)
			fmt.Fprintln(os.Stderr, err)
			stop()
		}
		return result, err
	})
	if err := loop.Run(ctx); err != nil {
		fmt.Fprintf(os.Stderr, "go-runner exited with error: %v\n", err)
		os.Exit(1)
	}
	if engineFailed.Load() {
		os.Exit(1)
	}
}
