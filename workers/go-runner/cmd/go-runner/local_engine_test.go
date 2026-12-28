package main

import (
	"io"
	"strings"
	"testing"
)

func TestLocalResultPipeEnforcesLimit(t *testing.T) {
	var output boundedResult
	var reader io.Reader = struct{ io.Reader }{strings.NewReader(strings.Repeat("x", 17*1024))}
	if _, err := io.Copy(&output, reader); err == nil || output.buffer.Len() > 16*1024 {
		t.Fatal("engine output cap was bypassed")
	}
}
