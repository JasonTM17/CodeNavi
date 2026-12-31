package algorithm

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"codenavi.dev/workers/go-runner/internal/sandbox"
)

// readBoundedRegularFile reads a guest-produced result file safely without
// following symlinks, opening non-regular files (FIFOs/devices/dirs), or
// allocating beyond maxBytes+1 (mitigating OOM and worker-slot wedging).
func readBoundedRegularFile(path string, maxBytes int64) (data []byte, exceeded bool, err error) {
	linfo, err := os.Lstat(path)
	if err != nil {
		return nil, false, err
	}
	if !linfo.Mode().IsRegular() {
		return nil, false, errors.New("result file is not a regular file")
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, false, err
	}
	defer f.Close()
	finfo, err := f.Stat()
	if err != nil {
		return nil, false, err
	}
	if !finfo.Mode().IsRegular() || !os.SameFile(linfo, finfo) {
		return nil, false, errors.New("result file changed or is not a regular file")
	}
	raw, err := io.ReadAll(io.LimitReader(f, maxBytes+1))
	if err != nil {
		return nil, false, err
	}
	if int64(len(raw)) > maxBytes {
		return nil, true, nil
	}
	return raw, false, nil
}

func javaClassNameForSpec(spec *AlgorithmSpec) (string, error) {
	var cls string
	if spec.Mode == "class_sequence" {
		cls = spec.ClassName
	} else if spec.Invocation != nil && spec.Invocation.Kind == "method" {
		cls = spec.Invocation.ClassName
	} else {
		cls = "Solution"
	}
	switch cls {
	case "", "Main", "CN", "ListNode", "TreeNode":
		return "", fmt.Errorf("class name %q conflicts with harness support classes", cls)
	}
	return cls, nil
}

// RunStructured executes a `function` or `class_sequence` job natively in Go
// across cpp, python, javascript, and java using the approved harness templates
// and trusted Go codec/checker (zero Node harness generator at runtime).
func (r *Runner) RunStructured(parent context.Context, job StructuredJobSpec) (out Result, retErr error) {
	out = Result{ExternalSandbox: ExternalSandbox, Cases: []CaseResult{}}
	if strings.TrimSpace(job.JobID) == "" || !reAttemptID.MatchString("alg-"+job.JobID) {
		return out, fmt.Errorf("%w: invalid job id", ErrInvalidJob)
	}
	if err := runtimeIsExecutable(job.RuntimeID); err != nil {
		return out, err
	}
	if err := job.Spec.Validate(); err != nil {
		return out, fmt.Errorf("%w: %v", ErrInvalidJob, err)
	}
	if job.Spec.Mode != "function" && job.Spec.Mode != "class_sequence" {
		return out, fmt.Errorf("%w: RunStructured requires function or class_sequence mode", ErrInvalidJob)
	}
	maxSource := job.MaxSourceBytes
	if maxSource <= 0 {
		maxSource = DefaultMaxSourceBytes
	}
	if len(job.Source) > maxSource || strings.ContainsRune(job.Source, '\x00') {
		return out, fmt.Errorf("%w: source invalid or exceeds maxSourceBytes", ErrInvalidJob)
	}
	if job.CustomRun {
		if len(job.CustomInput) > MaxCustomInputBytes {
			return out, fmt.Errorf("%w: customInput exceeds %d bytes", ErrInvalidJob, MaxCustomInputBytes)
		}
		parsedCustom, err := ParseBoundedJSON([]byte(job.CustomInput), job.Spec.Limits)
		if err != nil {
			return out, fmt.Errorf("%w: invalid customInput JSON: %v", ErrInvalidJob, err)
		}
		if _, err := validateStructuredInput(&job.Spec, parsedCustom); err != nil {
			return out, fmt.Errorf("%w: invalid customInput for contract: %v", ErrInvalidJob, err)
		}
	} else if len(job.Testcases) == 0 {
		return out, fmt.Errorf("%w: no testcases", ErrInvalidJob)
	}

	attemptID := "alg-" + job.JobID
	if err := sandbox.ValidateAttemptID(attemptID); err != nil {
		return out, err
	}
	maxOutput := job.MaxOutputBytes
	if maxOutput <= 0 {
		maxOutput = DefaultMaxOutputBytes
	}
	compileTimeout := job.CompileTimeout
	if compileTimeout <= 0 {
		compileTimeout = DefaultCompileTimeout
	}
	wallTimeout := job.WallTimeout
	if wallTimeout <= 0 {
		wallTimeout = DefaultWallTimeout
	}

	ws, err := r.Workspaces.Create(attemptID)
	if err != nil {
		out.Verdict = "SE"
		out.ReasonCode = "IMAGE_MISSING"
		return out, nil
	}
	defer func() {
		out.PYCFileCount += countPYC(ws)
		_ = sandbox.RemoveWorkspaceWithRetry(ws)
		_, statErr := os.Stat(ws)
		out.WorkspaceRemoved = os.IsNotExist(statErr)
		leftover := 0
		if entries, rdErr := os.ReadDir(r.Workspaces.Root); rdErr == nil {
			for _, entry := range entries {
				if entry.Name() == "attempt-"+attemptID {
					leftover++
				}
			}
		}
		out.CleanupConfirmed = out.WorkspaceRemoved && leftover == 0
	}()

	var contractJSON []byte
	if len(job.Spec.Raw) > 0 {
		contractJSON = job.Spec.Raw
	} else {
		contractMap := map[string]any{
			"version":    job.Spec.Version,
			"mode":       job.Spec.Mode,
			"comparison": job.Spec.Comparison,
		}
		if job.Spec.Mode == "function" {
			params := job.Spec.Parameters
			if params == nil {
				params = []Parameter{}
			}
			contractMap["invocation"] = job.Spec.Invocation
			contractMap["parameters"] = params
			contractMap["returns"] = job.Spec.Returns
			if job.Spec.Mutation != nil {
				contractMap["mutation"] = job.Spec.Mutation
			}
		} else {
			ctorParams := job.Spec.ConstructorParameters
			if ctorParams == nil {
				ctorParams = []Parameter{}
			}
			methods := make([]MethodSpec, len(job.Spec.Methods))
			for i, m := range job.Spec.Methods {
				if m.Parameters == nil {
					m.Parameters = []Parameter{}
				}
				methods[i] = m
			}
			contractMap["className"] = job.Spec.ClassName
			contractMap["constructorParameters"] = ctorParams
			contractMap["methods"] = methods
		}
		contractJSON, err = json.Marshal(contractMap)
		if err != nil {
			return out, err
		}
	}
	var compileArgv []string
	var syntaxArgv []string
	var runArgv []string

	switch job.RuntimeID {
	case "python":
		if err := os.WriteFile(filepath.Join(ws, "contract.json"), contractJSON, 0o600); err != nil {
			return out, err
		}
		if err := os.WriteFile(filepath.Join(ws, "submission.py"), []byte(job.Source), 0o600); err != nil {
			return out, err
		}
		if err := os.WriteFile(filepath.Join(ws, "runner.py"), []byte(templateRunnerPy), 0o600); err != nil {
			return out, err
		}
		syntaxArgv = []string{
			r.Toolchain.Python, "-I", "-B", "-c",
			"import pathlib; compile(pathlib.Path('submission.py').read_text(encoding='utf-8'), 'submission.py', 'exec')",
		}
		runArgv = []string{r.Toolchain.Python, "-I", "-B", filepath.Join(ws, "runner.py")}
	case "javascript":
		if err := os.WriteFile(filepath.Join(ws, "contract.json"), contractJSON, 0o600); err != nil {
			return out, err
		}
		if err := os.WriteFile(filepath.Join(ws, "submission.cjs"), []byte(job.Source), 0o600); err != nil {
			return out, err
		}
		if err := os.WriteFile(filepath.Join(ws, "runner.cjs"), []byte(templateRunnerCjs), 0o600); err != nil {
			return out, err
		}
		syntaxArgv = []string{r.Toolchain.Node, "--check", filepath.Join(ws, "submission.cjs")}
		runArgv = []string{r.Toolchain.Node, filepath.Join(ws, "runner.cjs")}
	case "cpp":
		mainCpp, err := GenerateCppRunner(&job.Spec)
		if err != nil {
			return out, err
		}
		if err := os.WriteFile(filepath.Join(ws, "codenavi.hpp"), []byte(templateCodeNaviHpp), 0o600); err != nil {
			return out, err
		}
		if err := os.WriteFile(filepath.Join(ws, "submission.cpp"), []byte(job.Source), 0o600); err != nil {
			return out, err
		}
		if err := os.WriteFile(filepath.Join(ws, "main.cpp"), []byte(mainCpp), 0o600); err != nil {
			return out, err
		}
		progName := "program"
		if runtime.GOOS == "windows" {
			progName = "program.exe"
		}
		progPath := filepath.Join(ws, progName)
		compileArgv = []string{r.Toolchain.GPP, "-std=c++17", "-O2", "-pipe", "-o", progPath, filepath.Join(ws, "main.cpp")}
		runArgv = []string{progPath}
	case "java":
		if r.Toolchain.Javac == "" || r.Toolchain.Java == "" {
			out.Verdict = "SE"
			out.ReasonCode = "CAPABILITY_UNAVAILABLE"
			return out, nil
		}
		className, err := javaClassNameForSpec(&job.Spec)
		if err != nil {
			return out, err
		}
		mainJava, err := GenerateJavaRunner(&job.Spec)
		if err != nil {
			return out, err
		}
		srcFile := className + ".java"
		if err := os.WriteFile(filepath.Join(ws, "CN.java"), []byte(templateCNJava), 0o600); err != nil {
			return out, err
		}
		if err := os.WriteFile(filepath.Join(ws, srcFile), []byte(job.Source), 0o600); err != nil {
			return out, err
		}
		if err := os.WriteFile(filepath.Join(ws, "Main.java"), []byte(mainJava), 0o600); err != nil {
			return out, err
		}
		compileArgv = []string{r.Toolchain.Javac, "-encoding", "UTF-8", filepath.Join(ws, "Main.java"), filepath.Join(ws, "CN.java"), filepath.Join(ws, srcFile)}
		runArgv = []string{r.Toolchain.Java, "-XX:+UseSerialGC", "-Xmx256m", "-cp", ws, "Main"}
	default:
		return out, fmt.Errorf("%w: %s", ErrUnknownRuntime, job.RuntimeID)
	}

	if len(compileArgv) > 0 {
		out.CompileAttempted = true
		comp := runPhase(parent, ws, compileArgv, "", compileTimeout, maxOutput)
		switch {
		case comp.OutputLimitExceeded:
			out.Verdict = "OLE"
			out.ReasonCode = "OUTPUT_LIMIT_EXCEEDED"
			return out, nil
		case comp.Cancelled:
			out.Verdict = "SE"
			out.ReasonCode = "CANCELLED"
			return out, cancelledDeadline(parent)
		case comp.TimedOut:
			out.Verdict = "TLE"
			out.ReasonCode = "COMPILE_TIME_LIMIT"
			return out, nil
		case comp.SpawnErr != nil:
			out.Verdict = "SE"
			out.ReasonCode = "GOJUDGE_UNAVAILABLE"
			return out, nil
		case comp.ExitCode != 0:
			out.Verdict = "CE"
			out.ReasonCode = "COMPILE_ERROR"
			out.CompileStderr = redactCompileStderr(comp.Stderr, ws, r.Workspaces.Root)
			return out, nil
		}
	} else if len(syntaxArgv) > 0 {
		out.SyntaxChecked = true
		chk := runPhase(parent, ws, syntaxArgv, "", compileTimeout, maxOutput)
		switch {
		case chk.OutputLimitExceeded:
			out.Verdict = "OLE"
			out.ReasonCode = "OUTPUT_LIMIT_EXCEEDED"
			return out, nil
		case chk.Cancelled:
			out.Verdict = "SE"
			out.ReasonCode = "CANCELLED"
			return out, cancelledDeadline(parent)
		case chk.TimedOut:
			out.Verdict = "TLE"
			out.ReasonCode = "COMPILE_TIME_LIMIT"
			return out, nil
		case chk.SpawnErr != nil:
			out.Verdict = "SE"
			out.ReasonCode = "GOJUDGE_UNAVAILABLE"
			return out, nil
		case chk.ExitCode != 0:
			out.Verdict = "CE"
			out.ReasonCode = "COMPILE_ERROR"
			out.CompileStderr = redactCompileStderr(chk.Stderr, ws, r.Workspaces.Root)
			return out, nil
		}
	}

	effLimits, err := job.Spec.Limits.Effective()
	if err != nil {
		return out, err
	}
	maxResultBytes := int64(effLimits.MaxBytes)
	out.RunAttempted = true
	resultFilePath := filepath.Join(ws, "result.json")

	if job.CustomRun {
		_ = os.Remove(resultFilePath)
		start := time.Now()
		phase := runPhase(parent, ws, runArgv, job.CustomInput, wallTimeout, maxOutput)
		elapsedMs := float64(time.Since(start).Microseconds()) / 1000.0
		co := &CustomOutput{
			Stdout:              phase.Stdout,
			Stderr:              redactCompileStderr(phase.Stderr, ws, r.Workspaces.Root),
			ExitCode:            phase.ExitCode,
			TimedOut:            phase.TimedOut,
			OutputLimitExceeded: phase.OutputLimitExceeded,
			TimeMs:              jsRound3(elapsedMs),
			MemoryKiB:           sandbox.PeakMemoryKiB(phase.State),
		}
		out.CustomOutput = co
		switch {
		case phase.OutputLimitExceeded:
			out.Verdict = "OLE"
			out.ReasonCode = "OUTPUT_LIMIT_EXCEEDED"
		case phase.Cancelled:
			out.Verdict = "SE"
			out.ReasonCode = "CANCELLED"
			return out, cancelledDeadline(parent)
		case phase.TimedOut:
			out.Verdict = "TLE"
			out.ReasonCode = "TIME_LIMIT_EXCEEDED"
		case phase.SpawnErr != nil:
			out.Verdict = "SE"
			out.ReasonCode = "GOJUDGE_UNAVAILABLE"
		case phase.ExitCode != 0:
			out.Verdict = "RE"
			out.ReasonCode = "RUNTIME_ERROR"
		default:
			rawResult, exceeded, rerr := readBoundedRegularFile(resultFilePath, maxResultBytes)
			if exceeded {
				co.OutputLimitExceeded = true
				out.Verdict = "OLE"
				out.ReasonCode = "OUTPUT_LIMIT_EXCEEDED"
				return out, nil
			}
			if rerr != nil {
				out.Verdict = "RE"
				out.ReasonCode = "INVALID_OUTPUT"
				return out, nil
			}
			parsedIn, _ := ParseBoundedJSON([]byte(job.CustomInput), job.Spec.Limits)
			decoded, derr := DecodeStructuredResult(&job.Spec, parsedIn, rawResult)
			if derr != nil {
				out.Verdict = "WA"
				out.ReasonCode = "INVALID_OUTPUT"
				return out, nil
			}
			env := map[string]any{}
			if decoded.HasValue {
				env["value"] = decoded.Value
			}
			if decoded.HasArguments {
				env["arguments"] = decoded.Arguments
			}
			wire, _ := StringifyWire(env)
			co.Result = wire
			out.Verdict = "AC"
			out.ReasonCode = "CUSTOM_RUN_EXECUTED"
		}
		return out, nil
	}

	out.Total = len(job.Testcases)
	out.Cases = make([]CaseResult, 0, len(job.Testcases))
	for _, tc := range job.Testcases {
		_ = os.Remove(resultFilePath)
		caseID := tc.ID
		if caseID == "" {
			caseID = fmt.Sprintf("case-%02d", len(out.Cases)+1)
		}
		phase := runPhase(parent, ws, runArgv, string(tc.Input), wallTimeout, maxOutput)
		cr := CaseResult{
			CaseID:              caseID,
			ExitCode:            phase.ExitCode,
			OutputLimitExceeded: phase.OutputLimitExceeded,
			TimedOut:            phase.TimedOut,
		}
		switch {
		case phase.OutputLimitExceeded:
			cr.Verdict = "OLE"
			cr.ReasonCode = "OUTPUT_LIMIT_EXCEEDED"
		case phase.Cancelled:
			cr.Verdict = "SE"
			cr.ReasonCode = "CANCELLED"
		case phase.TimedOut:
			cr.Verdict = "TLE"
			cr.ReasonCode = "TIME_LIMIT_EXCEEDED"
		case phase.SpawnErr != nil:
			cr.Verdict = "SE"
			cr.ReasonCode = "GOJUDGE_UNAVAILABLE"
		case phase.ExitCode != 0:
			if exhaustedMemory(phase.Stderr) {
				cr.Verdict = "MLE"
				cr.ReasonCode = "MEMORY_LIMIT_EXCEEDED"
			} else {
				cr.Verdict = "RE"
				cr.ReasonCode = "RUNTIME_ERROR"
			}
		default:
			rawResult, exceeded, rerr := readBoundedRegularFile(resultFilePath, maxResultBytes)
			if exceeded {
				cr.OutputLimitExceeded = true
				cr.Verdict = "OLE"
				cr.ReasonCode = "OUTPUT_LIMIT_EXCEEDED"
			} else if rerr != nil {
				cr.Verdict = "WA"
				cr.ReasonCode = "INVALID_OUTPUT"
			} else {
				cr.Verdict, cr.ReasonCode = CheckStructured(&job.Spec, tc.Input, rawResult, tc.Expected)
			}
		}
		out.Cases = append(out.Cases, cr)
		if cr.Verdict == "AC" {
			out.Passed++
			continue
		}
		out.Verdict = cr.Verdict
		out.ReasonCode = cr.ReasonCode
		return out, cancelledDeadline(parent)
	}
	out.Verdict = "AC"
	out.ReasonCode = "ALL_TESTS_MATCH"
	return out, nil
}
