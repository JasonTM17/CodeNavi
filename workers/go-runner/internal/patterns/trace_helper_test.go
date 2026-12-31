package patterns

import (
	"bufio"
	"context"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// TestPatternsTraceHelper is a helper process for the trace socket tests.
func TestPatternsTraceHelper(t *testing.T) {
	var mode, pidFile string
	for i, a := range os.Args {
		if a == "--" && i+1 < len(os.Args) {
			mode = os.Args[i+1]
			if i+2 < len(os.Args) {
				pidFile = os.Args[i+2]
			}
			break
		}
	}
	switch mode {
	case "sleep-child":
		for {
			time.Sleep(100 * time.Millisecond)
		}
	case "hold-trace":
		reader := bufio.NewReader(os.Stdin)
		addr, _ := reader.ReadString('\n')
		nonce, _ := reader.ReadString('\n')
		addr = strings.TrimSpace(addr)
		nonce = strings.TrimSpace(nonce)
		conn, err := net.Dial("tcp", addr)
		if err != nil {
			os.Exit(3)
		}
		_, _ = fmt.Fprintf(conn, "__CN_PAT_%s__ {\"phase\":\"DONE\",\"ok\":true}\n", nonce)
		tcpConn, ok := conn.(*net.TCPConn)
		if !ok {
			os.Exit(4)
		}
		connFile, err := tcpConn.File()
		if err != nil {
			os.Exit(5)
		}
		child := exec.Command(os.Args[0], "-test.run=^TestPatternsTraceHelper$", "--", "sleep-child")
		child.SysProcAttr = detachSysProcAttr()
		devnull, err := os.OpenFile(os.DevNull, os.O_RDWR, 0)
		if err == nil {
			child.Stdin = devnull
			child.Stdout = devnull
			child.Stderr = devnull
		}
		child.ExtraFiles = []*os.File{connFile}
		if err := child.Start(); err != nil {
			os.Exit(6)
		}
		if pidFile != "" {
			_ = os.WriteFile(pidFile, []byte(strconv.Itoa(child.Process.Pid)), 0o600)
		}
		if devnull != nil {
			_ = devnull.Close()
		}
		_ = connFile.Close()
		_ = conn.Close()
		os.Exit(0)
	}
}

func TestPatternsBackgroundChildHoldingTraceSocketDoesNotStall(t *testing.T) {
	dir := t.TempDir()
	pidFile := filepath.Join(dir, "holder.pid")
	argv := []string{os.Args[0], "-test.run=^TestPatternsTraceHelper$", "--", "hold-trace", pidFile}
	start := time.Now()
	out := runPhaseWithTrace(context.Background(), dir, argv, "trace-nonce-123", 8*time.Second, 1<<20)
	elapsed := time.Since(start)
	if raw, err := os.ReadFile(pidFile); err == nil {
		if pid, convErr := strconv.Atoi(strings.TrimSpace(string(raw))); convErr == nil && pid > 0 {
			defer func() {
				killTestPid(pid)
				deadline := time.Now().Add(2 * time.Second)
				for pidTestAlive(pid) && time.Now().Before(deadline) {
					time.Sleep(20 * time.Millisecond)
				}
			}()
		}
	}
	if elapsed > 4*time.Second {
		t.Fatalf("trace socket background holder stalled runPhaseWithTrace for %v", elapsed)
	}
	if !strings.Contains(out.Trace, "trace-nonce-123") || !strings.Contains(out.Trace, `"phase":"DONE"`) {
		t.Fatalf("trace data was not captured before socket teardown: %q", out.Trace)
	}
}
