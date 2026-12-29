package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"codenavi.dev/workers/go-runner/internal/springclient"
)

type localEngine struct {
	node, script, capability string
}

func newLocalEngine(node, script, capability string) (localEngine, error) {
	info, err := os.Stat(script)
	if !filepath.IsAbs(script) || err != nil || !info.Mode().IsRegular() {
		return localEngine{}, errors.New("set -local-engine to an absolute path to the trusted local judge adapter")
	}
	return localEngine{node: node, script: script, capability: capability}, nil
}

func (e localEngine) command(ctx context.Context, action string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, e.node, e.script, action, e.capability)
	// Keep Spring and database credentials out of the local adapter process.
	keys := []string{"PATH", "SYSTEMROOT", "SystemDrive", "TEMP", "TMP", "CODENAVI_LOCAL_FREE_SOURCE"}
	switch {
	case e.capability == "sql_query:mysql":
		keys = append(keys, "CODENAVI_SQL_URL", "CODENAVI_SQL_TOKEN", "CODENAVI_MYSQL_IMAGE_DIGEST")
	case e.capability == "sql_query:postgresql":
		keys = append(keys, "CODENAVI_SQL_URL", "CODENAVI_SQL_TOKEN", "CODENAVI_SQL_IMAGE_DIGEST")
	case strings.HasPrefix(e.capability, "stdin_stdout:"), strings.HasPrefix(e.capability, "design_pattern:"):
		keys = append(keys, "GO_JUDGE_URL")
	}
	cmd.Env = make([]string, 0, len(keys))
	for _, key := range keys {
		if value, ok := os.LookupEnv(key); ok {
			cmd.Env = append(cmd.Env, key+"="+value)
		}
	}
	return cmd
}

func (e localEngine) probe(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	if err := e.command(ctx, "probe").Run(); err != nil {
		return errors.New("local judge adapter or its execution service is unavailable")
	}
	return nil
}

const (
	localEngineWaitDelay  = 12 * time.Second
	defaultCleanupTimeout = localEngineWaitDelay + 3*time.Second
	maxLocalResultBytes   = 256 * 1024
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

func (e localEngine) execute(ctx context.Context, task springclient.ClaimedTask) (springclient.ResultPayload, error) {
	var result springclient.ResultPayload
	data, err := json.Marshal(task)
	if err != nil || len(data) > 1024*1024 {
		return result, errors.New("invalid local judge task")
	}
	taskCtx, cancel := context.WithTimeout(ctx, 160*time.Second)
	defer cancel()
	cmd := e.command(taskCtx, "execute")
	input, err := cmd.StdinPipe()
	if err != nil {
		return result, err
	}
	// EOF signals cancellation to the adapter, which first cleans up the engine.
	// WaitDelay (12s) exceeds SQL /v1/cancel's 5s timeout, and
	// resolveLocalCleanupTimeout keeps CleanupTimeout >= WaitDelay (default 15s)
	// so graceful cleanup completes before slot quarantine.
	cmd.Cancel = input.Close
	cmd.WaitDelay = localEngineWaitDelay
	var output boundedResult
	cmd.Stdout = &output
	if err := cmd.Start(); err != nil {
		_ = input.Close()
		return result, errors.New("could not start local judge adapter")
	}
	_, writeErr := input.Write(append(data, '\n'))
	if writeErr != nil {
		_ = input.Close()
	}
	if err := cmd.Wait(); err != nil || writeErr != nil {
		return result, errors.New("local judge adapter failed or could not confirm cleanup")
	}
	if taskCtx.Err() != nil {
		return result, taskCtx.Err()
	}
	revisionID, _ := task.JobPayload["revisionId"].(string)
	if revisionID == "" ||
		json.Unmarshal(output.buffer.Bytes(), &result) != nil || result.RevisionID != revisionID ||
		result.Verdict == "" || result.TaskID != "" || result.Attempt != 0 || result.LeaseHash != "" {
		return result, errors.New("local judge adapter returned an invalid result")
	}
	return result, nil
}
