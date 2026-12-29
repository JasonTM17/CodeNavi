package springclient

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"codenavi.dev/workers/go-runner/internal/contract"
)

func TestJobV1ClaimAndReportResult(t *testing.T) {
	const (
		taskID     = "01950000-0000-7000-8000-000000000101"
		recordID   = "01950000-0000-7000-8000-000000000102"
		revID      = "01950000-0000-7000-8000-000000000103"
		attemptID  = taskID + "-a1"
		leaseToken = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	)
	now := time.Date(2026, 12, 29, 1, 0, 0, 0, time.UTC)
	deadline := "2026-12-29T01:05:00.000Z"

	var resultCalls int
	var lastResultBody string
	var resultKeys []string
	var dropFirst bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get(TokenHeader) != "tok-v1" {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":{"code":"WORKER_AUTH_FAILED"}}`))
			return
		}
		switch r.URL.Path {
		case "/internal/judging/v1/claim":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{
				"schemaVersion":"job-v1",
				"jobId":"` + taskID + `",
				"recordId":"` + recordID + `",
				"domainId":"system",
				"attemptId":"` + attemptID + `",
				"generation":1,
				"leaseToken":"` + leaseToken + `",
				"sequence":1,
				"mode":"stdin_stdout",
				"pillar":"algorithm",
				"purpose":"submit",
				"runtimeId":"cpp",
				"revisionId":"` + revID + `",
				"priority":5,
				"deadlineAt":"` + deadline + `"
			}`))
		case "/internal/judging/v1/result":
			raw, _ := io.ReadAll(r.Body)
			lastResultBody = string(raw)
			resultKeys = append(resultKeys, r.Header.Get("Idempotency-Key"))
			if _, code := contract.ValidateResult(raw); code != contract.CodeOK {
				w.WriteHeader(http.StatusBadRequest)
				_, _ = w.Write([]byte(`{"error":{"code":"` + code + `"}}`))
				return
			}
			resultCalls++
			if dropFirst {
				dropFirst = false
				hj, ok := w.(http.Hijacker)
				if !ok {
					w.WriteHeader(http.StatusInternalServerError)
					return
				}
				conn, _, err := hj.Hijack()
				if err != nil {
					return
				}
				// Write a truncated ACK so keep-alive transport cannot silently retry.
				_, _ = conn.Write([]byte("HTTP/1.1 200 OK\r\nContent-Length: 64\r\n\r\n{\"outcome\":"))
				_ = conn.Close()
				return
			}
			w.Header().Set("Content-Type", "application/json")
			if resultCalls == 1 {
				_, _ = w.Write([]byte(`{"outcome":"ACCEPTED","idempotentReplay":false}`))
			} else if strings.Contains(lastResultBody, `"verdict":"WA"`) {
				w.WriteHeader(http.StatusConflict)
				_, _ = w.Write([]byte(`{"error":{"code":"RESULT_CONFLICT"}}`))
			} else if resultCalls == 4 {
				_, _ = w.Write([]byte(`{"outcome":"IDEMPOTENT_REPLAY"}`))
			} else {
				_, _ = w.Write([]byte(`{"outcome":"ACCEPTED","idempotentReplay":true}`))
			}
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	client, err := NewClient(Config{
		BaseURL:       srv.URL,
		Token:         "tok-v1",
		WorkerID:      "go-v1",
		CapabilityKey: "stdin_stdout:cpp",
		TotalSlots:    1,
	})
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}

	job, err := client.ClaimJobV1(context.Background(), now)
	if err != nil {
		t.Fatalf("ClaimJobV1: %v", err)
	}
	if job == nil || job.JobID != taskID || job.AttemptID != attemptID {
		t.Fatalf("unexpected claimed job: %+v", job)
	}

	runMs := 12.5
	totalMs := 15.0
	res := contract.ResultEnvelopeV1{
		SchemaVersion:  contract.SchemaVersionV1,
		JobID:          job.JobID,
		RecordID:       job.RecordID,
		AttemptID:      job.AttemptID,
		Generation:     job.Generation,
		LeaseToken:     job.LeaseToken,
		Sequence:       job.Sequence + 1,
		Verdict:        "AC",
		ReasonCode:     "ACCEPTED",
		InfraErrorCode: nil,
		PhaseTimingsMs: contract.PhaseTimingsMs{Run: &runMs, Total: totalMs},
	}
	out, err := client.ReportResultV1(context.Background(), res)
	if err != nil || !out.Accepted || out.IdempotentReplay {
		t.Fatalf("first ReportResultV1: out=%+v err=%v", out, err)
	}
	if !strings.Contains(lastResultBody, `"infraErrorCode":null`) {
		t.Fatalf("expected explicit infraErrorCode null in wire JSON, got %s", lastResultBody)
	}

	replay, err := client.ReportResultV1(context.Background(), res)
	if err != nil || !replay.Accepted || !replay.IdempotentReplay {
		t.Fatalf("replay ReportResultV1: out=%+v err=%v", replay, err)
	}
	wantKey := attemptID + ":seq2"
	if len(resultKeys) != 2 || resultKeys[0] != wantKey || resultKeys[1] != wantKey {
		t.Fatalf("expected deterministic Idempotency-Key %q on initial+replay POST, got %v", wantKey, resultKeys)
	}

	dropFirst = true
	if _, err := client.ReportResultV1(context.Background(), res); err == nil {
		t.Fatal("expected transport error on dropped ACK")
	}
	replayAfterDrop, err := client.ReportResultV1(context.Background(), res)
	if err != nil || !replayAfterDrop.Accepted || !replayAfterDrop.IdempotentReplay || replayAfterDrop.Outcome != "IDEMPOTENT_REPLAY" {
		t.Fatalf("expected IDEMPOTENT_REPLAY after dropped ACK, got out=%+v err=%v", replayAfterDrop, err)
	}
	if resultKeys[2] != wantKey || resultKeys[3] != wantKey {
		t.Fatalf("expected identical Idempotency-Key %q across lost ACK retry, got %v", wantKey, resultKeys)
	}

	// An attemptId whose derived header exceeds Spring's 128-char cap must omit the header
	// so Spring derives it server-side instead of returning INVALID_IDEMPOTENCY_KEY.
	longRes := res
	longRes.AttemptID = strings.Repeat("a", 128)
	if _, err := client.ReportResultV1(context.Background(), longRes); err != nil {
		t.Fatalf("long attemptId ReportResultV1 failed: %v", err)
	}
	if got := resultKeys[len(resultKeys)-1]; got != "" {
		t.Fatalf("expected oversized Idempotency-Key header to be omitted, got %q", got)
	}

	conflict := res
	conflict.Verdict = "WA"
	conflict.ReasonCode = "WRONG_ANSWER"
	if _, err := client.ReportResultV1(context.Background(), conflict); !errors.Is(err, ErrResultConflict) {
		t.Fatalf("expected ErrResultConflict, got %v", err)
	}

	// Reject blaming the learner for an infra error locally before hitting HTTP.
	infra := "SANDBOX_TIMEOUT"
	bad := res
	bad.Verdict = "WA"
	bad.InfraErrorCode = &infra
	if _, err := client.ReportResultV1(context.Background(), bad); err == nil {
		t.Fatal("expected local validation failure for WA + infraErrorCode")
	}

	// Verify ClaimJobV1 fails closed on malformed server envelope.
	badSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"schemaVersion":"job-v2"}`))
	}))
	defer badSrv.Close()
	badClient, _ := NewClient(Config{BaseURL: badSrv.URL, Token: "tok-v1", WorkerID: "go-v1", CapabilityKey: "stdin_stdout:cpp", TotalSlots: 1})
	if _, err := badClient.ClaimJobV1(context.Background(), now); err == nil {
		t.Fatal("expected ClaimJobV1 to reject job-v2 envelope")
	}

	// Ensure valid envelope marshals cleanly with no unexpected extra fields.
	var decoded map[string]any
	if err := json.Unmarshal([]byte(lastResultBody), &decoded); err != nil {
		t.Fatalf("unmarshal last result: %v", err)
	}
	if _, ok := decoded["infraErrorCode"]; !ok {
		t.Fatal("infraErrorCode key must be present on wire")
	}
	if _, ok := decoded["idempotencyKey"]; ok {
		t.Fatal("idempotencyKey must not appear in strict job-v1 JSON body")
	}
}
