package workerproto

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"codenavi.dev/workers/go-runner/internal/contract"
)

const (
	statusQueued          = "queued"
	statusLeased          = "leased"
	statusCancelRequested = "cancel_requested"
	statusCancelled       = "cancelled"
	statusFinished        = "finished"

	CodeWorkerNotRegistered = "ERR_WORKER_NOT_REGISTERED"
)

// ManualClock is a deterministic injected clock for lease/deadline logic.
type ManualClock struct {
	mu  sync.Mutex
	now time.Time
}

func NewManualClock(start time.Time) *ManualClock {
	return &ManualClock{now: start.UTC()}
}

func (c *ManualClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *ManualClock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

type ServerConfig struct {
	Secret              []byte
	CertifiedProfiles   []string
	LeaseDurationMs     int64
	HeartbeatIntervalMs int64
	WorkerHostLabel     string
	SandboxRootLabel    string
}

type workerRecord struct {
	WorkerID        string
	Profiles        map[string]bool
	Slots           int
	ActiveAttemptIDs map[string]bool
	State           string
	LastHeartbeatMs int64
}

type attemptRecord struct {
	Job             contract.JobEnvelopeV1
	Profile         string
	AttemptID       string
	OwnerWorkerID   string
	Generation      int64
	LeaseToken      string
	LeaseUntilMs    int64
	LastRenewSeq    int64
	Status          string
	CancelRequested bool
	Verdict         string
	ReasonCode      string
	RawInfraErrorDetail string
	RawStderrSnippet    string
	SandboxWorkdir      string
	WorkerInternalHost  string
	HMACKeyID           string
}

func (r *attemptRecord) PublicState() string {
	switch r.Status {
	case statusQueued:
		return "queued"
	case statusLeased:
		return "running"
	case statusCancelRequested:
		return "cancelling"
	case statusCancelled:
		return "cancelled"
	case statusFinished:
		return "finished"
	default:
		return "queued"
	}
}

type idemResultEntry struct {
	Fingerprint string
	Response    ResultResponse
}

// Server is an in-memory coordinator for worker-lifecycle-v1 protocol messages.
type Server struct {
	mu                   sync.Mutex
	cfg                  ServerConfig
	clock                *ManualClock
	mux                  *http.ServeMux
	workers              map[string]*workerRecord
	attempts             map[string]*attemptRecord
	currentAttemptByJob  map[string]string
	jobGeneration        map[string]int64
	queue                []contract.JobEnvelopeV1
	idemResults          map[string]idemResultEntry
	appliedResultCount   int
	issuedAttemptCounter int64
	leaseDurationMs      int64
}

func NewServer(cfg ServerConfig) (*Server, error) {
	if len(cfg.Secret) < 16 {
		return nil, errors.New("service token secret must be at least 16 bytes")
	}
	if cfg.LeaseDurationMs <= 0 {
		cfg.LeaseDurationMs = 30000
	}
	if cfg.HeartbeatIntervalMs <= 0 {
		cfg.HeartbeatIntervalMs = 5000
	}
	if cfg.WorkerHostLabel == "" {
		cfg.WorkerHostLabel = "runner-node-internal-01.codenavi.internal"
	}
	if cfg.SandboxRootLabel == "" {
		cfg.SandboxRootLabel = "C:\\codenavi-sandbox-private\\work"
	}
	s := &Server{
		cfg:                 cfg,
		clock:               NewManualClock(time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)),
		workers:             map[string]*workerRecord{},
		attempts:            map[string]*attemptRecord{},
		currentAttemptByJob: map[string]string{},
		jobGeneration:       map[string]int64{},
		idemResults:         map[string]idemResultEntry{},
		leaseDurationMs:     cfg.LeaseDurationMs,
	}
	s.mux = http.NewServeMux()
	s.mux.HandleFunc("POST /worker-lifecycle/v1/register", s.handleRegister)
	s.mux.HandleFunc("POST /worker-lifecycle/v1/heartbeat", s.handleHeartbeat)
	s.mux.HandleFunc("POST /worker-lifecycle/v1/claim", s.handleClaim)
	s.mux.HandleFunc("POST /worker-lifecycle/v1/renew", s.handleRenew)
	s.mux.HandleFunc("POST /worker-lifecycle/v1/cancel", s.handleCancel)
	s.mux.HandleFunc("POST /worker-lifecycle/v1/result", s.handleResult)
	s.mux.HandleFunc("GET /worker-lifecycle/v1/public-jobs/{jobID}", s.handlePublicJob)
	return s, nil
}

func (s *Server) Handler() http.Handler { return s.mux }

func (s *Server) Clock() *ManualClock { return s.clock }

// SeedJob enqueues a fresh job into the coordinator queue (test/harness entrypoint).
// Returns an error if the job envelope is not a valid job-v1 envelope at server time.
func (s *Server) SeedJob(job contract.JobEnvelopeV1) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if job.SchemaVersion == "" {
		job.SchemaVersion = contract.SchemaVersionV1
	}
	if job.AttemptID == "" {
		job.AttemptID = newUUIDv4()
	}
	if job.LeaseToken == "" {
		job.LeaseToken = newLeaseTokenHex()
	}
	if job.Generation < 1 {
		job.Generation = 1
	}
	if job.DeadlineAt == nil {
		dl := s.clock.Now().Add(10 * time.Minute).UTC().Format("2006-01-02T15:04:05.000Z")
		job.DeadlineAt = &dl
	}
	raw, err := json.Marshal(job)
	if err != nil {
		return err
	}
	if _, code := contract.DecodeAndValidateJob(raw, s.clock.Now()); code != contract.CodeOK {
		return fmt.Errorf("seed job rejected by contract validator: %s", code)
	}
	s.queue = append(s.queue, job)
	return nil
}

func (s *Server) AppliedResultCount() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.appliedResultCount
}

// QueueLen returns the number of currently queued jobs (for audit verification).
func (s *Server) QueueLen() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.queue)
}

// JobRecordSnapshotForTest returns internal worker-only fields for white-box test assertions.
func (s *Server) JobRecordSnapshotForTest(jobID string) (verdict string, status string, cancelRequested bool, ok bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	attID, found := s.currentAttemptByJob[jobID]
	if !found {
		return "", "", false, false
	}
	rec := s.attempts[attID]
	return rec.Verdict, rec.Status, rec.CancelRequested, true
}

func newLeaseTokenHex() string {
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func newUUIDv4() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	h := hex.EncodeToString(b)
	return h[0:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:32]
}

func jobDeadlineMs(job contract.JobEnvelopeV1, fallbackNowMs int64) int64 {
	if job.DeadlineAt != nil {
		if t, err := time.Parse("2006-01-02T15:04:05.000Z", *job.DeadlineAt); err == nil {
			return t.UnixMilli()
		}
	}
	return fallbackNowMs + 10*60*1000
}

func (s *Server) writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func (s *Server) writeError(w http.ResponseWriter, status int, code string) {
	s.writeJSON(w, status, ErrorResponse{
		SchemaVersion: SchemaVersion,
		Code:          code,
		Message:       "lifecycle request rejected",
	})
}

func (s *Server) readBody(w http.ResponseWriter, r *http.Request) ([]byte, bool) {
	r.Body = http.MaxBytesReader(w, r.Body, maxLifecycleBodyBytes)
	raw, err := io.ReadAll(r.Body)
	if err != nil || len(raw) > maxLifecycleBodyBytes {
		s.writeError(w, http.StatusRequestEntityTooLarge, ErrMaxBodyExceeded)
		return nil, false
	}
	return raw, true
}

// authLocked verifies the Bearer HMAC service token against workerID and profile.
func (s *Server) authLocked(r *http.Request, workerID, profile string) (string, int) {
	h := r.Header.Get("Authorization")
	if !strings.HasPrefix(h, "Bearer ") {
		return ErrAuthRequired, http.StatusUnauthorized
	}
	token := strings.TrimSpace(strings.TrimPrefix(h, "Bearer "))
	_, err := contract.VerifyServiceToken(token, s.cfg.Secret, s.clock.Now(), workerID, profile, s.cfg.CertifiedProfiles)
	if err != nil {
		switch {
		case errors.Is(err, contract.ErrAuthWorkerMismatch):
			return "ERR_AUTH_WORKER_MISMATCH", http.StatusForbidden
		case errors.Is(err, contract.ErrAuthProfileNotAllowed), errors.Is(err, contract.ErrAuthProfileNotCertified):
			return "ERR_AUTH_PROFILE_FORBIDDEN", http.StatusForbidden
		default:
			return ErrAuthRequired, http.StatusUnauthorized
		}
	}
	return "", 0
}

func (s *Server) activeAttemptCountLocked(w *workerRecord) int {
	count := 0
	for attID := range w.ActiveAttemptIDs {
		rec, ok := s.attempts[attID]
		if ok && (rec.Status == statusLeased || rec.Status == statusCancelRequested) {
			count++
		} else {
			delete(w.ActiveAttemptIDs, attID)
		}
	}
	return count
}

func (s *Server) releaseWorkerSlotLocked(rec *attemptRecord) {
	w := s.workers[rec.OwnerWorkerID]
	if w == nil {
		return
	}
	delete(w.ActiveAttemptIDs, rec.AttemptID)
}
