package patterns

import (
	"regexp"
	"strings"
)

var defaultDiscriminators = []string{
	"type", "kind", "mode", "tier", "provider", "channel", "strategy", "state", "status",
	"op", "action", "command", "format", "gateway", "template", "level", "plan",
}

func getScopeBodies(symbols parsedSymbols, stripped string, names, exclude []string) []struct {
	Name string
	Body string
} {
	type scope struct{ Name, Body string }
	out := []scope{}
	inc := map[string]bool{}
	for _, n := range names {
		inc[n] = true
	}
	hasInc := len(names) > 0
	ex := map[string]bool{}
	for _, n := range exclude {
		ex[n] = true
	}
	for _, t := range symbols.Types {
		if ex[t.Name] {
			continue
		}
		if hasInc && !inc[t.Name] {
			continue
		}
		extra := strings.Join(symbols.OutOfLine[t.Name], "\n")
		out = append(out, scope{Name: t.Name, Body: t.Body + "\n" + extra})
	}
	for _, f := range symbols.Functions {
		if ex[f.Name] {
			continue
		}
		if hasInc && !inc[f.Name] {
			continue
		}
		out = append(out, scope{Name: f.Name, Body: f.Body})
	}
	if !hasInc && len(out) == 0 {
		out = append(out, scope{Name: "<module>", Body: stripped})
	}
	result := make([]struct {
		Name string
		Body string
	}, len(out))
	for i := range out {
		result[i].Name = out[i].Name
		result[i].Body = out[i].Body
	}
	return result
}

func escapeRegex(s string) string {
	return regexp.QuoteMeta(s)
}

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
		parts[i] = escapeRegex(d)
	}
	re := regexp.MustCompile(`(?i)\b(` + strings.Join(parts, "|") + `)\b.*(===?|!==?|\.equals)`)
	return re.MatchString(cond)
}

func detectTypeDispatchInBody(body, runtime string, rule StructuralRule) string {
	discriminators := rule.Discriminators
	if len(discriminators) == 0 {
		discriminators = defaultDiscriminators
	}
	forbidInstanceof := boolDefault(rule.ForbidInstanceof, true)
	if runtime != "python" {
		reSwitch := regexp.MustCompile(`\bswitch\s*\(([^)]+)\)\s*\{`)
		locs := reSwitch.FindAllStringSubmatchIndex(body, -1)
		for _, loc := range locs {
			cond := body[loc[2]:loc[3]]
			openIdx := loc[1] - 1
			closeIdx := findMatchingBrace(body, openIdx)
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
		reIf := regexp.MustCompile(`^\s*(if|elif)\s+([^:\n]+):`)
		chainBranches := 0
		dispatchBranches := 0
		standaloneStringIfs := 0
		for _, line := range strings.Split(body, "\n") {
			m := reIf.FindStringSubmatch(line)
			if m == nil {
				continue
			}
			kw := m[1]
			cond := m[2]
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

func checkRequireDeclarations(rule StructuralRule, symbols parsedSymbols) StructuralCheckOutcome {
	reasonCode := rule.ReasonCode
	if reasonCode == "" {
		reasonCode = "MISSING_REQUIRED_DECLARATION"
	}
	typeNames := map[string]bool{}
	methodMap := map[string][]string{}
	for _, t := range symbols.Types {
		typeNames[t.Name] = true
		methodMap[t.Name] = t.Methods
	}
	fnNames := map[string]bool{}
	for _, f := range symbols.Functions {
		fnNames[f.Name] = true
	}
	allNames := func(name string) bool { return typeNames[name] || fnNames[name] }
	for _, alts := range rule.Classes {
		found := false
		for _, name := range alts {
			if allNames(name) {
				found = true
				break
			}
		}
		if !found {
			return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: false, ReasonCode: reasonCode,
				Message: "Missing required class/interface declaration: " + strings.Join(alts, " or ")}
		}
	}
	for _, alts := range rule.AbstractOrInterface {
		var matched *typeSymbol
		for i := range symbols.Types {
			if containsString(alts, symbols.Types[i].Name) {
				matched = &symbols.Types[i]
				break
			}
		}
		if matched == nil {
			return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: false, ReasonCode: reasonCode,
				Message: "Missing required abstract base or interface: " + strings.Join(alts, " or ")}
		}
		hasSubclasses := false
		for _, other := range symbols.Types {
			if other.Name != matched.Name && containsString(other.Bases, matched.Name) {
				hasSubclasses = true
				break
			}
		}
		if !matched.IsAbstractLike && !hasSubclasses && len(matched.Methods) == 0 {
			return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: false, ReasonCode: reasonCode,
				Message: "Declaration " + matched.Name + " must serve as an abstract/interface contract"}
		}
	}
	for _, mSpec := range rule.Methods {
		if mSpec.Owner != "" {
			methods, ok := methodMap[mSpec.Owner]
			if !ok || !containsString(methods, mSpec.Name) {
				return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: false, ReasonCode: reasonCode,
					Message: "Missing required method " + mSpec.Owner + "." + mSpec.Name + "()"}
			}
		} else {
			found := fnNames[mSpec.Name]
			if !found {
				for _, t := range symbols.Types {
					if containsString(t.Methods, mSpec.Name) {
						found = true
						break
					}
				}
			}
			if !found {
				return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: false, ReasonCode: reasonCode,
					Message: "Missing required method " + mSpec.Name + "()"}
			}
		}
	}
	if rule.MinInterfaces != nil {
		ifaceCount := 0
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
				ifaceCount++
			}
		}
		if ifaceCount < *rule.MinInterfaces {
			return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: false, ReasonCode: reasonCode,
				Message: "Expected at least " + itoa(*rule.MinInterfaces) + " interface/abstract base types, found " + itoa(ifaceCount)}
		}
	}
	if rule.MinClasses != nil && len(symbols.Types) < *rule.MinClasses {
		return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: false, ReasonCode: reasonCode,
			Message: "Expected at least " + itoa(*rule.MinClasses) + " class/interface declarations, found " + itoa(len(symbols.Types))}
	}
	msg := rule.Description
	if msg == "" {
		msg = "All required pattern declarations present"
	}
	return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: true, Message: msg}
}

func checkForbidTypeDispatch(rule StructuralRule, symbols parsedSymbols, stripped, runtime string) StructuralCheckOutcome {
	reasonCode := rule.ReasonCode
	if reasonCode == "" {
		reasonCode = "ANTI_PATTERN_TYPE_SWITCH_DETECTED"
	}
	scopes := getScopeBodies(symbols, stripped, rule.Targets, rule.ExcludeTargets)
	for _, scope := range scopes {
		if hit := detectTypeDispatchInBody(scope.Body, runtime, rule); hit != "" {
			return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: false, ReasonCode: reasonCode,
				Message: scope.Name + ": " + hit}
		}
	}
	msg := rule.Description
	if msg == "" {
		msg = "No monolithic type-switch dispatch detected"
	}
	return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: true, Message: msg}
}

func checkForbidConcreteCoupling(rule StructuralRule, symbols parsedSymbols, stripped, runtime string) StructuralCheckOutcome {
	reasonCode := rule.ReasonCode
	if reasonCode == "" {
		reasonCode = "TIGHT_CONCRETE_COUPLING"
	}
	concretes := []string{}
	for _, c := range rule.ForbiddenConcretes {
		if c != "" {
			concretes = append(concretes, c)
		}
	}
	if len(concretes) == 0 {
		return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: true, Message: "No concrete coupling constraints"}
	}
	targetNames := append(append([]string{}, rule.FromClasses...), rule.FromFunctions...)
	scopes := getScopeBodies(symbols, stripped, targetNames, rule.ExcludeTargets)
	alt := strings.Join(mapRegex(concretes), "|")
	classOf := func(matchText string) string {
		for _, c := range concretes {
			if strings.Contains(matchText, c) {
				return c
			}
		}
		return concretes[0]
	}
	for _, scope := range scopes {
		switch runtime {
		case "java", "javascript":
			re := regexp.MustCompile(`\bnew\s+(` + alt + `)\b`)
			if m := re.FindStringSubmatch(scope.Body); m != nil {
				return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: false, ReasonCode: reasonCode,
					Message: scope.Name + " directly instantiates concrete class " + m[1]}
			}
		case "cpp":
			re := regexp.MustCompile(`\b(make_unique|make_shared|new)\s*(<\s*)?(` + alt + `)\b|\b(` + alt + `)\s+[A-Za-z_][A-Za-z0-9_]*\s*[({;]|\b(` + alt + `)\s*\(`)
			if m := re.FindStringSubmatch(scope.Body); m != nil {
				cls := m[3]
				if cls == "" {
					cls = m[4]
				}
				if cls == "" {
					cls = m[5]
				}
				if cls == "" {
					cls = classOf(m[0])
				}
				return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: false, ReasonCode: reasonCode,
					Message: scope.Name + " is tightly coupled to concrete class " + cls}
			}
		default:
			re := regexp.MustCompile(`\b(` + alt + `)\s*\(`)
			for _, loc := range re.FindAllStringSubmatchIndex(scope.Body, -1) {
				prefix := scope.Body[:loc[0]]
				if regexp.MustCompile(`(class|def)\s+$`).MatchString(prefix) {
					continue
				}
				cls := scope.Body[loc[2]:loc[3]]
				return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: false, ReasonCode: reasonCode,
					Message: scope.Name + " directly instantiates concrete class " + cls}
			}
		}
	}
	msg := rule.Description
	if msg == "" {
		msg = "Decoupled from concrete implementations"
	}
	return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: true, Message: msg}
}

func checkRequireDelegation(rule StructuralRule, symbols parsedSymbols, stripped, runtime string) StructuralCheckOutcome {
	reasonCode := rule.ReasonCode
	if reasonCode == "" {
		reasonCode = "MISSING_COMPOSITION_DELEGATION"
	}
	for _, req := range rule.MinSubclasses {
		subs := 0
		for _, t := range symbols.Types {
			if t.Name != req.Base && containsString(t.Bases, req.Base) {
				subs++
			}
		}
		if subs < req.Count {
			return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: false, ReasonCode: reasonCode,
				Message: "Expected at least " + itoa(req.Count) + " subclasses implementing " + req.Base + ", found " + itoa(subs)}
		}
	}
	if len(rule.FromClasses) > 0 {
		scopes := getScopeBodies(symbols, stripped, rule.FromClasses, nil)
		if len(scopes) == 0 {
			return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: false, ReasonCode: reasonCode,
				Message: "Delegator class " + strings.Join(rule.FromClasses, " / ") + " not found"}
		}
		parts := make([]string, len(scopes))
		for i, s := range scopes {
			parts[i] = s.Body
		}
		combined := strings.Join(parts, "\n")
		if len(rule.CollaboratorTypes) > 0 && boolDefault(rule.RequireFieldOrMember, true) {
			switch runtime {
			case "cpp", "java":
				alt := strings.Join(mapRegex(rule.CollaboratorTypes), "|")
				if !regexp.MustCompile(`\b(`+alt+`)\b`).MatchString(combined) {
					return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: false, ReasonCode: reasonCode,
						Message: strings.Join(rule.FromClasses, "/") + " must hold or accept collaborator type (" + strings.Join(rule.CollaboratorTypes, ", ") + ")"}
				}
			case "python":
				hasAssign := regexp.MustCompile(`\bself\.[A-Za-z_][A-Za-z0-9_]*\s*=`).MatchString(combined)
				hasParam := regexp.MustCompile(`\bdef\s+\w+\s*\([^)]*,\s*[A-Za-z_][A-Za-z0-9_]*`).MatchString(combined)
				if !hasAssign && !hasParam {
					return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: false, ReasonCode: reasonCode,
						Message: strings.Join(rule.FromClasses, "/") + " must compose a collaborator attribute"}
				}
			default:
				if !regexp.MustCompile(`\bthis\.(#?[A-Za-z_$][A-Za-z0-9_$]*)\s*=`).MatchString(combined) {
					return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: false, ReasonCode: reasonCode,
						Message: strings.Join(rule.FromClasses, "/") + " must compose a collaborator property"}
				}
			}
		}
		if len(rule.DelegatedMethods) > 0 && boolDefault(rule.RequirePolymorphic, true) {
			found := false
			for _, line := range strings.Split(combined, "\n") {
				if lineHasDelegation(line, rule.DelegatedMethods) {
					found = true
					break
				}
			}
			if !found {
				return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: false, ReasonCode: reasonCode,
					Message: strings.Join(rule.FromClasses, "/") + " must delegate via polymorphic call (" + strings.Join(rule.DelegatedMethods, ", ") + ")"}
			}
		}
	}
	msg := rule.Description
	if msg == "" {
		msg = "Polymorphic composition and delegation verified"
	}
	return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: true, Message: msg}
}

func checkRequireEncapsulation(rule StructuralRule, symbols parsedSymbols, runtime string) StructuralCheckOutcome {
	reasonCode := rule.ReasonCode
	if reasonCode == "" {
		reasonCode = "BROKEN_ENCAPSULATION"
	}
	targetNames := rule.ClassesToCheck
	if len(targetNames) == 0 {
		targetNames = rule.FromClasses
	}
	targetSet := map[string]bool{}
	for _, n := range targetNames {
		targetSet[n] = true
	}
	targetTypes := []typeSymbol{}
	for _, t := range symbols.Types {
		if len(targetNames) == 0 || targetSet[t.Name] {
			targetTypes = append(targetTypes, t)
		}
	}
	if len(targetNames) > 0 && len(targetTypes) == 0 {
		return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: false, ReasonCode: reasonCode,
			Message: "Encapsulated class " + strings.Join(targetNames, " / ") + " not found"}
	}
	for _, sym := range targetTypes {
		switch runtime {
		case "python":
			for _, f := range rule.AllowedPublicFields {
				if regexp.MustCompile(`\bself\.` + escapeRegex(f) + `\s*=`).MatchString(sym.Body) {
					return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: false, ReasonCode: reasonCode,
						Message: sym.Name + " exposes public attribute self." + f + " instead of _" + f}
				}
			}
			if boolDefault(rule.RequirePrivateFields, false) {
				assigns := regexp.MustCompile(`\bself\.([A-Za-z_][A-Za-z0-9_]*)\s*=`).FindAllStringSubmatch(sym.Body, -1)
				for _, m := range assigns {
					if !strings.HasPrefix(m[1], "_") {
						return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: false, ReasonCode: reasonCode,
							Message: sym.Name + " must encapsulate state using _private attributes (found self." + m[1] + ")"}
					}
				}
			}
		case "javascript":
			for _, f := range rule.AllowedPublicFields {
				if regexp.MustCompile(`\bthis\.` + escapeRegex(f) + `\s*=`).MatchString(sym.Body) {
					return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: false, ReasonCode: reasonCode,
						Message: sym.Name + " exposes public property this." + f + " instead of #" + f + " / _" + f}
				}
			}
			if boolDefault(rule.RequirePrivateFields, false) {
				assigns := regexp.MustCompile(`\bthis\.(#?[A-Za-z_$][A-Za-z0-9_$]*)\s*=`).FindAllStringSubmatch(sym.Body, -1)
				for _, m := range assigns {
					if !strings.HasPrefix(m[1], "#") && !strings.HasPrefix(m[1], "_") {
						return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: false, ReasonCode: reasonCode,
							Message: sym.Name + " must encapsulate state using #private or _private fields (found this." + m[1] + ")"}
					}
				}
			}
		case "cpp":
			access := "private"
			if sym.Kind == "struct" {
				access = "public"
			}
			hasPrivateField := false
			braceDepth := 0
			for _, rawLine := range strings.Split(sym.Body, "\n") {
				line := strings.TrimSpace(rawLine)
				if braceDepth == 0 {
					if m := regexp.MustCompile(`^(public|private|protected)\s*:`).FindStringSubmatch(line); m != nil {
						access = m[1]
					} else if line != "" && !strings.HasPrefix(line, "using ") && !strings.HasPrefix(line, "typedef ") &&
						!strings.Contains(line, "(") && regexp.MustCompile(`;\s*$`).MatchString(line) {
						if access == "private" || access == "protected" {
							hasPrivateField = true
						} else if !regexp.MustCompile(`\b(static|constexpr|const)\b`).MatchString(line) {
							for _, f := range rule.AllowedPublicFields {
								if regexp.MustCompile(`\b` + escapeRegex(f) + `\b`).MatchString(line) {
									return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: false, ReasonCode: reasonCode,
										Message: sym.Name + " exposes public mutable field " + f}
								}
							}
							if boolDefault(rule.RequirePrivateFields, false) {
								return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: false, ReasonCode: reasonCode,
									Message: sym.Name + " exposes public mutable state field"}
							}
						}
					}
				}
				braceDepth += strings.Count(line, "{") - strings.Count(line, "}")
				if braceDepth < 0 {
					braceDepth = 0
				}
			}
			if boolDefault(rule.RequirePrivateFields, false) && !hasPrivateField && sym.Kind == "struct" {
				return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: false, ReasonCode: reasonCode,
					Message: sym.Name + " must encapsulate its internal state in private/protected members"}
			}
		default:
			braceDepth := 0
			for _, rawLine := range strings.Split(sym.Body, "\n") {
				line := strings.TrimSpace(rawLine)
				if braceDepth == 0 && line != "" && !strings.Contains(line, "(") && regexp.MustCompile(`;\s*$`).MatchString(line) && !strings.HasPrefix(line, "@") {
					if regexp.MustCompile(`\bpublic\b`).MatchString(line) && !regexp.MustCompile(`\bstatic\s+final\b`).MatchString(line) {
						return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: false, ReasonCode: reasonCode,
							Message: sym.Name + " exposes public mutable field"}
					}
				}
				braceDepth += strings.Count(line, "{") - strings.Count(line, "}")
				if braceDepth < 0 {
					braceDepth = 0
				}
			}
		}
	}
	msg := rule.Description
	if msg == "" {
		msg = "State encapsulation verified"
	}
	return StructuralCheckOutcome{RuleID: rule.ID, Kind: rule.Kind, Passed: true, Message: msg}
}
