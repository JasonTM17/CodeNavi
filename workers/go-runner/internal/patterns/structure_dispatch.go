package patterns

import (
	"regexp"
	"strings"
)

func isTypeDispatchCondition(cond string, discriminators []string, forbidInstanceof bool) bool {
	if strings.Contains(cond, `"__STR__"`) || strings.Contains(cond, `'__STR__'`) {
		return true
	}
	if forbidInstanceof && regexp.MustCompile(`\b(isinstance|instanceof|typeof|dynamic_cast|typeid|getClass)\b`).MatchString(cond) {
		return true
	}
	if len(discriminators) == 0 {
		discriminators = defaultDiscriminators
	}
	parts := make([]string, len(discriminators))
	for i, d := range discriminators {
		parts[i] = regexp.QuoteMeta(d)
	}
	word := `(?i)\b(` + strings.Join(parts, "|") + `)\b`
	if regexp.MustCompile(word + `.*(===?|!==?|\.equals)`).MatchString(cond) {
		return true
	}
	return regexp.MustCompile(`(===?|!==?|\.equals)[^;\n]*` + word).MatchString(cond)
}

func isAliasKeyword(name string) bool {
	switch name {
	case "if", "elif", "else", "for", "while", "return", "def", "class", "function",
		"const", "let", "var", "new", "throw", "switch", "case", "try", "catch", "import":
		return true
	}
	return false
}

// expandDiscriminatorAliases follows simple assignments such as `k = kind`,
// `const k = self.kind`, or `String k = kind` so a renamed discriminator does
// not escape type-dispatch detection.
func expandDiscriminatorAliases(body string, discriminators []string) []string {
	out := append([]string(nil), discriminators...)
	known := map[string]bool{}
	for _, d := range discriminators {
		known[strings.ToLower(d)] = true
	}
	assignRe := regexp.MustCompile(`(?:^|[;{}\n])[ \t]*(?:(?:final|const|let|var|private|public|protected|static)[ \t]+)*(?:[A-Za-z_$][A-Za-z0-9_$<>\[\], ?.]*[ \t]+)?(?:(?:self|this)\.)?([A-Za-z_$][A-Za-z0-9_$]*)[ \t]*(?::=|=)[ \t]*([^=\s;][^;\n]*)`)
	for iteration := 0; iteration < 3; iteration++ {
		changed := false
		for _, match := range assignRe.FindAllStringSubmatch(body, -1) {
			lhs, rhs := match[1], match[2]
			if isAliasKeyword(lhs) || known[strings.ToLower(lhs)] {
				continue
			}
			for existing := range known {
				if regexp.MustCompile(`(?i)\b` + regexp.QuoteMeta(existing) + `\b`).MatchString(rhs) {
					known[strings.ToLower(lhs)] = true
					out = append(out, lhs)
					changed = true
					break
				}
			}
		}
		if !changed {
			break
		}
	}
	return out
}

type pythonIfHeader struct {
	kw   string
	cond string
}

func normalizeWhitespace(s string) string {
	return strings.Join(strings.Fields(s), " ")
}

func extractPythonIfHeaders(body string) []pythonIfHeader {
	re := regexp.MustCompile(`(?m)^[ \t]*(if|elif)\b`)
	locs := re.FindAllStringSubmatchIndex(body, -1)
	out := make([]pythonIfHeader, 0, len(locs))
	for _, loc := range locs {
		kw := body[loc[2]:loc[3]]
		start := loc[1]
		depth := 0
		i := start
		var sb strings.Builder
		found := false
		for i < len(body) {
			c := body[i]
			switch c {
			case '(', '[', '{':
				depth++
			case ')', ']', '}':
				if depth > 0 {
					depth--
				}
			case ':':
				if depth == 0 {
					found = true
				}
			case '\n':
				if depth == 0 {
					j := i - 1
					for j >= start && (body[j] == ' ' || body[j] == '\t' || body[j] == '\r') {
						j--
					}
					if j < start || body[j] != '\\' {
						found = false
						i = len(body)
						continue
					}
				}
			}
			if c == ':' && depth == 0 {
				break
			}
			if c == '\n' && depth == 0 {
				j := i - 1
				for j >= start && (body[j] == ' ' || body[j] == '\t' || body[j] == '\r') {
					j--
				}
				if j < start || body[j] != '\\' {
					break
				}
			}
			sb.WriteByte(c)
			i++
		}
		if !found {
			continue
		}
		out = append(out, pythonIfHeader{kw: kw, cond: normalizeWhitespace(sb.String())})
	}
	return out
}

func detectTypeDispatchInBody(body, runtime string, rule StructuralRule) string {
	discriminators := rule.Discriminators
	if len(discriminators) == 0 {
		discriminators = defaultDiscriminators
	}
	discriminators = expandDiscriminatorAliases(body, discriminators)
	forbidInstanceof := boolDefault(rule.ForbidInstanceof, true)
	if runtime != "python" {
		reSwitch := regexp.MustCompile(`\bswitch\s*\(([^)]+)\)\s*\{`)
		locs := reSwitch.FindAllStringSubmatchIndex(body, -1)
		for _, loc := range locs {
			cond := body[loc[2]:loc[3]]
			openIdx := loc[1] - 1
			closeIdx := findMatchingBrace(body, openIdx)
			if closeIdx > len(body) {
				closeIdx = len(body)
			}
			switchBody := body[openIdx+1 : closeIdx]
			caseCount := len(regexp.MustCompile(`\bcase\b`).FindAllStringIndex(switchBody, -1))
			if caseCount >= 2 || (caseCount >= 1 && isTypeDispatchCondition(cond, discriminators, forbidInstanceof)) {
				return "Forbidden switch-based type dispatch (" + itoa(caseCount) + " cases)"
			}
		}
	} else {
		reMatch := regexp.MustCompile(`(?m)^\s*match\s+([^:\n]+):`)
		locs := reMatch.FindAllStringSubmatchIndex(body, -1)
		for _, loc := range locs {
			start := loc[1]
			end := start + 600
			if end > len(body) {
				end = len(body)
			}
			tail := body[start:end]
			caseCount := len(regexp.MustCompile(`(?m)^\s*case\s+`).FindAllStringIndex(tail, -1))
			if caseCount >= 2 {
				return "Forbidden match-based type dispatch (" + itoa(caseCount) + " cases)"
			}
		}
	}

	if runtime == "python" {
		chainBranches := 0
		dispatchBranches := 0
		standaloneStringIfs := 0
		for _, header := range extractPythonIfHeaders(body) {
			kw := header.kw
			cond := header.cond
			isDispatch := isTypeDispatchCondition(cond, discriminators, forbidInstanceof)
			if kw == "if" {
				if chainBranches >= 2 && dispatchBranches >= 2 {
					return "Forbidden elif type-dispatch chain (" + itoa(dispatchBranches) + " branches)"
				}
				chainBranches = 1
				if isDispatch {
					dispatchBranches = 1
				} else {
					dispatchBranches = 0
				}
				if strings.Contains(cond, `"__STR__"`) || strings.Contains(cond, `'__STR__'`) || regexp.MustCompile(`\bisinstance\s*\(`).MatchString(cond) {
					standaloneStringIfs++
				}
			} else {
				chainBranches++
				if isDispatch {
					dispatchBranches++
				}
			}
		}
		if chainBranches >= 2 && dispatchBranches >= 2 {
			return "Forbidden elif type-dispatch chain (" + itoa(dispatchBranches) + " branches)"
		}
		if standaloneStringIfs >= 2 {
			return "Forbidden sequential type-dispatch if statements (" + itoa(standaloneStringIfs) + " branches)"
		}
	} else {
		reIf := regexp.MustCompile(`\b(else\s+)?if\s*\(`)
		locs := reIf.FindAllStringSubmatchIndex(body, -1)
		chainDispatch := 0
		standaloneDispatch := 0
		for _, loc := range locs {
			isElse := loc[2] >= 0
			openParen := loc[1] - 1
			closeParen := findMatchingParen(body, openParen)
			cond := body[openParen+1 : closeParen]
			isDispatch := isTypeDispatchCondition(cond, discriminators, forbidInstanceof)
			if isElse {
				if isDispatch {
					chainDispatch++
				}
				if chainDispatch >= 2 {
					return "Forbidden else-if type-dispatch chain (" + itoa(chainDispatch) + " branches)"
				}
			} else {
				if isDispatch {
					chainDispatch = 1
				} else {
					chainDispatch = 0
				}
				if strings.Contains(cond, `"__STR__"`) || strings.Contains(cond, `'__STR__'`) ||
					(forbidInstanceof && regexp.MustCompile(`\b(isinstance|instanceof|typeof|dynamic_cast|typeid|getClass)\b`).MatchString(cond)) {
					standaloneDispatch++
				}
			}
		}
		if standaloneDispatch >= 2 {
			return "Forbidden sequential type-dispatch if statements (" + itoa(standaloneDispatch) + " branches)"
		}
	}
	return ""
}
