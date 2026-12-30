package contract

import (
	"bytes"
	"encoding/json"
	"math/big"
	"regexp"
	"time"
	"unicode/utf8"
)

const (
	CodeOK                  = "OK"
	ErrUnsupportedVersion   = "ERR_UNSUPPORTED_VERSION"
	ErrDeadlineExpired      = "ERR_DEADLINE_EXPIRED"
	ErrInvalidGeneration    = "ERR_INVALID_GENERATION"
	ErrMissingField         = "ERR_MISSING_FIELD"
	ErrUnknownMode          = "ERR_UNKNOWN_MODE"
	ErrInvalidField         = "ERR_INVALID_FIELD"
	ErrPayloadTooLarge      = "ERR_PAYLOAD_TOO_LARGE"
	ErrInfraVerdictConflict = "ERR_INFRA_VERDICT_CONFLICT"
)

const MaxSafeInt = 9007199254740991 // 2^53 - 1, matches job-v1.schema.json maximum

const SchemaVersionV1 = "job-v1"

var (
	jobRequired = []string{
		"schemaVersion", "jobId", "recordId", "domainId", "attemptId",
		"generation", "leaseToken", "sequence", "mode", "purpose",
		"runtimeId", "revisionId",
	}
	jobAllowed = stringSet(append(append([]string{}, jobRequired...),
		"pillar", "problemId", "priority", "traceparent", "deadlineAt", "limits", "manifestDigest")...)

	resultRequired = []string{
		"schemaVersion", "jobId", "recordId", "attemptId", "generation",
		"leaseToken", "sequence", "verdict", "reasonCode", "infraErrorCode",
		"phaseTimingsMs",
	}
	resultAllowed = stringSet(append(append([]string{}, resultRequired...),
		"domainId", "lifecycle", "timeMs", "memoryKiB", "passed", "total")...)

	limitsRequired = []string{
		"cpuQuotaMs", "wallMs", "memoryLimitBytes", "pidsLimit",
		"fsizeBytes", "nofile", "network",
	}
	limitsAllowed = stringSet(append(append([]string{}, limitsRequired...), "readonlyRootfs")...)

	timingsAllowed = stringSet([]string{"compile", "run", "check", "cleanup", "total"}...)
	timingPhases   = []string{"compile", "run", "check", "cleanup"}

	modes = stringSet(
		"stdin_stdout", "function", "class_sequence",
		"sql_query", "system_design", "design_pattern",
	)
	pillars         = stringSet("algorithm", "sql", "system_design", "design_pattern")
	runtimes        = stringSet("cpp", "python", "java", "javascript", "postgresql", "mysql", "sysdesign_sim")
	purposes        = stringSet("run", "submit")
	verdicts        = stringSet("AC", "WA", "CE", "RE", "TLE", "MLE", "OLE", "SE")
	lifecycles      = stringSet("queued", "preparing", "compiling", "running", "checking", "finished", "canceled")
	infraErrorCodes = stringSet(
		"SANDBOX_TIMEOUT", "CLEANUP_FAILED", "IMAGE_MISSING",
		"GOJUDGE_UNAVAILABLE", "SQL_WORKER_UNAVAILABLE", "CAPABILITY_UNAVAILABLE",
	)
	modePillar = map[string]string{
		"stdin_stdout":   "algorithm",
		"function":       "algorithm",
		"class_sequence": "algorithm",
		"sql_query":      "sql",
		"system_design":  "system_design",
		"design_pattern": "design_pattern",
	}

	reJobID       = regexp.MustCompile(`^([a-f0-9]{24}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$`)
	reDomainID    = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]*$`)
	reAttemptID   = regexp.MustCompile(`^[a-zA-Z0-9_-]+$`)
	reLeaseToken  = regexp.MustCompile(`^[a-zA-Z0-9_-]+$`)
	reReasonCode  = regexp.MustCompile(`^[A-Z][A-Z0-9_]{0,79}$`)
	reTraceparent = regexp.MustCompile(`^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$`)
	reDeadline    = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$`)
	reSHA256Hex   = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

func stringSet(items ...string) map[string]bool {
	m := make(map[string]bool, len(items))
	for _, s := range items {
		m[s] = true
	}
	return m
}

// Decision is one case evaluation result emitted by all language CLIs.
type Decision struct {
	CaseID   string `json:"caseId"`
	Accepted bool   `json:"accepted"`
	Code     string `json:"code"`
}

// LimitsV1 mirrors $defs/limits in job-v1.schema.json.
type LimitsV1 struct {
	CPUQuotaMs       int64  `json:"cpuQuotaMs"`
	WallMs           int64  `json:"wallMs"`
	MemoryLimitBytes int64  `json:"memoryLimitBytes"`
	PidsLimit        int64  `json:"pidsLimit"`
	FsizeBytes       int64  `json:"fsizeBytes"`
	Nofile           int64  `json:"nofile"`
	Network          string `json:"network"`
	ReadonlyRootfs   *bool  `json:"readonlyRootfs,omitempty"`
}

// JobEnvelopeV1 mirrors $defs/JobEnvelopeV1.
type JobEnvelopeV1 struct {
	SchemaVersion  string    `json:"schemaVersion"`
	JobID          string    `json:"jobId"`
	RecordID       string    `json:"recordId"`
	DomainID       string    `json:"domainId"`
	AttemptID      string    `json:"attemptId"`
	Generation     int64     `json:"generation"`
	LeaseToken     string    `json:"leaseToken"`
	Sequence       int64     `json:"sequence"`
	Mode           string    `json:"mode"`
	Pillar         *string   `json:"pillar,omitempty"`
	Purpose        string    `json:"purpose"`
	RuntimeID      string    `json:"runtimeId"`
	RevisionID     string    `json:"revisionId"`
	ProblemID      *int64    `json:"problemId,omitempty"`
	Priority       *int64    `json:"priority,omitempty"`
	Traceparent    *string   `json:"traceparent,omitempty"`
	DeadlineAt     *string   `json:"deadlineAt,omitempty"`
	Limits         *LimitsV1 `json:"limits,omitempty"`
	ManifestDigest *string   `json:"manifestDigest,omitempty"`
}

// PhaseTimingsMs mirrors $defs/phaseTimingsMs.
type PhaseTimingsMs struct {
	Compile *float64 `json:"compile,omitempty"`
	Run     *float64 `json:"run,omitempty"`
	Check   *float64 `json:"check,omitempty"`
	Cleanup *float64 `json:"cleanup,omitempty"`
	Total   float64  `json:"total"`
}

// ResultEnvelopeV1 mirrors $defs/ResultEnvelopeV1.
type ResultEnvelopeV1 struct {
	SchemaVersion  string         `json:"schemaVersion"`
	JobID          string         `json:"jobId"`
	RecordID       string         `json:"recordId"`
	DomainID       *string        `json:"domainId,omitempty"`
	AttemptID      string         `json:"attemptId"`
	Generation     int64          `json:"generation"`
	LeaseToken     string         `json:"leaseToken"`
	Sequence       int64          `json:"sequence"`
	Verdict        string         `json:"verdict"`
	Lifecycle      *string        `json:"lifecycle,omitempty"`
	ReasonCode     string         `json:"reasonCode"`
	InfraErrorCode *string        `json:"infraErrorCode"`
	PhaseTimingsMs PhaseTimingsMs `json:"phaseTimingsMs"`
	TimeMs         *float64       `json:"timeMs,omitempty"`
	MemoryKiB      *float64       `json:"memoryKiB,omitempty"`
	Passed         *int64         `json:"passed,omitempty"`
	Total          *int64         `json:"total,omitempty"`
}

// DecodeAndValidateJob decodes and strictly validates a JobEnvelopeV1 against
// job-v1.schema.json plus the clock-based deadline invariant (now >= deadlineAt
// is expired). Returns (job, CodeOK) on success or (nil, canonicalCode).
func DecodeAndValidateJob(raw []byte, now time.Time) (*JobEnvelopeV1, string) {
	return DecodeAndValidateJobMaxBytes(raw, now, 0)
}

// DecodeAndValidateJobMaxBytes additionally enforces a pre-decode maxBytes
// guard on the UTF-8 byte length of raw when maxBytes > 0.
func DecodeAndValidateJobMaxBytes(raw []byte, now time.Time, maxBytes int) (*JobEnvelopeV1, string) {
	if maxBytes > 0 && len(raw) > maxBytes {
		return nil, ErrPayloadTooLarge
	}
	m, code := parseObject(raw)
	if code != CodeOK {
		return nil, code
	}
	if code := validateJobMap(m, now); code != CodeOK {
		return nil, code
	}
	return buildJobStruct(m), CodeOK
}

// ValidateResultMaxBytes validates a ResultEnvelopeV1 including infra/verdict
// separation and phaseTimingsMs total bracket consistency.
func ValidateResultMaxBytes(raw []byte, maxBytes int) (*ResultEnvelopeV1, string) {
	if maxBytes > 0 && len(raw) > maxBytes {
		return nil, ErrPayloadTooLarge
	}
	m, code := parseObject(raw)
	if code != CodeOK {
		return nil, code
	}
	if code := validateResultMap(m); code != CodeOK {
		return nil, code
	}
	return buildResultStruct(m), CodeOK
}

func rawInt64(raw json.RawMessage) int64 {
	r, _ := new(big.Rat).SetString(string(raw))
	return r.Num().Int64()
}

func rawFloat64(raw json.RawMessage) float64 {
	var f float64
	_ = json.Unmarshal(raw, &f)
	return f
}

func optString(m map[string]json.RawMessage, k string) *string {
	raw, ok := m[k]
	if !ok {
		return nil
	}
	s, ok := asJSONString(raw)
	if !ok {
		return nil
	}
	return &s
}

func buildJobStruct(m map[string]json.RawMessage) *JobEnvelopeV1 {
	j := &JobEnvelopeV1{
		JobID:      mustStr(m["jobId"]),
		RecordID:   mustStr(m["recordId"]),
		DomainID:   mustStr(m["domainId"]),
		AttemptID:  mustStr(m["attemptId"]),
		Generation: rawInt64(m["generation"]),
		LeaseToken: mustStr(m["leaseToken"]),
		Sequence:   rawInt64(m["sequence"]),
		Mode:       mustStr(m["mode"]),
		Purpose:    mustStr(m["purpose"]),
		RuntimeID:  mustStr(m["runtimeId"]),
		RevisionID: mustStr(m["revisionId"]),
	}
	j.SchemaVersion, _ = asJSONString(m["schemaVersion"])
	j.Pillar = optString(m, "pillar")
	if raw, ok := m["problemId"]; ok {
		v := rawInt64(raw)
		j.ProblemID = &v
	}
	j.Traceparent = optString(m, "traceparent")
	j.DeadlineAt = optString(m, "deadlineAt")
	j.ManifestDigest = optString(m, "manifestDigest")
	if raw, ok := m["priority"]; ok {
		v := rawInt64(raw)
		j.Priority = &v
	}
	if raw, ok := m["limits"]; ok {
		lm, _ := rawObject(raw)
		l := &LimitsV1{
			CPUQuotaMs:       rawInt64(lm["cpuQuotaMs"]),
			WallMs:           rawInt64(lm["wallMs"]),
			MemoryLimitBytes: rawInt64(lm["memoryLimitBytes"]),
			PidsLimit:        rawInt64(lm["pidsLimit"]),
			FsizeBytes:       rawInt64(lm["fsizeBytes"]),
			Nofile:           rawInt64(lm["nofile"]),
			Network:          mustStr(lm["network"]),
		}
		if rr, ok := lm["readonlyRootfs"]; ok {
			b := string(rr) == "true"
			l.ReadonlyRootfs = &b
		}
		j.Limits = l
	}
	return j
}

func buildResultStruct(m map[string]json.RawMessage) *ResultEnvelopeV1 {
	r := &ResultEnvelopeV1{
		SchemaVersion: mustStr(m["schemaVersion"]),
		JobID:         mustStr(m["jobId"]),
		RecordID:      mustStr(m["recordId"]),
		DomainID:      optString(m, "domainId"),
		AttemptID:     mustStr(m["attemptId"]),
		Generation:    rawInt64(m["generation"]),
		LeaseToken:    mustStr(m["leaseToken"]),
		Sequence:      rawInt64(m["sequence"]),
		Verdict:       mustStr(m["verdict"]),
		Lifecycle:     optString(m, "lifecycle"),
		ReasonCode:    mustStr(m["reasonCode"]),
	}
	if string(m["infraErrorCode"]) != "null" {
		ic := mustStr(m["infraErrorCode"])
		r.InfraErrorCode = &ic
	}
	tm, _ := rawObject(m["phaseTimingsMs"])
	r.PhaseTimingsMs.Total = rawFloat64(tm["total"])
	if v, ok := tm["compile"]; ok {
		f := rawFloat64(v)
		r.PhaseTimingsMs.Compile = &f
	}
	if v, ok := tm["run"]; ok {
		f := rawFloat64(v)
		r.PhaseTimingsMs.Run = &f
	}
	if v, ok := tm["check"]; ok {
		f := rawFloat64(v)
		r.PhaseTimingsMs.Check = &f
	}
	if v, ok := tm["cleanup"]; ok {
		f := rawFloat64(v)
		r.PhaseTimingsMs.Cleanup = &f
	}
	for _, pair := range []struct {
		key string
		dst **float64
	}{{"timeMs", &r.TimeMs}, {"memoryKiB", &r.MemoryKiB}} {
		if raw, ok := m[pair.key]; ok {
			f := rawFloat64(raw)
			*pair.dst = &f
		}
	}
	for _, pair := range []struct {
		key string
		dst **int64
	}{{"passed", &r.Passed}, {"total", &r.Total}} {
		if raw, ok := m[pair.key]; ok {
			v := rawInt64(raw)
			*pair.dst = &v
		}
	}
	return r
}

func mustStr(raw json.RawMessage) string {
	s, _ := asJSONString(raw)
	return s
}

// ValidateResult validates a ResultEnvelopeV1 with no extra byte-size cap.
func ValidateResult(raw []byte) (*ResultEnvelopeV1, string) {
	return ValidateResultMaxBytes(raw, 0)
}

func parseObject(raw []byte) (map[string]json.RawMessage, string) {
	if !utf8.Valid(raw) {
		return nil, ErrInvalidField
	}
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return nil, ErrInvalidField
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var m map[string]json.RawMessage
	if err := dec.Decode(&m); err != nil {
		return nil, ErrInvalidField
	}
	// Reject trailing non-whitespace tokens after the root value.
	if dec.More() {
		return nil, ErrInvalidField
	}
	if m == nil {
		return nil, ErrInvalidField
	}
	return m, CodeOK
}

func hasAll(m map[string]json.RawMessage, keys []string) bool {
	for _, k := range keys {
		if _, ok := m[k]; !ok {
			return false
		}
	}
	return true
}
