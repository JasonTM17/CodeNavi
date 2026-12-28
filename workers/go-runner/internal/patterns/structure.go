package patterns

import (
	"encoding/json"
	"regexp"
	"strings"
)

// DriverSnippet accepts either a plain string (python/javascript driver) or a
// {decl, body} object (cpp/java driver/harness) from the clean pattern contract.
type DriverSnippet struct {
	Decl string `json:"decl"`
	Body string `json:"body"`
}

func (d *DriverSnippet) UnmarshalJSON(data []byte) error {
	trimmed := strings.TrimSpace(string(data))
	if strings.HasPrefix(trimmed, "\"") {
		var s string
		if err := json.Unmarshal(data, &s); err != nil {
			return err
		}
		d.Decl = ""
		d.Body = s
		return nil
	}
	var obj struct {
		Decl string `json:"decl"`
		Body string `json:"body"`
	}
	if err := json.Unmarshal(data, &obj); err != nil {
		return err
	}
	d.Decl = obj.Decl
	d.Body = obj.Body
	return nil
}

// Alternatives is a required declaration entry that can be a single class name
// or an array of alternative names.
type Alternatives []string

func (a *Alternatives) UnmarshalJSON(data []byte) error {
	trimmed := strings.TrimSpace(string(data))
	if strings.HasPrefix(trimmed, "[") {
		var list []string
		if err := json.Unmarshal(data, &list); err != nil {
			return err
		}
		*a = list
		return nil
	}
	var one string
	if err := json.Unmarshal(data, &one); err != nil {
		return err
	}
	*a = []string{one}
	return nil
}

// MethodRequirement is either a bare method name or {name, owner}.
type MethodRequirement struct {
	Name  string `json:"name"`
	Owner string `json:"owner"`
}

func (m *MethodRequirement) UnmarshalJSON(data []byte) error {
	trimmed := strings.TrimSpace(string(data))
	if strings.HasPrefix(trimmed, "\"") {
		var s string
		if err := json.Unmarshal(data, &s); err != nil {
			return err
		}
		m.Name = s
		m.Owner = ""
		return nil
	}
	var obj struct {
		Name  string `json:"name"`
		Owner string `json:"owner"`
	}
	if err := json.Unmarshal(data, &obj); err != nil {
		return err
	}
	m.Name = obj.Name
	m.Owner = obj.Owner
	return nil
}

type SubclassRequirement struct {
	Base  string `json:"base"`
	Count int    `json:"count"`
}

type StructuralRule struct {
	ID                   string               `json:"id"`
	Kind                 string               `json:"kind"`
	Description          string               `json:"description"`
	ReasonCode           string               `json:"reasonCode"`
	Classes              []Alternatives       `json:"classes"`
	AbstractOrInterface  []Alternatives       `json:"abstractOrInterface"`
	Methods              []MethodRequirement  `json:"methods"`
	MinInterfaces        *int                 `json:"minInterfaces"`
	MinClasses           *int                 `json:"minClasses"`
	Targets              []string             `json:"targets"`
	ExcludeTargets       []string             `json:"excludeTargets"`
	Discriminators       []string             `json:"discriminators"`
	ForbidInstanceof     *bool                `json:"forbidInstanceof"`
	FromClasses          []string             `json:"fromClasses"`
	FromFunctions        []string             `json:"fromFunctions"`
	ForbiddenConcretes   []string             `json:"forbiddenConcretes"`
	CollaboratorTypes    []string             `json:"collaboratorTypes"`
	DelegatedMethods     []string             `json:"delegatedMethods"`
	RequireFieldOrMember *bool                `json:"requireFieldOrMember"`
	RequirePolymorphic   *bool                `json:"requirePolymorphicCall"`
	MinSubclasses        []SubclassRequirement `json:"minSubclasses"`
	ClassesToCheck       []string             `json:"classesToCheck"`
	RequirePrivateFields *bool                `json:"requirePrivateFields"`
	AllowedPublicFields  []string             `json:"forbiddenPublicFields"`
	RequireAccessors     []string             `json:"requireAccessorsOrMethods"`
}

type PhaseSpec struct {
	Title       json.RawMessage          `json:"title"`
	Description json.RawMessage          `json:"description"`
	TotalCount  int                      `json:"totalCount"`
	Hidden      bool                     `json:"hidden"`
	Driver      map[string]DriverSnippet `json:"driver"`
	Harness     map[string]DriverSnippet `json:"harness"`
}

type DesignPatternSpec struct {
	Version           int                          `json:"version"`
	PatternID         string                       `json:"patternId"`
	PatternName       string                       `json:"patternName"`
	PatternFamily     string                       `json:"patternFamily"`
	StructuralRules   []StructuralRule             `json:"structuralRules"`
	Phases            DesignPatternPhases          `json:"phases"`
	OcpProbeHarnesses map[string]DriverSnippet     `json:"ocpProbeHarnesses"`
}

type DesignPatternPhases struct {
	PhaseA PhaseSpec  `json:"phaseA"`
	PhaseB PhaseSpec  `json:"phaseB"`
	PhaseC *PhaseSpec `json:"phaseC"`
}

type StructuralCheckOutcome struct {
	RuleID     string `json:"ruleId"`
	Kind       string `json:"kind"`
	Passed     bool   `json:"passed"`
	ReasonCode string `json:"reasonCode,omitempty"`
	Message    string `json:"message"`
}

type PatternStaticMetrics struct {
	CyclomaticComplexity int `json:"cyclomaticComplexity"`
	CouplingScore        int `json:"couplingScore"`
	BranchCount          int `json:"branchCount"`
	InterfaceCount       int `json:"interfaceCount"`
	ScoreDelta           int `json:"scoreDelta"`
}

type StructuralAnalysisResult struct {
	Passed       bool                     `json:"passed"`
	ReasonCode   string                   `json:"reasonCode,omitempty"`
	Checks       []StructuralCheckOutcome `json:"checks"`
	Metrics      PatternStaticMetrics     `json:"metrics"`
	StrippedCode string                   `json:"-"`
}

type typeSymbol struct {
	Name           string
	Kind           string
	Bases          []string
	Body           string
	Methods        []string
	IsAbstractLike bool
}

type functionSymbol struct {
	Name string
	Body string
}

type parsedSymbols struct {
	Types          []typeSymbol
	Functions      []functionSymbol
	OutOfLine      map[string][]string
}

var (
	reClassPython = regexp.MustCompile(`^([ \t]*)class[ \t]+([A-Za-z_][A-Za-z0-9_]*)([ \t]*\(([^)]*)\))?[ \t]*:`)
	reDefAnywhere = regexp.MustCompile(`(?m)^[ \t]*def[ \t]+([A-Za-z_][A-Za-z0-9_]*)[ \t]*\(`)
	reDefTop      = regexp.MustCompile(`^def[ \t]+([A-Za-z_][A-Za-z0-9_]*)[ \t]*\(`)
	reAbstractPy  = regexp.MustCompile(`@abstractmethod\b|NotImplementedError\b`)
	reCppClass    = regexp.MustCompile(`\b(class|struct)\s+([A-Za-z_][A-Za-z0-9_]*)([^{;]*)([;{])`)
	reCppOOL      = regexp.MustCompile(`\b([A-Za-z_][A-Za-z0-9_]*)::([A-Za-z_][A-Za-z0-9_]*)\s*\([^)]*\)[^{;]*\{`)
	reCppMethod   = regexp.MustCompile(`(^|\n|\}|;|:)[ \t]*((virtual|inline|static|explicit|constexpr|friend)[ \t]+)*([\w:*&<>\[\] ]+?[ \t]+)?(~?[A-Za-z_][A-Za-z0-9_]*)\s*\([^;{}]*\)\s*(const)?(\s*override)?(\s*final)?(\s*noexcept)?(\s*=\s*0)?\s*(\{|;)`)
	reCppFunc     = regexp.MustCompile(`(^|\n)[ \t]*((inline|static|virtual)[ \t]+)*[\w:*&<>\[\] ]+?[ \t]+([A-Za-z_][A-Za-z0-9_]*)\s*\([^;{}]*\)\s*\{`)
	reJsClass     = regexp.MustCompile(`\bclass\s+([A-Za-z_$][A-Za-z0-9_$]*)(\s+extends\s+([^{]+?))?\s*\{`)
	reJsMethod    = regexp.MustCompile(`(^|\n|\}|;)[ \t]*((static|async|get|set)[ \t]+)*(#?[A-Za-z_$][A-Za-z0-9_$]*)[ \t]*\([^)]*\)[ \t]*\{`)
	reJsFunc      = regexp.MustCompile(`\bfunction\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\([^)]*\)\s*\{`)
	reJsAbstract  = regexp.MustCompile(`\bthrow\s+(new\s+)?Error\b`)
	reGeneric     = regexp.MustCompile(`<[^<>\n]*>`)
	reBaseKeyword = regexp.MustCompile(`\b(public|protected|private|virtual|extends|implements)\b`)
	reTrailingID  = regexp.MustCompile(`([A-Za-z_][A-Za-z0-9_]*)$`)
	reMethodCall  = regexp.MustCompile(`(->|\.)\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\(`)
	reTrailIdent  = regexp.MustCompile(`([A-Za-z_$][A-Za-z0-9_$]*)$`)
	reNewCount    = regexp.MustCompile(`\b(new|make_unique|make_shared)\b`)
	reBranchCount = regexp.MustCompile(`\b(else\s+if|elif|if|case|for|while|catch)\b`)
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
			if strings.HasSuffix(prefix, ")") {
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
