package workerproto

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"reflect"
	"strings"
)

const maxLifecycleBodyBytes = 1 << 20 // 1 MiB

func unmarshalStrict(raw []byte, dst any) error {
	if len(raw) == 0 || len(raw) > maxLifecycleBodyBytes {
		return malformedError(errors.New("empty or oversized body"))
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		return malformedError(err)
	}
	var extra any
	if err := dec.Decode(&extra); err != io.EOF {
		return malformedError(errors.New("trailing JSON tokens"))
	}
	return nil
}

// PublicJobStatusView is a compile-time allowlist DTO: it only contains fields
// safe for public learner/status surfaces. It has NO leaseToken, workerId,
// generation, attemptId, sandbox path or raw infra/stderr fields.
type PublicJobStatusView struct {
	SchemaVersion   string  `json:"schemaVersion"`
	JobID           string  `json:"jobId"`
	RecordID        string  `json:"recordId"`
	Mode            string  `json:"mode"`
	RuntimeID       string  `json:"runtimeId"`
	State           string  `json:"state"`
	Verdict         *string `json:"verdict,omitempty"`
	ReasonCode      *string `json:"reasonCode,omitempty"`
	CancelRequested bool    `json:"cancelRequested"`
}

func safePublicReason(reasonCode string) *string {
	if reasonCode == "" {
		return nil
	}
	// Never forward internal diagnostic detail strings; only bounded enum-like uppercase codes.
	if len(reasonCode) > 64 {
		return strPtr("JUDGE_DIAGNOSTIC")
	}
	for _, r := range reasonCode {
		if !((r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '_') {
			return strPtr("JUDGE_DIAGNOSTIC")
		}
	}
	s := reasonCode
	return &s
}

func strPtr(s string) *string { return &s }

func projectPublicStatus(rec *attemptRecord) PublicJobStatusView {
	pub := PublicJobStatusView{
		SchemaVersion:   SchemaVersion,
		JobID:           rec.Job.JobID,
		RecordID:        rec.Job.RecordID,
		Mode:            rec.Job.Mode,
		RuntimeID:       rec.Job.RuntimeID,
		State:           rec.PublicState(),
		CancelRequested: rec.CancelRequested,
	}
	switch rec.Status {
	case statusFinished:
		pub.Verdict = strPtr(rec.Verdict)
		pub.ReasonCode = safePublicReason(rec.ReasonCode)
	case statusCancelled:
		pub.ReasonCode = strPtr("CANCELLED")
	case statusCancelRequested:
		pub.ReasonCode = strPtr("CANCEL_REQUESTED")
	default:
		pub.ReasonCode = safePublicReason(rec.ReasonCode)
	}
	return pub
}

// AssertPublicValueHasNoWorkerOnlyFields checks JSON tags recursively via
// reflection and also scans marshaled JSON bytes for worker-only canary markers.
// Negative tests pass a worker-only struct or map to prove this guard rejects it.
func AssertPublicValueHasNoWorkerOnlyFields(v any, canaries ...string) error {
	if err := inspectTypeForWorkerOnly(reflect.TypeOf(v), map[reflect.Type]bool{}); err != nil {
		return err
	}
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	lowerJSON := strings.ToLower(string(raw))
	for _, key := range WorkerOnlyFieldDenylist {
		if strings.Contains(lowerJSON, `"`+strings.ToLower(key)+`":`) {
			return errors.New("public JSON contains worker-only key: " + key)
		}
	}
	for _, c := range canaries {
		if c != "" && bytes.Contains(raw, []byte(c)) {
			return errors.New("public JSON leaks worker-only canary value")
		}
	}
	return nil
}

func inspectTypeForWorkerOnly(t reflect.Type, seen map[reflect.Type]bool) error {
	if t == nil || seen[t] {
		return nil
	}
	seen[t] = true
	switch t.Kind() {
	case reflect.Pointer, reflect.Slice, reflect.Array:
		return inspectTypeForWorkerOnly(t.Elem(), seen)
	case reflect.Struct:
		deny := map[string]bool{}
		for _, k := range WorkerOnlyFieldDenylist {
			deny[k] = true
		}
		for i := 0; i < t.NumField(); i++ {
			f := t.Field(i)
			tag := strings.Split(f.Tag.Get("json"), ",")[0]
			if deny[tag] || deny[f.Name] {
				return errors.New("public DTO struct exposes worker-only field: " + f.Name)
			}
			if err := inspectTypeForWorkerOnly(f.Type, seen); err != nil {
				return err
			}
		}
	}
	return nil
}
