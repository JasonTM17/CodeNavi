package algorithm

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
)

func normalizeStructuredResultValue(spec *AlgorithmSpec, input any, value any) (any, error) {
	if spec.Mode == "function" {
		return ValidateTyped(value, spec.Returns, spec.Limits)
	}
	ci := input.(validatedClassInput)
	arr, ok := value.([]any)
	if !ok || len(arr) != len(ci.Operations) {
		return nil, errors.New("class result count mismatch")
	}
	methods := map[string]MethodSpec{}
	for _, m := range spec.Methods {
		methods[m.Name] = m
	}
	voidType := &TypeSpec{Scalar: "void"}
	out := make([]any, len(arr))
	for i, item := range arr {
		retType := voidType
		if i > 0 {
			m := methods[ci.Operations[i]]
			rt := m.Returns
			retType = &rt
		}
		norm, err := ValidateTyped(item, retType, spec.Limits)
		if err != nil {
			return nil, err
		}
		out[i] = norm
	}
	return out, nil
}

type DecodedStructuredResult struct {
	HasValue     bool
	Value        any
	HasArguments bool
	Arguments    []any
}

func DecodeStructuredResult(spec *AlgorithmSpec, inputVal any, actualBytes []byte) (*DecodedStructuredResult, error) {
	if err := spec.Validate(); err != nil {
		return nil, err
	}
	if spec.Mode == "stdin_stdout" {
		return nil, errors.New("structured decode requires function or class_sequence")
	}
	validatedIn, err := validateStructuredInput(spec, inputVal)
	if err != nil {
		return nil, err
	}
	parsed, err := ParseBoundedJSON(actualBytes, spec.Limits)
	if err != nil {
		return nil, err
	}
	obj, ok := parsed.(map[string]any)
	if !ok {
		return nil, errors.New("result envelope must be object")
	}
	proto, ok := obj["protocol"].(float64)
	if !ok || proto != 1 {
		return nil, errors.New("invalid protocol version")
	}
	mutKind := "none"
	if spec.Mutation != nil && spec.Mutation.Kind != "" {
		mutKind = spec.Mutation.Kind
	}
	allowed := map[string]bool{"protocol": true}
	if mutKind != "arguments" {
		allowed["value"] = true
	}
	if mutKind != "none" {
		allowed["arguments"] = true
	}
	if len(obj) != len(allowed) {
		return nil, errors.New("unexpected keys in result envelope")
	}
	for k := range obj {
		if !allowed[k] {
			return nil, errors.New("unknown key in result envelope")
		}
	}
	res := &DecodedStructuredResult{}
	if mutKind != "arguments" {
		normVal, err := normalizeStructuredResultValue(spec, validatedIn, obj["value"])
		if err != nil {
			return nil, err
		}
		res.HasValue = true
		res.Value = normVal
	}
	if mutKind != "none" {
		rawArgs, ok := obj["arguments"].([]any)
		if !ok || len(rawArgs) != len(spec.Mutation.Arguments) {
			return nil, errors.New("mutation result count mismatch")
		}
		outArgs := make([]any, len(rawArgs))
		for i, paramIdx := range spec.Mutation.Arguments {
			pt := spec.Parameters[paramIdx].Type
			norm, err := ValidateTyped(rawArgs[i], &pt, spec.Limits)
			if err != nil {
				return nil, err
			}
			outArgs[i] = norm
		}
		res.HasArguments = true
		res.Arguments = outArgs
	}
	return res, nil
}

func structuredEquivalent(a, b any, cmp StructuredComparison) bool {
	if fa, ok := a.(float64); ok {
		fb, ok2 := b.(float64)
		if !ok2 {
			return false
		}
		if fa == 0 && fb == 0 && cmp.SignedZero == "distinct" {
			return math.Signbit(fa) == math.Signbit(fb)
		}
		if cmp.Kind == "numeric" {
			tol := math.Max(cmp.Absolute, cmp.Relative*math.Max(math.Abs(fa), math.Abs(fb)))
			return math.Abs(fa-fb) <= tol
		}
		return fa == fb
	}
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	switch va := a.(type) {
	case bool:
		vb, ok := b.(bool)
		return ok && va == vb
	case string:
		vb, ok := b.(string)
		return ok && va == vb
	case []any:
		vb, ok := b.([]any)
		if !ok || len(va) != len(vb) {
			return false
		}
		for i := range va {
			if !structuredEquivalent(va[i], vb[i], cmp) {
				return false
			}
		}
		return true
	case map[string]any:
		vb, ok := b.(map[string]any)
		if !ok || len(va) != len(vb) {
			return false
		}
		for k, valA := range va {
			valB, exists := vb[k]
			if !exists || !structuredEquivalent(valA, valB, cmp) {
				return false
			}
		}
		return true
	default:
		return false
	}
}

func CheckStructured(spec *AlgorithmSpec, inputBytes, actualBytes, expectedBytes []byte) (verdict, reason string) {
	if err := spec.Validate(); err != nil {
		return "SE", "INVALID_TEST_OR_CONTRACT"
	}
	inputVal, err := ParseBoundedJSON(inputBytes, spec.Limits)
	if err != nil {
		return "SE", "INVALID_TEST_OR_CONTRACT"
	}
	validatedIn, err := validateStructuredInput(spec, inputVal)
	if err != nil {
		return "SE", "INVALID_TEST_OR_CONTRACT"
	}
	expectedVal, err := ParseBoundedJSON(expectedBytes, spec.Limits)
	if err != nil {
		return "SE", "INVALID_TEST_OR_CONTRACT"
	}
	mutKind := "none"
	if spec.Mutation != nil && spec.Mutation.Kind != "" {
		mutKind = spec.Mutation.Kind
	}
	expectedNorm := map[string]any{}
	if mutKind == "none" {
		nv, err := normalizeStructuredResultValue(spec, validatedIn, expectedVal)
		if err != nil {
			return "SE", "INVALID_TEST_OR_CONTRACT"
		}
		expectedNorm["value"] = nv
	} else {
		expObj, ok := expectedVal.(map[string]any)
		if !ok {
			return "SE", "INVALID_TEST_OR_CONTRACT"
		}
		rawArgs, ok := expObj["arguments"].([]any)
		if !ok || len(rawArgs) != len(spec.Mutation.Arguments) {
			return "SE", "INVALID_TEST_OR_CONTRACT"
		}
		normArgs := make([]any, len(rawArgs))
		for i, paramIdx := range spec.Mutation.Arguments {
			pt := spec.Parameters[paramIdx].Type
			na, err := ValidateTyped(rawArgs[i], &pt, spec.Limits)
			if err != nil {
				return "SE", "INVALID_TEST_OR_CONTRACT"
			}
			normArgs[i] = na
		}
		expectedNorm["arguments"] = normArgs
		if mutKind == "both" {
			nv, err := normalizeStructuredResultValue(spec, validatedIn, expObj["value"])
			if err != nil {
				return "SE", "INVALID_TEST_OR_CONTRACT"
			}
			expectedNorm["value"] = nv
		}
	}

	decoded, err := DecodeStructuredResult(spec, inputVal, actualBytes)
	if err != nil {
		return "WA", "INVALID_OUTPUT"
	}

	if spec.Comparison.Kind == "property" {
		if spec.Comparison.CheckerID != "pair-indices-v1" || spec.Mode != "function" || mutKind != "none" {
			return "SE", "CHECKER_CONTRACT_MISMATCH"
		}
		fnArgs, ok := validatedIn.([]any)
		if !ok || len(fnArgs) != 2 {
			return "SE", "CHECKER_CONTRACT_MISMATCH"
		}
		nums, ok1 := fnArgs[0].([]any)
		target, ok2 := fnArgs[1].(float64)
		outArr, ok3 := decoded.Value.([]any)
		if !ok1 || !ok2 || !ok3 || len(outArr) != 2 {
			return "WA", "PROPERTY_MISMATCH"
		}
		idx0f, okA := outArr[0].(float64)
		idx1f, okB := outArr[1].(float64)
		if !okA || !okB || math.Trunc(idx0f) != idx0f || math.Trunc(idx1f) != idx1f {
			return "WA", "PROPERTY_MISMATCH"
		}
		i0, i1 := int(idx0f), int(idx1f)
		if i0 < 0 || i1 < 0 || i0 >= len(nums) || i1 >= len(nums) || i0 == i1 {
			return "WA", "PROPERTY_MISMATCH"
		}
		v0, okV0 := nums[i0].(float64)
		v1, okV1 := nums[i1].(float64)
		if !okV0 || !okV1 || v0+v1 != target {
			return "WA", "PROPERTY_MISMATCH"
		}
		return "AC", "MATCH"
	}

	actualNorm := map[string]any{}
	if decoded.HasValue {
		actualNorm["value"] = decoded.Value
	}
	if decoded.HasArguments {
		actualNorm["arguments"] = decoded.Arguments
	}
	if structuredEquivalent(actualNorm, expectedNorm, spec.Comparison) {
		return "AC", "MATCH"
	}
	return "WA", "VALUE_MISMATCH"
}

// StringifyWire encodes a normalized value as compact JSON while preserving -0.0.
func StringifyWire(value any) (string, error) {
	var sb strings.Builder
	var write func(v any) error
	write = func(v any) error {
		switch x := v.(type) {
		case nil:
			sb.WriteString("null")
		case bool:
			if x {
				sb.WriteString("true")
			} else {
				sb.WriteString("false")
			}
		case float64:
			if math.IsNaN(x) || math.IsInf(x, 0) {
				return errors.New("non-finite number")
			}
			if x == 0 && math.Signbit(x) {
				sb.WriteString("-0.0")
			} else {
				sb.WriteString(strconv.FormatFloat(x, 'g', -1, 64))
			}
		case string:
			b, err := json.Marshal(x)
			if err != nil {
				return err
			}
			sb.Write(b)
		case []any:
			sb.WriteByte('[')
			for i, item := range x {
				if i > 0 {
					sb.WriteByte(',')
				}
				if err := write(item); err != nil {
					return err
				}
			}
			sb.WriteByte(']')
		case map[string]any:
			keys := make([]string, 0, len(x))
			for k := range x {
				keys = append(keys, k)
			}
			sort.Strings(keys)
			sb.WriteByte('{')
			for i, k := range keys {
				if i > 0 {
					sb.WriteByte(',')
				}
				kb, _ := json.Marshal(k)
				sb.Write(kb)
				sb.WriteByte(':')
				if err := write(x[k]); err != nil {
					return err
				}
			}
			sb.WriteByte('}')
		default:
			return fmt.Errorf("unsupported wire value type %T", v)
		}
		return nil
	}
	if err := write(value); err != nil {
		return "", err
	}
	return sb.String(), nil
}
