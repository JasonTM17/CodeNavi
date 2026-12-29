package contract

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"
)

const testNowISO = "2027-01-01T00:00:00.000Z"

func testNow(t *testing.T) time.Time {
	t.Helper()
	now, err := time.Parse(time.RFC3339Nano, testNowISO)
	if err != nil {
		t.Fatal(err)
	}
	return now
}

func baseJobMap(t *testing.T) map[string]any {
	t.Helper()
	raw := `{
  "schemaVersion": "job-v1",
  "jobId": "9f8e7d6c5b4a39281706f5e4",
  "recordId": "0123456789abcdef01234567",
  "domainId": "demo",
  "attemptId": "3f2504e0-4f89-4d3a-9a0c-0305e82c3301",
  "generation": 1,
  "leaseToken": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "sequence": 0,
  "mode": "stdin_stdout",
  "pillar": "algorithm",
  "purpose": "submit",
  "runtimeId": "python",
  "revisionId": "rev-synth-0001",
  "priority": 5,
  "deadlineAt": "2027-01-01T00:05:00.000Z"
}`
	var m map[string]any
	if err := json.Unmarshal([]byte(raw), &m); err != nil {
		t.Fatal(err)
	}
	return m
}

func marshal(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestTC46CanonicalSixCasesGo(t *testing.T) {
	now := testNow(t)
	cases := []struct {
		id     string
		mutate func(map[string]any)
		accept bool
		code   string
	}{
		{"valid", func(m map[string]any) {}, true, CodeOK},
		{"bad-version", func(m map[string]any) { m["schemaVersion"] = "job-v2" }, false, ErrUnsupportedVersion},
		{"bad-deadline", func(m map[string]any) { m["deadlineAt"] = "2026-12-31T23:59:00.000Z" }, false, ErrDeadlineExpired},
		{"bad-generation", func(m map[string]any) { m["generation"] = 0 }, false, ErrInvalidGeneration},
		{"bad-mode", func(m map[string]any) { m["mode"] = "distributed_batch" }, false, ErrUnknownMode},
		{"missing-attemptId", func(m map[string]any) { delete(m, "attemptId") }, false, ErrMissingField},
	}
	for _, tc := range cases {
		m := baseJobMap(t)
		tc.mutate(m)
		job, code := DecodeAndValidateJob(marshal(t, m), now)
		if code != tc.code || (job != nil) != tc.accept {
			t.Fatalf("%s: got job=%v code=%s, want accept=%v code=%s", tc.id, job != nil, code, tc.accept, tc.code)
		}
	}
}

func TestJobStrictEdgeRules(t *testing.T) {
	now := testNow(t)
	t.Run("generation string, bool, float, max+1 rejected; 2.0 accepted", func(t *testing.T) {
		for _, bad := range []string{`"2"`, `true`, `1.5`, `null`, `9007199254740992`} {
			raw := strings.Replace(string(marshal(t, baseJobMap(t))), `"generation":1`, `"generation":`+bad, 1)
			if _, code := DecodeAndValidateJob([]byte(raw), now); code != ErrInvalidGeneration {
				t.Fatalf("generation %s: got %s want %s", bad, code, ErrInvalidGeneration)
			}
		}
		raw := strings.Replace(string(marshal(t, baseJobMap(t))), `"generation":1`, `"generation":2.0`, 1)
		if _, code := DecodeAndValidateJob([]byte(raw), now); code != CodeOK {
			t.Fatalf("generation 2.0 should be JSON Schema integer, got %s", code)
		}
	})
	t.Run("missing generation distinguished from invalid value", func(t *testing.T) {
		m := baseJobMap(t)
		delete(m, "generation")
		if _, code := DecodeAndValidateJob(marshal(t, m), now); code != ErrMissingField {
			t.Fatalf("missing generation got %s", code)
		}
	})
	t.Run("additionalProperties false and pillar-mode consistency", func(t *testing.T) {
		m := baseJobMap(t)
		m["unexpected"] = "x"
		if _, code := DecodeAndValidateJob(marshal(t, m), now); code != ErrInvalidField {
			t.Fatalf("unknown field got %s", code)
		}
		m2 := baseJobMap(t)
		m2["pillar"] = "sql"
		if _, code := DecodeAndValidateJob(marshal(t, m2), now); code != ErrInvalidField {
			t.Fatalf("pillar mismatch got %s", code)
		}
	})
	t.Run("deadline boundary now == deadlineAt is expired and format strict", func(t *testing.T) {
		m := baseJobMap(t)
		m["deadlineAt"] = testNowISO
		if _, code := DecodeAndValidateJob(marshal(t, m), now); code != ErrDeadlineExpired {
			t.Fatalf("exact deadline got %s", code)
		}
		m["deadlineAt"] = "2027-01-01T00:05:00Z" // schema requires .sssZ
		if _, code := DecodeAndValidateJob(marshal(t, m), now); code != ErrInvalidField {
			t.Fatalf("missing ms format got %s", code)
		}
	})
	t.Run("maxBytes pre-decode guard runs before parsing", func(t *testing.T) {
		raw := marshal(t, baseJobMap(t))
		if _, code := DecodeAndValidateJobMaxBytes(raw, now, len(raw)-1); code != ErrPayloadTooLarge {
			t.Fatalf("oversized valid JSON got %s", code)
		}
		if _, code := DecodeAndValidateJobMaxBytes([]byte("this is not json at all........"), now, 10); code != ErrPayloadTooLarge {
			t.Fatalf("oversized invalid JSON should still hit size guard first, got %s", code)
		}
		if _, code := DecodeAndValidateJobMaxBytes(raw, now, len(raw)); code != CodeOK {
			t.Fatalf("exact maxBytes length should pass, got %s", code)
		}
	})
}

func TestResultInfraSeparationAndTimings(t *testing.T) {
	rawValid := `{
  "schemaVersion": "job-v1",
  "jobId": "9f8e7d6c5b4a39281706f5e4",
  "recordId": "0123456789abcdef01234567",
  "attemptId": "3f2504e0-4f89-4d3a-9a0c-0305e82c3301",
  "generation": 1,
  "leaseToken": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "sequence": 2,
  "verdict": "AC",
  "reasonCode": "ALL_TESTS_MATCH",
  "infraErrorCode": null,
  "phaseTimingsMs": { "compile": 40, "run": 70, "check": 60, "cleanup": 20, "total": 100 }
}`
	if _, code := ValidateResult([]byte(rawValid)); code != CodeOK {
		t.Fatalf("overlapped phases with sum > total should pass, got %s", code)
	}
	infraCodes := []string{
		"SANDBOX_TIMEOUT", "CLEANUP_FAILED", "IMAGE_MISSING",
		"GOJUDGE_UNAVAILABLE", "SQL_WORKER_UNAVAILABLE", "CAPABILITY_UNAVAILABLE",
	}
	for _, ic := range infraCodes {
		var m map[string]any
		_ = json.Unmarshal([]byte(rawValid), &m)
		m["infraErrorCode"] = ic
		m["reasonCode"] = ic
		for _, badVerdict := range []string{"WA", "CE", "RE", "TLE", "MLE", "AC", "OLE"} {
			m["verdict"] = badVerdict
			if _, code := ValidateResult(marshal(t, m)); code != ErrInfraVerdictConflict {
				t.Fatalf("infra %s with %s got %s, want %s", ic, badVerdict, code, ErrInfraVerdictConflict)
			}
		}
		m["verdict"] = "SE"
		res, code := ValidateResult(marshal(t, m))
		if code != CodeOK || res.InfraErrorCode == nil || *res.InfraErrorCode != ic {
			t.Fatalf("infra %s with SE should pass, got %s", ic, code)
		}
	}
	var m map[string]any
	_ = json.Unmarshal([]byte(rawValid), &m)
	m["phaseTimingsMs"] = map[string]any{"run": 50, "total": 10}
	if _, code := ValidateResult(marshal(t, m)); code != ErrInvalidField {
		t.Fatalf("total < max phase got %s", code)
	}
	m["phaseTimingsMs"] = map[string]any{"run": -1, "total": 10}
	if _, code := ValidateResult(marshal(t, m)); code != ErrInvalidField {
		t.Fatalf("negative timing got %s", code)
	}
	m["phaseTimingsMs"] = map[string]any{"total": 10}
	delete(m, "infraErrorCode")
	if _, code := ValidateResult(marshal(t, m)); code != ErrMissingField {
		t.Fatalf("omitted infraErrorCode got %s", code)
	}
}

func TestWireInt64FloatZeroUnicodeAndMaxBytes(t *testing.T) {
	for _, v := range []int64{1, -1, 0, 9223372036854775807, -9223372036854775808, 9007199254740993} {
		raw := FormatInt64Tagged(v)
		got, err := ParseInt64Tagged([]byte(raw))
		if err != nil || got != v {
			t.Fatalf("int64 %d round-trip got %d err=%v", v, got, err)
		}
	}
	// Naive float64 loses precision for 2^53+1 whereas tagged string is exact.
	f := float64(9007199254740993)
	if int64(f) == 9007199254740993 {
		t.Fatal("test premise broken: float64 should round 2^53+1")
	}
	for _, bad := range []string{
		`{"$int64":"9223372036854775808"}`,
		`{"$int64":"-9223372036854775809"}`,
		`{"$int64":"01"}`,
		`{"$int64":"+1"}`,
		`{"$int64":" 1"}`,
		`{"$int64":"1.0"}`,
		`{"$int64":1}`,
		`{"$int64":"1","extra":true}`,
		`{"other":"1"}`,
	} {
		if _, err := ParseInt64Tagged([]byte(bad)); err == nil {
			t.Fatalf("expected rejection for %s", bad)
		}
	}
	st := RunWireSelfTest()
	if !st.Int64.MaxMatches || !st.Int64.MinMatches || !st.NegativeZero.IsNegativeZero ||
		!st.NegativeZero.DistinctFromPositiveZero || !st.Unicode.RoundTripEquals ||
		st.Unicode.CodePointCount != 11 || st.Unicode.UTF16Length != 13 ||
		st.Unicode.UTF8ByteLength != 17 || !st.MaxBytes.Rejected {
		b, _ := json.Marshal(st)
		t.Fatalf("wire self-test failed: %s", b)
	}
	if st.NegativeZero.Reserialized != `{"v":-0.0}` {
		t.Fatalf("reserialized negative zero = %s, want {\"v\":-0.0}", st.NegativeZero.Reserialized)
	}
}

func TestServiceAuthHMACToken(t *testing.T) {
	secret := []byte("0123456789abcdef0123456789abcdef")
	now := time.Unix(1_800_000_000, 0)
	claims := ServiceTokenClaims{
		WorkerID:         "worker-go-01",
		ProfileAllowlist: []string{"algo-python", "sysdesign"},
		IssuedAtUnix:     now.Unix() - 10,
		ExpiresAtUnix:    now.Unix() + 120,
	}
	tok, err := SignServiceToken(claims, secret)
	if err != nil {
		t.Fatal(err)
	}
	certified := []string{"algo-python"} // sysdesign NOT certified on this host
	if _, err := VerifyServiceToken(tok, secret, now, "worker-go-01", "algo-python", certified); err != nil {
		t.Fatalf("valid token rejected: %v", err)
	}
	if _, err := VerifyServiceToken(tok, secret, now, "worker-other", "algo-python", certified); !errors.Is(err, ErrAuthWorkerMismatch) {
		t.Fatalf("wrong worker: got %v", err)
	}
	if _, err := VerifyServiceToken(tok, secret, time.Unix(claims.ExpiresAtUnix, 0), "worker-go-01", "algo-python", certified); !errors.Is(err, ErrAuthTokenExpired) {
		t.Fatalf("exact expiry instant should be expired: got %v", err)
	}
	// Tampered payload: re-encode claims with another worker keeping original signature.
	parts := strings.Split(tok, ".")
	badClaims := claims
	badClaims.WorkerID = "worker-evil"
	rawEvil, _ := json.Marshal(badClaims.canonical())
	// Use base64 RawURLEncoding consistent with signer.
	tamperedTok := rawURLEncode(rawEvil) + "." + parts[1]
	if _, err := VerifyServiceToken(tamperedTok, secret, now, "worker-evil", "algo-python", certified); !errors.Is(err, ErrAuthBadSignature) {
		t.Fatalf("tampered payload: got %v", err)
	}
	tamperedSig := tok[:len(tok)-2] + "AA"
	if _, err := VerifyServiceToken(tamperedSig, secret, now, "worker-go-01", "algo-python", certified); !errors.Is(err, ErrAuthBadSignature) {
		t.Fatalf("tampered signature: got %v", err)
	}
	if _, err := VerifyServiceToken(tok, []byte("different-secret-0123456789ab"), now, "worker-go-01", "algo-python", certified); !errors.Is(err, ErrAuthBadSignature) {
		t.Fatalf("wrong secret: got %v", err)
	}
	if _, err := VerifyServiceToken(tok, secret, now, "worker-go-01", "java-heavy", certified); !errors.Is(err, ErrAuthProfileNotAllowed) {
		t.Fatalf("profile not in allowlist: got %v", err)
	}
	if _, err := VerifyServiceToken(tok, secret, now, "worker-go-01", "sysdesign", certified); !errors.Is(err, ErrAuthProfileNotCertified) {
		t.Fatalf("uncertified host profile: got %v", err)
	}
	if _, err := VerifyServiceToken("garbage", secret, now, "worker-go-01", "algo-python", certified); !errors.Is(err, ErrAuthTokenMalformed) {
		t.Fatalf("malformed token: got %v", err)
	}
	// Long TTL (> 5 min) rejected by signer and by verifier even with valid HMAC.
	longClaims := claims
	longClaims.ExpiresAtUnix = longClaims.IssuedAtUnix + 3600
	if _, err := SignServiceToken(longClaims, secret); err == nil {
		t.Fatal("signer should reject TTL > 5m")
	}
	forgedPart := rawURLEncode(mustJSON(t, longClaims.canonical()))
	macTok := signRawForTest(forgedPart, secret)
	if _, err := VerifyServiceToken(macTok, secret, now, "worker-go-01", "algo-python", certified); !errors.Is(err, ErrAuthTokenNotYetValid) {
		t.Fatalf("verifier long TTL check: got %v", err)
	}
}

func TestCanonicalWireEnumsAndProblemId(t *testing.T) {
	now := testNow(t)
	m := baseJobMap(t)
	m["problemId"] = 42
	if _, code := DecodeAndValidateJob(marshal(t, m), now); code != CodeOK {
		t.Fatalf("canonical problemId should pass, got %s", code)
	}
	delete(m, "problemId")
	m["pid"] = 42
	if _, code := DecodeAndValidateJob(marshal(t, m), now); code != ErrInvalidField {
		t.Fatalf("legacy pid should fail, got %s", code)
	}
	if err := ValidateCanonicalCSRFErrorCode("CSRF_INVALID"); err != nil {
		t.Fatalf("canonical CSRF_INVALID rejected: %v", err)
	}
	if err := ValidateCanonicalCSRFErrorCode("CSRF"); err == nil {
		t.Fatal("legacy CSRF must be rejected")
	}
	if err := ValidateCanonicalCancelStatus("canceled"); err != nil {
		t.Fatalf("canonical canceled rejected: %v", err)
	}
	if err := ValidateCanonicalCancelStatus("cancelled"); err == nil {
		t.Fatal("legacy cancelled must be rejected")
	}
	if err := ValidateCanonicalJobWireKeys(map[string]any{"problemId": 1}); err != nil {
		t.Fatalf("canonical problemId key rejected: %v", err)
	}
	if err := ValidateCanonicalJobWireKeys(map[string]any{"pid": 1}); err == nil {
		t.Fatal("legacy pid key must be rejected")
	}
}
