package patterns

import (
	"strings"
	"testing"
)

// A31: a design_pattern:java worker must refuse the capability at startup when
// the JDK is incomplete, instead of failing every submission at run time.
func TestRequireJavaToolchainFailsClosedWithoutTheJDK(t *testing.T) {
	cases := []struct {
		name     string
		runner   *Runner
		wantText string
	}{
		{"nil runner", nil, "not initialized"},
		{"no toolchain", &Runner{}, "javac"},
		{"javac only", &Runner{Toolchain: &toolchain{Javac: "javac"}}, "java launcher"},
		{"launcher only", &Runner{Toolchain: &toolchain{Java: "java"}}, "javac"},
	}
	for _, tc := range cases {
		err := tc.runner.RequireJavaToolchain()
		if err == nil {
			t.Fatalf("%s: expected the JDK check to fail closed", tc.name)
		}
		if !strings.Contains(err.Error(), tc.wantText) {
			t.Fatalf("%s: expected %q in %q", tc.name, tc.wantText, err.Error())
		}
	}
	complete := &Runner{Toolchain: &toolchain{Javac: "javac", Java: "java"}}
	if err := complete.RequireJavaToolchain(); err != nil {
		t.Fatalf("a complete JDK must satisfy the check, got %v", err)
	}
}
