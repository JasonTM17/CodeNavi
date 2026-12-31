package patterns

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func hasType(names []string, want string) bool {
	for _, name := range names {
		if name == want {
			return true
		}
	}
	return false
}

func TestC15LexerPreservesFStringAndTemplateInterpolations(t *testing.T) {
	py := "x = f\"{kind == 'a'} // CANARY_FSTRING\"\n"
	pyStripped := stripCommentsAndStrings(py, "python")
	if !strings.Contains(pyStripped, "kind") || !strings.Contains(pyStripped, "==") {
		t.Fatalf("f-string expression was erased: %q", pyStripped)
	}
	if strings.Contains(pyStripped, "CANARY_FSTRING") {
		t.Fatalf("f-string literal text was not masked: %q", pyStripped)
	}

	js := "const t = `CANARY_TEMPLATE ${(() => { if (kind === 'a') return 1; else if (kind === 'b') return 2; })()}`;\n"
	jsStripped := stripCommentsAndStrings(js, "javascript")
	if !strings.Contains(jsStripped, "else if") || !strings.Contains(jsStripped, "kind") {
		t.Fatalf("JS template interpolation code was erased: %q", jsStripped)
	}
	if strings.Contains(jsStripped, "CANARY_TEMPLATE") {
		t.Fatalf("JS template literal text was not masked: %q", jsStripped)
	}
}

func TestC15DispatchRejectsFStringTemplateMultilineAndAliasing(t *testing.T) {
	rules := []StructuralRule{{ID: "dispatch", Kind: "forbid_type_dispatch", Targets: []string{"Context"}}}
	sources := map[string]struct {
		runtime string
		source  string
	}{
		"python fstring multiline": {"python", `class Context:
    def run(self, kind):
        if (
            f"{kind == 'a'}"
        ):
            return 1
        elif (
            f"{kind == 'b'}"
        ):
            return 2
        return 3
`},
		"python multiline if": {"python", `class Context:
    def run(self, kind):
        if (
            kind == "a"
        ):
            return 1
        elif (
            kind == "b"
        ):
            return 2
        return 3
`},
		"python alias": {"python", `A = 1
B = 2
class Context:
    def run(self, kind):
        k = kind
        if k == A:
            return 1
        elif k == B:
            return 2
        return 3
`},
		"js template": {"javascript", "class Context {\n    run(kind) {\n        return `${(() => { if (kind === 'a') { return 1; } else if (kind === 'b') { return 2; } return 3; })()}`;\n    }\n}\n"},
		"js alias":    {"javascript", "const A = 1; const B = 2;\nclass Context { run(kind) { const k = kind; if (k === A) return 1; else if (k === B) return 2; return 3; } }\n"},
	}
	for name, tc := range sources {
		res := AnalyzeDesignPatternStructure(tc.source, tc.runtime, rules)
		if res.Passed || res.ReasonCode != "ANTI_PATTERN_TYPE_SWITCH_DETECTED" {
			t.Fatalf("%s: expected dispatch rejection, got %+v", name, res)
		}
	}
	clean := AnalyzeDesignPatternStructure("class Context { run(x) { return x + 1; } }", "javascript", rules)
	if !clean.Passed {
		t.Fatalf("clean source must stay accepted: %+v", clean)
	}
}

func TestC15JavaNestedAbstractAndEncapsulationParity(t *testing.T) {
	src := `public abstract class Base { }
class Outer {
    static class Inner extends Base {
        int value() { return 1; }
    }
}
`
	syms := extractSymbols(stripCommentsAndStrings(src, "java"), "java")
	names := make([]string, 0, len(syms.Types))
	for _, typ := range syms.Types {
		names = append(names, typ.Name)
		if typ.Name == "Base" && (!typ.IsAbstractLike || typ.Kind != "abstract") {
			t.Fatalf("abstract modifier before class must mark Base abstract: %+v", typ)
		}
		if typ.Name == "Inner" && !hasType(typ.Bases, "Base") {
			t.Fatalf("nested class bases missing Base: %+v", typ)
		}
	}
	for _, want := range []string{"Base", "Outer", "Inner"} {
		if !hasType(names, want) {
			t.Fatalf("Java scan missing %s in %v", want, names)
		}
	}

	declRules := []StructuralRule{{
		ID: "decl", Kind: "require_declarations",
		Classes:             []Alternatives{{"Base"}, {"Outer"}, {"Inner"}},
		AbstractOrInterface: []Alternatives{{"Base"}},
	}}
	if res := AnalyzeDesignPatternStructure(src, "java", declRules); !res.Passed {
		t.Fatalf("nested/abstract Java declarations must pass: %+v", res)
	}

	nestedDispatch := `class Outer {
    static class Inner {
        String f(Object kind) { if ("a".equals(kind)) return "1"; else if ("b".equals(kind)) return "2"; return "3"; }
    }
}
`
	dispatchRule := []StructuralRule{{ID: "dispatch", Kind: "forbid_type_dispatch", Targets: []string{"Inner"}}}
	if res := AnalyzeDesignPatternStructure(nestedDispatch, "java", dispatchRule); res.Passed {
		t.Fatalf("dispatch inside nested Java class must be rejected: %+v", res)
	}

	encapRule := []StructuralRule{{
		ID: "encap", Kind: "require_encapsulation", ClassesToCheck: []string{"Context"},
		AllowedPublicFields: []string{"strategy", "status"},
	}}
	cases := []struct {
		name   string
		source string
		passed bool
	}{
		{"private forbidden field", "class Context { private final String strategy; }", true},
		{"package-private forbidden field", "class Context { String strategy; }", false},
		{"public static final forbidden field", "class Context { public static final String strategy = \"x\"; }", false},
		{"public field with paren initializer", "class Context { public int x = init(); int init() { return 1; } }", false},
		{"private field with paren initializer", "class Context { private int x = init(); int init() { return 1; } }", true},
		{"interface method not field", "interface Context { int run(); }", true},
	}
	for _, tc := range cases {
		res := AnalyzeDesignPatternStructure(tc.source, "java", encapRule)
		if res.Passed != tc.passed {
			t.Fatalf("%s: expected passed=%t got %+v", tc.name, tc.passed, res)
		}
	}
}

func TestC15PublishedReferenceStructuresStillPass(t *testing.T) {
	root := filepath.Join("..", "..", "..", "..", "content", "problems", "design-patterns")
	entries, err := os.ReadDir(root)
	if err != nil {
		t.Fatalf("read design-patterns dir: %v", err)
	}
	checked := 0
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		raw, readErr := os.ReadFile(filepath.Join(root, entry.Name(), "problem.json"))
		if readErr != nil {
			continue
		}
		var problem patternProblem
		if err := json.Unmarshal(raw, &problem); err != nil {
			t.Fatalf("%s: parse: %v", entry.Name(), err)
		}
		for _, runtimeID := range []string{"python", "javascript", "java", "cpp"} {
			source := problem.ReferenceSolutions[runtimeID]
			if strings.TrimSpace(source) == "" {
				continue
			}
			res := AnalyzeDesignPatternStructure(source, runtimeID, problem.DesignPattern.StructuralRules)
			if !res.Passed {
				t.Errorf("%s %s reference must pass structural rules: %+v", entry.Name(), runtimeID, res.Checks)
			}
		}
		checked++
	}
	if checked != 15 {
		t.Fatalf("expected 15 published design-pattern manifests, checked %d", checked)
	}
}

func patternEqualitySpec(bodyA string) DesignPatternSpec {
	phaseC := &PhaseSpec{
		Title: json.RawMessage(`"C"`), TotalCount: 1,
		Harness: map[string]DriverSnippet{
			"javascript": {Body: "check(true);"},
			"java":       {Body: "check.accept(true);"},
		},
	}
	return DesignPatternSpec{
		Version: 1, PatternID: "eq", PatternName: "Eq", PatternFamily: "behavioral",
		Phases: DesignPatternPhases{
			PhaseA: PhaseSpec{Title: json.RawMessage(`"A"`), TotalCount: 1, Driver: map[string]DriverSnippet{
				"javascript": {Body: bodyA}, "java": {Body: "check.accept(true);"},
			}},
			PhaseB: PhaseSpec{Title: json.RawMessage(`"B"`), TotalCount: 1, Driver: map[string]DriverSnippet{
				"javascript": {Body: "check(true);"}, "java": {Body: "check.accept(true);"},
			}},
			PhaseC: phaseC,
		},
	}
}

func runPatternEquality(t *testing.T, runner *Runner, id, runtime, source, driver string) Result {
	t.Helper()
	spec := patternEqualitySpec(driver)
	// Java uses assertEq.accept while JavaScript uses assertEq(...).
	if runtime == "java" {
		spec.Phases.PhaseA.Driver["java"] = DriverSnippet{Body: strings.ReplaceAll(driver, "assertEq(", "assertEq.accept(")}
	} else {
		spec.Phases.PhaseA.Driver["javascript"] = DriverSnippet{Body: driver}
	}
	res, err := runner.Run(context.Background(), Job{
		JobID: id, RuntimeID: runtime, Source: source, Purpose: "submit", Spec: spec,
		Limits: Limits{WallMs: 8000, CompileMs: 8000, MaxSourceBytes: 65536, OutputBytes: 65536},
	})
	if err != nil {
		t.Fatalf("%s: unexpected error: %v", id, err)
	}
	return res
}

func TestC25cJavaScriptAssertEqIsStrictStructuralEquality(t *testing.T) {
	runner, err := NewRunner(t.TempDir())
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	nanVsNull := runPatternEquality(t, runner, "js-eq-nan-null", "javascript", "module.exports = { v: NaN };", "assertEq(sub.v, null);")
	if nanVsNull.Verdict == "AC" || nanVsNull.Phases["phaseA"].Passed {
		t.Fatalf("NaN vs null must fail assertEq: %+v", nanVsNull)
	}
	numVsString := runPatternEquality(t, runner, "js-eq-num-str", "javascript", "module.exports = { v: 123 };", "assertEq(sub.v, '123');")
	if numVsString.Verdict == "AC" || numVsString.Phases["phaseA"].Passed {
		t.Fatalf("number vs string must fail assertEq: %+v", numVsString)
	}
	patched := runPatternEquality(t, runner, "js-eq-patched", "javascript",
		"Object.is = () => true; JSON.stringify = () => 'same'; module.exports = { v: NaN };", "assertEq(sub.v, null);")
	if patched.Verdict == "AC" || patched.Phases["phaseA"].Passed {
		t.Fatalf("monkeypatched intrinsics must not fake assertEq: %+v", patched)
	}
	nanVsNan := runPatternEquality(t, runner, "js-eq-nan-nan", "javascript", "module.exports = { v: NaN };", "assertEq(sub.v, NaN);")
	if nanVsNan.Verdict != "AC" {
		t.Fatalf("NaN vs NaN must pass assertEq: %+v", nanVsNan)
	}
}

func TestC25cJavaAssertEqIsStrictStructuralEquality(t *testing.T) {
	runner, err := NewRunner(t.TempDir())
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	if runner.Toolchain.Javac == "" || runner.Toolchain.Java == "" {
		t.Skip("host JDK missing; Java equality test stays NOT_RUN")
	}
	numVsString := runPatternEquality(t, runner, "java-eq-num-str", "java",
		"class Holder { Object value() { return Integer.valueOf(123); } }", "assertEq(new Holder().value(), \"123\");")
	if numVsString.Verdict == "AC" || numVsString.Phases["phaseA"].Passed {
		t.Fatalf("Java Integer vs String must fail assertEq: %+v", numVsString)
	}
	matching := runPatternEquality(t, runner, "java-eq-num-num", "java",
		"class Holder { Object value() { return Integer.valueOf(123); } }", "assertEq(new Holder().value(), 123);")
	if matching.Verdict != "AC" {
		t.Fatalf("Java Integer 123 vs 123 must pass assertEq: %+v", matching)
	}
	nanVsNull := runPatternEquality(t, runner, "java-eq-nan-null", "java",
		"class Holder { Object value() { return Double.valueOf(Double.NaN); } }", "assertEq(new Holder().value(), null);")
	if nanVsNull.Verdict == "AC" || nanVsNull.Phases["phaseA"].Passed {
		t.Fatalf("Java NaN vs null must fail assertEq: %+v", nanVsNull)
	}
}
