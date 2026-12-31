package patterns

import (
	"regexp"
	"strings"
)

var (
	reClassPython  = regexp.MustCompile(`^([ \t]*)class[ \t]+([A-Za-z_][A-Za-z0-9_]*)([ \t]*\(([^)]*)\))?[ \t]*:`)
	reJavaClass    = regexp.MustCompile(`\b((?:(?:public|private|protected|static|final|sealed|non-sealed|abstract|strictfp)\s+)*)(interface|class|enum|record)\s+([A-Za-z_][A-Za-z0-9_]*)([^{;]*)([;{])`)
	reJavaAbstract = regexp.MustCompile(`\babstract\b`)
	reDefAnywhere  = regexp.MustCompile(`(?m)^[ \t]*def[ \t]+([A-Za-z_][A-Za-z0-9_]*)[ \t]*\(`)
	reDefTop       = regexp.MustCompile(`^def[ \t]+([A-Za-z_][A-Za-z0-9_]*)[ \t]*\(`)
	reAbstractPy   = regexp.MustCompile(`@abstractmethod\b|NotImplementedError\b`)
	reCppClass     = regexp.MustCompile(`\b(class|struct)\s+([A-Za-z_][A-Za-z0-9_]*)([^{;]*)([;{])`)
	reCppOOL       = regexp.MustCompile(`\b([A-Za-z_][A-Za-z0-9_]*)::([A-Za-z_][A-Za-z0-9_]*)\s*\([^)]*\)[^{;]*\{`)
	reCppMethod    = regexp.MustCompile(`(^|\n|\}|;|:)[ \t]*((virtual|inline|static|explicit|constexpr|friend)[ \t]+)*([\w:*&<>\[\] ]+?[ \t]+)?(~?[A-Za-z_][A-Za-z0-9_]*)\s*\([^;{}]*\)\s*(const)?(\s*override)?(\s*final)?(\s*noexcept)?(\s*=\s*0)?\s*(\{|;)`)
	reCppFunc      = regexp.MustCompile(`(^|\n)[ \t]*((inline|static|virtual)[ \t]+)*[\w:*&<>\[\] ]+?[ \t]+([A-Za-z_][A-Za-z0-9_]*)\s*\([^;{}]*\)\s*\{`)
	reJsClass      = regexp.MustCompile(`\bclass\s+([A-Za-z_$][A-Za-z0-9_$]*)(\s+extends\s+([^{]+?))?\s*\{`)
	reJsMethod     = regexp.MustCompile(`(^|\n|\}|;)[ \t]*((static|async|get|set)[ \t]+)*(#?[A-Za-z_$][A-Za-z0-9_$]*)[ \t]*\([^)]*\)[ \t]*\{`)
	reJsFunc       = regexp.MustCompile(`\bfunction\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\([^)]*\)\s*\{`)
	reJsAbstract   = regexp.MustCompile(`\bthrow\s+(new\s+)?Error\b`)
	reGeneric      = regexp.MustCompile(`<[^<>\n]*>`)
	reBaseKeyword  = regexp.MustCompile(`\b(public|protected|private|virtual|extends|implements)\b`)
	reTrailingID   = regexp.MustCompile(`([A-Za-z_][A-Za-z0-9_]*)$`)
	reMethodCall   = regexp.MustCompile(`(->|\.)\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\(`)
	reTrailIdent   = regexp.MustCompile(`([A-Za-z_$][A-Za-z0-9_$]*)$`)
	reNewCount     = regexp.MustCompile(`\b(new|make_unique|make_shared)\b`)
	reBranchCount  = regexp.MustCompile(`\b(else\s+if|elif|if|case|for|while|catch)\b`)
)

func findMatchingBrace(text string, openIdx int) int {
	depth := 0
	for i := openIdx; i < len(text); i++ {
		switch text[i] {
		case '{':
			depth++
		case '}':
			depth--
			if depth == 0 {
				return i
			}
		}
	}
	return len(text) - 1
}

func findMatchingParen(text string, openIdx int) int {
	depth := 0
	for i := openIdx; i < len(text); i++ {
		switch text[i] {
		case '(':
			depth++
		case ')':
			depth--
			if depth == 0 {
				return i
			}
		}
	}
	return len(text) - 1
}

func extractBases(raw string) []string {
	if raw == "" {
		return nil
	}
	clean := raw
	for k := 0; k < 4; k++ {
		clean = reGeneric.ReplaceAllString(clean, "")
	}
	parts := strings.Split(clean, ",")
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		p := reBaseKeyword.ReplaceAllString(part, "")
		p = strings.TrimSpace(p)
		if m := reTrailingID.FindStringSubmatch(p); m != nil {
			out = append(out, m[1])
		}
	}
	return out
}

func extractJavaBases(raw string) []string {
	extendsIdx := regexp.MustCompile(`\bextends\b`).FindStringIndex(raw)
	implementsIdx := regexp.MustCompile(`\bimplements\b`).FindStringIndex(raw)
	var out []string
	if extendsIdx != nil {
		end := len(raw)
		if implementsIdx != nil && implementsIdx[0] > extendsIdx[1] {
			end = implementsIdx[0]
		}
		out = append(out, extractBases(raw[extendsIdx[1]:end])...)
	}
	if implementsIdx != nil {
		out = append(out, extractBases(raw[implementsIdx[1]:])...)
	}
	return out
}

var methodKeywords = map[string]bool{
	"if": true, "else": true, "for": true, "while": true, "switch": true, "catch": true,
	"return": true, "new": true, "throw": true, "sizeof": true, "typeof": true, "delete": true,
	"class": true, "struct": true, "interface": true,
}

func extractBraceClassMethods(body, runtime, className string) []string {
	found := map[string]bool{}
	order := []string{}
	add := func(name string) {
		if keywordsMethod(name) || name == className {
			return
		}
		if !found[name] {
			found[name] = true
			order = append(order, name)
		}
	}
	switch runtime {
	case "cpp":
		matches := reCppMethod.FindAllStringSubmatch(body, -1)
		for _, m := range matches {
			add(m[5])
		}
	case "javascript":
		matches := reJsMethod.FindAllStringSubmatch(body, -1)
		for _, m := range matches {
			add(m[4])
		}
	default:
		matches := reCppMethod.FindAllStringSubmatch(body, -1)
		for _, m := range matches {
			add(m[5])
		}
	}
	return order
}

func keywordsMethod(name string) bool {
	return methodKeywords[name]
}

func indentWidth(s string) int {
	width := 0
	for _, ch := range s {
		if ch == '\t' {
			width += 4
		} else {
			width++
		}
	}
	return width
}

func extractPythonBlock(lines []string, startLine, baseIndent int) (string, int) {
	collected := []string{}
	i := startLine + 1
	parenDepth := 0
	for i < len(lines) {
		line := lines[i]
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			collected = append(collected, line)
			i++
			continue
		}
		indent := indentWidth(line[:len(line)-len(strings.TrimLeft(line, " \t"))])
		if parenDepth == 0 && indent <= baseIndent {
			break
		}
		collected = append(collected, line)
		for _, ch := range trimmed {
			switch ch {
			case '(', '[', '{':
				parenDepth++
			case ')', ']', '}':
				if parenDepth > 0 {
					parenDepth--
				}
			}
		}
		i++
	}
	return strings.Join(collected, "\n"), i - 1
}

func extractSymbols(stripped, runtime string) parsedSymbols {
	sym := parsedSymbols{OutOfLine: map[string][]string{}}
	if runtime == "python" {
		lines := strings.Split(stripped, "\n")
		for i := 0; i < len(lines); i++ {
			line := lines[i]
			if m := reClassPython.FindStringSubmatch(line); m != nil {
				indent := indentWidth(m[1])
				name := m[2]
				bases := extractBases(m[4])
				body, _ := extractPythonBlock(lines, i, indent)
				methods := []string{}
				for _, mm := range reDefAnywhere.FindAllStringSubmatch(body, -1) {
					methods = append(methods, mm[1])
				}
				hasAbstract := reAbstractPy.MatchString(body)
				abstractLike := containsString(bases, "ABC") || containsString(bases, "Protocol") || hasAbstract
				kind := "class"
				if abstractLike {
					kind = "abstract"
				}
				sym.Types = append(sym.Types, typeSymbol{
					Name: name, Kind: kind, Bases: bases, Body: body, Methods: methods, IsAbstractLike: abstractLike,
				})
				continue
			}
			if m := reDefTop.FindStringSubmatch(line); m != nil {
				body, _ := extractPythonBlock(lines, i, 0)
				sym.Functions = append(sym.Functions, functionSymbol{Name: m[1], Body: body})
			}
		}
		return sym
	}
	if runtime == "cpp" {
		pos := 0
		for pos < len(stripped) {
			loc := reCppClass.FindStringSubmatchIndex(stripped[pos:])
			if loc == nil {
				break
			}
			kindRaw := stripped[pos+loc[2] : pos+loc[3]]
			name := stripped[pos+loc[4] : pos+loc[5]]
			rawBases := stripped[pos+loc[6] : pos+loc[7]]
			delim := stripped[pos+loc[8] : pos+loc[9]]
			if delim == ";" {
				pos = pos + loc[9]
				continue
			}
			openIdx := pos + loc[8]
			closeIdx := findMatchingBrace(stripped, openIdx)
			body := stripped[openIdx+1 : closeIdx]
			basesRaw := ""
			if idx := strings.Index(rawBases, ":"); idx >= 0 {
				basesRaw = rawBases[idx+1:]
			}
			bases := extractBases(basesRaw)
			hasPureVirtual := regexp.MustCompile(`=\s*0\s*;`).MatchString(body)
			methods := extractBraceClassMethods(body, "cpp", name)
			kind := kindRaw
			abstractLike := hasPureVirtual
			if abstractLike {
				kind = "abstract"
			}
			sym.Types = append(sym.Types, typeSymbol{
				Name: name, Kind: kind, Bases: bases, Body: body, Methods: methods, IsAbstractLike: abstractLike,
			})
			pos = closeIdx + 1
		}
		// Out-of-line C++ methods.
		pos = 0
		for pos < len(stripped) {
			loc := reCppOOL.FindStringSubmatchIndex(stripped[pos:])
			if loc == nil {
				break
			}
			cls := stripped[pos+loc[2] : pos+loc[3]]
			meth := stripped[pos+loc[4] : pos+loc[5]]
			openIdx := pos + loc[1] - 1
			closeIdx := findMatchingBrace(stripped, openIdx)
			body := stripped[openIdx+1 : closeIdx]
			sym.OutOfLine[cls] = append(sym.OutOfLine[cls], body)
			for i := range sym.Types {
				if sym.Types[i].Name == cls && !containsString(sym.Types[i].Methods, meth) {
					sym.Types[i].Methods = append(sym.Types[i].Methods, meth)
				}
			}
			pos = closeIdx + 1
		}
		// Top-level functions.
		for _, m := range reCppFunc.FindAllStringSubmatchIndex(stripped, -1) {
			name := stripped[m[8]:m[9]]
			if name == "if" || name == "for" || name == "while" || name == "switch" || name == "catch" {
				continue
			}
			openIdx := m[1] - 1
			closeIdx := findMatchingBrace(stripped, openIdx)
			sym.Functions = append(sym.Functions, functionSymbol{Name: name, Body: stripped[openIdx+1 : closeIdx]})
		}
		return sym
	}
	if runtime == "java" {
		// Java declarations include modifiers before the type keyword and nested
		// inner/static/local types: continue scanning inside the body after each
		// declaration instead of jumping past its closing brace.
		pos := 0
		for pos < len(stripped) {
			loc := reJavaClass.FindStringSubmatchIndex(stripped[pos:])
			if loc == nil {
				break
			}
			mods := stripped[pos+loc[2] : pos+loc[3]]
			kindRaw := stripped[pos+loc[4] : pos+loc[5]]
			name := stripped[pos+loc[6] : pos+loc[7]]
			rawHeader := stripped[pos+loc[8] : pos+loc[9]]
			delim := stripped[pos+loc[10] : pos+loc[11]]
			if delim == ";" {
				pos = pos + loc[11]
				continue
			}
			openIdx := pos + loc[10]
			closeIdx := findMatchingBrace(stripped, openIdx)
			body := stripped[openIdx+1 : closeIdx]
			isAbstract := reJavaAbstract.MatchString(mods)
			abstractLike := kindRaw == "interface" || isAbstract
			kind := "class"
			if kindRaw == "interface" {
				kind = "interface"
			} else if isAbstract {
				kind = "abstract"
			}
			sym.Types = append(sym.Types, typeSymbol{
				Name: name, Kind: kind,
				Bases:   extractJavaBases(rawHeader),
				Body:    body,
				Methods: extractBraceClassMethods(body, "java", name), IsAbstractLike: abstractLike,
			})
			pos = openIdx + 1
		}
		return sym
	}
	// JavaScript
	pos := 0
	for pos < len(stripped) {
		loc := reJsClass.FindStringSubmatchIndex(stripped[pos:])
		if loc == nil {
			break
		}
		name := stripped[pos+loc[2] : pos+loc[3]]
		basesRaw := ""
		if loc[6] >= 0 && loc[7] >= 0 {
			basesRaw = stripped[pos+loc[6] : pos+loc[7]]
		}
		openIdx := pos + loc[1] - 1
		closeIdx := findMatchingBrace(stripped, openIdx)
		body := stripped[openIdx+1 : closeIdx]
		bases := extractBases(basesRaw)
		methods := extractBraceClassMethods(body, "javascript", name)
		abstractLike := reJsAbstract.MatchString(body)
		sym.Types = append(sym.Types, typeSymbol{
			Name: name, Kind: "class", Bases: bases, Body: body, Methods: methods, IsAbstractLike: abstractLike,
		})
		pos = closeIdx + 1
	}
	for _, loc := range reJsFunc.FindAllStringSubmatchIndex(stripped, -1) {
		name := stripped[loc[2]:loc[3]]
		openIdx := loc[1] - 1
		closeIdx := findMatchingBrace(stripped, openIdx)
		sym.Functions = append(sym.Functions, functionSymbol{Name: name, Body: stripped[openIdx+1 : closeIdx]})
	}
	return sym
}
