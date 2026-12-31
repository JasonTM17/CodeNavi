package patterns

import "strings"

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

func isPythonPrefixByte(c byte) bool {
	switch c {
	case 'r', 'R', 'f', 'F', 'b', 'B', 'u', 'U':
		return true
	}
	return false
}

// findPythonFExprEnd returns the index of the balancing '}' for an f-string
// interpolation expression starting just after '{'.
func findPythonFExprEnd(source string, start int) int {
	n := len(source)
	depth := 1
	i := start
	for i < n {
		c := source[i]
		if c == '\'' || c == '"' {
			if i+2 < n && source[i:i+3] == strings.Repeat(string(c), 3) {
				i = readQuoted(source, i, strings.Repeat(string(c), 3), true)
				continue
			}
			i = readQuoted(source, i, string(c), false)
			continue
		}
		if c == '#' {
			for i < n && source[i] != '\n' {
				i++
			}
			continue
		}
		if c == '{' {
			depth++
		} else if c == '}' {
			depth--
			if depth == 0 {
				return i
			}
		}
		i++
	}
	return n
}

func stripPythonFString(source string, quoteStart int, quote string, allowMultiline bool) (string, int) {
	var out strings.Builder
	n := len(source)
	i := quoteStart + len(quote)
	litStart := i
	wroteAny := false
	writeSep := func() {
		if wroteAny {
			out.WriteString(" + ")
		}
	}
	flushLiteral := func(end int) {
		if end <= litStart {
			return
		}
		writeSep()
		out.WriteString(`"__STR__"`)
		emitNewlines(&out, countNewlines(source[litStart:end]))
		wroteAny = true
	}
	for i < n {
		if source[i] == '\\' {
			i += 2
			continue
		}
		if strings.HasPrefix(source[i:], quote) {
			flushLiteral(i)
			if !wroteAny {
				out.WriteString(`"__STR__"`)
			}
			return out.String(), i + len(quote)
		}
		if !allowMultiline && source[i] == '\n' {
			flushLiteral(i)
			if !wroteAny {
				out.WriteString(`"__STR__"`)
			}
			return out.String(), i
		}
		if source[i] == '{' {
			if i+1 < n && source[i+1] == '{' {
				i += 2
				continue
			}
			flushLiteral(i)
			exprStart := i + 1
			end := findPythonFExprEnd(source, exprStart)
			writeSep()
			out.WriteString("(")
			out.WriteString(stripPython(source[exprStart:end]))
			out.WriteString(")")
			wroteAny = true
			if end < n {
				i = end + 1
			} else {
				i = n
			}
			litStart = i
			continue
		}
		if source[i] == '}' && i+1 < n && source[i+1] == '}' {
			i += 2
			continue
		}
		i++
	}
	flushLiteral(n)
	if !wroteAny {
		out.WriteString(`"__STR__"`)
	}
	return out.String(), n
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
		if isPythonPrefixByte(c) && (i == 0 || !isIdentPartByte(source[i-1])) {
			pLen := 1
			if i+1 < n && isPythonPrefixByte(source[i+1]) {
				pLen = 2
			}
			if i+pLen < n && (source[i+pLen] == '"' || source[i+pLen] == '\'') {
				prefix := source[i : i+pLen]
				isF := strings.ContainsAny(prefix, "fF")
				if i+pLen+2 < n && (source[i+pLen:i+pLen+3] == `"""` || source[i+pLen:i+pLen+3] == `'''`) {
					q3 := source[i+pLen : i+pLen+3]
					if isF {
						seg, end := stripPythonFString(source, i+pLen, q3, true)
						out.WriteString(seg)
						i = end
						continue
					}
					start := i
					end := readQuoted(source, i+pLen, q3, true)
					out.WriteString(`"__STR__"`)
					emitNewlines(&out, countNewlines(source[start:end]))
					i = end
					continue
				}
				q := source[i+pLen : i+pLen+1]
				if isF {
					seg, end := stripPythonFString(source, i+pLen, q, false)
					out.WriteString(seg)
					i = end
					continue
				}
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

func findJSBraceEnd(source string, start int) int {
	n := len(source)
	depth := 1
	i := start
	for i < n {
		c := source[i]
		if c == '\'' || c == '"' || c == '`' {
			i = readQuoted(source, i, string(c), c == '`')
			continue
		}
		if c == '/' && i+1 < n && source[i+1] == '/' {
			for i < n && source[i] != '\n' {
				i++
			}
			continue
		}
		if c == '/' && i+1 < n && source[i+1] == '*' {
			i += 2
			for i+1 < n && !(source[i] == '*' && source[i+1] == '/') {
				i++
			}
			if i+1 < n {
				i += 2
			} else {
				i = n
			}
			continue
		}
		if c == '{' {
			depth++
		} else if c == '}' {
			depth--
			if depth == 0 {
				return i
			}
		}
		i++
	}
	return n
}

func stripJSTemplate(source string, start int) (string, int) {
	var out strings.Builder
	n := len(source)
	i := start + 1
	litStart := i
	wroteAny := false
	writeSep := func() {
		if wroteAny {
			out.WriteString(" + ")
		}
	}
	flushLiteral := func(end int) {
		if end <= litStart {
			return
		}
		writeSep()
		out.WriteString(`"__STR__"`)
		emitNewlines(&out, countNewlines(source[litStart:end]))
		wroteAny = true
	}
	for i < n {
		if source[i] == '\\' {
			i += 2
			continue
		}
		if source[i] == '`' {
			flushLiteral(i)
			if !wroteAny {
				out.WriteString(`"__STR__"`)
			}
			return out.String(), i + 1
		}
		if source[i] == '$' && i+1 < n && source[i+1] == '{' {
			flushLiteral(i)
			exprStart := i + 2
			end := findJSBraceEnd(source, exprStart)
			writeSep()
			out.WriteString("(")
			out.WriteString(stripCFamily(source[exprStart:end], "javascript"))
			out.WriteString(")")
			wroteAny = true
			if end < n {
				i = end + 1
			} else {
				i = n
			}
			litStart = i
			continue
		}
		i++
	}
	flushLiteral(n)
	if !wroteAny {
		out.WriteString(`"__STR__"`)
	}
	return out.String(), n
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
		if runtime == "java" && strings.HasPrefix(source[i:], `"""`) {
			start := i
			end := readQuoted(source, i, `"""`, true)
			out.WriteString(`"__STR__"`)
			emitNewlines(&out, countNewlines(source[start:end]))
			i = end
			continue
		}
		if runtime == "javascript" && c == '`' {
			seg, end := stripJSTemplate(source, i)
			out.WriteString(seg)
			i = end
			continue
		}
		if c == '"' || c == '\'' {
			quote := source[i : i+1]
			start := i
			end := readQuoted(source, i, quote, false)
			if quote == `"` {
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

func stripCommentsAndStrings(source, runtime string) string {
	if runtime == "python" {
		return stripPython(source)
	}
	return stripCFamily(source, runtime)
}
