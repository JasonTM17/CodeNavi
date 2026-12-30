package sandbox

// Phase identifies compile or run execution phase.
type Phase string

const (
	PhaseCompile Phase = "compile"
	PhaseRun     Phase = "run"
)

// RuntimeProfile is an approved immutable command profile. Only fixed literal
// source/binary names are appended; learner-controlled strings NEVER enter argv.
type RuntimeProfile struct {
	RuntimeID   string
	CompileBase []string
	RunBase     []string
	SourceFile  string
	BinaryName  string
	HasCompile  bool
}

var approvedProfiles = map[string]RuntimeProfile{
	"python": {
		RuntimeID:  "python",
		RunBase:    []string{"python3", "-I"},
		SourceFile: "main.py",
	},
	"javascript": {
		RuntimeID:  "javascript",
		RunBase:    []string{"node"},
		SourceFile: "main.js",
	},
	"cpp": {
		RuntimeID:   "cpp",
		CompileBase: []string{"g++", "-std=c++17", "-O2"},
		SourceFile:  "main.cpp",
		BinaryName:  "main",
		HasCompile:  true,
	},
	"c": {
		RuntimeID:   "c",
		CompileBase: []string{"gcc", "-std=c17", "-O2"},
		SourceFile:  "main.c",
		BinaryName:  "main",
		HasCompile:  true,
	},
	"java": {
		RuntimeID:   "java",
		CompileBase: []string{"javac", "-encoding", "UTF-8"},
		RunBase:     []string{"java", "-XX:+UseSerialGC", "-Xmx256m", "-XX:MaxMetaspaceSize=96m", "-XX:-UsePerfData", "-Dfile.encoding=UTF-8"},
		SourceFile:  "Main.java",
		BinaryName:  "Main",
		HasCompile:  true,
	},
}

// BuildArgv constructs a fresh fixed argv slice from the approved table and
// fixed literal filenames ONLY. The returned slice is always a new allocation
// so caller mutation can never poison the profile table.
func BuildArgv(runtimeID string, phase Phase) ([]string, error) {
	p, ok := approvedProfiles[runtimeID]
	if !ok {
		return nil, ErrUnknownRuntime
	}
	switch phase {
	case PhaseCompile:
		if !p.HasCompile {
			return []string{}, nil // interpreted runtimes have no compile argv
		}
		argv := append([]string(nil), p.CompileBase...)
		argv = append(argv, p.SourceFile)
		if runtimeID == "cpp" || runtimeID == "c" {
			argv = append(argv, "-o", p.BinaryName)
		}
		if runtimeID == "c" {
			argv = append(argv, "-lm")
		}
		return argv, nil
	case PhaseRun:
		if len(p.RunBase) > 0 {
			argv := append([]string(nil), p.RunBase...)
			switch runtimeID {
			case "python", "javascript":
				argv = append(argv, p.SourceFile)
			case "java":
				argv = append(argv, p.BinaryName)
			}
			return argv, nil
		}
		if p.BinaryName != "" {
			return []string{"./" + p.BinaryName}, nil
		}
		return nil, ErrUnsupportedPhase
	default:
		return nil, ErrUnsupportedPhase
	}
}

// JavaRunFlags returns a copy of the approved `java` interpreter flags (RunBase
// without the binary name) so every runner shares one flag source of truth.
func JavaRunFlags() []string {
	base := approvedProfiles["java"].RunBase
	if len(base) <= 1 {
		return nil
	}
	return append([]string(nil), base[1:]...)
}

// ApprovedArgvHeads returns the exact executable heads BuildArgv can emit. Any
// host translation layer must reject a head that is not in this closed set.
func ApprovedArgvHeads() []string {
	heads := make([]string, 0, len(approvedProfiles))
	for _, p := range approvedProfiles {
		if len(p.CompileBase) > 0 {
			heads = append(heads, p.CompileBase[0])
		}
		if len(p.RunBase) > 0 {
			heads = append(heads, p.RunBase[0])
		} else if p.BinaryName != "" {
			heads = append(heads, "./"+p.BinaryName)
		}
	}
	return heads
}
