package algorithm

import (
	"math"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

func redactCompileStderr(stderr, ws, root string) string {
	const maxLen = 2048
	s := strings.ReplaceAll(stderr, "\r\n", "\n")
	if ws != "" {
		s = strings.ReplaceAll(s, ws, "<workspace>")
		s = strings.ReplaceAll(s, filepath.ToSlash(ws), "<workspace>")
	}
	if root != "" {
		s = strings.ReplaceAll(s, root, "<root>")
		s = strings.ReplaceAll(s, filepath.ToSlash(root), "<root>")
	}
	s = strings.TrimSpace(s)
	if len(s) > maxLen {
		return s[:maxLen]
	}
	return s
}

func boundedActual(s string) string {
	const limit = 256
	if len(s) <= limit {
		return s
	}
	return s[:limit]
}

// boundedCustom keeps the learner-visible custom-run output bounded for the
// public result envelope (stdout/stderr are never re-injected into scoring).
func boundedCustom(s string) string {
	const limit = 8192
	if len(s) <= limit {
		return s
	}
	return s[:limit]
}

// memoryExhaustionSignatures are the exact stderr markers emitted by an
// approved runtime when a heap/allocator budget is exhausted. Anything else is
// reported as RE so an ordinary crash can never be excused as MLE.
var memoryExhaustionSignatures = []string{
	"java.lang.OutOfMemoryError",
	"std::bad_alloc",
	"MemoryError",
	"Cannot allocate memory",
	"JavaScript heap out of memory",
}

func exhaustedMemory(stderr string) bool {
	for _, sig := range memoryExhaustionSignatures {
		if strings.Contains(stderr, sig) {
			return true
		}
	}
	return false
}

var numericTokenRE = regexp.MustCompile(`^[-+]?([0-9]+(\.[0-9]*)?|\.[0-9]+)([eE][-+]?[0-9]+)?$`)

func jsRound3(n float64) float64 {
	if math.IsNaN(n) || math.IsInf(n, 0) {
		return 0
	}
	r := math.Floor(n*1000+0.5) / 1000
	if r == 0 {
		return 0
	}
	return r
}

func numericEquivalent(a, b float64, cmp Comparison) bool {
	if a == 0 && b == 0 && cmp.SignedZero == "distinct" {
		return math.Signbit(a) == math.Signbit(b)
	}
	abs := cmp.Absolute
	rel := cmp.Relative
	tol := math.Max(abs, rel*math.Max(math.Abs(a), math.Abs(b)))
	return math.Abs(a-b) <= tol
}

func CompareStdout(actual, expected string, cmp Comparison) (verdict, reason string) {
	switch cmp.Kind {
	case "exact":
		if actual == expected {
			return "AC", "MATCH"
		}
		return "WA", "TEXT_MISMATCH"
	case "tokens":
		actualFields := strings.Fields(actual)
		expectedFields := strings.Fields(expected)
		if len(actualFields) != len(expectedFields) {
			return "WA", "TOKEN_COUNT_MISMATCH"
		}
		for i := range actualFields {
			if actualFields[i] != expectedFields[i] {
				return "WA", "TOKEN_MISMATCH"
			}
		}
		return "AC", "MATCH"
	case "numeric":
		actualFields := strings.Fields(actual)
		expectedFields := strings.Fields(expected)
		if len(actualFields) != len(expectedFields) {
			return "WA", "TOKEN_COUNT_MISMATCH"
		}
		for _, v := range expectedFields {
			if !numericTokenRE.MatchString(v) {
				return "SE", "INVALID_EXPECTED_NUMBER"
			}
			f, err := strconv.ParseFloat(v, 64)
			if err != nil || math.IsNaN(f) || math.IsInf(f, 0) {
				return "SE", "INVALID_EXPECTED_NUMBER"
			}
		}
		for i := range expectedFields {
			if !numericTokenRE.MatchString(actualFields[i]) {
				return "WA", "TOKEN_MISMATCH"
			}
			a, errA := strconv.ParseFloat(actualFields[i], 64)
			b, errB := strconv.ParseFloat(expectedFields[i], 64)
			if errA != nil || errB != nil || math.IsNaN(a) || math.IsInf(a, 0) {
				return "WA", "TOKEN_MISMATCH"
			}
			if !numericEquivalent(a, b, cmp) {
				return "WA", "TOKEN_MISMATCH"
			}
		}
		return "AC", "MATCH"
	case "bag":
		actualFields := strings.Fields(actual)
		expectedFields := strings.Fields(expected)
		if len(actualFields) != len(expectedFields) {
			return "WA", "TOKEN_COUNT_MISMATCH"
		}
		counts := make(map[string]int, len(expectedFields))
		for _, v := range expectedFields {
			counts[v]++
		}
		for _, v := range actualFields {
			if counts[v] == 0 {
				return "WA", "TOKEN_MISMATCH"
			}
			counts[v]--
		}
		return "AC", "MATCH"
	default:
		return "SE", "UNSUPPORTED_COMPARATOR"
	}
}
