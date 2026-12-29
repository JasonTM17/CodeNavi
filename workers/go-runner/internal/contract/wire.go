package contract

import (
	"bytes"
	"encoding/json"
	"errors"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"
)

// TaggedInt64 represents a true 64-bit signed integer on the wire using the
// Phase 22 tagged form {"$int64": "<decimal>"}. job-v1 envelope fields are
// bounded JSON safe integers per schema, so $int64 is for surrounding BIGINT
// wire payloads (e.g. PostgreSQL BIGINT identity keys > 2^53-1).
type TaggedInt64 int64

var (
	reInt64Decimal  = regexp.MustCompile(`^-?(?:0|[1-9][0-9]*)$`)
	ErrInvalidInt64 = errors.New("invalid $int64 wire value")
	ErrLegacyWire   = errors.New("legacy wire enum or field rejected")
)

const (
	CanonicalCSRFErrorCode  = "CSRF_INVALID"
	CanonicalCancelState    = "canceled"
	CanonicalProblemIDField = "problemId"
)

// ValidateCanonicalCSRFErrorCode enforces canonical CSRF_INVALID (rejects legacy "CSRF").
func ValidateCanonicalCSRFErrorCode(code string) error {
	if code != CanonicalCSRFErrorCode {
		return ErrLegacyWire
	}
	return nil
}

// ValidateCanonicalCancelStatus enforces canonical "canceled" (rejects "cancelled").
func ValidateCanonicalCancelStatus(status string) error {
	if status != CanonicalCancelState {
		return ErrLegacyWire
	}
	return nil
}

// ValidateCanonicalJobWireKeys rejects legacy "pid" on job-v1 wire payloads.
func ValidateCanonicalJobWireKeys(m map[string]any) error {
	if _, hasLegacy := m["pid"]; hasLegacy {
		return ErrLegacyWire
	}
	return nil
}

// FormatInt64Tagged encodes v as compact tagged JSON {"$int64":"..."}.
func FormatInt64Tagged(v int64) string {
	return `{"$int64":"` + strconv.FormatInt(v, 10) + `"}`
}

// ParseInt64Tagged strictly decodes a single-key {"$int64": "<decimal>"} object.
// Uses strconv.ParseInt directly on the string (never float64), enforcing the
// decimal regex and exact int64 bounds.
func ParseInt64Tagged(raw []byte) (int64, error) {
	m, code := parseObject(raw)
	if code != CodeOK || len(m) != 1 {
		return 0, ErrInvalidInt64
	}
	rawVal, ok := m["$int64"]
	if !ok {
		return 0, ErrInvalidInt64
	}
	s, ok := asJSONString(rawVal)
	if !ok || !reInt64Decimal.MatchString(s) {
		return 0, ErrInvalidInt64
	}
	v, err := strconv.ParseInt(s, 10, 64)
	if err != nil {
		return 0, ErrInvalidInt64
	}
	return v, nil
}

// CheckMaxBytes is the shared pre-decode size guard: returns CodeOK when raw is
// within maxBytes (maxBytes <= 0 disables the cap), else ERR_PAYLOAD_TOO_LARGE.
func CheckMaxBytes(raw []byte, maxBytes int) string {
	if maxBytes > 0 && len(raw) > maxBytes {
		return ErrPayloadTooLarge
	}
	return CodeOK
}

// DecodeWireJSON parses JSON preserving number lexemes as json.Number so
// float64 conversion is explicit and -0.0 sign is never lost.
func DecodeWireJSON(raw []byte) (map[string]any, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var m map[string]any
	if err := dec.Decode(&m); err != nil || m == nil {
		return nil, errors.New("invalid wire JSON object")
	}
	return m, nil
}

// Float64Exact converts a decoded wire number to float64 preserving -0.0.
func Float64Exact(v any) (float64, error) {
	switch n := v.(type) {
	case json.Number:
		return n.Float64()
	case float64:
		return n, nil
	default:
		return 0, errors.New("wire value is not a number")
	}
}

// MarshalWireCanonical serializes wire values deterministically (sorted keys,
// compact, HTML unescaped) and emits negative zero as `-0.0` (never `-0` or `0`),
// matching packages/contracts/index.cjs canonicalJson convention.
func MarshalWireCanonical(v any) (string, error) {
	var b strings.Builder
	if err := appendWireCanonical(&b, v); err != nil {
		return "", err
	}
	return b.String(), nil
}

func appendWireCanonical(b *strings.Builder, v any) error {
	switch t := v.(type) {
	case nil:
		b.WriteString("null")
	case bool:
		if t {
			b.WriteString("true")
		} else {
			b.WriteString("false")
		}
	case string:
		var sb strings.Builder
		enc := json.NewEncoder(&sb)
		enc.SetEscapeHTML(false)
		if err := enc.Encode(t); err != nil {
			return err
		}
		b.WriteString(strings.TrimSuffix(sb.String(), "\n"))
	case json.Number:
		s := t.String()
		if _, err := strconv.ParseFloat(s, 64); err != nil {
			return errors.New("invalid number lexeme: " + s)
		}
		b.WriteString(s)
	case TaggedInt64:
		b.WriteString(FormatInt64Tagged(int64(t)))
	case float64:
		if math.IsNaN(t) || math.IsInf(t, 0) {
			return errors.New("non-finite float on wire")
		}
		if t == 0 && math.Signbit(t) {
			b.WriteString("-0.0")
			return nil
		}
		b.WriteString(strconv.FormatFloat(t, 'g', -1, 64))
	case map[string]any:
		keys := make([]string, 0, len(t))
		for k := range t {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		b.WriteByte('{')
		for i, k := range keys {
			if i > 0 {
				b.WriteByte(',')
			}
			if err := appendWireCanonical(b, k); err != nil {
				return err
			}
			b.WriteByte(':')
			if err := appendWireCanonical(b, t[k]); err != nil {
				return err
			}
		}
		b.WriteByte('}')
	default:
		return errors.New("unsupported wire type")
	}
	return nil
}

// WireSelfTestResult is the cross-language parity report for --self-test.
type WireSelfTestResult struct {
	Int64 struct {
		Max                 string `json:"max"`
		Min                 string `json:"min"`
		MaxRoundTrip        string `json:"maxRoundTrip"`
		MinRoundTrip        string `json:"minRoundTrip"`
		MaxMatches          bool   `json:"maxMatches"`
		MinMatches          bool   `json:"minMatches"`
		OverflowRejected    bool   `json:"overflowRejected"`
		UnderflowRejected   bool   `json:"underflowRejected"`
		LeadingZeroRejected bool   `json:"leadingZeroRejected"`
		NonStringRejected   bool   `json:"nonStringRejected"`
	} `json:"int64"`
	NegativeZero struct {
		DecodedIsNegativeZero     bool   `json:"decodedIsNegativeZero"`
		RoundTripIsNegativeZero   bool   `json:"roundTripIsNegativeZero"`
		PositiveZeroIsNotNegative bool   `json:"positiveZeroIsNotNegative"`
		DistinctFromPositiveZero  bool   `json:"distinctFromPositiveZero"`
		IsNegativeZero            bool   `json:"isNegativeZero"`
		ReserializedHasMinusSign  bool   `json:"reserializedHasMinusSign"`
		Reserialized              string `json:"reserialized"`
	} `json:"negativeZero"`
	Unicode struct {
		Input                string `json:"input"`
		RoundTrip            string `json:"roundTrip"`
		RoundTripEquals      bool   `json:"roundTripEquals"`
		CodePointCount       int    `json:"codePointCount"`
		UTF16Length          int    `json:"utf16Length"`
		AstralFirstCodePoint int    `json:"astralFirstCodePoint"`
		UTF8ByteLength       int    `json:"utf8ByteLength"`
	} `json:"unicode"`
	MaxBytes struct {
		LimitBytes        int    `json:"limitBytes"`
		PayloadBytes      int    `json:"payloadBytes"`
		SmallAccepted     bool   `json:"smallAccepted"`
		LargeRejectedCode string `json:"largeRejectedCode"`
		Rejected          bool   `json:"rejected"`
	} `json:"maxBytes"`
}

func isNegativeZero(f float64) bool {
	return f == 0 && math.Signbit(f)
}

// RunWireSelfTest executes deterministic codec probes shared by all 4 runtimes.
func RunWireSelfTest() WireSelfTestResult {
	var out WireSelfTestResult

	const maxStr = "9223372036854775807"
	const minStr = "-9223372036854775808"
	maxVal, _ := ParseInt64Tagged([]byte(`{"$int64":"` + maxStr + `"}`))
	minVal, _ := ParseInt64Tagged([]byte(`{"$int64":"` + minStr + `"}`))
	maxRT := strconv.FormatInt(maxVal, 10)
	minRT := strconv.FormatInt(minVal, 10)
	out.Int64.Max = maxStr
	out.Int64.Min = minStr
	out.Int64.MaxRoundTrip = maxRT
	out.Int64.MinRoundTrip = minRT
	out.Int64.MaxMatches = maxRT == maxStr
	out.Int64.MinMatches = minRT == minStr
	_, errOver := ParseInt64Tagged([]byte(`{"$int64":"9223372036854775808"}`))
	_, errUnder := ParseInt64Tagged([]byte(`{"$int64":"-9223372036854775809"}`))
	_, errLead := ParseInt64Tagged([]byte(`{"$int64":"01"}`))
	_, errNonStr := ParseInt64Tagged([]byte(`{"$int64":1}`))
	out.Int64.OverflowRejected = errOver != nil
	out.Int64.UnderflowRejected = errUnder != nil
	out.Int64.LeadingZeroRejected = errLead != nil
	out.Int64.NonStringRejected = errNonStr != nil

	nzMap, _ := DecodeWireJSON([]byte(`{"v": -0.0}`))
	nzVal, _ := Float64Exact(nzMap["v"])
	nzSer, _ := MarshalWireCanonical(nzMap)
	nzRTMap, _ := DecodeWireJSON([]byte(nzSer))
	nzRTVal, _ := Float64Exact(nzRTMap["v"])
	posMap, _ := DecodeWireJSON([]byte(`{"v": 0.0}`))
	posVal, _ := Float64Exact(posMap["v"])
	out.NegativeZero.DecodedIsNegativeZero = isNegativeZero(nzVal)
	out.NegativeZero.RoundTripIsNegativeZero = isNegativeZero(nzRTVal)
	out.NegativeZero.PositiveZeroIsNotNegative = !isNegativeZero(posVal)
	out.NegativeZero.DistinctFromPositiveZero = math.Float64bits(nzVal) != math.Float64bits(posVal)
	out.NegativeZero.IsNegativeZero = isNegativeZero(nzVal) && isNegativeZero(nzRTVal)
	out.NegativeZero.ReserializedHasMinusSign = strings.Contains(nzSer, "-0.0")
	out.NegativeZero.Reserialized = nzSer

	const sample = "CodeNavi 😀🚀"
	uSer, _ := MarshalWireCanonical(map[string]any{"text": sample})
	uMap, _ := DecodeWireJSON([]byte(uSer))
	uRT, _ := uMap["text"].(string)
	astralCP := 0
	for _, r := range uRT {
		if r > 0xFFFF {
			astralCP = int(r)
			break
		}
	}
	out.Unicode.Input = sample
	out.Unicode.RoundTrip = uRT
	out.Unicode.RoundTripEquals = uRT == sample
	out.Unicode.CodePointCount = utf8.RuneCountInString(uRT)
	out.Unicode.UTF16Length = len(utf16Units(uRT))
	out.Unicode.AstralFirstCodePoint = astralCP
	out.Unicode.UTF8ByteLength = len(uRT)

	limit := 32
	large := `{"probe":"` + strings.Repeat("x", 64) + `"}`
	small := `{"probe":1}`
	largeCode := CheckMaxBytes([]byte(large), limit)
	out.MaxBytes.LimitBytes = limit
	out.MaxBytes.PayloadBytes = len(large)
	out.MaxBytes.SmallAccepted = CheckMaxBytes([]byte(small), limit) == CodeOK
	out.MaxBytes.LargeRejectedCode = largeCode
	out.MaxBytes.Rejected = largeCode == ErrPayloadTooLarge

	return out
}

func utf16Units(s string) []uint16 {
	out := make([]uint16, 0, len(s))
	for _, r := range s {
		if r <= 0xFFFF {
			out = append(out, uint16(r))
		} else {
			r -= 0x10000
			out = append(out, uint16(0xD800+(r>>10)), uint16(0xDC00+(r&0x3FF)))
		}
	}
	return out
}
