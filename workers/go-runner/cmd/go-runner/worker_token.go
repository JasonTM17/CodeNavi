package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
)

const maxWorkerTokenBytes = 4096

// loadWorkerTokenFromSource loads the worker token from a secret file path or
// from an inherited file descriptor ("fd:N"). Preferring a file/fd keeps the
// token out of the worker process environment, so learner children sharing the
// same UID cannot read /proc/<ppid>/environ.
func loadWorkerTokenFromSource(spec string) (string, error) {
	spec = strings.TrimSpace(spec)
	if spec == "" {
		return "", errors.New("empty worker token source")
	}
	var reader io.Reader
	var closeFn func() error
	if strings.HasPrefix(spec, "fd:") {
		fd, err := strconv.Atoi(strings.TrimPrefix(spec, "fd:"))
		if err != nil || fd < 3 {
			return "", errors.New("invalid worker token file descriptor")
		}
		f := os.NewFile(uintptr(fd), "worker-token-fd")
		if f == nil {
			return "", errors.New("invalid worker token file descriptor")
		}
		reader = f
		closeFn = f.Close
	} else {
		f, err := os.Open(spec)
		if err != nil {
			return "", fmt.Errorf("open worker token file: %w", err)
		}
		reader = f
		closeFn = f.Close
	}
	raw, readErr := io.ReadAll(io.LimitReader(reader, maxWorkerTokenBytes+1))
	if closeFn != nil {
		_ = closeFn()
	}
	if readErr != nil {
		return "", fmt.Errorf("read worker token: %w", readErr)
	}
	if len(raw) > maxWorkerTokenBytes {
		return "", errors.New("worker token file exceeds size limit")
	}
	token := strings.TrimSpace(string(raw))
	if token == "" {
		return "", errors.New("worker token file is empty")
	}
	if strings.ContainsAny(token, "\x00\r\n") {
		return "", errors.New("worker token contains invalid characters")
	}
	return token, nil
}
