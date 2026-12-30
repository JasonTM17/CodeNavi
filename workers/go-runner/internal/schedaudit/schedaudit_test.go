//go:build audit

package schedaudit

import (
	"encoding/json"
	"fmt"
	"os"
	"testing"
)

// TestMain runs the Phase 47 + Phase 51 audit harness inside the real `go test`
// runner when CN_SCHEDAUDIT_RUN=1 (set only by infra/release/go-scheduler-audit.mjs).
// On normal `go test ./...` runs (no env flag) m.Run() executes with zero top-level
// Test functions so existing repository test-count contracts remain untouched.
func TestMain(m *testing.M) {
	if os.Getenv("CN_SCHEDAUDIT_RUN") == "1" {
		outPath := os.Getenv("CN_SCHEDAUDIT_OUT")
		if outPath == "" {
			fmt.Fprintln(os.Stderr, "CN_SCHEDAUDIT_OUT is required when CN_SCHEDAUDIT_RUN=1")
			os.Exit(2)
		}
		rep, err := RunFullAudit()
		if err != nil {
			fmt.Fprintf(os.Stderr, "schedaudit audit FAILED: %v\n", err)
			os.Exit(1)
		}
		raw, err := json.MarshalIndent(rep, "", "  ")
		if err != nil {
			fmt.Fprintf(os.Stderr, "marshal audit report: %v\n", err)
			os.Exit(1)
		}
		raw = append(raw, '\n')
		if err := os.WriteFile(outPath, raw, 0o600); err != nil {
			fmt.Fprintf(os.Stderr, "write audit report: %v\n", err)
			os.Exit(1)
		}
		fmt.Printf("schedaudit OK: phase47 submitted=%d samples=%d | phase51 killedOS=%d spawned=%d leftover=%d\n",
			rep.Phase47.Submitted, rep.Phase47.SampleCount, rep.Phase51.ProcessAccounting.HardKilledByOS, rep.Phase51.ProcessAccounting.Spawned, rep.Phase51.ProcessAccounting.LeftoverProcesses)
	}
	os.Exit(m.Run())
}
