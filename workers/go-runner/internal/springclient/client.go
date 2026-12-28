// Package springclient implements the Go worker HTTP client and slot-bounded
// daemon loop talking directly to Spring Boot's /internal/judging/* endpoints.
package springclient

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
	"sync"
	"sync/atomic"
	"time"
)

const TokenHeader = "X-CodeNavi-Worker-Token"

var (
	ErrUnauthorized       = errors.New("WORKER_AUTH_FAILED")
	ErrLeaseExpired       = errors.New("LEASE_EXPIRED")
	ErrStaleRejected      = errors.New("STALE_REJECTED")
	ErrResultConflict     = errors.New("RESULT_CONFLICT")
	ErrInvalidGeneration  = errors.New("INVALID_GENERATION")
	ErrTaskNotCancellable = errors.New("TASK_NOT_CANCELLABLE")
	ErrTaskNotFound       = errors.New("TASK_NOT_FOUND")
)

type Config struct {
	BaseURL         string
	Token           string
	WorkerID        string
	InstanceID      string
	CapabilityKey   string
	ExecutorVersion string
	RuntimeDigest   string
	ProfileDigest   string
	TotalSlots      int
	MaxPriority     int
	LeaseTTLSeconds int64
	HeartbeatTTL    int64
	PollInterval    time.Duration
	RenewInterval   time.Duration
	HTTPTimeout     time.Duration
}

type ClaimedTask struct {
	TaskID     string         `json:"taskId"`
	DomainID   string         `json:"domainId"`
	RecordID   string         `json:"recordId"`
	Generation int            `json:"generation"`
	Attempt    int            `json:"attempt"`
	Priority   int            `json:"priority"`
	LeaseHash  string         `json:"leaseHash"`
	LeaseUntil string         `json:"leaseUntil"`
	JobPayload map[string]any `json:"jobPayload,omitempty"`
}

type PhaseTimingsMs struct {
	Compile *float64 `json:"compile,omitempty"`
	Run     *float64 `json:"run,omitempty"`
	Check   *float64 `json:"check,omitempty"`
	Cleanup *float64 `json:"cleanup,omitempty"`
	Total   float64  `json:"total"`
}

type ResultPayload struct {
	TaskID         string          `json:"taskId"`
	Attempt        int             `json:"attempt"`
	LeaseHash      string          `json:"leaseHash"`
	RevisionID     string          `json:"revisionId"`
	Verdict        string          `json:"verdict"`
	Score          *float64        `json:"score,omitempty"`
	Stars          *int            `json:"stars,omitempty"`
	PublicResult   map[string]any  `json:"publicResult"`
	PrivateResult  map[string]any  `json:"privateResult"`
	IdempotencyKey string          `json:"idempotencyKey,omitempty"`
	Generation     int             `json:"generation,omitempty"`
	InfraErrorCode string          `json:"infraErrorCode,omitempty"`
	PhaseTimingsMs *PhaseTimingsMs `json:"phaseTimingsMs,omitempty"`
}

type ResultOutcome struct {
	Accepted         bool   `json:"accepted"`
	Outcome          string `json:"outcome"`
	IdempotentReplay bool   `json:"idempotentReplay"`
}

type TaskStatus struct {
	TaskID      string         `json:"taskId"`
	DomainID    string         `json:"domainId"`
	RecordID    string         `json:"recordId"`
	Generation  int            `json:"generation"`
	Attempt     int            `json:"attempt"`
	Priority    int            `json:"priority"`
	Status      string         `json:"status"`
	MaxAttempts int            `json:"maxAttempts"`
	LeaseUntil  *string        `json:"leaseUntil"`
	JobPayload  map[string]any `json:"jobPayload"`
}

type RequeueSummary struct {
	Requeued     int `json:"requeued"`
	DeadLettered int `json:"deadLettered"`
}

// JobExecutor runs a claimed judging job and MUST perform cleanup before returning.
type JobExecutor func(ctx context.Context, task ClaimedTask) (ResultPayload, error)

type Client struct {
	cfg  Config
	http *http.Client
}

func NewClient(cfg Config) (*Client, error) {
	if strings.TrimSpace(cfg.BaseURL) == "" {
		return nil, errors.New("baseURL is required")
	}
	if strings.TrimSpace(cfg.Token) == "" {
		return nil, errors.New("worker token is required")
	}
	if strings.TrimSpace(cfg.WorkerID) == "" || strings.TrimSpace(cfg.CapabilityKey) == "" {
		return nil, errors.New("workerId and capabilityKey are required")
	}
	if cfg.TotalSlots <= 0 {
		return nil, errors.New("totalSlots must be positive")
	}
	if cfg.InstanceID == "" {
		cfg.InstanceID = cfg.WorkerID
	}
	if cfg.MaxPriority <= 0 {
		cfg.MaxPriority = 50
	}
	if cfg.LeaseTTLSeconds <= 0 {
		cfg.LeaseTTLSeconds = 30
	}
	if cfg.HeartbeatTTL <= 0 {
		cfg.HeartbeatTTL = 30
	}
	if cfg.PollInterval <= 0 {
		cfg.PollInterval = 50 * time.Millisecond
	}
	if cfg.RenewInterval <= 0 {
		cfg.RenewInterval = time.Duration(cfg.LeaseTTLSeconds) * time.Second / 3
		if cfg.RenewInterval <= 0 {
			cfg.RenewInterval = 10 * time.Second
		}
	}
	if cfg.HTTPTimeout <= 0 {
		cfg.HTTPTimeout = 10 * time.Second
	}
	cfg.BaseURL = strings.TrimRight(cfg.BaseURL, "/")
	return &Client{
		cfg:  cfg,
		http: &http.Client{Timeout: cfg.HTTPTimeout},
	}, nil
}

func (c *Client) postJSON(ctx context.Context, path string, body any) (int, []byte, error) {
	raw, err := json.Marshal(body)
	if err != nil {
		return 0, nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.cfg.BaseURL+path, bytes.NewReader(raw))
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(TokenHeader, c.cfg.Token)

	resp, err := c.http.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	respBody, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return resp.StatusCode, nil, err
	}
	return resp.StatusCode, respBody, nil
}

func (c *Client) getJSON(ctx context.Context, path string) (int, []byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.cfg.BaseURL+path, nil)
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set(TokenHeader, c.cfg.Token)
	resp, err := c.http.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	respBody, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return resp.StatusCode, nil, err
	}
	return resp.StatusCode, respBody, nil
}

func errorCodeOf(body []byte) string {
	var env struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if err := json.Unmarshal(body, &env); err != nil {
		return ""
	}
	return env.Error.Code
}

func (c *Client) Heartbeat(ctx context.Context, freeSlots int) error {
	payload := map[string]any{
		"capabilityKey":   c.cfg.CapabilityKey,
		"instanceId":      c.cfg.InstanceID,
		"workerId":        c.cfg.WorkerID,
		"executorVersion": c.cfg.ExecutorVersion,
		"runtimeDigest":   c.cfg.RuntimeDigest,
		"profileDigest":   c.cfg.ProfileDigest,
		"freeSlots":       freeSlots,
		"totalSlots":      c.cfg.TotalSlots,
		"ttlSeconds":      c.cfg.HeartbeatTTL,
	}
	status, _, err := c.postJSON(ctx, "/internal/judging/heartbeat", payload)
	if err != nil {
		return err
	}
	if status == http.StatusUnauthorized {
		return ErrUnauthorized
	}
	if status != http.StatusOK {
		return fmt.Errorf("heartbeat unexpected HTTP %d", status)
	}
	return nil
}

func (c *Client) Claim(ctx context.Context) (*ClaimedTask, error) {
	payload := map[string]any{
		"workerId":           c.cfg.WorkerID,
		"capabilityKey":      c.cfg.CapabilityKey,
		"executorVersion":    c.cfg.ExecutorVersion,
		"runtimeDigest":      c.cfg.RuntimeDigest,
		"maxAllowedPriority": c.cfg.MaxPriority,
		"leaseTtlSeconds":    c.cfg.LeaseTTLSeconds,
	}
	status, body, err := c.postJSON(ctx, "/internal/judging/claim", payload)
	if err != nil {
		return nil, err
	}
	switch status {
	case http.StatusUnauthorized:
		return nil, ErrUnauthorized
	case http.StatusNoContent:
		return nil, nil
	case http.StatusOK:
		var task ClaimedTask
		if err := json.Unmarshal(body, &task); err != nil {
			return nil, err
		}
		return &task, nil
	default:
		return nil, fmt.Errorf("claim unexpected HTTP %d", status)
	}
}

func (c *Client) Renew(ctx context.Context, taskID string, attempt int, leaseHash string) (string, error) {
	payload := map[string]any{
		"taskId":        taskID,
		"attempt":       attempt,
		"leaseHash":     leaseHash,
		"extendSeconds": c.cfg.LeaseTTLSeconds,
	}
	status, body, err := c.postJSON(ctx, "/internal/judging/renew", payload)
	if err != nil {
		return "", err
	}
	switch status {
	case http.StatusUnauthorized:
		return "", ErrUnauthorized
	case http.StatusConflict:
		return "", ErrLeaseExpired
	case http.StatusOK:
		var out struct {
			LeaseUntil string `json:"leaseUntil"`
		}
		if err := json.Unmarshal(body, &out); err != nil {
			return "", err
		}
		return out.LeaseUntil, nil
	default:
		return "", fmt.Errorf("renew unexpected HTTP %d", status)
	}
}

func (c *Client) ReportResultOutcome(ctx context.Context, res ResultPayload) (ResultOutcome, error) {
	status, body, err := c.postJSON(ctx, "/internal/judging/result", res)
	if err != nil {
		return ResultOutcome{}, err
	}
	switch status {
	case http.StatusUnauthorized:
		return ResultOutcome{}, ErrUnauthorized
	case http.StatusConflict:
		switch errorCodeOf(body) {
		case "RESULT_CONFLICT":
			return ResultOutcome{}, ErrResultConflict
		case "INVALID_GENERATION":
			return ResultOutcome{}, ErrInvalidGeneration
		default:
			return ResultOutcome{}, ErrStaleRejected
		}
	case http.StatusOK:
		var out ResultOutcome
		if len(body) > 0 {
			if err := json.Unmarshal(body, &out); err != nil {
				return ResultOutcome{}, err
			}
		}
		if out.Outcome == "" {
			out.Outcome = "ACCEPTED"
		}
		out.Accepted = out.Outcome == "ACCEPTED"
		return out, nil
	default:
		return ResultOutcome{}, fmt.Errorf("result unexpected HTTP %d", status)
	}
}

func (c *Client) ReportResult(ctx context.Context, res ResultPayload) error {
	_, err := c.ReportResultOutcome(ctx, res)
	return err
}

// Cancel requests the two-phase cancel transition for a pending or leased task.
func (c *Client) Cancel(ctx context.Context, taskID string) error {
	status, body, err := c.postJSON(ctx, "/internal/judging/cancel", map[string]any{"taskId": taskID})
	if err != nil {
		return err
	}
	switch status {
	case http.StatusUnauthorized:
		return ErrUnauthorized
	case http.StatusOK:
		return nil
	case http.StatusNotFound:
		return ErrTaskNotFound
	case http.StatusConflict:
		if errorCodeOf(body) == "TASK_NOT_CANCELLABLE" {
			return ErrTaskNotCancellable
		}
		return fmt.Errorf("cancel conflict: %s", errorCodeOf(body))
	default:
		return fmt.Errorf("cancel unexpected HTTP %d", status)
	}
}

// TaskStatus fetches the current worker-visible status, lease and job payload for one task.
func (c *Client) TaskStatus(ctx context.Context, taskID string) (*TaskStatus, error) {
	status, body, err := c.getJSON(ctx, "/internal/judging/tasks/"+url.PathEscape(taskID))
	if err != nil {
		return nil, err
	}
	switch status {
	case http.StatusUnauthorized:
		return nil, ErrUnauthorized
	case http.StatusNotFound:
		return nil, ErrTaskNotFound
	case http.StatusOK:
		var view TaskStatus
		if err := json.Unmarshal(body, &view); err != nil {
			return nil, err
		}
		return &view, nil
	default:
		return nil, fmt.Errorf("status unexpected HTTP %d", status)
	}
}

// RequeueExpired sweeps expired leases back to pending (or dead_letter when attempts are exhausted).
func (c *Client) RequeueExpired(ctx context.Context) (RequeueSummary, error) {
	status, body, err := c.postJSON(ctx, "/internal/judging/requeue", map[string]any{})
	if err != nil {
		return RequeueSummary{}, err
	}
	switch status {
	case http.StatusUnauthorized:
		return RequeueSummary{}, ErrUnauthorized
	case http.StatusOK:
		var summary RequeueSummary
		if err := json.Unmarshal(body, &summary); err != nil {
			return RequeueSummary{}, err
		}
		return summary, nil
	default:
		return RequeueSummary{}, fmt.Errorf("requeue unexpected HTTP %d", status)
	}
}

// WorkerLoop only claims from Spring AFTER holding a local slot token, reports
// real free/total slot counts via Heartbeat, renews active leases, and releases
// every slot strictly once after cleanup finishes (even on panic or cancellation).
type WorkerLoop struct {
	client    *Client
	exec      JobExecutor
	inUse     atomic.Int64
	peakInUse atomic.Int64
	slots     chan struct{}
	wg        sync.WaitGroup
}

func NewWorkerLoop(client *Client, exec JobExecutor) *WorkerLoop {
	return &WorkerLoop{
		client: client,
		exec:   exec,
		slots:  make(chan struct{}, client.cfg.TotalSlots),
	}
}

func (w *WorkerLoop) FreeSlots() int {
	free := w.client.cfg.TotalSlots - int(w.inUse.Load())
	if free < 0 {
		return 0
	}
	return free
}

func (w *WorkerLoop) PeakInUse() int {
	return int(w.peakInUse.Load())
}

func (w *WorkerLoop) Run(ctx context.Context) error {
	// Initial heartbeat before claiming anything.
	if err := w.client.Heartbeat(ctx, w.FreeSlots()); err != nil && !errors.Is(err, context.Canceled) {
		return err
	}

	var lastErr atomic.Value
	for {
		// Acquire local slot BEFORE claiming from Spring.
		select {
		case <-ctx.Done():
			w.wg.Wait()
			_ = w.client.Heartbeat(context.Background(), w.FreeSlots())
			if v := lastErr.Load(); v != nil {
				return v.(error)
			}
			return nil
		case w.slots <- struct{}{}:
		}

		// Re-check context after acquiring slot so shutdown stops claiming immediately.
		if ctx.Err() != nil {
			<-w.slots
			w.wg.Wait()
			_ = w.client.Heartbeat(context.Background(), w.FreeSlots())
			return nil
		}

		task, err := w.client.Claim(ctx)
		if err != nil {
			<-w.slots
			if errors.Is(err, ErrUnauthorized) {
				lastErr.Store(err)
				w.wg.Wait()
				return err
			}
			if ctx.Err() != nil {
				w.wg.Wait()
				return nil
			}
			select {
			case <-ctx.Done():
				w.wg.Wait()
				return nil
			case <-time.After(w.client.cfg.PollInterval):
			}
			continue
		}

		if task == nil {
			<-w.slots
			select {
			case <-ctx.Done():
				w.wg.Wait()
				return nil
			case <-time.After(w.client.cfg.PollInterval):
			}
			continue
		}

		cur := w.inUse.Add(1)
		for {
			prev := w.peakInUse.Load()
			if cur <= prev || w.peakInUse.CompareAndSwap(prev, cur) {
				break
			}
		}
		_ = w.client.Heartbeat(ctx, w.FreeSlots())

		w.wg.Add(1)
		go func(claimed ClaimedTask) {
			var once sync.Once
			release := func() {
				once.Do(func() {
					w.inUse.Add(-1)
					<-w.slots
					_ = w.client.Heartbeat(context.Background(), w.FreeSlots())
				})
			}
			defer w.wg.Done()
			defer release()

			execCtx, cancelExec := context.WithCancel(ctx)
			defer cancelExec()

			renewDone := make(chan struct{})
			go func() {
				defer close(renewDone)
				ticker := time.NewTicker(w.client.cfg.RenewInterval)
				defer ticker.Stop()
				for {
					select {
					case <-execCtx.Done():
						return
					case <-ticker.C:
						if _, rErr := w.client.Renew(execCtx, claimed.TaskID, claimed.Attempt, claimed.LeaseHash); rErr != nil {
							cancelExec()
							return
						}
					}
				}
			}()

			res, execErr := func() (r ResultPayload, e error) {
				defer func() {
					if rec := recover(); rec != nil {
						e = fmt.Errorf("executor panic: %v", rec)
					}
				}()
				return w.exec(execCtx, claimed)
			}()
			cancelExec()
			<-renewDone

			if execErr != nil {
				return
			}
			if res.TaskID == "" {
				res.TaskID = claimed.TaskID
			}
			if res.Attempt == 0 {
				res.Attempt = claimed.Attempt
			}
			if res.LeaseHash == "" {
				res.LeaseHash = claimed.LeaseHash
			}
			if res.Generation == 0 {
				res.Generation = claimed.Generation
			}
			// ReportResult tolerates ErrStaleRejected cleanly; slot is released by defer.
			_ = w.client.ReportResult(context.Background(), res)
		}(*task)
	}
}
