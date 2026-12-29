package springclient

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"codenavi.dev/workers/go-runner/internal/contract"
)

// ClaimJobV1 fetches the next queued task via Spring's strict job-v1 envelope
// endpoint and validates the raw wire JSON through internal/contract before
// returning it to the worker loop.
func (c *Client) ClaimJobV1(ctx context.Context, now time.Time) (*contract.JobEnvelopeV1, error) {
	payload := map[string]any{
		"workerId":           c.cfg.WorkerID,
		"capabilityKey":      c.cfg.CapabilityKey,
		"executorVersion":    c.cfg.ExecutorVersion,
		"runtimeDigest":      c.cfg.RuntimeDigest,
		"maxAllowedPriority": c.cfg.MaxPriority,
		"leaseTtlSeconds":    c.cfg.LeaseTTLSeconds,
	}
	status, body, err := c.postJSON(ctx, "/internal/judging/v1/claim", payload)
	if err != nil {
		return nil, err
	}
	switch status {
	case http.StatusUnauthorized:
		return nil, ErrUnauthorized
	case http.StatusNoContent:
		return nil, nil
	case http.StatusOK:
		env, code := contract.DecodeAndValidateJob(body, now)
		if code != contract.CodeOK {
			return nil, fmt.Errorf("invalid job-v1 envelope from server: %s", code)
		}
		return env, nil
	default:
		return nil, fmt.Errorf("claim v1 unexpected HTTP %d: %s", status, errorCodeOf(body))
	}
}

// ReportResultV1 validates a ResultEnvelopeV1 locally through internal/contract
// and posts it verbatim to Spring's /internal/judging/v1/result endpoint. It
// attaches a deterministic Idempotency-Key header matching Spring's adapter
// convention (<attemptId>:seq<sequence>) when within Spring's 128-char limit,
// leaving the strict JSON body untouched.
func (c *Client) ReportResultV1(ctx context.Context, res contract.ResultEnvelopeV1) (ResultOutcome, error) {
	raw, err := json.Marshal(res)
	if err != nil {
		return ResultOutcome{}, err
	}
	if _, code := contract.ValidateResult(raw); code != contract.CodeOK {
		return ResultOutcome{}, fmt.Errorf("invalid result-v1 envelope: %s", code)
	}
	var headers map[string]string
	if idempotencyKey := fmt.Sprintf("%s:seq%d", res.AttemptID, res.Sequence); len(idempotencyKey) <= 128 {
		headers = map[string]string{"Idempotency-Key": idempotencyKey}
	}
	status, body, err := c.postJSONWithHeaders(ctx, "/internal/judging/v1/result", res, headers)
	if err != nil {
		return ResultOutcome{}, err
	}
	return decodeResultOutcome(status, body, "result v1")
}
