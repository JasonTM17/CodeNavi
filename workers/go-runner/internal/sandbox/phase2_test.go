package sandbox

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestC16RemoveWorkspaceWithRetryChmodsDirsAndFilesBeforeRemoveAll(t *testing.T) {
	root := t.TempDir()
	ws := filepath.Join(root, "attempt-chmod")
	nested := filepath.Join(ws, "nested", "deep")
	if err := os.MkdirAll(nested, 0o700); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(nested, "locked.txt")
	if err := os.WriteFile(file, []byte("locked"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(file, 0o400); err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" {
		if err := os.Chmod(nested, 0); err != nil {
			t.Fatal(err)
		}
		if err := os.Chmod(filepath.Join(ws, "nested"), 0); err != nil {
			t.Fatal(err)
		}
		if err := os.Chmod(ws, 0); err != nil {
			t.Fatal(err)
		}
	}
	if err := RemoveWorkspaceWithRetry(ws); err != nil {
		t.Fatalf("RemoveWorkspaceWithRetry chmod 000/read-only tree: %v", err)
	}
	if _, err := os.Stat(ws); !os.IsNotExist(err) {
		t.Fatalf("workspace still present after cleanup: %v", err)
	}
}

func TestC16RemoveWorkspaceWithRetryDoesNotChmodSymlinkTarget(t *testing.T) {
	root := t.TempDir()
	outsideDir := t.TempDir()
	target := filepath.Join(outsideDir, "target.txt")
	if err := os.WriteFile(target, []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(target, 0o400); err != nil {
		t.Fatal(err)
	}
	ws := filepath.Join(root, "attempt-link")
	if err := os.MkdirAll(ws, 0o700); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(ws, "escape")
	if err := os.Symlink(target, link); err != nil {
		t.Skipf("symlink creation unavailable on this host: %v", err)
	}
	if err := RemoveWorkspaceWithRetry(ws); err != nil {
		t.Fatalf("cleanup with symlink: %v", err)
	}
	if _, err := os.Stat(target); err != nil {
		t.Fatalf("symlink target must survive workspace cleanup: %v", err)
	}
	if runtime.GOOS != "windows" {
		info, err := os.Stat(target)
		if err != nil {
			t.Fatal(err)
		}
		if info.Mode().Perm()&0o200 != 0 {
			t.Fatalf("symlink target must not be chmodded writable: %o", info.Mode().Perm())
		}
	}
}

func TestC25bMemoryEventsOOMKillParser(t *testing.T) {
	data := []byte("low 0\nhigh 0\nmax 1\noom 0\noom_kill 4\noom_group_kill 0\n")
	value, ok := ParseMemoryEventsOOMKill(data)
	if !ok || value != 4 {
		t.Fatalf("expected oom_kill=4, got %d ok=%t", value, ok)
	}
	if _, ok := ParseMemoryEventsOOMKill([]byte("max 10\noom 0\n")); ok {
		t.Fatal("missing oom_kill must be unavailable, not zero")
	}
	if _, ok := ParseMemoryEventsOOMKill([]byte("oom_kill not-a-number\n")); ok {
		t.Fatal("malformed oom_kill must be unavailable")
	}
}
