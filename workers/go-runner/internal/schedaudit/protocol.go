//go:build audit

package schedaudit

import (
	"codenavi.dev/workers/go-runner/internal/contract"
	"codenavi.dev/workers/go-runner/internal/recovery"
)

// Wire protocol between the coordinator (test process) and real child worker
// OS processes. Control messages travel over stdin/stdout JSON lines; result
// envelopes travel over real HTTP POST to 127.0.0.1:<ephemeral port>.

type AssignMessage struct {
	Type              string         `json:"type"` // "assign" or "quit"
	Claim             recovery.Claim `json:"claim"`
	WorkMs            int64          `json:"workMs"`
	Verdict           string         `json:"verdict"` // AC or WA (learner verdict)
	ReasonCode        string         `json:"reasonCode"`
	Behavior          string         `json:"behavior"`
	CleanupDelayMs    int64          `json:"cleanupDelayMs"`
	CleanupDeadlineMs int64          `json:"cleanupDeadlineMs"`
	MaxRetries        int            `json:"maxRetries"`
}

// Child behaviors:
const (
	BehaviorNormal                  = "normal"
	BehaviorBlockRunning            = "block_running"
	BehaviorPauseBeforeSend         = "pause_before_send"
	BehaviorHangCleanupBeforeResult = "hang_cleanup_before_result"
)

type WorkerEvent struct {
	Type       string                     `json:"type"`
	Pid        int                        `json:"pid,omitempty"`
	WorkerID   string                     `json:"workerId,omitempty"`
	JobID      string                     `json:"jobId,omitempty"`
	AttemptID  string                     `json:"attemptId,omitempty"`
	Generation int64                      `json:"generation,omitempty"`
	Point      string                     `json:"point,omitempty"`
	LocalBusy  int                        `json:"localBusy,omitempty"`
	Result     *contract.ResultEnvelopeV1 `json:"result,omitempty"`
	Accepted   bool                       `json:"accepted,omitempty"`
	Code       string                     `json:"code,omitempty"`
	Attempts   int                        `json:"attempts,omitempty"`
	Verdict    string                     `json:"verdict,omitempty"`
}

type ResultPostBody struct {
	WorkerID         string                    `json:"workerId"`
	JobID            string                    `json:"jobId"`
	Generation       int64                     `json:"generation"`
	AttemptID        string                    `json:"attemptId"`
	LeaseToken       string                    `json:"leaseToken"`
	WorkerWallUnixMs int64                     `json:"workerWallUnixMs"`
	Result           contract.ResultEnvelopeV1 `json:"result"`
}

type ResultPostReply struct {
	Accepted bool   `json:"accepted"`
	Code     string `json:"code"`
}
