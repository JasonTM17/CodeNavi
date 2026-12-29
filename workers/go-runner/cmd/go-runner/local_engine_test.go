package main

import (
	"context"
	"io"
	"strings"
	"testing"
)

func TestLocalAdapterEnvironmentIsCapabilityScoped(t *testing.T) {
	keys := []string{"CODENAVI_LOCAL_FREE_SOURCE", "CODENAVI_MYSQL_IMAGE_DIGEST", "CODENAVI_SQL_IMAGE_DIGEST",
		"CODENAVI_SQL_TOKEN", "CODENAVI_SQL_URL", "CODENAVI_WORKER_TOKEN", "GO_JUDGE_URL"}
	for _, key := range keys {
		t.Setenv(key, "synthetic")
	}
	for capability, want := range map[string]string{
		"sql_query:mysql":             "CODENAVI_SQL_URL CODENAVI_SQL_TOKEN CODENAVI_MYSQL_IMAGE_DIGEST",
		"sql_query:postgresql":        "CODENAVI_SQL_URL CODENAVI_SQL_TOKEN CODENAVI_SQL_IMAGE_DIGEST",
		"system_design:sysdesign_sim": "",
		"stdin_stdout:javascript":     "GO_JUDGE_URL",
		"design_pattern:javascript":   "GO_JUDGE_URL",
	} {
		engine := localEngine{node: "node", capability: capability}
		got := strings.Join(engine.command(context.Background(), "probe").Env, "\n")
		for _, key := range keys {
			expect := key == "CODENAVI_LOCAL_FREE_SOURCE" || strings.Contains(want, key)
			if strings.Contains(got, key+"=synthetic") != expect {
				t.Errorf("%s: unexpected visibility for %s", capability, key)
			}
		}
	}
}

func TestLocalResultPipeEnforcesLimit(t *testing.T) {
	var output boundedResult
	var reader io.Reader = struct{ io.Reader }{strings.NewReader(strings.Repeat("x", 17*1024))}
	if _, err := io.Copy(&output, reader); err == nil || output.buffer.Len() > 16*1024 {
		t.Fatal("engine output cap was bypassed")
	}
}
