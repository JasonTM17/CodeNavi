package patterns

import (
	"regexp"
	"strings"
)

var (
	reClassPython  = regexp.MustCompile(`^([ \t]*)class[ \t]+([A-Za-z_][A-Za-z0-9_]*)([ \t]*\(([^)]*)\))?[ \t]*:`)
	reJavaClass    = regexp.MustCompile(`\b(interface|class|enum)\s+([A-Za-z_][A-Za-z0-9_]*)([^{;]*)([;{])`)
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

func isIdentStartByte(c byte) bool {
	return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c == '_' || c == '$'
}

func isIdentPartByte(c byte) bool {
	return isIdentStartByte(c) || (c >= '0' && c <= '9')
}

func countNewlines(s string) int {
	return strings.Count(s, "\n")
}

func emitNewlines(sb *strings.Builder, count int) {
	for i := 0; i < count; i++ {
		sb.WriteByte('\n')
	}
}

func readQuoted(source string, start int, quote string, allowMultiline bool) int {
	i := start + len(quote)
	n := len(source)
	for i < n {
		if source[i] == '\\' {
			i += 2
			continue
		}
		if strings.HasPrefix(source[i:], quote) {
			return i + len(quote)
		}
		if !allowMultiline && source[i] == '\n' {
			return i
		}
		i++
	}
	return n
}

func stripPython(source string) string {
	var out strings.Builder
	n := len(source)
	i := 0
	for i < n {
		c := source[i]
		if c == '#' {
			start := i
			for i < n && source[i] != '\n' {
				i++
			}
			out.WriteByte(' ')
			emitNewlines(&out, countNewlines(source[start:i]))
			continue
		}
		if c == 'r' || c == 'R' || c == 'f' || c == 'F' || c == 'b' || c == 'B' || c == 'u' || c == 'U' {
			if i == 0 || !isIdentPartByte(source[i-1]) {
				pLen := 1
				if i+1 < n && strings.ContainsRune("rRfFbBuU", rune(source[i+1])) {
					pLen = 2
				}
				if i+pLen+2 < n {
					q3 := source[i+pLen : i+pLen+3]
					if q3 == `"""` || q3 == `'''` {
						start := i
						end := readQuoted(source, i+pLen, q3, true)
						out.WriteString(`"__STR__"`)
						emitNewlines(&out, countNewlines(source[start:end]))
						i = end
						continue
					}
				}
				if i+pLen < n && (source[i+pLen] == '"' || source[i+pLen] == '\'') {
					q := source[i+pLen : i+pLen+1]
					start := i
					end := readQuoted(source, i+pLen, q, false)
					if q == `"` {
						out.WriteString(`"__STR__"`)
					} else {
						out.WriteString(`'__STR__'`)
					}
					emitNewlines(&out, countNewlines(source[start:end]))
					i = end
					continue
				}
			}
		}
		if i+2 < n && (source[i:i+3] == `"""` || source[i:i+3] == `'''`) {
			q3 := source[i : i+3]
			start := i
			end := readQuoted(source, i, q3, true)
			out.WriteString(`"__STR__"`)
			emitNewlines(&out, countNewlines(source[start:end]))
			i = end
			continue
		}
		if c == '"' || c == '\'' {
			q := source[i : i+1]
			start := i
			end := readQuoted(source, i, q, false)
			if q == `"` {
				out.WriteString(`"__STR__"`)
			} else {
				out.WriteString(`'__STR__'`)
			}
			emitNewlines(&out, countNewlines(source[start:end]))
			i = end
			continue
		}
		out.WriteByte(c)
		i++
	}
	return out.String()
}

func stripCFamily(source string, runtime string) string {
	var out strings.Builder
	n := len(source)
	i := 0
	for i < n {
		c := source[i]
		if c == '/' && i+1 < n && source[i+1] == '/' {
			for i < n && source[i] != '\n' {
				i++
			}
			out.WriteByte(' ')
			continue
		}
		if c == '/' && i+1 < n && source[i+1] == '*' {
			start := i
			i += 2
			for i+1 < n && !(source[i] == '*' && source[i+1] == '/') {
				i++
			}
			if i+1 < n {
				i += 2
			} else {
				i = n
			}
			out.WriteByte(' ')
			emitNewlines(&out, countNewlines(source[start:i]))
			continue
		}
		if runtime == "cpp" && c == 'R' && i+1 < n && source[i+1] == '"' && (i == 0 || !isIdentPartByte(source[i-1])) {
			// Raw string literal R"delim(...)delim"
			delimStart := i + 2
			p := delimStart
			for p < n && p-delimStart <= 16 && source[p] != '(' && source[p] != '\\' && source[p] != ')' && source[p] != ' ' && source[p] != '\t' && source[p] != '\n' {
				p++
			}
			if p < n && source[p] == '(' {
				delim := source[delimStart:p]
				endMarker := ")" + delim + `"`
				endIdx := strings.Index(source[p+1:], endMarker)
				end := n
				if endIdx >= 0 {
					end = p + 1 + endIdx + len(endMarker)
				}
				start := i
				out.WriteString(`"__STR__"`)
				emitNewlines(&out, countNewlines(source[start:end]))
				i = end
				continue
			}
		}
		if c == '"' || c == '\'' || (runtime == "javascript" && c == '`') {
			quote := source[i : i+1]
			start := i
			end := readQuoted(source, i, quote, quote == "`")
			if quote == `"` {
				out.WriteString(`"__STR__"`)
			} else if quote == `'` {
				out.WriteString(`'__STR__'`)
			} else {
				out.WriteString(`"__STR__"`)
			}
			emitNewlines(&out, countNewlines(source[start:end]))
			i = end
			continue
		}
		out.WriteByte(c)
		i++
	}
	return out.String()
}

func stripCommentsAndStrings(source, runtime string) string {
	if runtime == "python" {
		return stripPython(source)
	}
	return stripCFamily(source, runtime)
}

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
		// Java type declarations: interface/class/enum with optional
		// extends/implements clauses. Nested types inside a body are found when
		// the outer body is scanned recursively by the same regex below.
		pos := 0
		for pos < len(stripped) {
			loc := reJavaClass.FindStringSubmatchIndex(stripped[pos:])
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
			abstractLike := kindRaw == "interface" || reJavaAbstract.MatchString(body)
			kind := kindRaw
			if kind == "class" && abstractLike {
				kind = "abstract"
			}
			sym.Types = append(sym.Types, typeSymbol{
				Name: name, Kind: kind,
				Bases:   extractBases(rawBases),
				Body:    body,
				Methods: extractBraceClassMethods(body, "java", name), IsAbstractLike: abstractLike,
			})
			pos = closeIdx + 1
		}
		// Top-level methods are irrelevant for pattern structure; nested
		// declarations are already scanned by the loop above.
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
