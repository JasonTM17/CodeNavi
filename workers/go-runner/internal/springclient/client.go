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
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const TokenHeader = "X-CodeNavi-Worker-Token"

var (
	ErrUnauthorized  = errors.New("WORKER_AUTH_FAILED")
	ErrLeaseExpired  = errors.New("LEASE_EXPIRED")
	ErrStaleRejected = errors.New("STALE_REJECTED")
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
	TaskID     string          `json:"taskId"`
	DomainID   string          `json:"domainId"`
	RecordID   string          `json:"recordId"`
	Generation int             `json:"generation"`
	Attempt    int             `json:"attempt"`
	Priority   int             `json:"priority"`
	LeaseHash  string          `json:"leaseHash"`
	LeaseUntil string          `json:"leaseUntil"`
	JobPayload json.RawMessage `json:"jobPayload,omitempty"`
}

type ResultPayload struct {
	TaskID        string         `json:"taskId"`
	Attempt       int            `json:"attempt"`
	LeaseHash     string         `json:"leaseHash"`
	RevisionID    string         `json:"revisionId"`
	Verdict       string         `json:"verdict"`
	Score         *float64       `json:"score,omitempty"`
	Stars         *int           `json:"stars,omitempty"`
	PublicResult  map[string]any `json:"publicResult"`
	PrivateResult map[string]any `json:"privateResult"`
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

func (c *Client) ReportResult(ctx context.Context, res ResultPayload) error {
	status, _, err := c.postJSON(ctx, "/internal/judging/result", res)
	if err != nil {
		return err
	}
	switch status {
	case http.StatusUnauthorized:
		return ErrUnauthorized
	case http.StatusConflict:
		return ErrStaleRejected
	case http.StatusOK:
		return nil
	default:
		return fmt.Errorf("result unexpected HTTP %d", status)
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

func (w *WorkerLoop) Run(ctx context.Context) (resultErr error) {
	// Initial heartbeat before claiming anything.
	if err := w.client.Heartbeat(ctx, w.FreeSlots()); err != nil && !errors.Is(err, context.Canceled) {
		return err
	}
	ctx, stop := context.WithCancel(ctx)
	heartbeatDone := make(chan struct{})
	reportFailure := make(chan error, 1)
	go func() {
		defer close(heartbeatDone)
		ticker := time.NewTicker(time.Duration(w.client.cfg.HeartbeatTTL) * time.Second / 3)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				_ = w.client.Heartbeat(ctx, w.FreeSlots())
			}
		}
	}()
	defer func() {
		stop()
		<-heartbeatDone
		w.wg.Wait()
		_ = w.client.Heartbeat(context.Background(), 0)
		select {
		case failure := <-reportFailure:
			resultErr = failure
		default:
		}
	}()

	for {
		// Acquire local slot BEFORE claiming from Spring.
		select {
		case <-ctx.Done():
			return nil
		case w.slots <- struct{}{}:
		}

		// Re-check context after acquiring slot so shutdown stops claiming immediately.
		if ctx.Err() != nil {
			<-w.slots
			return nil
		}

		task, err := w.client.Claim(ctx)
		if err != nil {
			<-w.slots
			if errors.Is(err, ErrUnauthorized) {
				return err
			}
			if ctx.Err() != nil {
				return nil
			}
			select {
			case <-ctx.Done():
				return nil
			case <-time.After(w.client.cfg.PollInterval):
			}
			continue
		}

		if task == nil {
			<-w.slots
			select {
			case <-ctx.Done():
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
					_ = w.client.Heartbeat(ctx, w.FreeSlots())
				})
			}
			defer w.wg.Done()
			defer release()

			execCtx, cancelExec := context.WithCancel(ctx)
			defer cancelExec()

			renewCtx, stopRenew := context.WithCancel(execCtx)
			defer stopRenew()
			renewDone := make(chan struct{})
			leaseLost := false
			go func() {
				defer close(renewDone)
				ticker := time.NewTicker(w.client.cfg.RenewInterval)
				defer ticker.Stop()
				for {
					select {
					case <-renewCtx.Done():
						return
					case <-ticker.C:
						if _, rErr := w.client.Renew(renewCtx, claimed.TaskID, claimed.Attempt, claimed.LeaseHash); rErr != nil {
							if !errors.Is(rErr, context.Canceled) {
								leaseLost = true
								cancelExec()
							}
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
			stopRenew()
			<-renewDone
			leaseValid := execCtx.Err() == nil && !leaseLost
			cancelExec()

			if execErr != nil || !leaseValid ||
				(res.TaskID != "" && res.TaskID != claimed.TaskID) ||
				(res.Attempt != 0 && res.Attempt != claimed.Attempt) ||
				(res.LeaseHash != "" && res.LeaseHash != claimed.LeaseHash) {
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
			if err := w.report(ctx, res); err != nil && ctx.Err() == nil {
				select {
				case reportFailure <- fmt.Errorf("could not deliver judging result: %w", err):
				default:
				}
				stop()
			}
		}(*task)
	}
}

// A retry uses the original lease and payload. If Spring already committed
// the result, its stale/settled response ends this attempt without another write.
func (w *WorkerLoop) report(ctx context.Context, res ResultPayload) error {
	err := w.client.ReportResult(ctx, res)
	if err != nil && !errors.Is(err, ErrStaleRejected) && !errors.Is(err, ErrUnauthorized) {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(w.client.cfg.PollInterval):
			err = w.client.ReportResult(ctx, res)
		}
	}
	if errors.Is(err, ErrStaleRejected) {
		return nil
	}
	return err
}
