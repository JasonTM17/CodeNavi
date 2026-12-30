//go:build audit

package schedaudit

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
)

type FullAuditReport struct {
	SchemaVersion string            `json:"schemaVersion"`
	GoVersion     string            `json:"goVersion"`
	HostOS        string            `json:"hostOS"`
	HostArch      string            `json:"hostArch"`
	Labels        map[string]string `json:"labels"`
	Phase47       *Phase47Report    `json:"phase47"`
	Phase51       *Phase51Report    `json:"phase51"`
	InvariantsOK  bool              `json:"invariantsOK"`
}

func RunFullAudit() (*FullAuditReport, error) {
	moduleDir := os.Getenv("CN_SCHEDAUDIT_MODULE_DIR")
	if moduleDir == "" {
		abs, err := filepath.Abs(filepath.Join("..", ".."))
		if err != nil {
			return nil, err
		}
		moduleDir = abs
	}
	tmpRoot, err := os.MkdirTemp("", "cn-schedaudit-p51-*")
	if err != nil {
		return nil, fmt.Errorf("create temp dir for worker binary: %w", err)
	}
	defer os.RemoveAll(tmpRoot)

	binName := "sched-worker"
	if runtime.GOOS == "windows" {
		binName += ".exe"
	}
	workerBin := filepath.Join(tmpRoot, binName)
	build := exec.Command("go", "build", "-tags=audit", "-trimpath", "-o", workerBin, "./internal/schedaudit/workerbin")
	build.Dir = moduleDir
	build.Env = append(os.Environ(), "CGO_ENABLED=0", "GOPROXY=off")
	out, err := build.CombinedOutput()
	if err != nil {
		return nil, fmt.Errorf("go build workerbin failed: %v\n%s", err, string(out))
	}

	simRep, err := RunSchedulerSimulation()
	if err != nil {
		return nil, err
	}
	p51Rep, err := RunOSProcessDrill(tmpRoot, workerBin)
	if err != nil {
		return nil, err
	}

	labels := map[string]string{
		"phase47Model":                 Phase47ModelLabel,
		"phase47RealVsSimulated":       "real internal/runner.Scheduler Go code, slot leases, weighted semaphores, dispatch loop and Shutdown drain executing simulated job durations and synthetic arrival schedule",
		"phase51Scope":                 Phase51ScopeLabel,
		"phase51RealVsModel":           "real child OS worker processes hard-killed via os.Process.Kill() and real TCP HTTP result POST; lease/settlement authority is FakeOrchestrator (in-process, not Spring)",
		"killMechanismWindows":         "os.Process.Kill() -> TerminateProcess (SIGKILL-equivalent hard kill on Windows)",
		"springProductionCluster":      NotRunScope,
		"springLiveQueueAndHeartbeat":  NotRunScope,
		"linuxGoJudgeSandbox":          NotRunSandbox,
		"realMultiLanguageSandboxes":   NotRunScope,
		"hostWideRamBudgetEnforcement": NotRunScope,
	}

	return &FullAuditReport{
		SchemaVersion: "go-scheduler-evidence-v1",
		GoVersion:     runtime.Version(),
		HostOS:        runtime.GOOS,
		HostArch:      runtime.GOARCH,
		Labels:        labels,
		Phase47:       simRep,
		Phase51:       p51Rep,
		InvariantsOK:  true,
	}, nil
}
