package algorithm

import (
	"context"
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestTypedHarness(t *testing.T) {
	runner, err := NewRunner(t.TempDir())
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}

	t.Run("codec preserves int64, Unicode, -0.0, nested arrays, null, void and rejects duplicate keys", func(t *testing.T) {
		val, err := ParseBoundedJSON([]byte(`-0.0`), CodecLimits{})
		if err != nil {
			t.Fatalf("parse -0.0: %v", err)
		}
		f, ok := val.(float64)
		if !ok || !math.Signbit(f) {
			t.Fatalf("expected negative zero, got %v", val)
		}
		wire, err := StringifyWire(f)
		if err != nil || wire != "-0.0" {
			t.Fatalf("expected -0.0 wire, got %q err=%v", wire, err)
		}

		// Duplicate object key must fail closed
		if _, err := ParseBoundedJSON([]byte(`{"a":1,"a":2}`), CodecLimits{}); err == nil {
			t.Fatal("duplicate JSON key must be rejected")
		}

		// Paired UTF-16 surrogates decode, while lone high/low surrogates and
		// escaped-backslash literals follow the TS codec contract.
		if _, err := ParseBoundedJSON([]byte(`"\ud83d\ude00"`), CodecLimits{}); err != nil {
			t.Fatalf("paired surrogate must decode: %v", err)
		}
		for _, bad := range []string{`"\ud800"`, `"\udc00"`, `"\ud800\ud800"`, `{"a":"x\udc00"}`} {
			if _, err := ParseBoundedJSON([]byte(bad), CodecLimits{}); err == nil {
				t.Fatalf("unpaired surrogate %s must be rejected", bad)
			}
		}
		if got, err := ParseBoundedJSON([]byte(`"\\ud800"`), CodecLimits{}); err != nil || got != `\ud800` {
			t.Fatalf("escaped backslash-u must stay a literal, got %#v err=%v", got, err)
		}

		// int64 tagged encoding
		i64Type := &TypeSpec{Scalar: "int64"}
		parsedI64, _ := ParseBoundedJSON([]byte(`{"$int64":"9007199254740993"}`), CodecLimits{})
		normI64, err := ValidateTyped(parsedI64, i64Type, CodecLimits{})
		if err != nil {
			t.Fatalf("valid int64 failed: %v", err)
		}
		if normI64.(map[string]any)["$int64"] != "9007199254740993" {
			t.Fatalf("int64 precision lost: %+v", normI64)
		}

		// Unicode string
		strType := &TypeSpec{Scalar: "string"}
		parsedUni, _ := ParseBoundedJSON([]byte(`"Xin chào 🚀"`), CodecLimits{})
		normUni, err := ValidateTyped(parsedUni, strType, CodecLimits{})
		if err != nil || normUni != "Xin chào 🚀" {
			t.Fatalf("unicode failed: %v %v", normUni, err)
		}

		// Distinct signed zero comparison
		specRaw := json.RawMessage(`{
			"version": 1, "mode": "function",
			"invocation": {"kind": "function", "functionName": "f"},
			"parameters": [{"name": "x", "type": "float64"}],
			"returns": "float64",
			"comparison": {"kind": "numeric", "absolute": 0, "relative": 0, "signedZero": "distinct"}
		}`)
		spec, err := ValidateAlgorithmSpec(specRaw)
		if err != nil {
			t.Fatalf("validate spec: %v", err)
		}
		vSame, _ := CheckStructured(spec, []byte(`[-0.0]`), []byte(`{"protocol":1,"value":-0.0}`), []byte(`-0.0`))
		vDiff, _ := CheckStructured(spec, []byte(`[-0.0]`), []byte(`{"protocol":1,"value":0.0}`), []byte(`-0.0`))
		if vSame != "AC" || vDiff != "WA" {
			t.Fatalf("signedZero distinct failed: same=%s diff=%s", vSame, vDiff)
		}
	})

	t.Run("property checker pair-indices-v1 accepts multiple valid pairs and rejects invalid ones", func(t *testing.T) {
		spec, err := ValidateAlgorithmSpec(json.RawMessage(`{
			"version": 1, "mode": "function",
			"invocation": {"kind": "method", "className": "Solution", "methodName": "pairIndices"},
			"parameters": [
				{"name": "values", "type": {"kind": "array", "items": "int32"}},
				{"name": "target", "type": "int32"}
			],
			"returns": {"kind": "array", "items": "int32"},
			"comparison": {"kind": "property", "checkerId": "pair-indices-v1"}
		}`))
		if err != nil {
			t.Fatalf("validate spec: %v", err)
		}
		in := []byte(`[[1,2,3,4],5]`)
		exp := []byte(`[0,3]`)
		for _, good := range []string{`{"protocol":1,"value":[0,3]}`, `{"protocol":1,"value":[1,2]}`, `{"protocol":1,"value":[3,0]}`} {
			if v, _ := CheckStructured(spec, in, []byte(good), exp); v != "AC" {
				t.Fatalf("expected valid pair %s -> AC, got %s", good, v)
			}
		}
		for _, bad := range []string{
			`{"protocol":1,"value":[0,0]}`,  // duplicate index
			`{"protocol":1,"value":[0,4]}`,  // out of bounds
			`{"protocol":1,"value":[-1,2]}`, // negative index
			`{"protocol":1,"value":[0,1]}`,  // wrong sum (1+2 != 5)
			`{"protocol":1,"value":[0,1,2]}`,
		} {
			if v, _ := CheckStructured(spec, in, []byte(bad), exp); v != "WA" {
				t.Fatalf("expected invalid pair %s -> WA, got %s", bad, v)
			}
		}
	})

	t.Run("class_sequence isolates instances per testcase, keeps state within testcase, handles null/void and bad methods", func(t *testing.T) {
		spec, err := ValidateAlgorithmSpec(json.RawMessage(`{
			"version": 1, "mode": "class_sequence",
			"className": "Counter",
			"constructorParameters": [],
			"methods": [
				{"name": "add", "parameters": [{"name": "x", "type": "int32"}], "returns": "void"},
				{"name": "peek", "parameters": [], "returns": {"kind": "nullable", "value": "int32"}}
			],
			"comparison": {"kind": "exact"}
		}`))
		if err != nil {
			t.Fatalf("validate class spec: %v", err)
		}
		cases := []StructuredTestcase{
			{
				ID:       "case-1",
				Input:    json.RawMessage(`{"operations":["Counter","peek","add","peek"],"arguments":[[],[],[5],[]]}`),
				Expected: json.RawMessage(`[null,null,null,5]`),
			},
			{
				// Second testcase MUST start with a fresh Counter instance (peek == null, not 5).
				ID:       "case-2",
				Input:    json.RawMessage(`{"operations":["Counter","peek","add","add","peek"],"arguments":[[],[],[2],[3],[]]}`),
				Expected: json.RawMessage(`[null,null,null,null,5]`),
			},
		}

		sources := map[string]string{
			"python":     "class Counter:\n    def __init__(self): self.v = None\n    def add(self, x): self.v = x if self.v is None else self.v + x\n    def peek(self): return self.v\n",
			"javascript": "class Counter{constructor(){this.v=null;}add(x){this.v=this.v===null?x:this.v+x;}peek(){return this.v;}}module.exports={Counter};",
			"cpp":        "class Counter{std::optional<int> v;public:Counter(){}void add(int x){v=v?*v+x:x;}std::optional<int> peek(){return v;}};",
			"java":       "class Counter{Integer v=null;public Counter(){}public void add(int x){v=v==null?x:v+x;}public Integer peek(){return v;}}",
		}
		for rt, src := range sources {
			res, err := runner.RunStructured(context.Background(), StructuredJobSpec{
				JobID:     "cls-ok-" + rt,
				RuntimeID: rt,
				Source:    src,
				Spec:      *spec,
				Testcases: cases,
			})
			if err != nil || res.Verdict != "AC" || res.Passed != 2 || !res.CleanupConfirmed {
				t.Fatalf("class_sequence %s failed: res=%+v err=%v", rt, res, err)
			}
		}

		// Method outside contract must be rejected before running code (SE / INVALID_TEST_OR_CONTRACT).
		v, reason := CheckStructured(
			spec,
			[]byte(`{"operations":["Counter","unknownOp"],"arguments":[[],[]]}`),
			[]byte(`{"protocol":1,"value":[null,null]}`),
			[]byte(`[null,null]`),
		)
		if v != "SE" || reason != "INVALID_TEST_OR_CONTRACT" {
			t.Fatalf("unknown class method must fail as SE/INVALID_TEST_OR_CONTRACT, got %s/%s", v, reason)
		}

		// Wrong return type from learner code fails with RE or WA (never AC).
		badTypeRes, err := runner.RunStructured(context.Background(), StructuredJobSpec{
			JobID:     "cls-badtype",
			RuntimeID: "python",
			Source:    "class Counter:\n    def __init__(self): pass\n    def add(self, x): pass\n    def peek(self): return 'not-an-int'\n",
			Spec:      *spec,
			Testcases: cases[:1],
		})
		if err != nil || badTypeRes.Verdict == "AC" {
			t.Fatalf("wrong return type must not pass: res=%+v err=%v", badTypeRes, err)
		}
	})

	t.Run("CE, RE, TLE, and OLE are properly classified in structured mode", func(t *testing.T) {
		spec, _ := ValidateAlgorithmSpec(json.RawMessage(`{
			"version": 1, "mode": "function",
			"invocation": {"kind": "function", "functionName": "solve"},
			"parameters": [{"name": "x", "type": "int32"}],
			"returns": "int32",
			"comparison": {"kind": "exact"}
		}`))
		tc := []StructuredTestcase{{ID: "1", Input: json.RawMessage(`[1]`), Expected: json.RawMessage(`2`)}}

		ce, err := runner.RunStructured(context.Background(), StructuredJobSpec{
			JobID: "st-ce", RuntimeID: "python", Source: "def solve(x:\n    return x\n", Spec: *spec, Testcases: tc,
		})
		if err != nil || ce.Verdict != "CE" {
			t.Fatalf("expected CE, got %+v err=%v", ce, err)
		}

		re, err := runner.RunStructured(context.Background(), StructuredJobSpec{
			JobID: "st-re", RuntimeID: "python", Source: "def solve(x):\n    raise RuntimeError('boom')\n", Spec: *spec, Testcases: tc,
		})
		if err != nil || re.Verdict != "RE" {
			t.Fatalf("expected RE, got %+v err=%v", re, err)
		}

		tle, err := runner.RunStructured(context.Background(), StructuredJobSpec{
			JobID: "st-tle", RuntimeID: "python", Source: "def solve(x):\n    while True: pass\n", Spec: *spec, Testcases: tc, WallTimeout: 400 * time.Millisecond,
		})
		if err != nil || tle.Verdict != "TLE" {
			t.Fatalf("expected TLE, got %+v err=%v", tle, err)
		}

		ole, err := runner.RunStructured(context.Background(), StructuredJobSpec{
			JobID: "st-ole", RuntimeID: "python", Source: "def solve(x):\n    print('X' * 200000)\n    return x + 1\n", Spec: *spec, Testcases: tc, MaxOutputBytes: 4096,
		})
		if err != nil || ole.Verdict != "OLE" {
			t.Fatalf("expected OLE, got %+v err=%v", ole, err)
		}

		// Structured custom run keeps debug stdout separate from returned wire value
		custom, err := runner.RunStructured(context.Background(), StructuredJobSpec{
			JobID: "st-custom", RuntimeID: "python", Source: "def solve(x):\n    print('debug-line')\n    return x * 10\n", Spec: *spec, CustomRun: true, CustomInput: "[7]",
		})
		if err != nil || custom.Verdict != "AC" || custom.CustomOutput == nil ||
			custom.CustomOutput.Result != `{"value":70}` ||
			!strings.Contains(custom.CustomOutput.Stdout, "debug-line") ||
			strings.Contains(custom.CustomOutput.Stdout, `{"value":70}`) {
			t.Fatalf("expected separated stdout and result wire value 70, got %+v err=%v", custom, err)
		}

		// Bounded regular file reader rejects oversized files and directories/non-regular files
		tmpDir := t.TempDir()
		bigPath := filepath.Join(tmpDir, "big.json")
		if err := os.WriteFile(bigPath, []byte(strings.Repeat("a", 128)), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, exceeded, rerr := readBoundedRegularFile(bigPath, 64); rerr != nil || !exceeded {
			t.Fatalf("expected oversized result file to trigger exceeded=true, got exceeded=%t err=%v", exceeded, rerr)
		}
		if _, _, rerr := readBoundedRegularFile(tmpDir, 64); rerr == nil {
			t.Fatal("expected directory to be rejected as non-regular result file")
		}

		// A symlinked result.json must never be followed: the guest cannot
		// redirect the trusted reader to a host path it does not own.
		linkPath := filepath.Join(tmpDir, "result-link.json")
		if lerr := os.Symlink(bigPath, linkPath); lerr == nil {
			if _, _, rerr := readBoundedRegularFile(linkPath, 64); rerr == nil {
				t.Fatal("expected symlinked result file to be rejected, not followed")
			}
		} else {
			t.Logf("symlink refusal not re-proven on this host: %v", lerr)
		}
	})
}
