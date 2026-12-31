package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func tokenBaseEnv(path string) map[string]string {
	return map[string]string{
		"CODENAVI_SPRING_URL":        "http://127.0.0.1:8080",
		"CODENAVI_WORKER_ID":         "worker-token-test",
		"CODENAVI_CAPABILITY":        "stdin_stdout:python",
		"CODENAVI_WORKER_TOKEN_FILE": path,
	}
}

func TestParseWorkerCLILoadsTokenFromFile(t *testing.T) {
	dir := t.TempDir()
	tokenPath := filepath.Join(dir, "worker_token")
	if err := os.WriteFile(tokenPath, []byte("file-token-123\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	env := tokenBaseEnv(tokenPath)
	cfg, err := parseWorkerCLI(nil, func(k string) string { return env[k] })
	if err != nil {
		t.Fatalf("parseWorkerCLI token file failed: %v", err)
	}
	if cfg.Token != "file-token-123" {
		t.Fatalf("expected token from file, got %q", cfg.Token)
	}

	// A file-provided token takes precedence over an env token so Compose can
	// migrate to secrets without leaving the token in /proc/<ppid>/environ.
	env["CODENAVI_WORKER_TOKEN"] = "env-token-should-not-win"
	cfg, err = parseWorkerCLI(nil, func(k string) string { return env[k] })
	if err != nil {
		t.Fatalf("parseWorkerCLI with env+file failed: %v", err)
	}
	if cfg.Token != "file-token-123" {
		t.Fatalf("token file must override env token, got %q", cfg.Token)
	}

	// An explicit -token flag still wins over the file.
	cfg, err = parseWorkerCLI([]string{"-token", "flag-token"}, func(k string) string { return env[k] })
	if err != nil {
		t.Fatalf("parseWorkerCLI with flag failed: %v", err)
	}
	if cfg.Token != "flag-token" {
		t.Fatalf("flag token must override file token, got %q", cfg.Token)
	}
}

func TestParseWorkerCLILoadsTokenFromFD(t *testing.T) {
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	if _, err := w.WriteString("fd-token-456\n"); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	env := tokenBaseEnv(fmt.Sprintf("fd:%d", r.Fd()))
	cfg, err := parseWorkerCLI(nil, func(k string) string { return env[k] })
	if err != nil {
		t.Fatalf("parseWorkerCLI fd token failed: %v", err)
	}
	if cfg.Token != "fd-token-456" {
		t.Fatalf("expected token from fd, got %q", cfg.Token)
	}
}

func TestParseWorkerCLITokenFileFailsClosed(t *testing.T) {
	dir := t.TempDir()
	missing := filepath.Join(dir, "missing")
	empty := filepath.Join(dir, "empty")
	if err := os.WriteFile(empty, []byte(" \n\t"), 0o600); err != nil {
		t.Fatal(err)
	}
	oversized := filepath.Join(dir, "oversized")
	if err := os.WriteFile(oversized, []byte(strings.Repeat("a", maxWorkerTokenBytes+1)), 0o600); err != nil {
		t.Fatal(err)
	}
	invalidFD := filepath.Join(dir, "unused")
	_ = invalidFD
	for name, spec := range map[string]string{
		"missing":   missing,
		"empty":     empty,
		"oversized": oversized,
		"bad fd":    "fd:not-a-number",
		"fd 0":      "fd:0",
	} {
		env := tokenBaseEnv(spec)
		env["CODENAVI_WORKER_TOKEN"] = "env-fallback-must-not-mask-file-error"
		if _, err := parseWorkerCLI(nil, func(k string) string { return env[k] }); err == nil {
			t.Fatalf("%s: expected token file error", name)
		}
	}
	// No token at all fails closed.
	env := tokenBaseEnv("")
	if _, err := parseWorkerCLI(nil, func(k string) string { return env[k] }); err == nil {
		t.Fatal("missing token must fail closed")
	}
}
