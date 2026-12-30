package algorithm

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"strings"
	"time"
)

const (
	DefaultCodecMaxDepth       = 64
	DefaultCodecMaxElements    = 100000
	DefaultCodecMaxBytes       = 1048576
	DefaultCodecMaxStringBytes = 262144
	DefaultCodecMaxOperations  = 10000
)

var (
	reIdentifier = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,63}$`)
	forbiddenIDs = map[string]bool{
		"__proto__": true, "prototype": true, "constructor": true, "eval": true, "arguments": true,
		"import": true, "export": true, "class": true, "def": true, "return": true, "delete": true,
		"new": true, "function": true, "static": true, "public": true, "private": true, "protected": true,
		"package": true, "void": true, "int": true, "long": true, "float": true, "double": true,
		"boolean": true, "null": true, "true": true, "false": true, "this": true, "super": true,
		"if": true, "else": true, "for": true, "while": true, "switch": true, "case": true,
		"break": true, "continue": true, "try": true, "catch": true, "finally": true, "throw": true,
		"throws": true, "extends": true, "implements": true, "interface": true, "enum": true,
		"await": true, "async": true, "yield": true, "var": true, "let": true, "const": true,
		"with": true, "using": true, "namespace": true, "template": true, "operator": true, "sizeof": true,
	}
	scalarTypes = map[string]bool{
		"boolean": true, "int32": true, "int64": true, "float64": true,
		"string": true, "null": true, "void": true,
	}
)

type CodecLimits struct {
	MaxDepth       int `json:"maxDepth,omitempty"`
	MaxElements    int `json:"maxElements,omitempty"`
	MaxBytes       int `json:"maxBytes,omitempty"`
	MaxStringBytes int `json:"maxStringBytes,omitempty"`
	MaxOperations  int `json:"maxOperations,omitempty"`
}

func (l CodecLimits) Effective() (CodecLimits, error) {
	out := CodecLimits{
		MaxDepth:       DefaultCodecMaxDepth,
		MaxElements:    DefaultCodecMaxElements,
		MaxBytes:       DefaultCodecMaxBytes,
		MaxStringBytes: DefaultCodecMaxStringBytes,
		MaxOperations:  DefaultCodecMaxOperations,
	}
	if l.MaxDepth != 0 {
		if l.MaxDepth < 1 || l.MaxDepth > DefaultCodecMaxDepth {
			return out, fmt.Errorf("invalid codec limit maxDepth")
		}
		out.MaxDepth = l.MaxDepth
	}
	if l.MaxElements != 0 {
		if l.MaxElements < 1 || l.MaxElements > DefaultCodecMaxElements {
			return out, fmt.Errorf("invalid codec limit maxElements")
		}
		out.MaxElements = l.MaxElements
	}
	if l.MaxBytes != 0 {
		if l.MaxBytes < 1 || l.MaxBytes > DefaultCodecMaxBytes {
			return out, fmt.Errorf("invalid codec limit maxBytes")
		}
		out.MaxBytes = l.MaxBytes
	}
	if l.MaxStringBytes != 0 {
		if l.MaxStringBytes < 1 || l.MaxStringBytes > DefaultCodecMaxStringBytes {
			return out, fmt.Errorf("invalid codec limit maxStringBytes")
		}
		out.MaxStringBytes = l.MaxStringBytes
	}
	if l.MaxOperations != 0 {
		if l.MaxOperations < 1 || l.MaxOperations > DefaultCodecMaxOperations {
			return out, fmt.Errorf("invalid codec limit maxOperations")
		}
		out.MaxOperations = l.MaxOperations
	}
	return out, nil
}

// TypeSpec represents either a scalar type string ("int32", "void", ...)
// or a compound type object ({kind: "array"|"nullable"|"linked_list"|"binary_tree"|"record", ...}).
type TypeSpec struct {
	Scalar string
	Kind   string
	Items  *TypeSpec
	Value  *TypeSpec
	Fields map[string]*TypeSpec
	Raw    json.RawMessage
}

func (t *TypeSpec) UnmarshalJSON(data []byte) error {
	trimmed := strings.TrimSpace(string(data))
	if trimmed == "" {
		return errors.New("empty type spec")
	}
	t.Raw = append([]byte(nil), data...)
	if trimmed[0] == '"' {
		var s string
		if err := json.Unmarshal(data, &s); err != nil {
			return err
		}
		t.Scalar = s
		return nil
	}
	var obj map[string]json.RawMessage
	if err := json.Unmarshal(data, &obj); err != nil {
		return err
	}
	rawKind, ok := obj["kind"]
	if !ok {
		return errors.New("compound type missing kind")
	}
	if err := json.Unmarshal(rawKind, &t.Kind); err != nil {
		return err
	}
	switch t.Kind {
	case "nullable":
		if len(obj) != 2 {
			return errors.New("nullable type has unexpected keys")
		}
		v, ok := obj["value"]
		if !ok {
			return errors.New("nullable type missing value")
		}
		var child TypeSpec
		if err := json.Unmarshal(v, &child); err != nil {
			return err
		}
		t.Value = &child
	case "array", "linked_list", "binary_tree":
		if len(obj) != 2 {
			return fmt.Errorf("%s type has unexpected keys", t.Kind)
		}
		it, ok := obj["items"]
		if !ok {
			return fmt.Errorf("%s type missing items", t.Kind)
		}
		var child TypeSpec
		if err := json.Unmarshal(it, &child); err != nil {
			return err
		}
		t.Items = &child
	case "record":
		if len(obj) != 2 {
			return errors.New("record type has unexpected keys")
		}
		f, ok := obj["fields"]
		if !ok {
			return errors.New("record type missing fields")
		}
		var fieldMap map[string]*TypeSpec
		if err := json.Unmarshal(f, &fieldMap); err != nil {
			return err
		}
		t.Fields = fieldMap
	default:
		return fmt.Errorf("unsupported compound type %q", t.Kind)
	}
	return nil
}

func (t TypeSpec) MarshalJSON() ([]byte, error) {
	if len(t.Raw) > 0 {
		return t.Raw, nil
	}
	if t.Scalar != "" {
		return json.Marshal(t.Scalar)
	}
	switch t.Kind {
	case "nullable":
		return json.Marshal(map[string]any{"kind": "nullable", "value": t.Value})
	case "array", "linked_list", "binary_tree":
		return json.Marshal(map[string]any{"kind": t.Kind, "items": t.Items})
	case "record":
		return json.Marshal(map[string]any{"kind": "record", "fields": t.Fields})
	default:
		return nil, fmt.Errorf("invalid type spec")
	}
}

func (t *TypeSpec) IsVoid() bool { return t != nil && t.Scalar == "void" }

func (t *TypeSpec) CanonicalKey() string {
	b, _ := json.Marshal(t)
	return string(b)
}

type Parameter struct {
	Name string   `json:"name"`
	Type TypeSpec `json:"type"`
}

type Invocation struct {
	Kind         string `json:"kind"`
	FunctionName string `json:"functionName,omitempty"`
	ClassName    string `json:"className,omitempty"`
	MethodName   string `json:"methodName,omitempty"`
	Static       bool   `json:"static,omitempty"`
}

type MethodSpec struct {
	Name       string      `json:"name"`
	Parameters []Parameter `json:"parameters"`
	Returns    TypeSpec    `json:"returns"`
}

type MutationSpec struct {
	Kind      string `json:"kind"`
	Arguments []int  `json:"arguments"`
}

type StructuredComparison struct {
	Kind       string  `json:"kind"`
	Absolute   float64 `json:"absolute,omitempty"`
	Relative   float64 `json:"relative,omitempty"`
	SignedZero string  `json:"signedZero,omitempty"`
	CheckerID  string  `json:"checkerId,omitempty"`
}

type AlgorithmSpec struct {
	Version               int                  `json:"version"`
	Mode                  string               `json:"mode"`
	Invocation            *Invocation          `json:"invocation,omitempty"`
	Parameters            []Parameter          `json:"parameters,omitempty"`
	Returns               *TypeSpec            `json:"returns,omitempty"`
	ClassName             string               `json:"className,omitempty"`
	ConstructorParameters []Parameter          `json:"constructorParameters,omitempty"`
	Methods               []MethodSpec         `json:"methods,omitempty"`
	Mutation              *MutationSpec        `json:"mutation,omitempty"`
	Comparison            StructuredComparison `json:"comparison"`
	Limits                CodecLimits          `json:"limits,omitempty"`
	Raw                   json.RawMessage      `json:"-"`
}

type StructuredTestcase struct {
	ID       string          `json:"id"`
	Input    json.RawMessage `json:"input"`
	Expected json.RawMessage `json:"expected"`
	Hidden   bool            `json:"hidden"`
}

type StructuredJobSpec struct {
	JobID          string
	RuntimeID      string
	Source         string
	Spec           AlgorithmSpec
	Testcases      []StructuredTestcase
	MaxOutputBytes int64
	WallTimeout    time.Duration
	CompileTimeout time.Duration
	MaxSourceBytes int
	CustomRun      bool
	CustomInput    string
}

func validateIdentifier(v string) error {
	if !reIdentifier.MatchString(v) || strings.HasPrefix(v, "__") || forbiddenIDs[v] {
		return fmt.Errorf("invalid or reserved identifier %q", v)
	}
	return nil
}

func validateTypeSpec(t *TypeSpec, depth int, allowVoid bool) error {
	if t == nil {
		return errors.New("nil type spec")
	}
	if depth > 16 {
		return errors.New("type nesting exceeds 16")
	}
	if t.Scalar != "" {
		if !scalarTypes[t.Scalar] || (t.Scalar == "void" && !allowVoid) {
			return fmt.Errorf("unsupported scalar type %q", t.Scalar)
		}
		return nil
	}
	switch t.Kind {
	case "nullable":
		return validateTypeSpec(t.Value, depth+1, false)
	case "array", "linked_list", "binary_tree":
		if err := validateTypeSpec(t.Items, depth+1, false); err != nil {
			return err
		}
		if t.Kind != "array" && (t.Items.Scalar == "null" || t.Items.Kind == "nullable") {
			return errors.New("node values cannot be nullable")
		}
		return nil
	case "record":
		if len(t.Fields) > 128 {
			return errors.New("too many record fields")
		}
		for name, child := range t.Fields {
			if err := validateIdentifier(name); err != nil {
				return err
			}
			if err := validateTypeSpec(child, depth+1, false); err != nil {
				return err
			}
		}
		return nil
	default:
		return fmt.Errorf("unsupported compound type %q", t.Kind)
	}
}

func validateParameters(params []Parameter) error {
	if len(params) > 64 {
		return errors.New("too many parameters")
	}
	seen := map[string]bool{}
	for _, p := range params {
		if err := validateIdentifier(p.Name); err != nil {
			return err
		}
		if err := validateTypeSpec(&p.Type, 0, false); err != nil {
			return err
		}
		if seen[p.Name] {
			return fmt.Errorf("duplicate parameter %q", p.Name)
		}
		seen[p.Name] = true
	}
	return nil
}

func ValidateAlgorithmSpec(raw json.RawMessage) (*AlgorithmSpec, error) {
	if len(raw) == 0 {
		return nil, errors.New("missing algorithm contract")
	}
	var spec AlgorithmSpec
	if err := json.Unmarshal(raw, &spec); err != nil {
		return nil, fmt.Errorf("invalid algorithm contract JSON: %w", err)
	}
	spec.Raw = append([]byte(nil), raw...)
	if err := spec.Validate(); err != nil {
		return nil, err
	}
	return &spec, nil
}

func (s *AlgorithmSpec) Validate() error {
	if s.Version != 1 {
		return fmt.Errorf("unsupported algorithm version %d", s.Version)
	}
	if _, err := s.Limits.Effective(); err != nil {
		return err
	}
	switch s.Comparison.Kind {
	case "exact", "tokens", "numeric", "property":
	default:
		return fmt.Errorf("unsupported comparator %q", s.Comparison.Kind)
	}
	if s.Comparison.Kind == "numeric" {
		if math.IsNaN(s.Comparison.Absolute) || math.IsInf(s.Comparison.Absolute, 0) ||
			math.IsNaN(s.Comparison.Relative) || math.IsInf(s.Comparison.Relative, 0) ||
			s.Comparison.Absolute < 0 || s.Comparison.Absolute > 1 ||
			s.Comparison.Relative < 0 || s.Comparison.Relative > 1 {
			return errors.New("invalid numeric tolerance")
		}
		if s.Comparison.SignedZero != "" && s.Comparison.SignedZero != "equal" && s.Comparison.SignedZero != "distinct" {
			return errors.New("invalid signedZero policy")
		}
	}
	if s.Comparison.Kind == "property" && s.Comparison.CheckerID != "pair-indices-v1" {
		return fmt.Errorf("unknown trusted property checker %q", s.Comparison.CheckerID)
	}

	switch s.Mode {
	case "stdin_stdout":
		if s.Comparison.Kind != "exact" && s.Comparison.Kind != "tokens" && s.Comparison.Kind != "numeric" {
			return fmt.Errorf("unsupported stdio comparator %q", s.Comparison.Kind)
		}
		return nil
	case "function":
		if s.Comparison.Kind == "tokens" {
			return errors.New("tokens comparison is only valid for stdin_stdout")
		}
		if s.ClassName != "" || len(s.ConstructorParameters) > 0 || len(s.Methods) > 0 {
			return errors.New("class fields are invalid for function mode")
		}
		if err := validateParameters(s.Parameters); err != nil {
			return err
		}
		if err := validateTypeSpec(s.Returns, 0, true); err != nil {
			return err
		}
		if s.Invocation == nil {
			return errors.New("function mode requires invocation")
		}
		switch s.Invocation.Kind {
		case "function":
			if err := validateIdentifier(s.Invocation.FunctionName); err != nil {
				return err
			}
		case "method":
			if err := validateIdentifier(s.Invocation.ClassName); err != nil {
				return err
			}
			if err := validateIdentifier(s.Invocation.MethodName); err != nil {
				return err
			}
		default:
			return fmt.Errorf("unsupported invocation kind %q", s.Invocation.Kind)
		}
		if s.Mutation != nil {
			switch s.Mutation.Kind {
			case "none":
				if len(s.Mutation.Arguments) > 0 {
					return errors.New("mutation none cannot select arguments")
				}
			case "arguments", "both":
				if len(s.Mutation.Arguments) == 0 {
					return errors.New("mutation must select arguments")
				}
				seen := map[int]bool{}
				for _, idx := range s.Mutation.Arguments {
					if idx < 0 || idx >= len(s.Parameters) || seen[idx] {
						return errors.New("invalid mutation argument index")
					}
					seen[idx] = true
				}
			default:
				return fmt.Errorf("invalid mutation kind %q", s.Mutation.Kind)
			}
		}
		return nil
	case "class_sequence":
		if s.Comparison.Kind == "tokens" {
			return errors.New("tokens comparison is only valid for stdin_stdout")
		}
		if s.Invocation != nil || len(s.Parameters) > 0 || s.Returns != nil || s.Mutation != nil {
			return errors.New("function fields are invalid for class_sequence mode")
		}
		if err := validateIdentifier(s.ClassName); err != nil {
			return err
		}
		if err := validateParameters(s.ConstructorParameters); err != nil {
			return err
		}
		if len(s.Methods) == 0 || len(s.Methods) > 64 {
			return errors.New("class_sequence requires 1..64 methods")
		}
		seen := map[string]bool{}
		for _, m := range s.Methods {
			if err := validateIdentifier(m.Name); err != nil {
				return err
			}
			if m.Name == s.ClassName || seen[m.Name] {
				return fmt.Errorf("duplicate method or constructor name %q", m.Name)
			}
			seen[m.Name] = true
			if err := validateParameters(m.Parameters); err != nil {
				return err
			}
			if err := validateTypeSpec(&m.Returns, 0, true); err != nil {
				return err
			}
		}
		return nil
	default:
		return fmt.Errorf("unsupported algorithm mode %q", s.Mode)
	}
}
