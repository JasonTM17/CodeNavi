package workerproto

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"codenavi.dev/workers/go-runner/internal/contract"
)

func (s *Server) handleRegister(w http.ResponseWriter, r *http.Request) {
	raw, ok := s.readBody(w, r)
	if !ok {
		return
	}
	var req RegisterRequest
	if err := unmarshalStrict(raw, &req); err != nil {
		s.writeError(w, 400, contract.ErrInvalidField)
		return
	}
	if code, status := req.ValidateBase(); code != "" {
		s.writeError(w, status, code)
		return
	}
	if req.Slots < 1 || req.Slots > 64 {
		s.writeError(w, 400, contract.ErrInvalidField)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if code, status := s.authLocked(r, req.WorkerID, req.Profile); code != "" {
		s.writeError(w, status, code)
		return
	}
	profiles := map[string]bool{req.Profile: true}
	for _, p := range req.CapProfiles {
		profiles[p] = true
	}
	wr := s.workers[req.WorkerID]
	if wr == nil {
		wr = &workerRecord{WorkerID: req.WorkerID, ActiveAttemptIDs: map[string]bool{}}
		s.workers[req.WorkerID] = wr
	}
	wr.Profiles = profiles
	wr.Slots = req.Slots
	state := WorkerStateIdle
	if wr.State != "" {
		if next, c := TransitionWorkerState(wr.State, EventHeartbeat); c == contract.CodeOK {
			state = next
		}
	}
	wr.State = state
	wr.LastHeartbeatMs = s.clock.Now().UnixMilli()
	s.writeJSON(w, 200, RegisterResponse{
		SchemaVersion:       SchemaVersion,
		WorkerID:            wr.WorkerID,
		State:               wr.State,
		HeartbeatIntervalMs: s.cfg.HeartbeatIntervalMs,
		LeaseDurationMs:     s.leaseDurationMs,
	})
}

func (s *Server) handleHeartbeat(w http.ResponseWriter, r *http.Request) {
	raw, ok := s.readBody(w, r)
	if !ok {
		return
	}
	var req HeartbeatRequest
	if err := unmarshalStrict(raw, &req); err != nil {
		s.writeError(w, 400, contract.ErrInvalidField)
		return
	}
	if code, status := req.ValidateBase(); code != "" {
		s.writeError(w, status, code)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if code, status := s.authLocked(r, req.WorkerID, req.Profile); code != "" {
		s.writeError(w, status, code)
		return
	}
	wr := s.workers[req.WorkerID]
	if wr == nil {
		s.writeError(w, 409, CodeWorkerNotRegistered)
		return
	}
	wr.LastHeartbeatMs = s.clock.Now().UnixMilli()
	nextState, code := TransitionWorkerState(wr.State, EventHeartbeat)
	if code == contract.CodeOK {
		wr.State = nextState
	}
	nowMs := s.clock.Now().UnixMilli()
	acks := make([]HeartbeatAckItem, 0, len(req.ActiveLeases))
	for _, ref := range req.ActiveLeases {
		item := HeartbeatAckItem{JobID: ref.JobID, AttemptID: ref.AttemptID, Code: contract.CodeOK}
		rec := s.attempts[ref.AttemptID]
		if rec == nil || rec.Job.JobID != ref.JobID || rec.OwnerWorkerID != req.WorkerID {
			item.Code = ErrLeaseNotOwned
			acks = append(acks, item)
			continue
		}
		if rec.LeaseToken != ref.LeaseToken || rec.Generation != ref.Generation {
			item.Code = ErrLeaseTokenMismatch
			acks = append(acks, item)
			continue
		}
		if rec.Status != statusLeased && rec.Status != statusCancelRequested {
			item.Code = ErrAttemptNotFound
			acks = append(acks, item)
			continue
		}
		if nowMs >= rec.LeaseUntilMs {
			item.Code = ErrLeaseExpired
			acks = append(acks, item)
			continue
		}
		item.LeaseValid = true
		item.CancelRequested = rec.CancelRequested
		if !rec.CancelRequested {
			until := nowMs + s.leaseDurationMs
			if dl := jobDeadlineMs(rec.Job, nowMs); dl < until {
				until = dl
			}
			rec.LeaseUntilMs = until
		}
		acks = append(acks, item)
	}
	s.writeJSON(w, 200, HeartbeatResponse{
		SchemaVersion: SchemaVersion,
		WorkerID:      req.WorkerID,
		State:         wr.State,
		Acks:          acks,
	})
}

func (s *Server) handleClaim(w http.ResponseWriter, r *http.Request) {
	raw, ok := s.readBody(w, r)
	if !ok {
		return
	}
	var req ClaimRequest
	if err := unmarshalStrict(raw, &req); err != nil {
		s.writeError(w, 400, contract.ErrInvalidField)
		return
	}
	if code, status := req.ValidateBase(); code != "" {
		s.writeError(w, status, code)
		return
	}
	if req.MaxJobs < 0 || req.MaxJobs > 8 {
		s.writeError(w, 400, contract.ErrInvalidField)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if code, status := s.authLocked(r, req.WorkerID, req.Profile); code != "" {
		s.writeError(w, status, code)
		return
	}
	wr := s.workers[req.WorkerID]
	if wr == nil {
		s.writeError(w, 409, CodeWorkerNotRegistered)
		return
	}
	if !wr.Profiles[req.Profile] {
		s.writeError(w, 403, "ERR_AUTH_PROFILE_FORBIDDEN")
		return
	}
	want := req.MaxJobs
	if want == 0 {
		want = 1
	}
	free := wr.Slots - s.activeAttemptCountLocked(wr)
	if want > free {
		want = free
	}
	tickets := make([]WorkerOnlyJobTicket, 0)
	nowMs := s.clock.Now().UnixMilli()
	nowTime := s.clock.Now()

	remainingQueue := make([]contract.JobEnvelopeV1, 0, len(s.queue))
	for _, queued := range s.queue {
		if len(tickets) >= want {
			remainingQueue = append(remainingQueue, queued)
			continue
		}
		// Only match profile via runtime mapping: profile string equals runtimeId for job-v1.
		if queued.RuntimeID != req.Profile {
			remainingQueue = append(remainingQueue, queued)
			continue
		}
		// Reclaim path: if a previous attempt exists and its lease is still valid, do not re-lease.
		if prevID, ok := s.currentAttemptByJob[queued.JobID]; ok {
			prev := s.attempts[prevID]
			if prev != nil && prev.Status == statusLeased && nowMs < prev.LeaseUntilMs {
				remainingQueue = append(remainingQueue, queued)
				continue
			}
			if prev != nil && prev.Status == statusLeased && nowMs >= prev.LeaseUntilMs {
				// Lease expired: retire previous owner slot before re-leasing.
				s.releaseWorkerSlotLocked(prev)
			}
		}

		s.issuedAttemptCounter++
		attemptID := newUUIDv4()
		gen := s.jobGeneration[queued.JobID] + 1
		s.jobGeneration[queued.JobID] = gen
		leaseToken := newLeaseTokenHex()
		until := nowMs + s.leaseDurationMs
		if dl := jobDeadlineMs(queued, nowMs); dl < until {
			until = dl
		}
		if until <= nowMs {
			// Already past deadline — never lease expired job.
			continue
		}

		job := queued
		job.AttemptID = attemptID
		job.Generation = gen
		job.LeaseToken = leaseToken
		job.Sequence = 1
		jobRaw, _ := json.Marshal(job)
		if _, code := contract.DecodeAndValidateJob(jobRaw, nowTime); code != contract.CodeOK {
			// Job no longer valid at current clock (e.g. deadline passed): drop cleanly.
			continue
		}

		rec := &attemptRecord{
			Job:                job,
			Profile:            req.Profile,
			AttemptID:          attemptID,
			OwnerWorkerID:      req.WorkerID,
			Generation:         gen,
			LeaseToken:         leaseToken,
			LeaseUntilMs:       until,
			LastRenewSeq:       0,
			Status:             statusLeased,
			SandboxWorkdir:     s.cfg.SandboxRootLabel + "\\" + attemptID,
			WorkerInternalHost: s.cfg.WorkerHostLabel,
			HMACKeyID:          "kid-internal-2027-01",
		}
		s.attempts[attemptID] = rec
		s.currentAttemptByJob[job.JobID] = attemptID
		wr.ActiveAttemptIDs[attemptID] = true
		if next, c := TransitionWorkerState(wr.State, EventClaimGranted); c == contract.CodeOK {
			wr.State = next
		}
		tickets = append(tickets, WorkerOnlyJobTicket{
			Job:          job,
			Profile:      req.Profile,
			LeaseToken:   leaseToken,
			LeaseUntilMs: until,
		})
	}
	s.queue = remainingQueue
	s.writeJSON(w, 200, ClaimResponse{
		SchemaVersion: SchemaVersion,
		WorkerID:      req.WorkerID,
		State:         wr.State,
		Jobs:          tickets,
	})
}

func (s *Server) handleRenew(w http.ResponseWriter, r *http.Request) {
	raw, ok := s.readBody(w, r)
	if !ok {
		return
	}
	var req RenewRequest
	if err := unmarshalStrict(raw, &req); err != nil {
		s.writeError(w, 400, contract.ErrInvalidField)
		return
	}
	if code, status := req.ValidateBase(); code != "" {
		s.writeError(w, status, code)
		return
	}
	if code, status := validateAttemptIdentity(req.JobID, req.AttemptID, req.Generation, req.LeaseToken); code != "" {
		s.writeError(w, status, code)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	rec := s.attempts[req.AttemptID]
	if rec == nil || rec.Job.JobID != req.JobID {
		s.writeError(w, 404, ErrAttemptNotFound)
		return
	}
	if code, status := s.authLocked(r, req.WorkerID, rec.Profile); code != "" {
		s.writeError(w, status, code)
		return
	}
	if rec.OwnerWorkerID != req.WorkerID {
		s.writeError(w, 403, ErrLeaseNotOwned)
		return
	}
	if rec.Generation != req.Generation {
		s.writeError(w, 409, contract.ErrInvalidGeneration)
		return
	}
	if rec.LeaseToken != req.LeaseToken {
		s.writeError(w, 409, ErrLeaseTokenMismatch)
		return
	}
	if rec.Status == statusCancelled {
		s.writeError(w, 409, ErrAttemptCancelled)
		return
	}
	if rec.Status == statusFinished || (rec.Status != statusLeased && rec.Status != statusCancelRequested) {
		s.writeError(w, 409, ErrInvalidWorkerState)
		return
	}
	nowMs := s.clock.Now().UnixMilli()
	if nowMs >= rec.LeaseUntilMs {
		s.writeError(w, 409, ErrLeaseExpired)
		return
	}
	if req.Sequence <= rec.LastRenewSeq {
		s.writeError(w, 409, ErrStaleSequence)
		return
	}
	rec.LastRenewSeq = req.Sequence
	until := nowMs + s.leaseDurationMs
	if dl := jobDeadlineMs(rec.Job, nowMs); dl < until {
		until = dl
	}
	granted := until - nowMs
	if granted <= 0 {
		s.writeError(w, 409, ErrLeaseExpired)
		return
	}
	rec.LeaseUntilMs = until
	if wr := s.workers[req.WorkerID]; wr != nil {
		if next, c := TransitionWorkerState(wr.State, EventLeaseRenewed); c == contract.CodeOK {
			wr.State = next
		}
	}
	s.writeJSON(w, 200, RenewResponse{
		SchemaVersion:    SchemaVersion,
		JobID:            req.JobID,
		AttemptID:        req.AttemptID,
		LeaseExpiresAtMs: until,
		GrantedLeaseMs:   granted,
		CancelRequested:  rec.CancelRequested,
		WorkerState:      s.workers[req.WorkerID].State,
	})
}

func (s *Server) handleCancel(w http.ResponseWriter, r *http.Request) {
	raw, ok := s.readBody(w, r)
	if !ok {
		return
	}
	var req CancelRequest
	if err := unmarshalStrict(raw, &req); err != nil {
		s.writeError(w, 400, contract.ErrInvalidField)
		return
	}
	if code, status := req.ValidateBase(); code != "" {
		s.writeError(w, status, code)
		return
	}
	if strings.TrimSpace(req.JobID) == "" {
		s.writeError(w, 400, contract.ErrMissingField)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	attID := req.AttemptID
	if attID == "" {
		attID = s.currentAttemptByJob[req.JobID]
	}
	rec := s.attempts[attID]
	if rec == nil || rec.Job.JobID != req.JobID {
		s.writeError(w, 404, ErrAttemptNotFound)
		return
	}
	if code, status := s.authLocked(r, req.WorkerID, rec.Profile); code != "" {
		s.writeError(w, status, code)
		return
	}
	if rec.OwnerWorkerID != req.WorkerID {
		s.writeError(w, 403, ErrLeaseNotOwned)
		return
	}
	if rec.Status == statusCancelled {
		s.writeJSON(w, 200, CancelResponse{
			SchemaVersion:   SchemaVersion,
			JobID:           rec.Job.JobID,
			AttemptID:       rec.AttemptID,
			State:           "cancelled",
			CancelRequested: true,
		})
		return
	}
	if rec.Status == statusFinished {
		s.writeError(w, 409, ErrInvalidWorkerState)
		return
	}
	rec.CancelRequested = true
	wr := s.workers[req.WorkerID]
	if wr != nil {
		if next, c := TransitionWorkerState(wr.State, EventCancelRequested); c == contract.CodeOK {
			wr.State = next
		}
	}
	stateOut := "cancelling"
	if req.Confirm {
		rec.Status = statusCancelled
		rec.Verdict = ""
		rec.ReasonCode = "CANCELLED"
		s.releaseWorkerSlotLocked(rec)
		if wr != nil {
			if next, c := TransitionWorkerState(WorkerStateCancelling, EventCancelConfirmed); c == contract.CodeOK {
				if s.activeAttemptCountLocked(wr) > 0 {
					wr.State = WorkerStateCancelling
				} else {
					wr.State = next
				}
			}
		}
		stateOut = "cancelled"
	} else {
		rec.Status = statusCancelRequested
	}
	s.writeJSON(w, 200, CancelResponse{
		SchemaVersion:   SchemaVersion,
		JobID:           rec.Job.JobID,
		AttemptID:       rec.AttemptID,
		State:           stateOut,
		CancelRequested: true,
	})
}

func resultFingerprint(req ResultRequest) string {
	verdict := req.Result.Verdict
	if req.Result.InfraErrorCode != nil {
		verdict = "SE"
	}
	b, _ := json.Marshal([]string{
		req.Result.JobID, req.Result.AttemptID, fmt.Sprint(req.Result.Generation), req.Result.Mode, verdict,
	})
	return string(b)
}

func validVerdict(v string) bool {
	switch v {
	case "AC", "WA", "CE", "RE", "TLE", "MLE", "OLE", "SE":
		return true
	}
	return false
}

func (s *Server) handleResult(w http.ResponseWriter, r *http.Request) {
	raw, ok := s.readBody(w, r)
	if !ok {
		return
	}
	var req ResultRequest
	if err := unmarshalStrict(raw, &req); err != nil {
		s.writeError(w, 400, contract.ErrInvalidField)
		return
	}
	if code, status := req.ValidateBase(); code != "" {
		s.writeError(w, status, code)
		return
	}
	if strings.TrimSpace(req.IdempotencyKey) == "" || strings.TrimSpace(req.Result.JobID) == "" || strings.TrimSpace(req.Result.AttemptID) == "" || req.Result.Generation < 1 {
		s.writeError(w, 400, contract.ErrMissingField)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	rec := s.attempts[req.Result.AttemptID]
	if rec == nil || rec.Job.JobID != req.Result.JobID {
		s.writeError(w, 404, ErrAttemptNotFound)
		return
	}
	if code, status := s.authLocked(r, req.WorkerID, rec.Profile); code != "" {
		s.writeError(w, status, code)
		return
	}

	idemKey := req.WorkerID + "\x00" + req.IdempotencyKey
	fp := resultFingerprint(req)
	if prev, exists := s.idemResults[idemKey]; exists {
		if prev.Fingerprint != fp {
			s.writeError(w, 409, ErrResultConflict)
			return
		}
		resp := prev.Response
		resp.IdempotentReplay = true
		s.writeJSON(w, 200, resp)
		return
	}

	if rec.OwnerWorkerID != req.WorkerID {
		s.writeError(w, 403, ErrLeaseNotOwned)
		return
	}
	if rec.Generation != req.Result.Generation {
		s.writeError(w, 409, contract.ErrInvalidGeneration)
		return
	}
	if rec.LeaseToken != req.Result.LeaseToken {
		s.writeError(w, 409, ErrLeaseTokenMismatch)
		return
	}
	if req.Result.Mode != rec.Job.Mode {
		s.writeError(w, 400, contract.ErrUnknownMode)
		return
	}
	if rec.Status == statusCancelled {
		s.writeError(w, 409, ErrAttemptCancelled)
		return
	}
	if rec.Status == statusCancelRequested || rec.CancelRequested {
		s.writeError(w, 409, ErrCancelInProgress)
		return
	}
	if rec.Status != statusLeased {
		s.writeError(w, 409, ErrInvalidWorkerState)
		return
	}
	nowMs := s.clock.Now().UnixMilli()
	if nowMs >= rec.LeaseUntilMs {
		s.writeError(w, 409, ErrLeaseExpired)
		return
	}
	if req.Result.Sequence < rec.LastRenewSeq {
		s.writeError(w, 409, ErrStaleSequence)
		return
	}
	if !validVerdict(req.Result.Verdict) {
		s.writeError(w, 400, contract.ErrInvalidField)
		return
	}

	verdict := req.Result.Verdict
	reasonCode := req.Result.ReasonCode
	if req.Result.InfraErrorCode != nil {
		// Contract rule: infraErrorCode != null => verdict MUST be SE, never learner WA/AC.
		verdict = "SE"
		reasonCode = "INFRA_ERROR"
		rec.RawInfraErrorDetail = *req.Result.InfraErrorCode
	}
	rec.Verdict = verdict
	rec.ReasonCode = reasonCode
	rec.Status = statusFinished
	s.appliedResultCount++
	s.releaseWorkerSlotLocked(rec)
	if wr := s.workers[req.WorkerID]; wr != nil {
		if next, c := TransitionWorkerState(wr.State, EventResultAccepted); c == contract.CodeOK {
			if s.activeAttemptCountLocked(wr) == 0 {
				wr.State = WorkerStateIdle
			} else {
				wr.State = next
			}
		}
	}
	resp := ResultResponse{
		SchemaVersion:    SchemaVersion,
		JobID:            rec.Job.JobID,
		AttemptID:        rec.AttemptID,
		Accepted:         true,
		IdempotentReplay: false,
		State:            rec.Status,
		Verdict:          verdict,
	}
	s.idemResults[idemKey] = idemResultEntry{Fingerprint: fp, Response: resp}
	s.writeJSON(w, 200, resp)
}

func (s *Server) handlePublicJob(w http.ResponseWriter, r *http.Request) {
	jobID := r.PathValue("jobID")
	s.mu.Lock()
	defer s.mu.Unlock()
	attID, ok := s.currentAttemptByJob[jobID]
	if !ok {
		s.writeError(w, 404, ErrJobNotFound)
		return
	}
	rec := s.attempts[attID]
	pub := projectPublicStatus(rec)
	// Defense in depth: never emit a public DTO that fails the worker-only field guard.
	canary := rec.LeaseToken
	if err := AssertPublicValueHasNoWorkerOnlyFields(pub, canary, rec.SandboxWorkdir, rec.WorkerInternalHost); err != nil {
		s.writeError(w, 500, "ERR_PUBLIC_PROJECTION_GUARD")
		return
	}
	s.writeJSON(w, 200, pub)
}
