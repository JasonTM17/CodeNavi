package algorithm

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"codenavi.dev/workers/go-runner/internal/sandbox"
)

// Approved-runtime file/argv mapping (split from runner.go for the worker LOC
// budget). Only fixed literal filenames and approved profile heads are ever
// produced here; learner-controlled strings never enter argv.

func sourceFileFor(runtimeID string) (string, error) {
	switch runtimeID {
	case "cpp":
		return "main.cpp", nil
	case "python":
		return "main.py", nil
	case "javascript":
		return "main.js", nil
	case "java":
		return "Main.java", nil
	default:
		return "", ErrUnknownRuntime
	}
}

func runtimeIsExecutable(runtimeID string) error {
	if _, err := sandbox.BuildArgv(runtimeID, sandbox.PhaseRun); err != nil {
		return fmt.Errorf("%w: %s", ErrUnknownRuntime, runtimeID)
	}
	if _, err := sourceFileFor(runtimeID); err != nil {
		return err
	}
	return nil
}

// TranslateApprovedArgv maps fixed approved profile argv heads to real host
// executables. Python always receives -B (and -I from the approved profile) so
// no bytecode files are written. `javac`/`java` are the only accepted Java heads.
func (r *Runner) TranslateApprovedArgv(approvedArgv []string, workspace string) ([]string, error) {
	if len(approvedArgv) == 0 {
		return nil, errors.New("empty approved argv")
	}
	switch approvedArgv[0] {
	case "python3":
		out := make([]string, 0, len(approvedArgv)+1)
		out = append(out, r.Toolchain.Python, "-B")
		out = append(out, resolveWorkspaceArg(approvedArgv[1:], workspace, "main.py")...)
		return out, nil
	case "node":
		out := make([]string, 0, len(approvedArgv))
		out = append(out, r.Toolchain.Node)
		out = append(out, resolveWorkspaceArg(approvedArgv[1:], workspace, "main.js")...)
		return out, nil
	case "g++":
		flags := sandbox.CppStrictCompileFlags(r.Toolchain.CppIncludes)
		out := make([]string, 0, len(approvedArgv)+len(flags))
		out = append(out, r.Toolchain.GPP)
		out = append(out, approvedArgv[1:]...)
		out = append(out, flags...)
		return out, nil
	case "javac":
		if r.Toolchain.Javac == "" {
			return nil, fmt.Errorf("%w: javac", ErrMissingToolchain)
		}
		out := make([]string, 0, len(approvedArgv))
		out = append(out, r.Toolchain.Javac)
		out = append(out, approvedArgv[1:]...)
		return out, nil
	case "java":
		if r.Toolchain.Java == "" {
			return nil, fmt.Errorf("%w: java", ErrMissingToolchain)
		}
		if len(approvedArgv) < 2 {
			return nil, errors.New("malformed approved java argv")
		}
		out := make([]string, 0, len(approvedArgv)+3)
		out = append(out, r.Toolchain.Java)
		out = append(out, approvedArgv[1:len(approvedArgv)-1]...)
		out = append(out, "-cp", workspace, approvedArgv[len(approvedArgv)-1])
		return out, nil
	case "./main":
		if _, err := os.Stat(filepath.Join(workspace, "main.exe")); err == nil {
			return []string{filepath.Join(workspace, "main.exe")}, nil
		}
		return []string{filepath.Join(workspace, "main")}, nil
	default:
		return nil, fmt.Errorf("unapproved argv head %q", approvedArgv[0])
	}
}

func resolveWorkspaceArg(args []string, workspace, sourceLiteral string) []string {
	out := append([]string(nil), args...)
	for i, arg := range out {
		if arg == sourceLiteral {
			out[i] = filepath.Join(workspace, sourceLiteral)
		}
	}
	return out
}

func (r *Runner) syntaxCheckArgv(runtimeID string) []string {
	switch runtimeID {
	case "python":
		return []string{r.Toolchain.Python, "-B", "-I", "-c", "import pathlib; compile(pathlib.Path('main.py').read_text(encoding='utf-8'), 'main.py', 'exec')"}
	case "javascript":
		return []string{r.Toolchain.Node, "--check", "main.js"}
	default:
		return nil
	}
}
