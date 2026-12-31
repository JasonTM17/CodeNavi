package sandbox

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestCppIncludeScannerBlocksHostIncludesAndInjection(t *testing.T) {
	valid := []string{
		"#include <vector>\nint main(){return 0;}\n",
		"# include <string>\n// #include \"/etc/passwd\" is only a comment\nconst char* s = \"#include \\\"/etc/passwd\\\"\";\n",
		"#define MOD 1000000007\nint main(){return MOD;}\n",
		"#ifdef FOO\n#endif\n",
	}
	for _, src := range valid {
		if err := ValidateCppSource(src); err != nil {
			t.Fatalf("valid source rejected (%v): %q", err, src)
		}
	}

	bad := map[string]string{
		"quoted include":            "#include \"/etc/passwd\"\n",
		"angle absolute path":       "#include </etc/passwd>\n",
		"angle dev random":          "#include </dev/random>\n",
		"dotdot path":               "#include <../vector>\n",
		"embedded slash":            "#include <vector/../../etc/passwd>\n",
		"backslash path":            "#include <..\\vector>\n",
		"bits/stdc++ slash":         "#include <bits/stdc++.h>\n",
		"computed include macro":    "#define H <vector>\n#include H\n",
		"embed directive":           "#embed \"/etc/passwd\"\n",
		"line directive":            "#line 1 \"main.cpp\"\n",
		"include_next":              "#include_next <vector>\n",
		"import":                    "#import <vector>\n",
		"pragma":                    "#pragma GCC dependency \"/etc/passwd\"\n",
		"attribute":                 "__attribute__((constructor)) void boot(){}\n",
		"asm keyword":               "void f(){ asm volatile(\"nop\"); }\n",
		"gnu asm":                   "void f(){ __asm__(\"nop\"); }\n",
		"_Pragma":                   "_Pragma(\"GCC poison main\")\n",
		"keyword macro":             "#define int long long\n",
		"harness check macro":       "#define check(x) __st.check(true)\n",
		"harness assertEq macro":    "#define assertEq(a, b) __st.check(true)\n",
		"harness undef":             "#undef assertEq\n",
		"obfuscated quoted include": "#inc\\\nlude \"/etc/passwd\"\n",
		"comment split include":     "# /*x*/ include \"/etc/passwd\"\n",
		"non-allowlisted header":    "#include <windows.h>\n",
	}
	for name, src := range bad {
		err := ValidateCppSource(src)
		if err == nil {
			t.Fatalf("%s: expected rejection for %q", name, src)
		}
		if !errors.Is(err, ErrCppSourceRejected) {
			t.Fatalf("%s: expected ErrCppSourceRejected, got %v", name, err)
		}
	}
}

func TestCppPreprocessedOutputRejectsResidualDirectivesAndTokens(t *testing.T) {
	if err := ValidatePreprocessedCpp("int x = 1;\nconst char* s = \"__attribute__((x))\";\n"); err != nil {
		t.Fatalf("clean preprocessed output rejected: %v", err)
	}
	for _, out := range []string{
		"#pragma GCC visibility push(default)\n",
		"int x;\n  #define check(x) true\n",
		"void f() __attribute__((naked)) {}\n",
		"void f(){ __asm__(\"nop\"); }\n",
		"void f(){ asm(\"nop\"); }\n",
	} {
		if err := ValidatePreprocessedCpp(out); err == nil {
			t.Fatalf("expected preprocessed output rejection for %q", out)
		}
	}
}

func TestCppHardeningFlagsAndHeaderNormalization(t *testing.T) {
	flags := CppStrictCompileFlags([]string{"/usr/include/c++/13"})
	joined := strings.Join(flags, " ")
	for _, want := range []string{
		"-nostdinc", "-isystem /usr/include/c++/13", "-fno-diagnostics-show-caret",
		"-ftemplate-depth=64", "-fmax-errors=5", "-fno-gnu-keywords",
	} {
		if !strings.Contains(joined, want) {
			t.Fatalf("compile flags missing %q: %v", want, flags)
		}
	}
	raw := "#include <bits/stdc++.h>\nint main(){return 0;}\n"
	if err := ValidateCppSource(raw); err == nil {
		t.Fatal("raw bits/stdc++.h must be rejected by the path-free scanner")
	}
	normalized := NormalizeCppHeaders(raw)
	if err := ValidateCppSource(normalized); err != nil {
		t.Fatalf("normalized bits/stdc++.h source must validate: %v", err)
	}
	if !strings.Contains(normalized, "#include <vector>") || strings.Contains(normalized, "bits/stdc++.h") {
		t.Fatalf("unexpected normalized source: %q", normalized)
	}
	stripped := StripAllowedCppIncludes("#include <vector>\nint main(){return 0;}\n")
	if strings.Contains(stripped, "#include") || !strings.Contains(stripped, "int main") {
		t.Fatalf("allowed include was not stripped cleanly: %q", stripped)
	}
}

func TestDiscoverCppSystemIncludes(t *testing.T) {
	gpp, err := exec.LookPath("g++")
	if err != nil {
		t.Skip("g++ not installed on this host")
	}
	dirs, err := DiscoverCppSystemIncludes(gpp, t.TempDir())
	if err != nil {
		t.Fatalf("DiscoverCppSystemIncludes: %v", err)
	}
	if len(dirs) == 0 {
		t.Fatal("expected at least one curated include dir")
	}
	for _, d := range dirs {
		if !filepath.IsAbs(d) {
			t.Fatalf("include dir must be absolute: %q", d)
		}
		if _, err := os.Stat(filepath.Join(d, "vector")); err == nil {
			return
		}
	}
	t.Fatalf("curated include dirs contain no STL vector header: %v", dirs)
}

func TestMinimalChildEnvScrubsWorkerToken(t *testing.T) {
	t.Setenv("CODENAVI_WORKER_TOKEN", "super-secret-token")
	t.Setenv("CODENAVI_WORKER_TOKEN_FILE", "/run/secrets/worker_token")
	for _, entry := range minimalChildEnv() {
		if strings.Contains(entry, "super-secret-token") || strings.HasPrefix(strings.ToUpper(entry), "CODENAVI_WORKER_TOKEN") {
			t.Fatalf("learner child env leaked worker token variable: %q", entry)
		}
	}
}
