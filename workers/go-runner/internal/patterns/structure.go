package patterns

import (
	"strings"
)

func containsString(list []string, needle string) bool {
	for _, v := range list {
		if v == needle {
			return true
		}
	}
	return false
}

func boolDefault(p *bool, def bool) bool {
	if p == nil {
		return def
	}
	return *p
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	buf := [20]byte{}
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}

func mapRegex(items []string) []string {
	out := make([]string, len(items))
	for i, item := range items {
		out[i] = escapeRegex(item)
	}
	return out
}

func lineHasDelegation(line string, methods []string) bool {
	for _, method := range methods {
		for _, loc := range reMethodCall.FindAllStringSubmatchIndex(line, -1) {
			opStart := loc[0]
			called := line[loc[4]:loc[5]]
			if called != method {
				continue
			}
			prefix := strings.TrimRight(line[:opStart], " \t")
			if strings.HasSuffix(prefix, ")") || strings.HasSuffix(prefix, "]") {
				return true
			}
			m := reTrailIdent.FindStringSubmatch(prefix)
			if m == nil {
				continue
			}
			receiver := m[1]
			if receiver == "this" || receiver == "self" {
				continue
			}
			return true
		}
	}
	return false
}

func computeMetrics(stripped string, symbols parsedSymbols, checks []StructuralCheckOutcome) PatternStaticMetrics {
	branchCount := len(reBranchCount.FindAllStringIndex(stripped, -1))
	interfaceCount := 0
	for _, t := range symbols.Types {
		abstract := t.IsAbstractLike
		if !abstract {
			for _, other := range symbols.Types {
				if other.Name != t.Name && containsString(other.Bases, t.Name) {
					abstract = true
					break
				}
			}
		}
		if abstract {
			interfaceCount++
		}
	}
	couplingFailures := 0
	passedChecks := 0
	for _, c := range checks {
		if c.Passed {
			passedChecks++
		} else if c.Kind == "forbid_concrete_coupling" || c.Kind == "forbid_type_dispatch" {
			couplingFailures++
		}
	}
	newCount := len(reNewCount.FindAllStringIndex(stripped, -1))
	failedChecks := len(checks) - passedChecks
	return PatternStaticMetrics{
		CyclomaticComplexity: 1 + branchCount,
		CouplingScore:        couplingFailures*10 + newCount,
		BranchCount:          branchCount,
		InterfaceCount:       interfaceCount,
		ScoreDelta:           passedChecks*10 - failedChecks*15,
	}
}

// AnalyzeDesignPatternStructure is the Go-native structural analyzer covering
// the clean judge-patterns structural rule contract.
func AnalyzeDesignPatternStructure(source, runtime string, rules []StructuralRule) StructuralAnalysisResult {
	stripped := stripCommentsAndStrings(source, runtime)
	symbols := extractSymbols(stripped, runtime)
	checks := make([]StructuralCheckOutcome, 0, len(rules))
	for _, rule := range rules {
		switch rule.Kind {
		case "require_declarations":
			checks = append(checks, checkRequireDeclarations(rule, symbols))
		case "forbid_type_dispatch":
			checks = append(checks, checkForbidTypeDispatch(rule, symbols, stripped, runtime))
		case "forbid_concrete_coupling":
			checks = append(checks, checkForbidConcreteCoupling(rule, symbols, stripped, runtime))
		case "require_delegation":
			checks = append(checks, checkRequireDelegation(rule, symbols, stripped, runtime))
		case "require_encapsulation":
			checks = append(checks, checkRequireEncapsulation(rule, symbols, runtime))
		default:
			checks = append(checks, StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: false,
				ReasonCode: "UNKNOWN_STRUCTURAL_RULE", Message: "Unsupported structural rule kind: " + rule.Kind})
		}
	}
	passed := true
	reasonCode := ""
	for _, c := range checks {
		if !c.Passed {
			passed = false
			reasonCode = c.ReasonCode
			break
		}
	}
	return StructuralAnalysisResult{
		Passed:       passed,
		ReasonCode:   reasonCode,
		Checks:       checks,
		Metrics:      computeMetrics(stripped, symbols, checks),
		StrippedCode: stripped,
	}
}
