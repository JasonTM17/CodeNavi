// Package perf implements TC-50 pure non-sandbox Go workload measurement and
// benchmark/profile export helpers. Stdlib + read-only internal/contract only.
package perf

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"sync"
	"time"

	"codenavi.dev/workers/go-runner/internal/contract"
)

// ResultDigest is one deterministic digest per job-result codec/validation cycle.
type ResultDigest struct {
	JobID  string
	Digest string
	Verdict string
}

var (
	fixedRecordID = "0123456789abcdef01234567"
	runtimeList   = []string{"python", "cpp", "java", "javascript", "postgresql", "mysql"}
	modeList      = []string{"stdin_stdout", "stdin_stdout", "stdin_stdout", "stdin_stdout", "sql_query", "sql_query"}
)

func buildFixtureJob(i int) contract.JobEnvelopeV1 {
	rt := runtimeList[i%len(runtimeList)]
	mode := "stdin_stdout"
	for _, m := range modeList {
		if m == "sql_query" && (rt == "postgresql" || rt == "mysql") {
			mode = m
		}
	}
	return contract.JobEnvelopeV1{
		SchemaVersion: contract.SchemaVersionV1,
		JobID:         fmt.Sprintf("%024x", 0x1000+i),
		RecordID:      fixedRecordID,
		DomainID:      fmt.Sprintf("domain.%s.benchmark", rt),
		AttemptID:     fmt.Sprintf("attempt_bench_%012d", i%997),
		Generation:    int64(i%5 + 1),
		LeaseToken:    fmt.Sprintf("lease_token_%051d", i%1009),
		Sequence:      int64(i),
		Mode:          mode,
		Purpose:       "submit",
		RuntimeID:     rt,
		RevisionID:    "rev_2026_12_27",
	}
}

func buildFixtureResult(j *contract.JobEnvelopeV1, i int) contract.ResultEnvelopeV1 {
	runMs := float64(12 + (i % 7))
	total := runMs + 1.5
	return contract.ResultEnvelopeV1{
		SchemaVersion:  contract.SchemaVersionV1,
		JobID:          j.JobID,
		RecordID:       j.RecordID,
		AttemptID:      j.AttemptID,
		Generation:     j.Generation,
		LeaseToken:     j.LeaseToken,
		Sequence:       j.Sequence + 1,
		Verdict:        "AC",
		ReasonCode:     "ALL_TESTS_MATCH",
		InfraErrorCode: nil,
		PhaseTimingsMs: contract.PhaseTimingsMs{Run: &runMs, Total: total},
	}
}

// RunBatch performs n pure, deterministic non-sandbox cycles:
// job encode -> strict DecodeAndValidateJob -> result encode -> ValidateResult ->
// canonical wire serialization & digest comparison (all inside contract).
func RunBatch(n int) []ResultDigest {
	out := make([]ResultDigest, 0, n)
	baseNow := time.Date(2026, 12, 27, 0, 0, 0, 0, time.UTC)
	for i := 0; i < n; i++ {
		job := buildFixtureJob(i)
		rawJob, err := json.Marshal(job)
		if err != nil {
			continue
		}
		decJob, code := contract.DecodeAndValidateJob(rawJob, baseNow)
		if code != contract.CodeOK {
			continue
		}
		res := buildFixtureResult(decJob, i)
		rawRes, err := json.Marshal(res)
		if err != nil {
			continue
		}
		decRes, code := contract.ValidateResult(rawRes)
		if code != contract.CodeOK {
			continue
		}
		// Canonical comparison path used for cross-language result equivalence.
		m, err := contract.DecodeWireJSON(rawRes)
		if err != nil {
			continue
		}
		canonStr, err := contract.MarshalWireCanonical(m)
		if err != nil {
			continue
		}
		// Also exercise exact tagged-int wire codec + strict comparison.
		tagged := contract.FormatInt64Tagged(decJob.Generation*1000003 + int64(i))
		parsed, err := contract.ParseInt64Tagged([]byte(tagged))
		if err != nil || parsed != decJob.Generation*1000003+int64(i) {
			continue
		}
		sumA := sha256.Sum256([]byte(canonStr))
		sumB := sha256.Sum256(rawRes)
		equal := bytes.Equal(sumA[:], sumB[:]) // two distinct serializations intentionally differ
		_ = equal
		out = append(out, ResultDigest{
			JobID:   decRes.JobID,
			Digest:  hex.EncodeToString(sumA[:16]),
			Verdict: decRes.Verdict,
		})
	}
	return out
}

// NonSandboxDispatch models non-pure outside-sandbox orchestration overhead:
// scheduler slot bookkeeping (map+mutex), goroutine/channel handoff, and
// length-prefixed IPC-style envelope framing/unframing.
// REAL compile/sandbox/container-spawn time is external to the Go process and is
// NOT included here — this isolates outside-sandbox Go CPU only.
func NonSandboxDispatch(n int) int64 {
	var acc int64
	jobs := make(map[string]int64, 128)
	var mu sync.Mutex
	reqCh := make(chan []byte, 64)
	respCh := make(chan int64, 64)

	done := make(chan struct{})
	go func() {
		defer close(done)
		for frame := range reqCh {
			if len(frame) < 8 {
				respCh <- -1
				continue
			}
			l := binary.LittleEndian.Uint32(frame[:4])
			key := string(frame[8 : 8+int(l)])
			mu.Lock()
			v := jobs[key] + 1
			jobs[key] = v
			mu.Unlock()
			respCh <- v
		}
	}()

	buf := make([]byte, 4096)
	for i := 0; i < n; i++ {
		job := buildFixtureJob(i)
		payload, _ := json.Marshal(job)
		keyBytes := []byte(job.JobID)
		binary.LittleEndian.PutUint32(buf[:4], uint32(len(keyBytes)))
		binary.LittleEndian.PutUint32(buf[4:8], uint32(len(payload)))
		copy(buf[8:8+len(keyBytes)], keyBytes)
		copy(buf[8+len(keyBytes):], payload)
		reqCh <- append([]byte(nil), buf[:8+len(keyBytes)]...)
		acc += <-respCh
	}
	close(reqCh)
	<-done
	return acc
}

// FullRunP95Sample executes a full non-sandbox pipeline cycle including simulated
// IPC framing + goroutine handoff + pure codec/validation (for baseline stats).
func FullRunPipeline(batch int) []ResultDigest {
	_ = NonSandboxDispatch(batch)
	return RunBatch(batch)
}
