package sandbox

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
)

// ErrCppSourceRejected marks learner C++ source that failed the pre-compile
// static guard (host-file include attempt, computed include, banned attribute,
// inline assembly or a harness-reserved macro redefinition).
var ErrCppSourceRejected = errors.New("c++ source rejected")

var cppStdHeaderList = []string{
	"algorithm", "any", "array", "atomic", "bitset", "cassert", "cctype",
	"cerrno", "cfenv", "cfloat", "chrono", "cinttypes", "climits", "clocale",
	"cmath", "codecvt", "complex", "condition_variable", "csetjmp", "csignal",
	"cstdarg", "cstddef", "cstdint", "cstdio", "cstdlib", "cstring", "ctime",
	"cuchar", "cwchar", "cwctype", "deque", "exception", "filesystem",
	"forward_list", "fstream", "functional", "future", "initializer_list",
	"iomanip", "ios", "iosfwd", "iostream", "istream", "iterator", "limits",
	"list", "locale", "map", "memory", "mutex", "new", "numeric", "optional",
	"ostream", "queue", "random", "ratio", "regex", "scoped_allocator", "set",
	"shared_mutex", "sstream", "stack", "stdexcept", "streambuf", "string",
	"string_view", "strstream", "system_error", "thread", "tuple", "type_traits",
	"typeindex", "typeinfo", "unordered_map", "unordered_set", "utility",
	"valarray", "variant", "vector",
}

var cppStdHeaders = func() map[string]bool {
	m := make(map[string]bool, len(cppStdHeaderList))
	for _, h := range cppStdHeaderList {
		m[h] = true
	}
	return m
}()

var cppAllStdIncludeBlock = func() string {
	var b strings.Builder
	for _, h := range cppStdHeaderList {
		b.WriteString("#include <")
		b.WriteString(h)
		b.WriteString(">\n")
	}
	return strings.TrimSuffix(b.String(), "\n")
}()

var cppKeywords = func() map[string]bool {
	words := []string{
		"alignas", "alignof", "and", "and_eq", "asm", "auto", "bitand", "bitor",
		"bool", "break", "case", "catch", "char", "char8_t", "char16_t",
		"char32_t", "class", "compl", "concept", "const", "consteval",
		"constexpr", "constinit", "const_cast", "continue", "co_await",
		"co_return", "co_yield", "decltype", "default", "delete", "do", "double",
		"dynamic_cast", "else", "enum", "explicit", "export", "extern", "false",
		"float", "for", "friend", "goto", "if", "inline", "int", "long",
		"mutable", "namespace", "new", "noexcept", "not", "not_eq", "nullptr",
		"operator", "or", "or_eq", "private", "protected", "public", "register",
		"reinterpret_cast", "requires", "return", "short", "signed", "sizeof",
		"static", "static_assert", "static_cast", "struct", "switch", "template",
		"this", "thread_local", "throw", "true", "try", "typedef", "typeid",
		"typename", "union", "unsigned", "using", "virtual", "void", "volatile",
		"wchar_t", "while", "xor", "xor_eq",
	}
	m := make(map[string]bool, len(words))
	for _, w := range words {
		m[w] = true
	}
	return m
}()

var cppReservedHarnessNames = map[string]bool{
	"check": true, "assertEq": true, "__st": true, "__cn_okA": true,
	"__cn_okB": true, "__cn_rt": true, "PhaseState": true, "init_trace": true,
	"emit": true, "emit_done": true, "close_trace": true, "main": true,
}

var cppBannedTokens = map[string]bool{
	"__attribute__":      true,
	"__attribute":        true,
	"__asm__":            true,
	"__asm":              true,
	"asm":                true,
	"_Pragma":            true,
	"__has_include":      true,
	"__has_include_next": true,
}

var reBitsStdcppInclude = regexp.MustCompile(`(?m)^[ \t]*#[ \t]*include[ \t]*<bits/stdc\+\+\.h>[ \t]*(?://[^\n]*)?$`)

// NormalizeCppHeaders rewrites the GCC convenience header <bits/stdc++.h> to
// the curated standard STL header set before scanning/compilation. This keeps
// existing algorithm reference solutions working while the compiler only ever
// sees an allowlisted, path-free include set.
func NormalizeCppHeaders(source string) string {
	if !strings.Contains(source, "bits/stdc++.h") {
		return source
	}
	normalized := strings.ReplaceAll(source, "\r\n", "\n")
	if !reBitsStdcppInclude.MatchString(normalized) {
		return source
	}
	return reBitsStdcppInclude.ReplaceAllString(normalized, cppAllStdIncludeBlock)
}

func isCppIdentStart(c byte) bool {
	return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c == '_'
}

func isCppIdentPart(c byte) bool {
	return isCppIdentStart(c) || (c >= '0' && c <= '9')
}

func readCppIdent(s string) (string, int) {
	if len(s) == 0 || !isCppIdentStart(s[0]) {
		return "", 0
	}
	i := 1
	for i < len(s) && isCppIdentPart(s[i]) {
		i++
	}
	return s[:i], i
}

// prepareCppScan returns two views of the source after line splicing and
// comment removal: directives preserves string/char literals, tokens blanks
// literal contents so identifier scanning cannot be fooled by text in strings.
func prepareCppScan(src string) (directives, tokens string) {
	s := strings.ReplaceAll(src, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	s = strings.ReplaceAll(s, "\\\n", "")
	var d, t strings.Builder
	d.Grow(len(s))
	t.Grow(len(s))
	for i := 0; i < len(s); {
		c := s[i]
		switch {
		case c == '/' && i+1 < len(s) && s[i+1] == '/':
			d.WriteString("  ")
			t.WriteString("  ")
			i += 2
			for i < len(s) && s[i] != '\n' {
				d.WriteByte(' ')
				t.WriteByte(' ')
				i++
			}
		case c == '/' && i+1 < len(s) && s[i+1] == '*':
			d.WriteString("  ")
			t.WriteString("  ")
			i += 2
			for i < len(s) {
				if s[i] == '*' && i+1 < len(s) && s[i+1] == '/' {
					d.WriteString("  ")
					t.WriteString("  ")
					i += 2
					break
				}
				if s[i] == '\n' {
					d.WriteByte('\n')
					t.WriteByte('\n')
				} else {
					d.WriteByte(' ')
					t.WriteByte(' ')
				}
				i++
			}
		case c == '"' || c == '\'':
			quote := c
			d.WriteByte(c)
			t.WriteByte(' ')
			i++
			for i < len(s) {
				ch := s[i]
				if ch == '\\' && i+1 < len(s) {
					d.WriteByte(ch)
					d.WriteByte(s[i+1])
					t.WriteString("  ")
					i += 2
					continue
				}
				if ch == quote {
					d.WriteByte(ch)
					t.WriteByte(' ')
					i++
					break
				}
				if ch == '\n' {
					d.WriteByte('\n')
					t.WriteByte('\n')
					i++
					break
				}
				d.WriteByte(ch)
				t.WriteByte(' ')
				i++
			}
		default:
			d.WriteByte(c)
			t.WriteByte(c)
			i++
		}
	}
	return d.String(), t.String()
}

func rejectBannedCppTokens(tokens string) error {
	for i := 0; i < len(tokens); {
		if !isCppIdentStart(tokens[i]) {
			i++
			continue
		}
		start := i
		i++
		for i < len(tokens) && isCppIdentPart(tokens[i]) {
			i++
		}
		if cppBannedTokens[tokens[start:i]] {
			return fmt.Errorf("%w: banned token %s", ErrCppSourceRejected, tokens[start:i])
		}
	}
	return nil
}

// ValidateCppSource enforces the static pre-compile C++ source policy:
//   - only curated STL headers via #include <...>
//   - rejects quoted includes, path separators, "..", #embed, #line,
//     #include_next, #import, #pragma and macro-computed #include
//   - rejects __attribute__/asm/_Pragma tokens
//   - rejects #define/#undef that target C++ keywords or harness identifiers
func ValidateCppSource(source string) error {
	directives, tokens := prepareCppScan(source)
	for _, line := range strings.Split(directives, "\n") {
		trimmed := strings.TrimLeft(line, " \t\f\v")
		if !strings.HasPrefix(trimmed, "#") {
			continue
		}
		rest := strings.TrimLeft(trimmed[1:], " \t\f\v")
		if rest == "" {
			continue
		}
		directive, n := readCppIdent(rest)
		if directive == "" {
			return fmt.Errorf("%w: malformed preprocessor directive", ErrCppSourceRejected)
		}
		args := rest[n:]
		switch directive {
		case "include":
			payload := strings.TrimSpace(args)
			if payload == "" {
				return fmt.Errorf("%w: empty #include", ErrCppSourceRejected)
			}
			switch payload[0] {
			case '"':
				return fmt.Errorf("%w: quoted #include", ErrCppSourceRejected)
			case '<':
				closeIdx := strings.IndexByte(payload, '>')
				if closeIdx < 0 {
					return fmt.Errorf("%w: malformed #include", ErrCppSourceRejected)
				}
				header := payload[1:closeIdx]
				if strings.TrimSpace(payload[closeIdx+1:]) != "" {
					return fmt.Errorf("%w: trailing tokens after #include", ErrCppSourceRejected)
				}
				if header == "" || strings.ContainsAny(header, "\"/\\") || strings.Contains(header, "..") {
					return fmt.Errorf("%w: unsafe #include header", ErrCppSourceRejected)
				}
				if !cppStdHeaders[header] {
					return fmt.Errorf("%w: non-allowlisted #include <%s>", ErrCppSourceRejected, header)
				}
			default:
				return fmt.Errorf("%w: computed #include macro", ErrCppSourceRejected)
			}
		case "embed", "line", "include_next", "import", "pragma":
			return fmt.Errorf("%w: banned directive #%s", ErrCppSourceRejected, directive)
		case "define", "undef":
			name, _ := readCppIdent(strings.TrimLeft(args, " \t\f\v"))
			if name == "" {
				return fmt.Errorf("%w: malformed #%s", ErrCppSourceRejected, directive)
			}
			if cppKeywords[name] || cppReservedHarnessNames[name] {
				return fmt.Errorf("%w: forbidden #%s target %s", ErrCppSourceRejected, directive, name)
			}
		}
	}
	return rejectBannedCppTokens(tokens)
}

// ValidatePreprocessedCpp rejects any residual preprocessor directive or
// banned token after isolated preprocessing. Macro definitions must have been
// fully expanded and removed at this point.
func ValidatePreprocessedCpp(output string) error {
	normalized := strings.ReplaceAll(output, "\r\n", "\n")
	for _, line := range strings.Split(normalized, "\n") {
		if strings.HasPrefix(strings.TrimLeft(line, " \t\f\v"), "#") {
			return fmt.Errorf("%w: residual preprocessor directive", ErrCppSourceRejected)
		}
	}
	_, tokens := prepareCppScan(output)
	return rejectBannedCppTokens(tokens)
}

var reSimpleAllowedInclude = regexp.MustCompile(`^[ \t]*#[ \t]*include[ \t]*<([A-Za-z0-9_+.]+)>[ \t]*(?://.*)?$`)

// StripAllowedCppIncludes blanks simple allowlisted #include lines from the
// copy that is fed to the isolated preprocessor. The driver already includes
// the curated STL headers, so expanding them into the learner .ii again would
// redeclare standard library types in the driver translation unit.
func StripAllowedCppIncludes(source string) string {
	normalized := strings.ReplaceAll(source, "\r\n", "\n")
	lines := strings.Split(normalized, "\n")
	for i, line := range lines {
		if m := reSimpleAllowedInclude.FindStringSubmatch(line); m != nil && cppStdHeaders[m[1]] {
			lines[i] = ""
		}
	}
	return strings.Join(lines, "\n")
}

// AllowedCppIncludesInSource lists the curated STL headers included by a
// source file. It is used by the patterns preprocessor isolation to re-add the
// learner's allowed headers to the driver preamble while stripping them from
// the preprocessed learner body.
func AllowedCppIncludesInSource(source string) []string {
	normalized := strings.ReplaceAll(source, "\r\n", "\n")
	seen := map[string]bool{}
	var headers []string
	for _, line := range strings.Split(normalized, "\n") {
		if m := reSimpleAllowedInclude.FindStringSubmatch(line); m != nil && cppStdHeaders[m[1]] && !seen[m[1]] {
			seen[m[1]] = true
			headers = append(headers, m[1])
		}
	}
	return headers
}

// CppStrictCompileFlags returns the fixed hardening flags appended to every
// learner C++ compile (g++). -nostdinc plus -isystem limits header lookup to
// the curated toolchain directories discovered at startup.
func CppStrictCompileFlags(includeDirs []string) []string {
	flags := []string{
		"-fno-diagnostics-show-caret",
		"-ftemplate-depth=64",
		"-fmax-errors=5",
		"-fno-gnu-keywords",
	}
	return appendCppIncludeFlags(flags, includeDirs)
}

// CppStrictPreprocessFlags is the matching flag set for isolated g++ -E -P.
func CppStrictPreprocessFlags(includeDirs []string) []string {
	flags := []string{
		"-fno-diagnostics-show-caret",
		"-fno-gnu-keywords",
	}
	return appendCppIncludeFlags(flags, includeDirs)
}

func appendCppIncludeFlags(flags []string, includeDirs []string) []string {
	var dirs []string
	for _, dir := range includeDirs {
		if strings.TrimSpace(dir) != "" {
			dirs = append(dirs, dir)
		}
	}
	if len(dirs) == 0 {
		return flags
	}
	flags = append(flags, "-nostdinc")
	for _, dir := range dirs {
		flags = append(flags, "-isystem", dir)
	}
	return flags
}

// DiscoverCppSystemIncludes asks the resolved g++ for its standard system
// include search list, then curates it: only existing absolute directories
// outside the writable workspace are kept, and the list must contain the C++
// standard library headers. The environment is sanitized so CPATH-style
// overrides cannot inject an attacker-controlled directory.
func DiscoverCppSystemIncludes(gpp, forbiddenRoot string) ([]string, error) {
	if strings.TrimSpace(gpp) == "" {
		return nil, errors.New("g++ path is empty")
	}
	cmd := exec.Command(gpp, "-E", "-x", "c++", "-v", "-")
	cmd.Stdin = strings.NewReader("")
	cmd.Env = compilerDiscoveryEnv()
	out, err := cmd.CombinedOutput()
	if err != nil {
		return nil, fmt.Errorf("discover g++ system includes: %w", err)
	}
	forbidden := ""
	if strings.TrimSpace(forbiddenRoot) != "" {
		if abs, absErr := filepath.Abs(forbiddenRoot); absErr == nil {
			forbidden = filepath.Clean(abs)
		}
	}
	collecting := false
	seen := map[string]bool{}
	var dirs []string
	for _, raw := range strings.Split(string(out), "\n") {
		line := strings.TrimSpace(raw)
		if !collecting {
			if line == "#include <...> search starts here:" {
				collecting = true
			}
			continue
		}
		if line == "End of search list." {
			break
		}
		if line == "" || strings.HasSuffix(line, "(framework directory)") {
			continue
		}
		if !filepath.IsAbs(line) {
			continue
		}
		cleaned := filepath.Clean(line)
		info, statErr := os.Stat(cleaned)
		if statErr != nil || !info.IsDir() {
			continue
		}
		if forbidden != "" && pathWithin(cleaned, forbidden) {
			continue
		}
		if isUserLocalIncludeDir(cleaned) {
			continue
		}
		key := cleaned
		if runtime.GOOS == "windows" {
			key = strings.ToLower(key)
		}
		if seen[key] {
			continue
		}
		seen[key] = true
		dirs = append(dirs, cleaned)
	}
	if len(dirs) == 0 {
		return nil, errors.New("g++ reported no usable system include directories")
	}
	hasStl := false
	for _, dir := range dirs {
		if info, statErr := os.Stat(filepath.Join(dir, "vector")); statErr == nil && !info.IsDir() {
			hasStl = true
			break
		}
	}
	if !hasStl {
		return nil, errors.New("g++ system include directories contain no C++ standard library headers")
	}
	return dirs, nil
}

func isUserLocalIncludeDir(dir string) bool {
	if runtime.GOOS == "windows" {
		return false
	}
	cleaned := filepath.Clean(dir)
	return cleaned == "/usr/local/include" || pathWithin(cleaned, "/usr/local/include")
}

func pathWithin(child, parent string) bool {
	c := filepath.Clean(child)
	p := filepath.Clean(parent)
	if runtime.GOOS == "windows" {
		c = strings.ToLower(c)
		p = strings.ToLower(p)
	}
	if c == p {
		return true
	}
	rel, err := filepath.Rel(p, c)
	if err != nil {
		return false
	}
	return rel == "." || (rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)))
}

func compilerDiscoveryEnv() []string {
	// Allowlist only OS/toolchain runtime variables: this excludes CPATH-style
	// include overrides and never forwards CODENAVI_WORKER_TOKEN*.
	allow := map[string]bool{
		"PATH": true, "PATHEXT": true, "SYSTEMROOT": true, "WINDIR": true,
		"SYSTEMDRIVE": true, "COMSPEC": true, "TEMP": true, "TMP": true,
		"TMPDIR": true, "HOME": true, "USERPROFILE": true, "LOCALAPPDATA": true,
		"LANG": true, "LC_ALL": true, "LC_CTYPE": true,
	}
	var env []string
	for _, entry := range os.Environ() {
		eq := strings.IndexByte(entry, '=')
		if eq <= 0 {
			continue
		}
		key := strings.ToUpper(entry[:eq])
		if key == "CODENAVI_WORKER_TOKEN" || key == "CODENAVI_WORKER_TOKEN_FILE" {
			continue
		}
		if allow[key] {
			env = append(env, entry)
		}
	}
	return env
}
