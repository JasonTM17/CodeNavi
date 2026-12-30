//go:build audit

// Command workerbin is a real OS worker helper process for the Phase 51
// local-os-process-kill-drill. It executes benign SHA-256 workloads, maintains a
// local busy-slot counter and real temp workspace per attempt, delivers results
// over real HTTP POST (retrying transport errors with the identical attemptId,
// generation and leaseToken), and talks control events as JSON lines on stdout.
package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"time"

	"codenavi.dev/workers/go-runner/internal/contract"
	"codenavi.dev/workers/go-runner/internal/recovery"
	"codenavi.dev/workers/go-runner/internal/schedaudit"
)

var (
	outMu     sync.Mutex
	enc       = json.NewEncoder(os.Stdout)
	slotMu    sync.Mutex
	localBusy int
	wallSkew  time.Duration
)

func emit(ev schedaudit.WorkerEvent) {
	outMu.Lock()
	defer outMu.Unlock()
	ev.Pid = os.Getpid()
	ev.WorkerID = os.Getenv("CN_WORKER_ID")
	_ = enc.Encode(ev)
}

func runBenignCPU(d time.Duration) {
	if d <= 0 {
		return
	}
	deadline := time.Now().Add(d)
	buf := make([]byte, 64)
	binary.LittleEndian.PutUint64(buf, uint64(time.Now().UnixNano()))
	sum := sha256.Sum256(buf)
	for time.Now().Before(deadline) {
		for i := 0; i < 200; i++ {
			binary.LittleEndian.PutUint32(buf[8:], uint32(i))
			sum = sha256.Sum256(append(sum[:], buf...))
		}
	}
}

func postOnce(client *http.Client, url string, body schedaudit.ResultPostBody) (schedaudit.ResultPostReply, error) {
	raw, err := json.Marshal(body)
	if err != nil {
		return schedaudit.ResultPostReply{}, err
	}
	resp, err := client.Post(url, "application/json", bytes.NewReader(raw))
	if err != nil {
		return schedaudit.ResultPostReply{}, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return schedaudit.ResultPostReply{}, err
	}
	var reply schedaudit.ResultPostReply
	if err := json.Unmarshal(data, &reply); err != nil {
		return schedaudit.ResultPostReply{}, err
	}
	return reply, nil
}

func submitWithRetry(client *http.Client, url string, claim *recovery.Claim, res contract.ResultEnvelopeV1, maxRetries int) (schedaudit.ResultPostReply, int, string) {
	if maxRetries <= 0 {
		maxRetries = 3
	}
	// Construct request payload ONCE so retries preserve exact attemptId,
	// generation and leaseToken (idempotency identity never mutates on retry).
	body := schedaudit.ResultPostBody{
		WorkerID:         os.Getenv("CN_WORKER_ID"),
		JobID:            claim.JobID,
		Generation:       claim.Generation,
		AttemptID:        claim.AttemptID,
		LeaseToken:       claim.LeaseToken,
		WorkerWallUnixMs: time.Now().Add(wallSkew).UnixMilli(),
		Result:           res,
	}
	lastCode := "TRANSPORT_ERROR"
	for attempt := 0; attempt <= maxRetries; attempt++ {
		reply, err := postOnce(client, url, body)
		if err == nil {
			return reply, attempt + 1, reply.Code
		}
		lastCode = "TRANSPORT_ERROR"
		if attempt < maxRetries {
			delay := time.Duration(8*(attempt+1)) * time.Millisecond
			emit(schedaudit.WorkerEvent{Type: "retry_backoff", JobID: claim.JobID, AttemptID: claim.AttemptID, Generation: claim.Generation, Attempts: attempt + 1, Code: lastCode})
			time.Sleep(delay)
		}
	}
	return schedaudit.ResultPostReply{Accepted: false, Code: lastCode}, maxRetries + 1, lastCode
}

func handleAssign(msg schedaudit.AssignMessage, client *http.Client, resultURL, workRoot string, maxLocalSlots int) {
	slotMu.Lock()
	if localBusy >= maxLocalSlots {
		slotMu.Unlock()
		emit(schedaudit.WorkerEvent{Type: "no_slot", JobID: msg.Claim.JobID})
		return
	}
	localBusy++
	busyNow := localBusy
	slotMu.Unlock()

	claim := msg.Claim
	attemptDir := filepath.Join(workRoot, fmt.Sprintf("ws-%s", claim.AttemptID))
	_ = os.MkdirAll(attemptDir, 0o700)
	_ = os.WriteFile(filepath.Join(attemptDir, "work.txt"), []byte("benign-payload"), 0o600)

	emit(schedaudit.WorkerEvent{Type: "started", JobID: claim.JobID, AttemptID: claim.AttemptID, Generation: claim.Generation, LocalBusy: busyNow})

	switch msg.Behavior {
	case schedaudit.BehaviorBlockRunning:
		emit(schedaudit.WorkerEvent{Type: "ready_to_kill", JobID: claim.JobID, AttemptID: claim.AttemptID, Generation: claim.Generation, Point: "running", LocalBusy: busyNow})
		for {
			time.Sleep(50 * time.Millisecond) // stay scheduled until OS hard kill (no Go deadlock detector exit)
		}

	case schedaudit.BehaviorPauseBeforeSend:
		runBenignCPU(time.Duration(msg.WorkMs) * time.Millisecond)
		res := recovery.ResultForClaim(&claim, verdictOf(msg), reasonOf(msg), nil, float64(msg.WorkMs))
		emit(schedaudit.WorkerEvent{Type: "result_computed", JobID: claim.JobID, AttemptID: claim.AttemptID, Generation: claim.Generation, Result: &res, LocalBusy: busyNow})
		emit(schedaudit.WorkerEvent{Type: "ready_to_kill", JobID: claim.JobID, AttemptID: claim.AttemptID, Generation: claim.Generation, Point: "before_send", LocalBusy: busyNow})
		for {
			time.Sleep(50 * time.Millisecond) // stay scheduled until OS hard kill
		}

	case schedaudit.BehaviorHangCleanupBeforeResult:
		runBenignCPU(time.Duration(msg.WorkMs) * time.Millisecond)
		deadlineMs := msg.CleanupDeadlineMs
		if deadlineMs <= 0 {
			deadlineMs = 60
		}
		emit(schedaudit.WorkerEvent{Type: "cleanup_started", JobID: claim.JobID, AttemptID: claim.AttemptID, Generation: claim.Generation})
		// Simulated unconfirmed cleanup blocks past real wall-clock deadline.
		timer := time.NewTimer(time.Duration(deadlineMs) * time.Millisecond)
		done := make(chan struct{})
		go func() {
			time.Sleep(time.Duration(deadlineMs*4+300) * time.Millisecond)
			close(done)
		}()
		select {
		case <-done:
			timer.Stop()
			_ = os.RemoveAll(attemptDir)
			slotMu.Lock()
			localBusy--
			slotMu.Unlock()
			emit(schedaudit.WorkerEvent{Type: "cleaned", JobID: claim.JobID, AttemptID: claim.AttemptID, Generation: claim.Generation, LocalBusy: localBusy})
			return
		case <-timer.C:
			// Deadline expired: workspace NOT cleaned, slot must be quarantined
			// by coordinator and result reported as infra SE, never learner WA.
			infra := "CLEANUP_FAILED"
			res := recovery.ResultForClaim(&claim, "SE", "CLEANUP_FAILED", &infra, float64(msg.WorkMs+deadlineMs))
			emit(schedaudit.WorkerEvent{Type: "cleanup_timeout", JobID: claim.JobID, AttemptID: claim.AttemptID, Generation: claim.Generation, Result: &res})
			reply, attempts, code := submitWithRetry(client, resultURL, &claim, res, msg.MaxRetries)
			emit(schedaudit.WorkerEvent{Type: "result_sent", JobID: claim.JobID, AttemptID: claim.AttemptID, Generation: claim.Generation, Accepted: reply.Accepted, Code: code, Attempts: attempts, Result: &res, Verdict: "SE"})
			emit(schedaudit.WorkerEvent{Type: "exited_cleanly", JobID: claim.JobID, AttemptID: claim.AttemptID, Generation: claim.Generation, LocalBusy: localBusy})
		}
		// Exit process cleanly with slot still quarantined on coordinator side.
		os.Exit(0)

	default: // BehaviorNormal
		runBenignCPU(time.Duration(msg.WorkMs) * time.Millisecond)
		res := recovery.ResultForClaim(&claim, verdictOf(msg), reasonOf(msg), nil, float64(msg.WorkMs))
		emit(schedaudit.WorkerEvent{Type: "result_computed", JobID: claim.JobID, AttemptID: claim.AttemptID, Generation: claim.Generation, Result: &res})
		reply, attempts, code := submitWithRetry(client, resultURL, &claim, res, msg.MaxRetries)
		emit(schedaudit.WorkerEvent{Type: "result_sent", JobID: claim.JobID, AttemptID: claim.AttemptID, Generation: claim.Generation, Accepted: reply.Accepted, Code: code, Attempts: attempts, Result: &res, Verdict: res.Verdict})

		emit(schedaudit.WorkerEvent{Type: "cleanup_started", JobID: claim.JobID, AttemptID: claim.AttemptID, Generation: claim.Generation})
		if msg.CleanupDelayMs > 0 {
			// Busy-scrub simulation window so coordinator can hard-kill mid-cleanup.
			runBenignCPU(time.Duration(msg.CleanupDelayMs) * time.Millisecond)
		}
		_ = os.RemoveAll(attemptDir)
		_, statErr := os.Stat(attemptDir)
		cleanConfirmed := os.IsNotExist(statErr)
		slotMu.Lock()
		if cleanConfirmed {
			localBusy--
		}
		busyAfter := localBusy
		slotMu.Unlock()
		if cleanConfirmed {
			emit(schedaudit.WorkerEvent{Type: "cleaned", JobID: claim.JobID, AttemptID: claim.AttemptID, Generation: claim.Generation, LocalBusy: busyAfter})
		} else {
			emit(schedaudit.WorkerEvent{Type: "cleanup_unconfirmed", JobID: claim.JobID, AttemptID: claim.AttemptID, Generation: claim.Generation, LocalBusy: busyAfter})
		}
	}
}

func verdictOf(msg schedaudit.AssignMessage) string {
	if msg.Verdict == "" {
		return "AC"
	}
	return msg.Verdict
}

func reasonOf(msg schedaudit.AssignMessage) string {
	if msg.ReasonCode != "" {
		return msg.ReasonCode
	}
	if verdictOf(msg) == "WA" {
		return "WRONG_ANSWER"
	}
	return "ALL_TESTS_MATCH"
}

func main() {
	maxLocalSlots := 4
	if v, err := strconv.Atoi(os.Getenv("CN_LOCAL_SLOTS")); err == nil && v > 0 {
		maxLocalSlots = v
	}
	workRoot := os.Getenv("CN_WORK_ROOT")
	if workRoot == "" {
		fmt.Fprintln(os.Stderr, "CN_WORK_ROOT is required")
		os.Exit(2)
	}
	resultURL := os.Getenv("CN_COORD_URL") + "/result"
	if os.Getenv("CN_COORD_URL") == "" {
		fmt.Fprintln(os.Stderr, "CN_COORD_URL is required")
		os.Exit(2)
	}
	if v, err := strconv.ParseInt(os.Getenv("CN_WALL_SKEW_MS"), 10, 64); err == nil && v != 0 {
		wallSkew = time.Duration(v) * time.Millisecond
	}
	client := &http.Client{Timeout: 6 * time.Second}
	emit(schedaudit.WorkerEvent{Type: "hello"})

	dec := json.NewDecoder(os.Stdin)
	for {
		var msg schedaudit.AssignMessage
		if err := dec.Decode(&msg); err != nil {
			// stdin closed or undecodable -> exit cleanly, no lingering process.
			return
		}
		if msg.Type == "quit" {
			return
		}
		if msg.Type == "assign" {
			handleAssign(msg, client, resultURL, workRoot, maxLocalSlots)
		}
	}
}
