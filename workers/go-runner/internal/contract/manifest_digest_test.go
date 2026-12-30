package contract

import (
	"strings"
	"testing"
	"time"
)

// V3-P1-T01 (contract half): manifestDigest is an additive OPTIONAL property on
// JobEnvelopeV1. A SHA-256 hex value is accepted and preserved; anything else is
// rejected as ERR_INVALID_FIELD (fail-closed, never silently dropped).
func TestJobEnvelopeManifestDigestOption(t *testing.T) {
	base := `{"schemaVersion":"job-v1","jobId":"01950000-0000-7000-8000-000000000101",` +
		`"recordId":"01950000-0000-7000-8000-000000000102","domainId":"system",` +
		`"attemptId":"01950000-0000-7000-8000-000000000101-a1","generation":1,` +
		`"leaseToken":"` + strings.Repeat("a", 64) + `","sequence":1,"mode":"stdin_stdout",` +
		`"purpose":"submit","runtimeId":"cpp","revisionId":"rev-1"`
	now := time.Date(2026, 12, 30, 0, 0, 0, 0, time.UTC)

	withDigest := base + `,"manifestDigest":"` + strings.Repeat("d", 64) + `"}`
	job, code := DecodeAndValidateJob([]byte(withDigest), now)
	if code != CodeOK || job == nil || job.ManifestDigest == nil || *job.ManifestDigest != strings.Repeat("d", 64) {
		t.Fatalf("valid manifestDigest must be accepted and preserved, code=%s job=%+v", code, job)
	}

	withoutDigest := base + `}`
	job, code = DecodeAndValidateJob([]byte(withoutDigest), now)
	if code != CodeOK || job == nil || job.ManifestDigest != nil {
		t.Fatalf("absent manifestDigest must stay valid and null, code=%s", code)
	}

	for _, bad := range []string{
		strings.Repeat("D", 64),             // uppercase
		strings.Repeat("d", 63),             // too short
		"sha256:" + strings.Repeat("d", 64), // prefixed form
		"",                                  // empty string
	} {
		_, code := DecodeAndValidateJob([]byte(base+`,"manifestDigest":"`+bad+`"}`), now)
		if code != ErrInvalidField {
			t.Fatalf("manifestDigest %q must be rejected with %s, got %s", bad, ErrInvalidField, code)
		}
	}

	// Non-string and null are invalid: the key is optional but, when present, typed.
	if _, code := DecodeAndValidateJob([]byte(base+`,"manifestDigest":null}`), now); code != ErrInvalidField {
		t.Fatalf("null manifestDigest must be rejected, got %s", code)
	}
	if _, code := DecodeAndValidateJob([]byte(base+`,"manifestDigest":42}`), now); code != ErrInvalidField {
		t.Fatalf("numeric manifestDigest must be rejected, got %s", code)
	}
}
