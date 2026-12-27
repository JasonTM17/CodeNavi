package workerproto

import (
	"errors"
	"fmt"
	"strings"

	"codenavi.dev/workers/go-runner/internal/contract"
)

const (
	SchemaVersion = "worker-lifecycle-v1"

	WorkerStateRegistered = "registered"
	WorkerStateIdle       = "idle"
	WorkerStateClaimed    = "claimed"
	WorkerStateRunning    = "running"
	WorkerStateCancelling = "cancelling"
	WorkerStateCancelled  = "cancelled"
	WorkerStateFinished   = "finished"

	EventRegister         = "register"
	EventHeartbeat        = "heartbeat"
	EventClaimGranted     = "claim_granted"
	EventExecutionStarted = "execution_started"
	EventLeaseRenewed     = "lease_renewed"
	EventCancelRequested  = "cancel_requested"
	EventCancelConfirmed  = "cancel_confirmed"
	EventResultAccepted   = "result_accepted"
	EventLeaseLost        = "lease_lost"

	ErrInvalidWorkerState = "ERR_INVALID_WORKER_STATE"
	ErrLeaseNotOwned      = "ERR_LEASE_NOT_OWNED"
	ErrLeaseTokenMismatch = "ERR_LEASE_TOKEN_MISMATCH"
	ErrLeaseExpired       = "ERR_LEASE_EXPIRED"
	ErrStaleSequence      = "ERR_STALE_SEQUENCE"
	ErrAttemptCancelled   = "ERR_ATTEMPT_CANCELLED"
	ErrCancelInProgress   = "ERR_CANCEL_IN_PROGRESS"
	ErrNoSlotAvailable    = "ERR_NO_SLOT_AVAILABLE"
	ErrJobNotFound        = "ERR_JOB_NOT_FOUND"
	ErrAttemptNotFound    = "ERR_ATTEMPT_NOT_FOUND"
	ErrResultConflict     = "ERR_RESULT_CONFLICT"
	ErrAuthRequired       = "ERR_SERVICE_AUTH"
	ErrMaxBodyExceeded    = "ERR_PAYLOAD_TOO_LARGE"
)

// WorkerOnlyFieldDenylist lists JSON keys that must NEVER appear in a public response.
var WorkerOnlyFieldDenylist = []string{
	"leaseToken",
	"workerId",
	"workerIds",
	"workerHost",
	"workerInternalHost",
	"workerInternalPort",
	"internalControlToken",
	"hmacKeyId",
	"sandboxWorkdir",
	"hostWorkspacePath",
	"sandboxImageDigest",
	"rawStderrSnippet",
	"rawInfraErrorDetail",
	"leaseExpiresAtUnixMs",
	"generation",
	"sequence",
	"attemptId",
}

// TransitionWorkerState encodes the worker state machine semantics explicitly.
func TransitionWorkerState(state, event string) (string, string) {
	legal := map[string]map[string]string{
		WorkerStateRegistered: {
			EventHeartbeat:    WorkerStateIdle,
			EventClaimGranted: WorkerStateClaimed,
		},
		WorkerStateIdle: {
			EventHeartbeat:    WorkerStateIdle,
			EventClaimGranted: WorkerStateClaimed,
		},
		WorkerStateClaimed: {
			EventHeartbeat:        WorkerStateRunning,
			EventExecutionStarted: WorkerStateRunning,
			EventLeaseRenewed:     WorkerStateClaimed,
			EventCancelRequested:  WorkerStateCancelling,
			EventResultAccepted:   WorkerStateFinished,
			EventLeaseLost:        WorkerStateIdle,
		},
		WorkerStateRunning: {
			EventHeartbeat:       WorkerStateRunning,
			EventLeaseRenewed:    WorkerStateRunning,
			EventCancelRequested: WorkerStateCancelling,
			EventResultAccepted:  WorkerStateFinished,
			EventLeaseLost:       WorkerStateIdle,
		},
		WorkerStateCancelling: {
			EventHeartbeat:       WorkerStateCancelling,
			EventCancelRequested: WorkerStateCancelling,
			EventCancelConfirmed: WorkerStateCancelled,
		},
	}
	if byEvent, ok := legal[state]; ok {
		if next, ok := byEvent[event]; ok {
			return next, contract.CodeOK
		}
	}
	return state, ErrInvalidWorkerState
}

// --- Request / response wire messages (all carry explicit schemaVersion) ---

type BaseRequest struct {
	SchemaVersion string `json:"schemaVersion"`
	WorkerID      string `json:"workerId"`
	Profile       string `json:"profile"`
}

func (b BaseRequest) ValidateBase() (string, int) {
	if b.SchemaVersion != SchemaVersion {
		return contract.ErrUnsupportedVersion, 400
	}
	if strings.TrimSpace(b.WorkerID) == "" || strings.TrimSpace(b.Profile) == "" {
		return contract.ErrMissingField, 400
	}
	return "", 0
}

type RegisterRequest struct {
	BaseRequest
	Slots       int      `json:"slots"`
	CapProfiles []string `json:"capProfiles,omitempty"`
}

type RegisterResponse struct {
	SchemaVersion       string `json:"schemaVersion"`
	WorkerID            string `json:"workerId"`
	State               string `json:"state"`
	HeartbeatIntervalMs int64  `json:"heartbeatIntervalMs"`
	LeaseDurationMs     int64  `json:"leaseDurationMs"`
}

type LeaseRef struct {
	JobID      string `json:"jobId"`
	AttemptID  string `json:"attemptId"`
	Generation int64  `json:"generation"`
	LeaseToken string `json:"leaseToken"`
	Sequence   int64  `json:"sequence"`
}

type HeartbeatRequest struct {
	BaseRequest
	ActiveLeases []LeaseRef `json:"activeLeases"`
}

type HeartbeatAckItem struct {
	JobID           string `json:"jobId"`
	AttemptID       string `json:"attemptId"`
	LeaseValid      bool   `json:"leaseValid"`
	CancelRequested bool   `json:"cancelRequested"`
	Code            string `json:"code"`
}

type HeartbeatResponse struct {
	SchemaVersion string             `json:"schemaVersion"`
	WorkerID      string             `json:"workerId"`
	State         string             `json:"state"`
	Acks          []HeartbeatAckItem `json:"acks"`
}

type ClaimRequest struct {
	BaseRequest
	MaxJobs int `json:"maxJobs"`
}

type ClaimResponse struct {
	SchemaVersion string                `json:"schemaVersion"`
	WorkerID      string                `json:"workerId"`
	State         string                `json:"state"`
	Jobs          []WorkerOnlyJobTicket `json:"jobs"`
}

// WorkerOnlyJobTicket is only ever serialized on authenticated worker endpoints.
type WorkerOnlyJobTicket struct {
	Job          contract.JobEnvelopeV1 `json:"job"`
	Profile      string                 `json:"profile"`
	LeaseToken   string                 `json:"leaseToken"`
	LeaseUntilMs int64                  `json:"leaseExpiresAtUnixMs"`
	WorkerHost   string                 `json:"workerInternalHost,omitempty"`
}

type RenewRequest struct {
	BaseRequest
	JobID      string `json:"jobId"`
	AttemptID  string `json:"attemptId"`
	Generation int64  `json:"generation"`
	LeaseToken string `json:"leaseToken"`
	Sequence   int64  `json:"sequence"`
}

type RenewResponse struct {
	SchemaVersion     string `json:"schemaVersion"`
	JobID             string `json:"jobId"`
	AttemptID         string `json:"attemptId"`
	LeaseExpiresAtMs  int64  `json:"leaseExpiresAtUnixMs"`
	GrantedLeaseMs    int64  `json:"grantedLeaseMs"`
	CancelRequested   bool   `json:"cancelRequested"`
	WorkerState       string `json:"workerState"`
}

type CancelRequest struct {
	BaseRequest
	JobID      string `json:"jobId"`
	AttemptID  string `json:"attemptId"`
	Confirm    bool   `json:"confirm"`
	ReasonCode string `json:"reasonCode"`
}

type CancelResponse struct {
	SchemaVersion   string `json:"schemaVersion"`
	JobID           string `json:"jobId"`
	AttemptID       string `json:"attemptId"`
	State           string `json:"state"`
	CancelRequested bool   `json:"cancelRequested"`
}

type ResultReport struct {
	JobID         string         `json:"jobId"`
	RecordID      string         `json:"recordId"`
	AttemptID     string         `json:"attemptId"`
	Generation    int64          `json:"generation"`
	LeaseToken    string         `json:"leaseToken"`
	Sequence      int64          `json:"sequence"`
	Mode          string         `json:"mode"`
	Verdict       string         `json:"verdict"`
	ReasonCode    string         `json:"reasonCode"`
	InfraErrorCode *string       `json:"infraErrorCode,omitempty"`
}

type ResultRequest struct {
	BaseRequest
	Result         ResultReport `json:"result"`
	IdempotencyKey string       `json:"idempotencyKey"`
}

type ResultResponse struct {
	SchemaVersion   string `json:"schemaVersion"`
	JobID           string `json:"jobId"`
	AttemptID       string `json:"attemptId"`
	Accepted        bool   `json:"accepted"`
	IdempotentReplay bool  `json:"idempotentReplay"`
	State           string `json:"state"`
	Verdict         string `json:"verdict"`
}

type ErrorResponse struct {
	SchemaVersion string `json:"schemaVersion"`
	Code          string `json:"code"`
	Message       string `json:"message"`
}

func (b *BaseRequest) decodeFrom(raw []byte) error {
	return unmarshalStrict(raw, b)
}

func validateAttemptIdentity(jobID, attemptID string, gen int64, token string) (string, int) {
	if strings.TrimSpace(jobID) == "" || strings.TrimSpace(attemptID) == "" || gen < 1 || strings.TrimSpace(token) == "" {
		return contract.ErrMissingField, 400
	}
	if gen > contract.MaxSafeInt {
		return contract.ErrInvalidField, 400
	}
	return "", 0
}

var ErrMalformedMessage = errors.New("malformed lifecycle message")

func malformedError(err error) error {
	return fmt.Errorf("%w: %v", ErrMalformedMessage, err)
}
