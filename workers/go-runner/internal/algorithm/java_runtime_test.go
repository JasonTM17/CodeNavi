package algorithm

import (
	"context"
	"strings"
	"testing"
	"time"

	"codenavi.dev/workers/go-runner/internal/sandbox"
)

// V3-P1-T03 — Java is the fourth approved language runtime. These cases prove
// AC/CE/RE/TLE/MLE on real host processes plus the closed argv allowlist.
const javaSumSource = `import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;

public class Main {
    public static void main(String[] args) throws Exception {
        BufferedReader br = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder();
        String line;
        while ((line = br.readLine()) != null) {
            sb.append(line).append(' ');
        }
        String[] parts = sb.toString().trim().split("\\s+");
        if (parts.length == 0 || parts[0].isEmpty()) {
            System.out.println(0);
            return;
        }
        int n = Integer.parseInt(parts[0]);
        long total = 0;
        for (int i = 1; i <= n && i < parts.length; i++) {
            total += Long.parseLong(parts[i]);
        }
        System.out.println(total);
    }
}
`

func javaTokensCases() []Testcase {
	return []Testcase{
		{ID: "sample", Input: "4\n7 -3 0 9\n", Expected: "13\n"},
		{ID: "zero", Input: "0\n", Expected: "0\n"},
	}
}

func TestJavaRuntimeRealRunsAndMemoryVerdict(t *testing.T) {
	root := t.TempDir()
	runner, err := NewRunner(root)
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	if runner.Toolchain.Javac == "" || runner.Toolchain.Java == "" {
		t.Skip("host JDK (javac/java) is not installed; Java runtime stays NOT_RUN on this host")
	}

	cmp := Comparison{Kind: "tokens"}
	cases := []struct {
		name   string
		job    JobSpec
		verify func(t *testing.T, res Result)
	}{
		{
			name: "java_ac",
			job: JobSpec{JobID: "java-ac", RuntimeID: "java", Source: javaSumSource, Comparison: cmp,
				Testcases: javaTokensCases()},
			verify: func(t *testing.T, res Result) {
				if res.Verdict != "AC" || res.ReasonCode != "ALL_TESTS_MATCH" || res.Passed != 2 || res.Total != 2 {
					t.Fatalf("java AC unexpected: %+v", res)
				}
				if !res.CompileAttempted || !res.RunAttempted {
					t.Fatalf("java AC must compile and run: compile=%t run=%t", res.CompileAttempted, res.RunAttempted)
				}
				if len(res.HostCompileArgv) == 0 || res.HostCompileArgv[0] != "javac" {
					t.Fatalf("java compile must use the approved javac head, got %v", res.HostCompileArgv)
				}
				if len(res.HostRunArgv) == 0 || res.HostRunArgv[0] != "java" {
					t.Fatalf("java run must use the approved java head, got %v", res.HostRunArgv)
				}
				for _, flag := range []string{
					"-XX:+UseSerialGC", "-Xmx256m", "-XX:MaxMetaspaceSize=96m",
					"-XX:-UsePerfData", "-Dfile.encoding=UTF-8",
				} {
					if !containsArg(res.HostRunArgv, flag) {
						t.Fatalf("java run argv missing bounded flag %q: %v", flag, res.HostRunArgv)
					}
				}
			},
		},
		{
			name: "java_ce",
			job: JobSpec{JobID: "java-ce", RuntimeID: "java",
				Source:     "public class Main { public static void main(String[] a) { missing semicolon } }\n",
				Comparison: cmp, Testcases: javaTokensCases()[:1]},
			verify: func(t *testing.T, res Result) {
				if res.Verdict != "CE" || res.ReasonCode != "COMPILE_ERROR" {
					t.Fatalf("java CE unexpected: %+v", res)
				}
				if res.RunAttempted {
					t.Fatalf("java CE must not run")
				}
				if res.CompileStderr == "" {
					t.Fatalf("java CE must record bounded compiler stderr")
				}
			},
		},
		{
			name: "java_re",
			job: JobSpec{JobID: "java-re", RuntimeID: "java",
				Source:     "public class Main { public static void main(String[] a) { throw new RuntimeException(\"boom\"); } }\n",
				Comparison: cmp, Testcases: javaTokensCases()[:1]},
			verify: func(t *testing.T, res Result) {
				if res.Verdict != "RE" || res.ReasonCode != "RUNTIME_ERROR" {
					t.Fatalf("java RE unexpected: %+v", res)
				}
				if res.Cases[0].ExitCode == 0 {
					t.Fatalf("java RE must expose a non-zero exit code: %+v", res.Cases[0])
				}
			},
		},
		{
			name: "java_tle",
			job: JobSpec{JobID: "java-tle", RuntimeID: "java",
				Source:     "public class Main { public static void main(String[] a) { while (true) { } } }\n",
				Comparison: cmp, Testcases: javaTokensCases()[:1], WallTimeout: time.Second},
			verify: func(t *testing.T, res Result) {
				if res.Verdict != "TLE" || res.ReasonCode != "TIME_LIMIT_EXCEEDED" {
					t.Fatalf("java TLE unexpected: %+v", res)
				}
				if !res.Cases[0].TimedOut {
					t.Fatalf("java TLE must flag TimedOut: %+v", res.Cases[0])
				}
			},
		},
		{
			name: "java_mle",
			job: JobSpec{JobID: "java-mle", RuntimeID: "java",
				Source: `import java.util.ArrayList;
public class Main {
    public static void main(String[] a) {
        ArrayList<byte[]> blocks = new ArrayList<>();
        for (int i = 0; i < 100000; i++) {
            blocks.add(new byte[1024 * 1024]);
        }
        System.out.println(blocks.size());
    }
}
`, Comparison: cmp, Testcases: javaTokensCases()[:1], WallTimeout: 20 * time.Second},
			verify: func(t *testing.T, res Result) {
				if res.Verdict != "MLE" || res.ReasonCode != "MEMORY_LIMIT_EXCEEDED" {
					t.Fatalf("java MLE unexpected: %+v", res)
				}
			},
		},
	}

	for _, tc := range cases {
		res, runErr := runner.Run(context.Background(), tc.job)
		if runErr != nil {
			t.Fatalf("%s: unexpected error: %v", tc.name, runErr)
		}
		tc.verify(t, res)
		if !res.CleanupConfirmed || !res.WorkspaceRemoved {
			t.Fatalf("%s: cleanup not confirmed: confirmed=%t removed=%t", tc.name, res.CleanupConfirmed, res.WorkspaceRemoved)
		}
	}
}

// The translated host argv must only ever start from an approved profile head.
func TestTranslateApprovedArgvAllowlist(t *testing.T) {
	root := t.TempDir()
	runner, err := NewRunner(root)
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}

	// Closed head set: only the heads BuildArgv can emit for the runtimes this
	// runner advertises (cpp, python, javascript, java) are translatable.
	heads := []string{"g++", "python3", "node", "javac", "java", "./main"}
	for _, head := range heads {
		if head == "javac" && runner.Toolchain.Javac == "" {
			continue
		}
		if head == "java" && runner.Toolchain.Java == "" {
			continue
		}
		if head == "./main" {
			// The compiled binary head is already a host path, not a resolved tool.
			continue
		}
		argv, argvErr := runner.TranslateApprovedArgv([]string{head, "ARG"}, root)
		if argvErr != nil {
			t.Fatalf("approved head %q must translate: %v", head, argvErr)
		}
		if len(argv) == 0 || argv[0] == head {
			t.Fatalf("approved head %q must map to a resolved host executable: %v", head, argv)
		}
	}
	for _, unreachable := range []string{"gcc"} {
		if argv, err := runner.TranslateApprovedArgv([]string{unreachable, "-o", "main"}, root); err == nil {
			t.Fatalf("head %q belongs to a runtime this runner does not advertise and must stay rejected: %v", unreachable, argv)
		}
	}

	for _, bad := range []string{"bash", "sh", "python3.11", "/bin/sh", "curl", "", "JAVA"} {
		if _, badErr := runner.TranslateApprovedArgv([]string{bad}, root); badErr == nil {
			t.Fatalf("unapproved argv head %q must be rejected", bad)
		}
	}

	compileArgv, compileErr := sandbox.BuildArgv("java", sandbox.PhaseCompile)
	if compileErr != nil {
		t.Fatalf("BuildArgv(java, compile): %v", compileErr)
	}
	if compileArgv[0] != "javac" {
		t.Fatalf("java compile head must be javac, got %v", compileArgv)
	}
	runArgv, runErr := sandbox.BuildArgv("java", sandbox.PhaseRun)
	if runErr != nil {
		t.Fatalf("BuildArgv(java, run): %v", runErr)
	}
	if runArgv[0] != "java" || runArgv[len(runArgv)-1] != "Main" {
		t.Fatalf("java run argv must be java <flags> Main, got %v", runArgv)
	}
}

func containsArg(argv []string, needle string) bool {
	for _, v := range argv {
		if v == needle {
			return true
		}
	}
	return false
}

func TestJavaRunFlagsAreSharedAndImmutable(t *testing.T) {
	flags := sandbox.JavaRunFlags()
	if len(flags) == 0 {
		t.Fatalf("java run flags must not be empty")
	}
	if strings.Contains(strings.Join(flags, " "), "Main") {
		t.Fatalf("java run flags must not carry a binary name: %v", flags)
	}
	if !containsArg(flags, "-Xmx256m") || !containsArg(flags, "-XX:MaxMetaspaceSize=96m") {
		t.Fatalf("java run flags must bound heap and metaspace: %v", flags)
	}
	flags[0] = "poisoned"
	if again := sandbox.JavaRunFlags(); again[0] == "poisoned" {
		t.Fatalf("JavaRunFlags must return a defensive copy, got %v", again)
	}
}
