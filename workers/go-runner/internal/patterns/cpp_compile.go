package patterns

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"codenavi.dev/workers/go-runner/internal/sandbox"
)

func cppCompileRejected() phaseOutcome {
	return phaseOutcome{ExitCode: 1}
}

// compileCpp validates the learner C++ source statically, preprocesses it in
// isolation with g++ -E -P (so learner macros are fully expanded and removed
// before the driver is built), rejects any residual directive/__attribute__/
// inline asm, then compiles the trusted trace helper and the driver whose
// submission include is the sanitized submission.ii.
func (r *Runner) compileCpp(parent context.Context, ws, source string, compileTimeout time.Duration, maxOutput int64) phaseOutcome {
	if err := sandbox.ValidateCppSource(source); err != nil {
		return cppCompileRejected()
	}
	ppInput := sandbox.StripAllowedCppIncludes(source)
	if err := os.WriteFile(filepath.Join(ws, "submission.pp.cpp"), []byte(ppInput), 0o600); err != nil {
		return cppCompileRejected()
	}
	// Allowed STL headers used by the learner were stripped from the
	// preprocessed body; re-add them to the driver preamble so headers outside
	// the base driver list (e.g. <queue>) still resolve without re-declaring
	// standard library types after the driver includes.
	if extra := sandbox.AllowedCppIncludesInSource(source); len(extra) > 0 {
		driverPath := filepath.Join(ws, "driver.cpp")
		rawDriver, readErr := os.ReadFile(driverPath)
		if readErr != nil {
			return cppCompileRejected()
		}
		var prefix strings.Builder
		for _, h := range extra {
			prefix.WriteString("#include <")
			prefix.WriteString(h)
			prefix.WriteString(">\n")
		}
		if writeErr := os.WriteFile(driverPath, []byte(prefix.String()+string(rawDriver)), 0o600); writeErr != nil {
			return cppCompileRejected()
		}
	}
	preArgv := []string{r.Toolchain.GPP, "-E", "-P", "-std=c++17"}
	preArgv = append(preArgv, sandbox.CppStrictPreprocessFlags(r.Toolchain.CppIncludes)...)
	preArgv = append(preArgv, "submission.pp.cpp")
	pre := runPhase(parent, ws, preArgv, "", compileTimeout, maxOutput)
	if pre.OutputLimitExceeded || pre.Cancelled || pre.TimedOut || pre.SpawnErr != nil {
		return pre
	}
	if pre.ProcessLeak || pre.ExitCode != 0 {
		return cppCompileRejected()
	}
	if err := sandbox.ValidatePreprocessedCpp(pre.Stdout); err != nil {
		return cppCompileRejected()
	}
	ii := pre.Stdout
	if !strings.HasSuffix(ii, "\n") {
		ii += "\n"
	}
	if err := os.WriteFile(filepath.Join(ws, "submission.ii"), []byte(ii), 0o600); err != nil {
		return cppCompileRejected()
	}

	flags := sandbox.CppStrictCompileFlags(r.Toolchain.CppIncludes)
	traceArgv := []string{r.Toolchain.GPP, "-std=c++17", "-O2", "-c", "cn_trace.cpp", "-o", "cn_trace.o"}
	traceArgv = append(traceArgv, flags...)
	comp := runPhase(parent, ws, traceArgv, "", compileTimeout, maxOutput)
	if comp.OutputLimitExceeded || comp.Cancelled || comp.TimedOut || comp.SpawnErr != nil || comp.ProcessLeak || comp.ExitCode != 0 {
		return comp
	}
	driverArgv := []string{r.Toolchain.GPP, "-std=c++17", "-O2", "-c", "driver.cpp", "-o", "driver.o"}
	driverArgv = append(driverArgv, flags...)
	comp = runPhase(parent, ws, driverArgv, "", compileTimeout, maxOutput)
	if comp.OutputLimitExceeded || comp.Cancelled || comp.TimedOut || comp.SpawnErr != nil || comp.ProcessLeak || comp.ExitCode != 0 {
		return comp
	}
	linkArgv := []string{r.Toolchain.GPP, "-std=c++17", "-O2", "driver.o", "cn_trace.o", "-o", "program"}
	if runtime.GOOS == "windows" {
		linkArgv = append(linkArgv, "-lws2_32")
	}
	return runPhase(parent, ws, linkArgv, "", compileTimeout, maxOutput)
}
