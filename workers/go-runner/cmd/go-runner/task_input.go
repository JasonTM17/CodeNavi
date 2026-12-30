package main

// Lease-bound task input fetch (split from local_engine.go for the worker LOC
// budget). Spring serves learner source/custom input only inside a valid lease
// window; judging.tasks.job_payload stays free of learner data (S5 erasure).

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"

	"codenavi.dev/workers/go-runner/internal/algorithm"
	"codenavi.dev/workers/go-runner/internal/springclient"
)

const maxTaskInputBytes = 262144 + 65536 + 4096

// fetchedTaskInput is the lease-bound payload Spring returns from
// POST /internal/judging/v1/tasks/{taskId}/input. It is never persisted in
// judging.tasks.job_payload (S5 erasure: source/custom input stay in
// submission.record_payloads and are read only inside a valid lease window).
type fetchedTaskInput struct {
	SourceCode     string  `json:"sourceCode"`
	CustomInput    *string `json:"customInput"`
	ManifestDigest string  `json:"manifestDigest"`
}

// fetchTaskInput proves the current lease to Spring and receives the learner
// source / custom input for this exact attempt. It strictly uses the control
// identity resolved once at startup (never re-reading process env). Every
// failure is fail-closed: an expired, stale, or foreign lease never yields
// learner data.
func (e *nativeEngine) fetchTaskInput(ctx context.Context, task springclient.ClaimedTask) (*fetchedTaskInput, error) {
	if e.springBaseURL == nil {
		return nil, errors.New("task input endpoint: Spring control URL is not configured")
	}
	token := strings.TrimSpace(e.workerToken)
	if token == "" {
		return nil, errors.New("worker token is not configured to fetch task input")
	}
	workerID := strings.TrimSpace(e.workerID)
	if workerID == "" {
		return nil, errors.New("worker identity is not configured to fetch task input")
	}
	base := e.springBaseURL
	taskID := strings.TrimSpace(task.TaskID)
	if taskID == "" || task.Attempt < 1 || !reSHA256Hex.MatchString(task.LeaseHash) {
		return nil, errors.New("invalid lease proof for task input")
	}
	bodyBytes, err := json.Marshal(map[string]any{
		"workerId":  workerID,
		"attempt":   task.Attempt,
		"leaseHash": task.LeaseHash,
	})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(
		ctx,
		http.MethodPost,
		strings.TrimRight(base.String(), "/")+"/internal/judging/v1/tasks/"+url.PathEscape(taskID)+"/input",
		bytes.NewReader(bodyBytes),
	)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-CodeNavi-Worker-Token", token)
	resp, err := e.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxTaskInputBytes+1))
	if err != nil {
		return nil, err
	}
	switch resp.StatusCode {
	case http.StatusOK:
	case http.StatusUnauthorized:
		return nil, errors.New("WORKER_AUTH_FAILED: task input rejected the worker token")
	case http.StatusConflict:
		return nil, fmt.Errorf("LEASE_LOST: task input rejected the lease (HTTP %d)", resp.StatusCode)
	default:
		return nil, fmt.Errorf("task input returned HTTP %d", resp.StatusCode)
	}
	if len(raw) > maxTaskInputBytes {
		return nil, errors.New("task input exceeded its size limit")
	}
	var input fetchedTaskInput
	if err := json.Unmarshal(raw, &input); err != nil {
		return nil, err
	}
	if len(input.SourceCode) > algorithm.DefaultMaxSourceBytes {
		return nil, errors.New("task input sourceCode exceeds the approved source bound")
	}
	if input.CustomInput != nil && len(*input.CustomInput) > algorithm.MaxCustomInputBytes {
		return nil, errors.New("task input customInput exceeds 65536 bytes")
	}
	if input.ManifestDigest != "" && !reSHA256Hex.MatchString(input.ManifestDigest) {
		return nil, errors.New("task input manifestDigest is not a SHA-256 hex digest")
	}
	return &input, nil
}
