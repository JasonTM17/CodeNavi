package recovery

import (
	"context"
	"io"
	"sync"

	"codenavi.dev/workers/go-runner/internal/contract"
)

// FaultStep scripts how one result POST behaves on the in-process transport.
type FaultStep int

const (
	FaultNone FaultStep = iota
	// FaultDropBeforeCommit drops the request in transit BEFORE the orchestrator
	// processes it. Worker sees a network EOF; server state is untouched.
	FaultDropBeforeCommit
	// FaultDropAckAfterCommit lets the orchestrator COMMIT the result, then drops
	// the ACK on the way back so the worker sees a timeout and retries.
	FaultDropAckAfterCommit
	// FaultPersistentNetworkError simulates an unreachable orchestrator for
	// bounded-retry exhaustion testing.
	FaultPersistentNetworkError
)

// ResultRequest carries the idempotency identity plus the envelope.
type ResultRequest struct {
	WorkerID string
	JobID    string
	// IdempotencyKey is stable across transport retries of the same logical POST.
	IdempotencyKey string
	Generation     int64
	AttemptID      string
	LeaseToken     string
	Result         contract.ResultEnvelopeV1
}

// ResultResponse is the orchestrator's reply.
type ResultResponse struct {
	Accepted bool
	Code     string
}

// Transport abstracts result delivery (pure in-process interface, zero sockets).
type Transport interface {
	PostResult(ctx context.Context, req ResultRequest) (ResultResponse, error)
}

// ScriptedTransport wraps FakeOrchestrator with a deterministic FIFO script of
// transport faults. Records delivered attempts and committed calls for audit.
type ScriptedTransport struct {
	orch *FakeOrchestrator

	mu           sync.Mutex
	script       []FaultStep
	attempts     int
	committed    int
	responses    []ResultResponse
	deliveredReq []ResultRequest
}

func NewScriptedTransport(orch *FakeOrchestrator, script ...FaultStep) *ScriptedTransport {
	return &ScriptedTransport{orch: orch, script: append([]FaultStep(nil), script...)}
}

// QueueFault appends a fault step for a subsequent POST.
func (s *ScriptedTransport) QueueFault(step FaultStep) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.script = append(s.script, step)
}

// Attempts returns total PostResult calls observed (committed or dropped).
func (s *ScriptedTransport) Attempts() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.attempts
}

// CommittedCalls returns how many requests reached the orchestrator.
func (s *ScriptedTransport) CommittedCalls() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.committed
}

func (s *ScriptedTransport) PostResult(ctx context.Context, req ResultRequest) (ResultResponse, error) {
	s.mu.Lock()
	s.attempts++
	step := FaultNone
	if len(s.script) > 0 {
		step = s.script[0]
		s.script = s.script[1:]
	}
	s.mu.Unlock()

	if err := ctx.Err(); err != nil {
		return ResultResponse{}, err
	}
	switch step {
	case FaultDropBeforeCommit, FaultPersistentNetworkError:
		return ResultResponse{}, io.ErrUnexpectedEOF
	case FaultDropAckAfterCommit:
		accepted, code := s.orch.SubmitResult(req.WorkerID, req.JobID, req.Generation, req.AttemptID, req.LeaseToken, req.Result)
		s.mu.Lock()
		s.committed++
		s.responses = append(s.responses, ResultResponse{Accepted: accepted, Code: code})
		s.deliveredReq = append(s.deliveredReq, req)
		s.mu.Unlock()
		// Server committed, but ACK is lost in transit -> caller times out.
		return ResultResponse{}, context.DeadlineExceeded
	default:
		accepted, code := s.orch.SubmitResult(req.WorkerID, req.JobID, req.Generation, req.AttemptID, req.LeaseToken, req.Result)
		s.mu.Lock()
		s.committed++
		s.responses = append(s.responses, ResultResponse{Accepted: accepted, Code: code})
		s.deliveredReq = append(s.deliveredReq, req)
		s.mu.Unlock()
		return ResultResponse{Accepted: accepted, Code: code}, nil
	}
}

// DirectTransport calls the orchestrator with no injected network fault.
type DirectTransport struct{ Orch *FakeOrchestrator }

func (d DirectTransport) PostResult(ctx context.Context, req ResultRequest) (ResultResponse, error) {
	if err := ctx.Err(); err != nil {
		return ResultResponse{}, err
	}
	accepted, code := d.Orch.SubmitResult(req.WorkerID, req.JobID, req.Generation, req.AttemptID, req.LeaseToken, req.Result)
	return ResultResponse{Accepted: accepted, Code: code}, nil
}

func requestForResult(workerID string, claim *Claim, res contract.ResultEnvelopeV1) ResultRequest {
	return ResultRequest{
		WorkerID:       workerID,
		JobID:          claim.JobID,
		IdempotencyKey: claim.JobID + "/" + claim.AttemptID,
		Generation:     claim.Generation,
		AttemptID:      claim.AttemptID,
		LeaseToken:     claim.LeaseToken,
		Result:         res,
	}
}
