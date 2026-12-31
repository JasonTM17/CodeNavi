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
	"time"
)

const TokenHeader = "X-CodeNavi-Worker-Token"

const (
	// DefaultHostMemoryLimitBytes bounds production host RAM reservations even
	// when the operator does not override the host budget.
	DefaultHostMemoryLimitBytes int64 = 2 << 30
	// DefaultTaskMemoryBytes is the default per-task RAM reservation.
	DefaultTaskMemoryBytes int64 = 512 << 20
	// DefaultTaskDeadline bounds one claimed task's execution.
	DefaultTaskDeadline = 2 * time.Minute
	// DefaultCleanupTimeout is the cleanup confirmation grace period after
	// cancellation, deadline expiry or lease loss. Adapters with longer graceful
	// cleanup windows (such as cmd/go-runner's 12s WaitDelay or SQL /v1/cancel's
	// 5s timeout) should configure a larger CleanupTimeout (e.g. via
	// -cleanup-timeout / CODENAVI_CLEANUP_TIMEOUT) to avoid premature quarantine.
	DefaultCleanupTimeout = 2 * time.Second
)

var (
	ErrUnauthorized       = errors.New("WORKER_AUTH_FAILED")
	ErrLeaseExpired       = errors.New("LEASE_EXPIRED")
	ErrStaleRejected      = errors.New("STALE_REJECTED")
	ErrResultConflict     = errors.New("RESULT_CONFLICT")
	ErrInvalidGeneration  = errors.New("INVALID_GENERATION")
	ErrBadRequest         = errors.New("BAD_REQUEST")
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

	// Production host memory/run-budget/deadline policy. Zero values select
	// bounded defaults; negative or impossible configurations fail NewClient.
	HostMemoryLimitBytes int64
	TaskMemoryBytes      int64
	RunBudget            int64
	TaskRunWeight        int64
	TaskDeadline         time.Duration
	// CleanupTimeout bounds cleanup confirmation before quarantining a slot.
	// Size it above the wrapped executor/adapter cleanup timeout when using
	// slower external teardown (for example SQL /v1/cancel 5s or WaitDelay 12s).
	CleanupTimeout time.Duration
	// ReportInfraSEOnTimeout emits an explicit SE result (SANDBOX_TIMEOUT /
	// CLEANUP_FAILED) to Spring when execution exceeds TaskDeadline or
	// CleanupTimeout, or when the executor reports an unconfirmed sandbox
	// cleanup, while the loop and lease remain valid.
	ReportInfraSEOnTimeout bool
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
	if cfg.HostMemoryLimitBytes == 0 {
		cfg.HostMemoryLimitBytes = DefaultHostMemoryLimitBytes
	}
	if cfg.HostMemoryLimitBytes < 0 {
		return nil, errors.New("hostMemoryLimitBytes must be positive")
	}
	if cfg.TaskMemoryBytes == 0 {
		cfg.TaskMemoryBytes = DefaultTaskMemoryBytes
	}
	if cfg.TaskMemoryBytes < 0 || cfg.TaskMemoryBytes > cfg.HostMemoryLimitBytes {
		return nil, errors.New("taskMemoryBytes must be positive and no larger than hostMemoryLimitBytes")
	}
	if cfg.RunBudget == 0 {
		cfg.RunBudget = int64(cfg.TotalSlots)
	}
	if cfg.RunBudget < 0 {
		return nil, errors.New("runBudget must be positive")
	}
	if cfg.TaskRunWeight == 0 {
		cfg.TaskRunWeight = 1
	}
	if cfg.TaskRunWeight < 0 || cfg.TaskRunWeight > cfg.RunBudget {
		return nil, errors.New("taskRunWeight must be positive and no larger than runBudget")
	}
	if cfg.TaskDeadline == 0 {
		cfg.TaskDeadline = DefaultTaskDeadline
	}
	if cfg.TaskDeadline < 0 {
		return nil, errors.New("taskDeadline must be positive")
	}
	if cfg.CleanupTimeout == 0 {
		cfg.CleanupTimeout = DefaultCleanupTimeout
	}
	if cfg.CleanupTimeout < 0 {
		return nil, errors.New("cleanupTimeout must be positive")
	}
	cfg.BaseURL = strings.TrimRight(cfg.BaseURL, "/")
	return &Client{
		cfg: cfg,
		http: &http.Client{
			Timeout: cfg.HTTPTimeout,
			// Never follow redirects so X-CodeNavi-Worker-Token cannot leak off-origin or downgrade TLS.
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}, nil
}

func (c *Client) postJSON(ctx context.Context, path string, body any) (int, []byte, error) {
	return c.postJSONWithHeaders(ctx, path, body, nil)
}

func (c *Client) postJSONWithHeaders(ctx context.Context, path string, body any, extraHeaders map[string]string) (int, []byte, error) {
	raw, err := json.Marshal(body)
	if err != nil {
		return 0, nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.cfg.BaseURL+path, bytes.NewReader(raw))
	if err != nil {
		return 0, nil, err
	}
	for k, v := range extraHeaders {
		req.Header.Set(k, v)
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

func decodeResultOutcome(status int, body []byte, label string) (ResultOutcome, error) {
	switch status {
	case http.StatusUnauthorized:
		return ResultOutcome{}, ErrUnauthorized
	case http.StatusBadRequest:
		if code := errorCodeOf(body); code != "" {
			return ResultOutcome{}, fmt.Errorf("%w: %s", ErrBadRequest, code)
		}
		return ResultOutcome{}, ErrBadRequest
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
		if out.Outcome == "IDEMPOTENT_REPLAY" {
			out.IdempotentReplay = true
		}
		out.Accepted = out.Outcome == "ACCEPTED" || out.Outcome == "IDEMPOTENT_REPLAY"
		return out, nil
	default:
		if code := errorCodeOf(body); code != "" {
			return ResultOutcome{}, fmt.Errorf("%s unexpected HTTP %d: %s", label, status, code)
		}
		return ResultOutcome{}, fmt.Errorf("%s unexpected HTTP %d", label, status)
	}
}

func (c *Client) ReportResultOutcome(ctx context.Context, res ResultPayload) (ResultOutcome, error) {
	status, body, err := c.postJSON(ctx, "/internal/judging/result", res)
	if err != nil {
		return ResultOutcome{}, err
	}
	return decodeResultOutcome(status, body, "result")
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
