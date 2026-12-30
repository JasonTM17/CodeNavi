package algorithm

import (
	"encoding/json"
	"errors"
	"math"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

var (
	reCanonicalInt64 = regexp.MustCompile(`^-?(?:0|[1-9]\d*)$`)
	reJSONNumber     = regexp.MustCompile(`^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?`)
)

// ParseBoundedJSON strictly parses JSON bytes with depth/element/byte/string
// limits and rejects duplicate object keys, non-finite numbers, invalid UTF-8,
// and trailing tokens. Negative zero (-0 or -0.0) is preserved as float64(-0.0).
func ParseBoundedJSON(raw []byte, limits CodecLimits) (any, error) {
	eff, err := limits.Effective()
	if err != nil {
		return nil, err
	}
	if len(raw) > eff.MaxBytes {
		return nil, errors.New("output byte limit exceeded")
	}
	if !utf8.Valid(raw) {
		return nil, errors.New("invalid UTF-8")
	}
	p := &strictJSONParser{text: string(raw), limits: eff}
	val, err := p.readValue(0)
	if err != nil {
		return nil, err
	}
	p.skipSpace()
	if p.pos != len(p.text) {
		return nil, errors.New("extra data after JSON result")
	}
	return val, nil
}

type strictJSONParser struct {
	text     string
	pos      int
	elements int
	limits   CodecLimits
}

func (p *strictJSONParser) skipSpace() {
	for p.pos < len(p.text) {
		switch p.text[p.pos] {
		case ' ', '\t', '\r', '\n':
			p.pos++
		default:
			return
		}
	}
}

func (p *strictJSONParser) readString() (string, error) {
	if p.pos >= len(p.text) || p.text[p.pos] != '"' {
		return "", errors.New("expected JSON string")
	}
	start := p.pos
	p.pos++
	for p.pos < len(p.text) {
		c := p.text[p.pos]
		if c == '\\' {
			p.pos += 2
			continue
		}
		if c == '"' {
			p.pos++
			var s string
			if err := json.Unmarshal([]byte(p.text[start:p.pos]), &s); err != nil {
				return "", errors.New("invalid JSON string")
			}
			if len(s) > p.limits.MaxStringBytes {
				return "", errors.New("string limit exceeded")
			}
			if !utf8.ValidString(s) {
				return "", errors.New("invalid UTF-8 string")
			}
			return s, nil
		}
		if c < 0x20 {
			return "", errors.New("unescaped control character")
		}
		p.pos++
	}
	return "", errors.New("unterminated JSON string")
}

func (p *strictJSONParser) readValue(depth int) (any, error) {
	p.elements++
	if p.elements > p.limits.MaxElements || depth > p.limits.MaxDepth {
		return nil, errors.New("JSON complexity limit exceeded")
	}
	p.skipSpace()
	if p.pos >= len(p.text) {
		return nil, errors.New("unexpected end of JSON")
	}
	switch p.text[p.pos] {
	case '"':
		return p.readString()
	case '[':
		p.pos++
		p.skipSpace()
		out := []any{}
		if p.pos < len(p.text) && p.text[p.pos] == ']' {
			p.pos++
			return out, nil
		}
		for {
			item, err := p.readValue(depth + 1)
			if err != nil {
				return nil, err
			}
			out = append(out, item)
			p.skipSpace()
			if p.pos >= len(p.text) {
				return nil, errors.New("unterminated JSON array")
			}
			end := p.text[p.pos]
			p.pos++
			if end == ']' {
				return out, nil
			}
			if end != ',' {
				return nil, errors.New("invalid JSON array")
			}
		}
	case '{':
		p.pos++
		p.skipSpace()
		out := map[string]any{}
		if p.pos < len(p.text) && p.text[p.pos] == '}' {
			p.pos++
			return out, nil
		}
		for {
			p.skipSpace()
			key, err := p.readString()
			if err != nil {
				return nil, errors.New("invalid object key")
			}
			if _, exists := out[key]; exists {
				return nil, errors.New("duplicate JSON key")
			}
			p.skipSpace()
			if p.pos >= len(p.text) || p.text[p.pos] != ':' {
				return nil, errors.New("missing JSON colon")
			}
			p.pos++
			val, err := p.readValue(depth + 1)
			if err != nil {
				return nil, err
			}
			out[key] = val
			p.skipSpace()
			if p.pos >= len(p.text) {
				return nil, errors.New("unterminated JSON object")
			}
			end := p.text[p.pos]
			p.pos++
			if end == '}' {
				return out, nil
			}
			if end != ',' {
				return nil, errors.New("invalid JSON object")
			}
		}
	case 't':
		if strings.HasPrefix(p.text[p.pos:], "true") {
			p.pos += 4
			return true, nil
		}
		return nil, errors.New("invalid JSON literal")
	case 'f':
		if strings.HasPrefix(p.text[p.pos:], "false") {
			p.pos += 5
			return false, nil
		}
		return nil, errors.New("invalid JSON literal")
	case 'n':
		if strings.HasPrefix(p.text[p.pos:], "null") {
			p.pos += 4
			return nil, nil
		}
		return nil, errors.New("invalid JSON literal")
	default:
		match := reJSONNumber.FindString(p.text[p.pos:])
		if match == "" {
			return nil, errors.New("invalid JSON number")
		}
		p.pos += len(match)
		num, err := strconv.ParseFloat(match, 64)
		if err != nil || math.IsNaN(num) || math.IsInf(num, 0) {
			return nil, errors.New("non-finite JSON number")
		}
		if num == 0 && strings.HasPrefix(match, "-") {
			num = math.Copysign(0, -1)
		}
		return num, nil
	}
}
