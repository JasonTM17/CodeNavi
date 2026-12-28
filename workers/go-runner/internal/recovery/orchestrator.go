package recovery

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"time"

	"codenavi.dev/workers/go-runner/internal/contract"
)

// Job lifecycle states owned by Spring (FakeOrchestrator).
const (
	StateQueued  = "queued"
	StateRunning = "running"
	StateSettled = "settled"

	CodeSettled         = "SETTLED"
	CodeAlreadySettled  = "ALREADY_SETTLED_SAME"
	ErrGenerationMis    = "ERR_GENERATION_MISMATCH"
	ErrStaleLease       = "ERR_STALE_LEASE"
	ErrInvalidResult    = "ERR_INVALID_RESULT"
	ErrNoSlotAvailable  = "ERR_NO_SLOT_AVAILABLE"
	ErrJobNotFound      = "ERR_JOB_NOT_FOUND"
)

var ErrNoSlotAvailableForWorker = errors.New(ErrNoSlotAvailable)

// Result codes/errors surfaced to callers.
type ResultOutcome struct {
	Accepted bool
	Code     string
}

// Claim is the lease grant returned by FakeOrchestrator.Claim.
type Claim struct {
	JobID      string
	RecordID   string
	DomainID   string
	AttemptID  string
	Generation int64
	LeaseToken string
	Sequence   int64
	RuntimeID  string
}

// Envelope converts the claim into a schema-valid contract.JobEnvelopeV1.
func (c *Claim) Envelope() contract.JobEnvelopeV1 {
	return contract.JobEnvelopeV1{
		SchemaVersion: contract.SchemaVersionV1,
		JobID:         c.JobID,
		RecordID:      c.RecordID,
		DomainID:      c.DomainID,
		AttemptID:     c.AttemptID,
		Generation:    c.Generation,
		LeaseToken:    c.LeaseToken,
		Sequence:      c.Sequence,
		Mode:          "stdin_stdout",
		Purpose:       "submit",
		RuntimeID:     c.RuntimeID,
		RevisionID:    "rev_tc51",
	}
}

type jobRecord struct {
	JobID          string
	RecordID       string
	DomainID       string
	RuntimeID      string
	QueueSeq       int64
	Generation     int64
	AttemptID      string
	LeaseToken     string
	Sequence       int64
	State          string
	HolderWorkerID string
	LeaseMonoUntil time.Duration // authoritative server monotonic lease deadline
	LeaseUntilWall time.Time     // server wall-clock representation for skew demo

	SettledBy         string
	SettledAttemptID  string
	SettledGeneration int64
	ResultDigest      string
	Verdict           string
	SettleTransitions int
}

// ReapedJob describes one lease-expired job returned to the queue.
type ReapedJob struct {
	JobID          string
	OldWorkerID    string
	OldGeneration  int64
	NewGeneration  int64
	OldAttemptID   string
	OldLeaseToken  string
}

// FakeOrchestrator is a thread-safe, single-owner-lease Spring stand-in.
type FakeOrchestrator struct {
	mu                sync.Mutex
	clk               *VirtualClock
	leaseTTL          time.Duration
	maxPerWorker      int
	jobs              map[string]*jobRecord
	queueOrder        []string
	nextJobID         int
	nextSeq           int64
	nextToken         int64
	queuedCount       int

	settledCount   int
	scoreAwards    int
	staleRejected  int
	idempotentHits int
	requeueCount   int
	heartbeatCount int
}

func NewFakeOrchestrator(serverClk *VirtualClock, leaseTTL time.Duration) *FakeOrchestrator {
	if leaseTTL <= 0 {
		leaseTTL = 20 * time.Second
	}
	return &FakeOrchestrator{
		clk:          serverClk,
		leaseTTL:     leaseTTL,
		maxPerWorker: 4,
		jobs:         make(map[string]*jobRecord),
	}
}

// LeaseTTL returns the lease duration in monotonic time.
func (o *FakeOrchestrator) LeaseTTL() time.Duration { return o.leaseTTL }

// EnqueueJob adds a new job to Spring's FIFO queue with generation 1.
func (o *FakeOrchestrator) EnqueueJob(runtimeID string) string {
	if runtimeID == "" {
		runtimeID = "python"
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	o.nextJobID++
	jobID := fmt.Sprintf("%024x", o.nextJobID)
	o.nextSeq++
	rec := &jobRecord{
		JobID:      jobID,
		RecordID:   jobID,
		DomainID:   "algorithm.general",
		RuntimeID:  runtimeID,
		QueueSeq:   o.nextSeq,
		Generation: 1,
		Sequence:   1,
		State:      StateQueued,
	}
	o.jobs[jobID] = rec
	o.queueOrder = append(o.queueOrder, jobID)
	return jobID
}

// Claim leases the next queued job to workerID within slot limits.
func (o *FakeOrchestrator) Claim(workerID, profile string) (*Claim, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.activeForWorkerLocked(workerID) >= o.maxPerWorker {
		return nil, ErrNoSlotAvailableForWorker
	}
	for _, jobID := range o.queueOrder {
		rec := o.jobs[jobID]
		if rec.State != StateQueued {
			continue
		}
		o.nextToken++
		rec.AttemptID = fmt.Sprintf("attempt_%016d", o.nextToken)
		o.nextToken++
		rec.LeaseToken = fmt.Sprintf("lease_token_%051d", o.nextToken)
		rec.State = StateRunning
		rec.HolderWorkerID = workerID
		rec.LeaseMonoUntil = o.clk.Monotonic() + o.leaseTTL
		rec.LeaseUntilWall = o.clk.Wall().Add(o.leaseTTL)
		return &Claim{
			JobID:      rec.JobID,
			RecordID:   rec.RecordID,
			DomainID:   rec.DomainID,
			AttemptID:  rec.AttemptID,
			Generation: rec.Generation,
			LeaseToken: rec.LeaseToken,
			Sequence:   rec.Sequence,
			RuntimeID:  rec.RuntimeID,
		}, nil
	}
	return nil, ErrNoSlotAvailableForWorker
}

func (o *FakeOrchestrator) activeForWorkerLocked(workerID string) int {
	n := 0
	for _, rec := range o.jobs {
		if rec.State == StateRunning && rec.HolderWorkerID == workerID {
			n++
		}
	}
	return n
}

// Heartbeat extends a lease only for the exact current holder, generation and
// token, based on server monotonic time.
func (o *FakeOrchestrator) Heartbeat(workerID, jobID string, generation int64, leaseToken string) bool {
	o.mu.Lock()
	defer o.mu.Unlock()
	rec, ok := o.jobs[jobID]
	if !ok || rec.State != StateRunning || rec.HolderWorkerID != workerID ||
		rec.Generation != generation || rec.LeaseToken != leaseToken {
		return false
	}
	if o.clk.Monotonic() >= rec.LeaseMonoUntil {
		return false
	}
	rec.LeaseMonoUntil = o.clk.Monotonic() + o.leaseTTL
	rec.LeaseUntilWall = o.clk.Wall().Add(o.leaseTTL)
	o.heartbeatCount++
	return true
}

// SubmitResult enforces single-owner lease + exactly-once settlement with
// idempotent replay for the identical settled result and hard rejection of
// stale generations/attempts/tokens.
func (o *FakeOrchestrator) SubmitResult(workerID, jobID string, generation int64, attemptID, leaseToken string, res contract.ResultEnvelopeV1) (bool, string) {
	// Validate via the real strict contract codec before touching state.
	raw, err := json.Marshal(res)
	if err != nil {
		return false, ErrInvalidResult
	}
	if _, code := contract.ValidateResult(raw); code != contract.CodeOK {
		return false, ErrInvalidResult
	}
	sum := sha256.Sum256(raw)
	digest := hex.EncodeToString(sum[:])

	o.mu.Lock()
	defer o.mu.Unlock()
	rec, ok := o.jobs[jobID]
	if !ok {
		return false, ErrJobNotFound
	}

	// Bind the validated body to the request before either settlement or replay.
	if res.JobID != jobID || res.RecordID != rec.RecordID ||
		res.AttemptID != attemptID || res.Generation != generation ||
		res.LeaseToken != leaseToken ||
		(res.DomainID != nil && *res.DomainID != rec.DomainID) {
		return false, ErrInvalidResult
	}
	if rec.State == StateSettled {
		if rec.SettledBy == workerID && rec.SettledGeneration == generation &&
			rec.SettledAttemptID == attemptID && rec.ResultDigest == digest {
			o.idempotentHits++
			return true, CodeAlreadySettled
		}
		o.staleRejected++
		if rec.SettledGeneration != generation || rec.Generation != generation {
			return false, ErrGenerationMis
		}
		return false, ErrStaleLease
	}

	if generation != rec.Generation {
		o.staleRejected++
		return false, ErrGenerationMis
	}
	if rec.State != StateRunning || rec.HolderWorkerID != workerID ||
		rec.AttemptID != attemptID || rec.LeaseToken != leaseToken {
		o.staleRejected++
		return false, ErrStaleLease
	}
	if o.clk.Monotonic() >= rec.LeaseMonoUntil {
		o.staleRejected++
		return false, ErrStaleLease
	}

	// TC-51 emits one result immediately after the current claim sequence.
	// Older generations have already been rejected by the lease checks.
	if res.Sequence != rec.Sequence+1 {
		return false, ErrInvalidResult
	}
	rec.State = StateSettled
	rec.SettledBy = workerID
	rec.SettledAttemptID = attemptID
	rec.SettledGeneration = generation
	rec.ResultDigest = digest
	rec.Verdict = res.Verdict
	rec.HolderWorkerID = ""
	rec.LeaseToken = ""
	rec.SettleTransitions++
	o.settledCount++
	o.scoreAwards++
	return true, CodeSettled
}

// ReapExpiredLeases returns expired running leases to the queue with bumped
// generation and cleared attempt/token (fresh ones minted on next Claim).
func (o *FakeOrchestrator) ReapExpiredLeases(nowMono time.Duration) []ReapedJob {
	o.mu.Lock()
	defer o.mu.Unlock()
	var out []ReapedJob
	for _, jobID := range o.queueOrder {
		rec := o.jobs[jobID]
		if rec.State != StateRunning || nowMono < rec.LeaseMonoUntil {
			continue
		}
		out = append(out, ReapedJob{
			JobID:         rec.JobID,
			OldWorkerID:   rec.HolderWorkerID,
			OldGeneration: rec.Generation,
			NewGeneration: rec.Generation + 1,
			OldAttemptID:  rec.AttemptID,
			OldLeaseToken: rec.LeaseToken,
		})
		rec.State = StateQueued
		rec.Generation++
		rec.AttemptID = ""
		rec.LeaseToken = ""
		rec.HolderWorkerID = ""
		rec.LeaseMonoUntil = 0
		o.requeueCount++
	}
	return out
}

// ReleaseClaimToQueue returns an unsettled claim to the queue for infrastructure
// reasons (e.g. exhausted network retries). Generation is bumped so any late
// in-flight result from the old attempt cannot settle, and learner verdict is
// NEVER set to WA.
func (o *FakeOrchestrator) ReleaseClaimToQueue(workerID, jobID string, generation int64, leaseToken string) bool {
	o.mu.Lock()
	defer o.mu.Unlock()
	rec, ok := o.jobs[jobID]
	if !ok || rec.State != StateRunning || rec.HolderWorkerID != workerID ||
		rec.Generation != generation || rec.LeaseToken != leaseToken {
		return false
	}
	rec.State = StateQueued
	rec.Generation++
	rec.AttemptID = ""
	rec.LeaseToken = ""
	rec.HolderWorkerID = ""
	rec.LeaseMonoUntil = 0
	o.requeueCount++
	return true
}

// SettledView is an immutable snapshot of one job's observable state.
type SettledView struct {
	State             string
	Generation        int64
	AttemptID         string
	LeaseToken        string
	LeaseUntilWall    time.Time
	LeaseMonoUntil    time.Duration
	SettledBy         string
	Verdict           string
	ResultDigest      string
	SettleTransitions int
}

func (o *FakeOrchestrator) Job(jobID string) (SettledView, bool) {
	o.mu.Lock()
	defer o.mu.Unlock()
	rec, ok := o.jobs[jobID]
	if !ok {
		return SettledView{}, false
	}
	return SettledView{
		State:             rec.State,
		Generation:        rec.Generation,
		AttemptID:         rec.AttemptID,
		LeaseToken:        rec.LeaseToken,
		LeaseUntilWall:    rec.LeaseUntilWall,
		LeaseMonoUntil:    rec.LeaseMonoUntil,
		SettledBy:         rec.SettledBy,
		Verdict:           rec.Verdict,
		ResultDigest:      rec.ResultDigest,
		SettleTransitions: rec.SettleTransitions,
	}, true
}

// Stats snapshots orchestrator accounting counters.
type OrchStats struct {
	SettledCount   int
	ScoreAwards    int
	StaleRejected  int
	IdempotentHits int
	RequeueCount   int
	Heartbeats     int
	LostJobs       int
	DuplicateSettles int
}

func (o *FakeOrchestrator) Stats() OrchStats {
	o.mu.Lock()
	defer o.mu.Unlock()
	lost := 0
	dups := 0
	seen := make(map[string]bool, len(o.jobs))
	for _, rec := range o.jobs {
		seen[rec.JobID] = true
		if rec.State != StateQueued && rec.State != StateRunning && rec.State != StateSettled {
			lost++
		}
		if rec.SettleTransitions > 1 {
			dups += rec.SettleTransitions - 1
		}
	}
	// Every job ever created must still be present in the authoritative map.
	if o.nextJobID != len(seen) {
		lost += o.nextJobID - len(seen)
	}
	return OrchStats{
		SettledCount:     o.settledCount,
		ScoreAwards:      o.scoreAwards,
		StaleRejected:    o.staleRejected,
		IdempotentHits:   o.idempotentHits,
		RequeueCount:     o.requeueCount,
		Heartbeats:       o.heartbeatCount,
		LostJobs:         lost,
		DuplicateSettles: dups,
	}
}

// ResultForClaim builds a schema-valid ResultEnvelopeV1 for a claim.
func ResultForClaim(c *Claim, verdict, reason string, infraCode *string, totalMs float64) contract.ResultEnvelopeV1 {
	seq := c.Sequence + 1
	return contract.ResultEnvelopeV1{
		SchemaVersion:  contract.SchemaVersionV1,
		JobID:          c.JobID,
		RecordID:       c.RecordID,
		AttemptID:      c.AttemptID,
		Generation:     c.Generation,
		LeaseToken:     c.LeaseToken,
		Sequence:       seq,
		Verdict:        verdict,
		ReasonCode:     reason,
		InfraErrorCode: infraCode,
		PhaseTimingsMs: contract.PhaseTimingsMs{Total: totalMs},
	}
}
