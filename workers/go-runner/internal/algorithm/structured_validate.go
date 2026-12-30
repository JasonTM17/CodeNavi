package algorithm

import (
	"errors"
	"fmt"
	"math"
	"strconv"
	"unicode/utf8"
)

// ValidateTyped validates and canonicalizes a parsed wire value against its declared TypeSpec.
func ValidateTyped(value any, typ *TypeSpec, limits CodecLimits) (any, error) {
	eff, err := limits.Effective()
	if err != nil {
		return nil, err
	}
	nodes := 0
	bytesUsed := 0
	var check func(v any, t *TypeSpec, depth int) (any, error)
	check = func(v any, t *TypeSpec, depth int) (any, error) {
		nodes++
		if nodes > eff.MaxElements || depth > eff.MaxDepth {
			return nil, errors.New("typed value complexity limit exceeded")
		}
		bytesUsed += 4
		if bytesUsed > eff.MaxBytes {
			return nil, errors.New("typed value byte budget exceeded")
		}
		if t.Scalar != "" {
			switch t.Scalar {
			case "null", "void":
				if v != nil {
					return nil, errors.New("expected null")
				}
				return nil, nil
			case "boolean":
				b, ok := v.(bool)
				if !ok {
					return nil, errors.New("expected boolean")
				}
				return b, nil
			case "string":
				s, ok := v.(string)
				if !ok {
					return nil, errors.New("expected string")
				}
				if len(s) > eff.MaxStringBytes || !utf8.ValidString(s) {
					return nil, errors.New("invalid string")
				}
				bytesUsed += len(s)
				if bytesUsed > eff.MaxBytes {
					return nil, errors.New("typed value byte budget exceeded")
				}
				return s, nil
			case "int32":
				f, ok := v.(float64)
				if !ok || math.Trunc(f) != f || f < -2147483648 || f > 2147483647 {
					return nil, errors.New("expected int32")
				}
				if f == 0 {
					return float64(0), nil
				}
				return f, nil
			case "float64":
				f, ok := v.(float64)
				if !ok || math.IsNaN(f) || math.IsInf(f, 0) {
					return nil, errors.New("expected finite float64")
				}
				return f, nil
			case "int64":
				obj, ok := v.(map[string]any)
				if !ok || len(obj) != 1 {
					return nil, errors.New("expected tagged int64")
				}
				rawStr, ok := obj["$int64"].(string)
				if !ok || len(rawStr) > 20 || !reCanonicalInt64.MatchString(rawStr) || rawStr == "-0" {
					return nil, errors.New("invalid int64 encoding")
				}
				parsed, err := strconv.ParseInt(rawStr, 10, 64)
				if err != nil {
					return nil, errors.New("int64 out of range")
				}
				return map[string]any{"$int64": strconv.FormatInt(parsed, 10)}, nil
			default:
				return nil, fmt.Errorf("unknown scalar type %q", t.Scalar)
			}
		}
		switch t.Kind {
		case "nullable":
			if v == nil {
				return nil, nil
			}
			return check(v, t.Value, depth+1)
		case "record":
			obj, ok := v.(map[string]any)
			if !ok || len(obj) != len(t.Fields) {
				return nil, errors.New("record fields differ")
			}
			out := make(map[string]any, len(t.Fields))
			for name, fieldType := range t.Fields {
				fv, exists := obj[name]
				if !exists {
					return nil, errors.New("record missing field")
				}
				norm, err := check(fv, fieldType, depth+1)
				if err != nil {
					return nil, err
				}
				out[name] = norm
			}
			return out, nil
		case "array", "linked_list", "binary_tree":
			arr, ok := v.([]any)
			if !ok || len(arr) > eff.MaxElements {
				return nil, errors.New("expected bounded array")
			}
			if t.Kind == "binary_tree" {
				if len(arr) == 0 {
					return []any{}, nil
				}
				if arr[0] == nil {
					return nil, errors.New("empty tree must be []")
				}
				available := 1
				out := make([]any, 0, len(arr))
				for _, item := range arr {
					if available <= 0 {
						return nil, errors.New("orphan tree node")
					}
					available--
					if item == nil {
						out = append(out, nil)
						continue
					}
					available += 2
					norm, err := check(item, t.Items, depth+1)
					if err != nil {
						return nil, err
					}
					out = append(out, norm)
				}
				for len(out) > 0 && out[len(out)-1] == nil {
					out = out[:len(out)-1]
				}
				return out, nil
			}
			out := make([]any, len(arr))
			for i, item := range arr {
				norm, err := check(item, t.Items, depth+1)
				if err != nil {
					return nil, err
				}
				out[i] = norm
			}
			return out, nil
		default:
			return nil, fmt.Errorf("unsupported compound type %q", t.Kind)
		}
	}
	return check(value, typ, 0)
}

type validatedClassInput struct {
	Operations []string
	Arguments  [][]any
}

func validateArgs(raw any, params []Parameter, limits CodecLimits) ([]any, error) {
	arr, ok := raw.([]any)
	if !ok || len(arr) != len(params) {
		return nil, errors.New("argument arity mismatch")
	}
	out := make([]any, len(params))
	for i, p := range params {
		v, err := ValidateTyped(arr[i], &p.Type, limits)
		if err != nil {
			return nil, err
		}
		out[i] = v
	}
	return out, nil
}

func validateStructuredInput(spec *AlgorithmSpec, inputVal any) (any, error) {
	eff, err := spec.Limits.Effective()
	if err != nil {
		return nil, err
	}
	if spec.Mode == "function" {
		return validateArgs(inputVal, spec.Parameters, eff)
	}
	obj, ok := inputVal.(map[string]any)
	if !ok || len(obj) != 2 {
		return nil, errors.New("invalid class_sequence input")
	}
	opsRaw, ok1 := obj["operations"].([]any)
	argsRaw, ok2 := obj["arguments"].([]any)
	if !ok1 || !ok2 || len(opsRaw) != len(argsRaw) || len(opsRaw) == 0 || len(opsRaw) > eff.MaxOperations {
		return nil, errors.New("invalid operation sequence")
	}
	methods := map[string]MethodSpec{}
	for _, m := range spec.Methods {
		methods[m.Name] = m
	}
	ops := make([]string, len(opsRaw))
	args := make([][]any, len(argsRaw))
	for i, rawOp := range opsRaw {
		name, ok := rawOp.(string)
		if !ok {
			return nil, errors.New("operation name must be string")
		}
		ops[i] = name
		if i == 0 {
			if name != spec.ClassName {
				return nil, errors.New("first operation must match className")
			}
			a, err := validateArgs(argsRaw[i], spec.ConstructorParameters, eff)
			if err != nil {
				return nil, err
			}
			args[i] = a
		} else {
			m, exists := methods[name]
			if !exists {
				return nil, fmt.Errorf("method %q is not in contract", name)
			}
			a, err := validateArgs(argsRaw[i], m.Parameters, eff)
			if err != nil {
				return nil, err
			}
			args[i] = a
		}
	}
	return validatedClassInput{Operations: ops, Arguments: args}, nil
}
