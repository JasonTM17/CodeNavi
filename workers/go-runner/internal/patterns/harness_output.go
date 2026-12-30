package patterns

import (
	"encoding/json"
	"regexp"
	"strings"
)

type parsedPhase struct {
	Passed      bool
	PassedCount int
	TotalCount  int
	ReasonCode  string
	HasCounts   bool
}

var reReasonCode = regexp.MustCompile(`^[A-Z][A-Z0-9_]{0,79}$`)

func parseHarnessOutput(stdout, nonce, purpose string) (valid bool, reasonCode string, phases map[string]parsedPhase) {
	phases = map[string]parsedPhase{}
	prefix := "__CN_PAT_" + nonce + "__ "
	seen := map[string]map[string]json.RawMessage{}
	sawDone := false
	for _, rawLine := range strings.Split(strings.ReplaceAll(stdout, "\r\n", "\n"), "\n") {
		if !strings.HasPrefix(rawLine, prefix) {
			continue
		}
		jsonPart := strings.TrimSpace(rawLine[len(prefix):])
		var obj map[string]json.RawMessage
		if err := json.Unmarshal([]byte(jsonPart), &obj); err != nil {
			return false, "HARNESS_PROTOCOL_VIOLATION", phases
		}
		var phase string
		if raw, ok := obj["phase"]; !ok || json.Unmarshal(raw, &phase) != nil {
			return false, "HARNESS_PROTOCOL_VIOLATION", phases
		}
		if phase == "DONE" {
			var okVal bool
			if sawDone || json.Unmarshal(obj["ok"], &okVal) != nil || !okVal {
				return false, "HARNESS_PROTOCOL_VIOLATION", phases
			}
			sawDone = true
			continue
		}
		if phase != "A" && phase != "B" && phase != "C" {
			return false, "HARNESS_PROTOCOL_VIOLATION", phases
		}
		if _, dup := seen[phase]; dup {
			return false, "HARNESS_PROTOCOL_VIOLATION", phases
		}
		seen[phase] = obj
	}
	if !sawDone || seen["A"] == nil || seen["B"] == nil {
		return false, "HARNESS_PROTOCOL_VIOLATION", phases
	}
	if purpose == "run" && seen["C"] != nil {
		return false, "HARNESS_PROTOCOL_VIOLATION", phases
	}
	if purpose != "run" && seen["C"] == nil {
		return false, "HARNESS_PROTOCOL_VIOLATION", phases
	}
	for key, obj := range seen {
		var passed bool
		_ = json.Unmarshal(obj["passed"], &passed)
		pp := parsedPhase{Passed: passed}
		var passedCount, totalCount int
		if raw, ok := obj["passedCount"]; ok && json.Unmarshal(raw, &passedCount) == nil && passedCount >= 0 {
			pp.PassedCount = passedCount
			pp.HasCounts = true
		}
		if raw, ok := obj["totalCount"]; ok && json.Unmarshal(raw, &totalCount) == nil && totalCount >= 0 {
			pp.TotalCount = totalCount
		}
		if raw, ok := obj["reasonCode"]; ok {
			var rc string
			if json.Unmarshal(raw, &rc) == nil && reReasonCode.MatchString(rc) {
				pp.ReasonCode = rc
			}
		}
		phases[key] = pp
	}
	return true, "", phases
}

func skippedPhase(reasonCode string, totalCount int) PhasePreview {
	return PhasePreview{Passed: false, PassedCount: 0, TotalCount: maxCount(totalCount), ReasonCode: reasonCode}
}

func skippedPhases(spec DesignPatternSpec, purpose, reasonCode string) map[string]PhasePreview {
	out := map[string]PhasePreview{
		"phaseA": skippedPhase(reasonCode, spec.Phases.PhaseA.TotalCount),
		"phaseB": skippedPhase(reasonCode, spec.Phases.PhaseB.TotalCount),
	}
	if purpose != "run" && spec.Phases.PhaseC != nil {
		out["phaseC"] = skippedPhase(reasonCode, spec.Phases.PhaseC.TotalCount)
	}
	return out
}

func phaseCount(purpose string, spec DesignPatternSpec) int {
	if purpose != "run" && spec.Phases.PhaseC != nil {
		return 3
	}
	return 2
}

func previewFromParsed(pp parsedPhase) PhasePreview {
	return PhasePreview{Passed: pp.Passed, PassedCount: pp.PassedCount, TotalCount: pp.TotalCount, ReasonCode: pp.ReasonCode}
}
