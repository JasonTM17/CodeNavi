package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"codenavi.dev/workers/go-runner/internal/springclient"
)

var validJudgeVerdicts = map[string]bool{
	"AC": true, "WA": true, "CE": true, "RE": true,
	"TLE": true, "MLE": true, "OLE": true, "SE": true,
}

// WorkerHTTPError classifies non-200 or malformed worker HTTP responses
// without echoing raw payloads or silently yielding an empty verdict (B10).
type WorkerHTTPError struct {
	StatusCode int
	Code       string
	Retryable  bool
}

func (e *WorkerHTTPError) Error() string {
	return fmt.Sprintf("worker HTTP %d: %s (retryable=%t)", e.StatusCode, e.Code, e.Retryable)
}

// decodeStrictWorkerHTTPResult validates HTTP status BEFORE JSON decoding,
// classifies 429/503 as retryable infra errors, 400/401/409 as non-retryable
// errors without logging raw body contents, and rejects empty bodies, corrupt
// JSON, mismatched taskId/attempt identity, or empty/unknown verdicts.
func decodeStrictWorkerHTTPResult(
	statusCode int,
	raw []byte,
	expectedTaskID string,
	expectedAttempt int,
	revisionID string,
) (springclient.ResultPayload, error) {
	var empty springclient.ResultPayload
	if len(raw) > maxLocalResultBytes {
		return empty, &WorkerHTTPError{StatusCode: statusCode, Code: "RESPONSE_TOO_LARGE", Retryable: false}
	}

	switch statusCode {
	case http.StatusOK:
		// proceed to strict decode below
	case http.StatusTooManyRequests:
		return empty, &WorkerHTTPError{StatusCode: statusCode, Code: "WORKER_CAPACITY_EXCEEDED", Retryable: true}
	case http.StatusServiceUnavailable:
		return empty, &WorkerHTTPError{StatusCode: statusCode, Code: "SQL_WORKER_UNAVAILABLE", Retryable: true}
	case http.StatusUnauthorized:
		return empty, &WorkerHTTPError{StatusCode: statusCode, Code: "WORKER_AUTH_FAILED", Retryable: false}
	case http.StatusBadRequest:
		return empty, &WorkerHTTPError{StatusCode: statusCode, Code: "INVALID_CONTRACT", Retryable: false}
	case http.StatusConflict:
		return empty, &WorkerHTTPError{StatusCode: statusCode, Code: "ATTEMPT_CONFLICT", Retryable: false}
	default:
		return empty, &WorkerHTTPError{
			StatusCode: statusCode,
			Code:       fmt.Sprintf("HTTP_%d", statusCode),
			Retryable:  statusCode >= 500 && statusCode <= 599,
		}
	}

	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" {
		return empty, &WorkerHTTPError{StatusCode: statusCode, Code: "EMPTY_HTTP_BODY", Retryable: false}
	}

	var out springclient.ResultPayload
	if err := json.Unmarshal(raw, &out); err != nil {
		return empty, &WorkerHTTPError{StatusCode: statusCode, Code: "INVALID_JSON_RESPONSE", Retryable: false}
	}
	if expectedTaskID != "" && out.TaskID != expectedTaskID {
		return empty, &WorkerHTTPError{StatusCode: statusCode, Code: "IDENTITY_MISMATCH", Retryable: false}
	}
	if expectedAttempt > 0 && out.Attempt != expectedAttempt {
		return empty, &WorkerHTTPError{StatusCode: statusCode, Code: "IDENTITY_MISMATCH", Retryable: false}
	}
	if !validJudgeVerdicts[out.Verdict] {
		return empty, &WorkerHTTPError{StatusCode: statusCode, Code: "INVALID_VERDICT", Retryable: false}
	}
	out.RevisionID = revisionID
	out.TaskID = ""
	out.Attempt = 0
	out.LeaseHash = ""
	return out, nil
}
