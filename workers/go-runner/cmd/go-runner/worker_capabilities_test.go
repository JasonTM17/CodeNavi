package main

import (
	"strings"
	"testing"
)

func capabilityEnv(overrides map[string]string) func(string) string {
	return func(name string) string {
		if value, ok := overrides[name]; ok {
			return value
		}
		switch name {
		case "CODENAVI_SPRING_URL":
			return "http://spring-server:8080"
		case "CODENAVI_WORKER_TOKEN":
			return "worker-token-for-tests"
		case "CODENAVI_WORKER_ID":
			return "go-runner-a"
		}
		return ""
	}
}

// A03: one go-runner process must claim for every declared judging capability
// instead of refusing to boot unless CODENAVI_CAPABILITY names exactly one.
func TestCapabilityListExpandsEveryDeclaredCapability(t *testing.T) {
	cfg, err := parseWorkerCLI(nil, capabilityEnv(map[string]string{
		"CODENAVI_CAPABILITIES": " stdin_stdout:cpp , function:python, design_pattern:java ,function:python",
	}))
	if err != nil {
		t.Fatalf("a multi-capability worker must parse: %v", err)
	}
	want := []string{"stdin_stdout:cpp", "function:python", "design_pattern:java"}
	if len(cfg.Capabilities) != len(want) {
		t.Fatalf("capabilities = %v, want %v", cfg.Capabilities, want)
	}
	for i, capability := range want {
		if cfg.Capabilities[i] != capability {
			t.Fatalf("capabilities = %v, want %v", cfg.Capabilities, want)
		}
	}
	if cfg.Capability != want[0] {
		t.Fatalf("legacy single capability must be the first declared one, got %q", cfg.Capability)
	}
}

func TestSingleCapabilityFlagStaysAOneElementFleet(t *testing.T) {
	cfg, err := parseWorkerCLI(nil, capabilityEnv(map[string]string{
		"CODENAVI_CAPABILITY": "system_design:sysdesign_sim",
	}))
	if err != nil {
		t.Fatalf("legacy single capability must still parse: %v", err)
	}
	if len(cfg.Capabilities) != 1 || cfg.Capabilities[0] != "system_design:sysdesign_sim" {
		t.Fatalf("capabilities = %v, want the legacy single capability", cfg.Capabilities)
	}
}

func TestBlankOrMalformedCapabilityEntriesAreRejected(t *testing.T) {
	for name, raw := range map[string]string{
		"blank entry":     "stdin_stdout:cpp,,function:python",
		"missing runtime": "stdin_stdout:",
		"missing mode":    ":python",
		"no separator":    "stdin_stdout",
	} {
		_, err := parseWorkerCLI(nil, capabilityEnv(map[string]string{"CODENAVI_CAPABILITIES": raw}))
		if err == nil {
			t.Fatalf("%s: %q must be rejected", name, raw)
		}
		if !strings.Contains(err.Error(), "capability") {
			t.Fatalf("%s: error must name the capability problem, got %v", name, err)
		}
	}
}
