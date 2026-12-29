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
// and posts it verbatim to Spring's /internal/judging/v1/result endpoint.
func (c *Client) ReportResultV1(ctx context.Context, res contract.ResultEnvelopeV1) (ResultOutcome, error) {
	raw, err := json.Marshal(res)
	if err != nil {
		return ResultOutcome{}, err
	}
	if _, code := contract.ValidateResult(raw); code != contract.CodeOK {
		return ResultOutcome{}, fmt.Errorf("invalid result-v1 envelope: %s", code)
	}
	status, body, err := c.postJSON(ctx, "/internal/judging/v1/result", res)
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
		return ResultOutcome{}, fmt.Errorf("result v1 unexpected HTTP %d: %s", status, errorCodeOf(body))
	}
}
