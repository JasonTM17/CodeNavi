package contract

import (
	"bytes"
	"encoding/json"
	"math"
	"math/big"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

func noExtra(m map[string]json.RawMessage, allowed map[string]bool) bool {
	for k := range m {
		if !allowed[k] {
			return false
		}
	}
	return true
}

// isJSONInteger enforces JSON Schema Draft 2020-12 integer semantics:
// 2 and 2.0 (and 1e0) are integers; "2", true, null, 1.5 are not.
// Bounds are checked with exact rational arithmetic (no float64 rounding).
func isJSONInteger(raw json.RawMessage, min, max int64) bool {
	s := string(raw)
	if s == "" {
		return false
	}
	// First byte must start a JSON number (not string, bool, null, object, array).
	if (s[0] < '0' || s[0] > '9') && s[0] != '-' {
		return false
	}
	r, ok := new(big.Rat).SetString(s)
	if !ok || !r.IsInt() {
		return false
	}
	n := r.Num()
	if n.BitLen() > 63 {
		return false
	}
	v := n.Int64()
	return v >= min && v <= max
}

func asJSONString(raw json.RawMessage) (string, bool) {
	if len(raw) == 0 || raw[0] != '"' {
		return "", false
	}
	var s string
	if err := json.Unmarshal(raw, &s); err != nil {
		return "", false
	}
	return s, true
}

func isNonNegativeMs(raw json.RawMessage) bool {
	s := string(raw)
	if s == "" || ((s[0] < '0' || s[0] > '9') && s[0] != '-') {
		return false
	}
	r, ok := new(big.Rat).SetString(s)
	if !ok {
		return false
	}
	if r.Sign() < 0 {
		return false
	}
	maxRat := new(big.Rat).SetInt64(MaxSafeInt)
	return r.Cmp(maxRat) <= 0
}

func validIDString(raw json.RawMessage, minLen, maxLen int, re *regexp.Regexp) bool {
	s, ok := asJSONString(raw)
	if !ok {
		return false
	}
	n := utf8.RuneCountInString(s)
	return n >= minLen && n <= maxLen && re.MatchString(s)
}

func parseDeadline(s string) (time.Time, bool) {
	if !reDeadline.MatchString(s) {
		return time.Time{}, false
	}
	t, err := time.Parse("2006-01-02T15:04:05.000Z", s)
	if err != nil {
		return time.Time{}, false
	}
	return t, true
}

func validateJobMap(m map[string]json.RawMessage, now time.Time) string {
	if !hasAll(m, jobRequired) {
		return ErrMissingField
	}
	sv, ok := asJSONString(m["schemaVersion"])
	if !ok || sv != SchemaVersionV1 {
		return ErrUnsupportedVersion
	}
	if !isJSONInteger(m["generation"], 1, MaxSafeInt) {
		return ErrInvalidGeneration
	}
	mode, ok := asJSONString(m["mode"])
	if !ok || !modes[mode] {
		return ErrUnknownMode
	}
	if raw, present := m["deadlineAt"]; present {
		ds, ok := asJSONString(raw)
		if !ok {
			return ErrInvalidField
		}
		dl, valid := parseDeadline(ds)
		if !valid {
			return ErrInvalidField
		}
		if !now.Before(dl) { // now >= deadlineAt -> expired
			return ErrDeadlineExpired
		}
	}
	if raw, present := m["manifestDigest"]; present {
		md, ok := asJSONString(raw)
		if !ok || !reSHA256Hex.MatchString(md) {
			return ErrInvalidField
		}
	}
	if !noExtra(m, jobAllowed) {
		return ErrInvalidField
	}
	if !validIDString(m["jobId"], 24, 36, reJobID) ||
		!validIDString(m["recordId"], 24, 36, reJobID) ||
		!validIDString(m["domainId"], 1, 160, reDomainID) ||
		!validIDString(m["attemptId"], 16, 128, reAttemptID) ||
		!validIDString(m["leaseToken"], 32, 256, reLeaseToken) {
		return ErrInvalidField
	}
	if !isJSONInteger(m["sequence"], 0, MaxSafeInt) {
		return ErrInvalidField
	}
	if p, ok := asJSONString(m["purpose"]); !ok || !purposes[p] {
		return ErrInvalidField
	}
	if rt, ok := asJSONString(m["runtimeId"]); !ok || !runtimes[rt] {
		return ErrInvalidField
	}
	if !validIDString(m["revisionId"], 1, 128, reAttemptID) {
		return ErrInvalidField
	}
	if raw, present := m["pillar"]; present {
		p, ok := asJSONString(raw)
		if !ok || !pillars[p] || p != modePillar[mode] {
			return ErrInvalidField
		}
	}
	if raw, present := m["problemId"]; present {
		if !isJSONInteger(raw, 1, MaxSafeInt) {
			return ErrInvalidField
		}
	}
	if raw, present := m["priority"]; present {
		valid := false
		for _, pv := range []int64{1, 5, 10, 50} {
			if isJSONInteger(raw, pv, pv) {
				valid = true
				break
			}
		}
		if !valid {
			return ErrInvalidField
		}
	}
	if raw, present := m["traceparent"]; present {
		tp, ok := asJSONString(raw)
		if !ok || !reTraceparent.MatchString(tp) {
			return ErrInvalidField
		}
	}
	if raw, present := m["limits"]; present {
		lm, ok := rawObject(raw)
		if !ok || !hasAll(lm, limitsRequired) || !noExtra(lm, limitsAllowed) {
			return ErrInvalidField
		}
		for _, k := range []string{"cpuQuotaMs", "wallMs", "memoryLimitBytes", "pidsLimit", "fsizeBytes", "nofile"} {
			if !isJSONInteger(lm[k], 1, MaxSafeInt) {
				return ErrInvalidField
			}
		}
		if n, ok := asJSONString(lm["network"]); !ok || n != "none" {
			return ErrInvalidField
		}
		if rr, present := lm["readonlyRootfs"]; present {
			s := strings.TrimSpace(string(rr))
			if s != "true" && s != "false" {
				return ErrInvalidField
			}
		}
	}
	return CodeOK
}

func rawObject(raw json.RawMessage) (map[string]json.RawMessage, bool) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return nil, false
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var m map[string]json.RawMessage
	if err := dec.Decode(&m); err != nil || m == nil {
		return nil, false
	}
	return m, true
}

func validateResultMap(m map[string]json.RawMessage) string {
	if !hasAll(m, resultRequired) {
		return ErrMissingField
	}
	sv, ok := asJSONString(m["schemaVersion"])
	if !ok || sv != SchemaVersionV1 {
		return ErrUnsupportedVersion
	}
	if !isJSONInteger(m["generation"], 1, MaxSafeInt) {
		return ErrInvalidGeneration
	}
	infraRaw := m["infraErrorCode"]
	infraIsNull := strings.TrimSpace(string(infraRaw)) == "null"
	if !infraIsNull {
		v, ok := asJSONString(m["verdict"])
		if !ok || v != "SE" {
			return ErrInfraVerdictConflict
		}
	}
	if !noExtra(m, resultAllowed) {
		return ErrInvalidField
	}
	if !validIDString(m["jobId"], 24, 36, reJobID) ||
		!validIDString(m["recordId"], 24, 36, reJobID) ||
		!validIDString(m["attemptId"], 16, 128, reAttemptID) ||
		!validIDString(m["leaseToken"], 32, 256, reLeaseToken) {
		return ErrInvalidField
	}
	if raw, present := m["domainId"]; present {
		if !validIDString(raw, 1, 160, reDomainID) {
			return ErrInvalidField
		}
	}
	if !isJSONInteger(m["sequence"], 0, MaxSafeInt) {
		return ErrInvalidField
	}
	v, ok := asJSONString(m["verdict"])
	if !ok || !verdicts[v] {
		return ErrInvalidField
	}
	if raw, present := m["lifecycle"]; present {
		lc, ok := asJSONString(raw)
		if !ok || !lifecycles[lc] {
			return ErrInvalidField
		}
	}
	if rc, ok := asJSONString(m["reasonCode"]); !ok || !reReasonCode.MatchString(rc) {
		return ErrInvalidField
	}
	if !infraIsNull {
		ic, ok := asJSONString(infraRaw)
		if !ok || !infraErrorCodes[ic] {
			return ErrInvalidField
		}
	}
	tm, ok := rawObject(m["phaseTimingsMs"])
	if !ok {
		return ErrInvalidField
	}
	if _, hasTotal := tm["total"]; !hasTotal {
		return ErrInvalidField
	}
	if !noExtra(tm, timingsAllowed) {
		return ErrInvalidField
	}
	for _, k := range []string{"compile", "run", "check", "cleanup", "total"} {
		if raw, present := tm[k]; present {
			if !isNonNegativeMs(raw) {
				return ErrInvalidField
			}
		}
	}
	var totalF float64
	_ = json.Unmarshal(tm["total"], &totalF)
	if math.IsNaN(totalF) || math.IsInf(totalF, 0) {
		return ErrInvalidField
	}
	for _, ph := range timingPhases {
		if raw, present := tm[ph]; present {
			var f float64
			if err := json.Unmarshal(raw, &f); err != nil || f > totalF {
				return ErrInvalidField
			}
		}
	}
	for _, k := range []string{"timeMs", "memoryKiB"} {
		if raw, present := m[k]; present {
			if !isNonNegativeMs(raw) {
				return ErrInvalidField
			}
		}
	}
	for _, k := range []string{"passed", "total"} {
		if raw, present := m[k]; present {
			if !isJSONInteger(raw, 0, MaxSafeInt) {
				return ErrInvalidField
			}
		}
	}
	return CodeOK
}
