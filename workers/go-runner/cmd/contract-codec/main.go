// Command contract-codec evaluates job-v1 / result-v1 codec decisions for
// TC-46 cross-language parity. Exits 0 whenever evaluation completes so callers
// compare decision arrays rather than process exit codes.
package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"time"

	"codenavi.dev/workers/go-runner/internal/contract"
)

type inputCase struct {
	CaseID string          `json:"caseId"`
	Raw    json.RawMessage `json:"raw"`
	Kind   string          `json:"kind"`
}

func main() {
	var (
		nowFlag      = flag.String("now", "2027-01-01T00:00:00.000Z", "reference instant (RFC3339) for deadline expiry checks")
		maxBytesFlag = flag.Int("max-bytes", 1048576, "maximum allowed payload bytes (<=0 disables cap)")
		selfTest     = flag.Bool("self-test", false, "run cross-language wire codec self-test and print JSON")
	)
	flag.Parse()

	if *selfTest {
		writeJSON(contract.RunWireSelfTest())
		return
	}
	if flag.NArg() != 1 {
		fmt.Fprintln(os.Stderr, "usage: contract-codec [--now ISO] [--max-bytes N] <input.json> | --self-test")
		os.Exit(2)
	}
	now, err := time.Parse(time.RFC3339Nano, *nowFlag)
	if err != nil {
		fmt.Fprintf(os.Stderr, "invalid --now: %v\n", err)
		os.Exit(2)
	}
	rawIn, err := os.ReadFile(flag.Arg(0))
	if err != nil {
		fmt.Fprintf(os.Stderr, "read input: %v\n", err)
		os.Exit(2)
	}
	var cases []inputCase
	if err := json.Unmarshal(rawIn, &cases); err != nil {
		fmt.Fprintf(os.Stderr, "parse input array: %v\n", err)
		os.Exit(2)
	}

	out := make([]contract.Decision, 0, len(cases))
	for _, c := range cases {
		rawBytes := rawPayloadBytes(c.Raw)
		var code string
		if c.Kind == "result" {
			_, code = contract.ValidateResultMaxBytes(rawBytes, *maxBytesFlag)
		} else {
			_, code = contract.DecodeAndValidateJobMaxBytes(rawBytes, now, *maxBytesFlag)
		}
		out = append(out, contract.Decision{
			CaseID:   c.CaseID,
			Accepted: code == contract.CodeOK,
			Code:     code,
		})
	}
	writeJSON(out)
}

func rawPayloadBytes(raw json.RawMessage) []byte {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) > 0 && trimmed[0] == '"' {
		var s string
		if err := json.Unmarshal(trimmed, &s); err == nil {
			return []byte(s)
		}
	}
	var buf bytes.Buffer
	if err := json.Compact(&buf, raw); err == nil {
		return buf.Bytes()
	}
	return trimmed
}

func writeJSON(v any) {
	enc := json.NewEncoder(os.Stdout)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		fmt.Fprintf(os.Stderr, "encode output: %v\n", err)
		os.Exit(3)
	}
}
