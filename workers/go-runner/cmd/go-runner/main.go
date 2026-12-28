// Command go-runner is the standalone Go judging worker daemon entrypoint
// speaking the /internal/judging/* HTTP protocol with Spring Boot.
package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"syscall"
	"time"

	"codenavi.dev/workers/go-runner/internal/springclient"
)

func main() {
	springURL := flag.String("spring-url", os.Getenv("CODENAVI_SPRING_URL"), "Spring Boot base URL")
	token := flag.String("token", os.Getenv("CODENAVI_WORKER_TOKEN"), "Service auth token for X-CodeNavi-Worker-Token")
	workerID := flag.String("worker-id", os.Getenv("CODENAVI_WORKER_ID"), "Unique worker identifier")
	capability := flag.String("capability", os.Getenv("CODENAVI_CAPABILITY"), "Capability key (e.g. algo:cpp)")
	execVer := flag.String("executor-version", "go-runner-v1", "Executor version tag")
	rtDigest := flag.String("runtime-digest", "sha256:unattested", "Runtime image digest")
	profDigest := flag.String("profile-digest", "sha256:unattested", "Sandbox profile digest")
	slots := flag.Int("slots", 1, "Local concurrent slot limit")
	flag.Parse()

	client, err := springclient.NewClient(springclient.Config{
		BaseURL:         *springURL,
		Token:           *token,
		WorkerID:        *workerID,
		CapabilityKey:   *capability,
		ExecutorVersion: *execVer,
		RuntimeDigest:   *rtDigest,
		ProfileDigest:   *profDigest,
		TotalSlots:      *slots,
		PollInterval:    200 * time.Millisecond,
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "go-runner config error: %v\n", err)
		os.Exit(2)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	loop := springclient.NewWorkerLoop(client, func(ctx context.Context, task springclient.ClaimedTask) (springclient.ResultPayload, error) {
		return springclient.ResultPayload{}, fmt.Errorf("sandbox executor not wired for %s (requires certified Linux host)", *capability)
	})
	if err := loop.Run(ctx); err != nil {
		fmt.Fprintf(os.Stderr, "go-runner exited with error: %v\n", err)
		os.Exit(1)
	}
}
