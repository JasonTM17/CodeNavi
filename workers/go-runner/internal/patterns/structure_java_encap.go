package patterns

import (
	"regexp"
	"strings"
)

func javaFieldDeclaration(line string) bool {
	if line == "" || strings.HasPrefix(line, "@") || !strings.HasSuffix(line, ";") {
		return false
	}
	if regexp.MustCompile(`^(?:(?:public|private|protected|static|final|abstract|strictfp)\s+)*(class|interface|enum|record)\b`).MatchString(line) {
		return false
	}
	openParen := strings.IndexByte(line, '(')
	if openParen >= 0 {
		eq := strings.IndexByte(line, '=')
		if eq < 0 || eq > openParen {
			return false
		}
	}
	return true
}

// javaTopLevelMembers returns top-level semicolon-terminated member
// declarations (fields/abstract methods) while skipping method, constructor,
// initializer and nested-type bodies. It works for one-line and multi-line Java.
func javaTopLevelMembers(body string) []string {
	var out []string
	n := len(body)
	i := 0
	for i < n {
		for i < n {
			c := body[i]
			if c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == ';' {
				i++
				continue
			}
			if c == '@' {
				i++
				for i < n && (isIdentPartByte(body[i]) || body[i] == '.') {
					i++
				}
				if i < n && body[i] == '(' {
					i = findMatchingParen(body, i) + 1
				}
				continue
			}
			break
		}
		if i >= n {
			break
		}
		start := i
		sawAssign := false
		advanced := false
		for i < n {
			c := body[i]
			if c == '=' {
				sawAssign = true
			}
			if c == ';' {
				out = append(out, strings.TrimSpace(body[start:i+1]))
				i++
				advanced = true
				break
			}
			if c == '{' {
				closeIdx := findMatchingBrace(body, i)
				if closeIdx <= i {
					i = n
				} else {
					i = closeIdx + 1
				}
				if !sawAssign {
					advanced = true
					break
				}
				continue
			}
			i++
		}
		if !advanced && i >= n {
			break
		}
	}
	return out
}

func checkEncapsulationJava(sym typeSymbol, rule StructuralRule, reasonCode string) *StructuralCheckOutcome {
	for _, member := range javaTopLevelMembers(sym.Body) {
		line := strings.TrimSpace(member)
		if !javaFieldDeclaration(line) {
			continue
		}
		if regexp.MustCompile(`\bpublic\b`).MatchString(line) && !regexp.MustCompile(`\bstatic\s+final\b`).MatchString(line) {
			return &StructuralCheckOutcome{
				RuleID: rule.ID, Kind: rule.Kind, Passed: false, ReasonCode: reasonCode,
				Message: sym.Name + " exposes public mutable field",
			}
		}
		for _, field := range rule.AllowedPublicFields {
			if regexp.MustCompile(`\b`+escapeRegex(field)+`\b`).MatchString(line) && !regexp.MustCompile(`\b(?:private|protected)\b`).MatchString(line) {
				return &StructuralCheckOutcome{
					RuleID: rule.ID, Kind: rule.Kind, Passed: false, ReasonCode: reasonCode,
					Message: sym.Name + "." + field + " must be private or protected",
				}
			}
		}
	}
	return nil
}
