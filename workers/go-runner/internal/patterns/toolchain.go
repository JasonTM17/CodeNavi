// Toolchain discovery for the Design Patterns runner, split out of runner.go so
// the production file stays inside the 600-LOC gate.
package patterns

import (
	"errors"
	"fmt"
	"os/exec"

	"codenavi.dev/workers/go-runner/internal/sandbox"
)

type toolchain struct {
	GPP         string
	Python      string
	Node        string
	Javac       string
	Java        string
	CppIncludes []string
}

func detectToolchain(workspaceRoot string) (*toolchain, error) {
	gpp, err := exec.LookPath("g++")
	if err != nil {
		return nil, fmt.Errorf("%w: g++", ErrMissingToolchain)
	}
	cppIncludes, err := sandbox.DiscoverCppSystemIncludes(gpp, workspaceRoot)
	if err != nil {
		return nil, fmt.Errorf("%w: g++ includes: %v", ErrMissingToolchain, err)
	}
	python, err := lookupFirst("python", "python3")
	if err != nil {
		return nil, fmt.Errorf("%w: python", ErrMissingToolchain)
	}
	node, err := exec.LookPath("node")
	if err != nil {
		return nil, fmt.Errorf("%w: node", ErrMissingToolchain)
	}
	javac, java := sandbox.ResolveJavaToolchain()
	return &toolchain{GPP: gpp, Python: python, Node: node, Javac: javac, Java: java, CppIncludes: cppIncludes}, nil
}

func lookupFirst(names ...string) (string, error) {
	for _, name := range names {
		if p, err := exec.LookPath(name); err == nil {
			return p, nil
		}
	}
	return "", errors.New("none of the candidate executables exist on PATH")
}

// RequireJavaToolchain fails closed when the java runtime was admitted on a
// worker without a JDK: javac and java are both needed to build and run a
// design-pattern attempt, and discovering that per submission would burn the
// lease instead of refusing the capability at startup.
func (r *Runner) RequireJavaToolchain() error {
	if r == nil {
		return errors.New("patterns runner not initialized")
	}
	if r.Toolchain == nil || r.Toolchain.Javac == "" {
		return errors.New("java runtime requested but javac is unavailable")
	}
	if r.Toolchain.Java == "" {
		return errors.New("java runtime requested but the java launcher is unavailable")
	}
	return nil
}
