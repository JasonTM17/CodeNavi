import type {
    PatternRuntime,
    PatternStaticMetrics,
    StructuralAnalysisResult,
    StructuralCheckOutcome,
    StructuralRule,
} from './types.ts';

interface TypeSymbol {
    name: string;
    kind: 'interface' | 'abstract' | 'class' | 'struct';
    bases: string[];
    body: string;
    methods: string[];
    isAbstractLike: boolean;
}

interface FunctionSymbol {
    name: string;
    body: string;
}

interface ParsedSymbols {
    types: TypeSymbol[];
    functions: FunctionSymbol[];
    outOfLineMethods: Map<string, string[]>;
}

const REGEX_PRECEDING_TOKENS = new Set([
    '(', '[', '{', ',', ';', ':', '?', '!', '~', '=', '+', '-', '*', '/', '%', '&', '|', '^', '<', '>',
    'return', 'throw', 'case', 'default', 'typeof', 'void', 'delete', 'await', 'yield', 'in',
    'instanceof', 'of', 'new', 'else', 'do',
]);

function countNewlines(text: string): number {
    let count = 0;
    for (let i = 0; i < text.length; i++) {
        if (text.charCodeAt(i) === 10) count++;
    }
    return count;
}

function isIdentStart(ch: string): boolean {
    const code = ch.charCodeAt(0);
    return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 36;
}

function isIdentPart(ch: string): boolean {
    const code = ch.charCodeAt(0);
    return isIdentStart(ch) || (code >= 48 && code <= 57);
}

/**
 * Strips comments and masks string/char/raw/template/regex literals across
 * C++, Python, Java, and JavaScript while preserving newline counts and
 * template-literal interpolation expressions.
 */
export function stripCommentsAndStrings(source: string, runtime: PatternRuntime): string {
    const n = source.length;
    const out: string[] = [];
    let i = 0;

    // For JS template interpolation `${ ... }` nesting.
    const templateBraceDepths: number[] = [];
    let braceDepth = 0;
    let lastJsToken = '';

    const emitNewlines = (count: number) => {
        for (let k = 0; k < count; k++) out.push('\n');
    };

    const readQuoted = (quote: string, allowMultiline: boolean): string => {
        const start = i;
        i += quote.length;
        while (i < n) {
            if (source[i] === '\\') {
                i += 2;
                continue;
            }
            if (source.startsWith(quote, i)) {
                i += quote.length;
                return source.slice(start, i);
            }
            if (!allowMultiline && source[i] === '\n') {
                // Unterminated single-line literal: stop before newline so scanner recovers.
                return source.slice(start, i);
            }
            i++;
        }
        return source.slice(start, n);
    };

    const scanJsTemplateSegment = () => {
        let nl = 0;
        let closed = false;
        let enteredExpr = false;
        while (i < n) {
            if (source[i] === '\\') {
                if (source[i + 1] === '\n') nl++;
                i += 2;
                continue;
            }
            if (source[i] === '`') {
                i++;
                closed = true;
                break;
            }
            if (source[i] === '$' && source[i + 1] === '{') {
                i += 2;
                enteredExpr = true;
                break;
            }
            if (source[i] === '\n') nl++;
            i++;
        }
        out.push('"__STR__"');
        emitNewlines(nl);
        if (enteredExpr) {
            braceDepth++;
            templateBraceDepths.push(braceDepth);
            out.push(' + (');
            lastJsToken = '(';
        } else if (closed) {
            lastJsToken = '`';
        }
    };

    while (i < n) {
        const ch = source[i];

        // Resume JS template literal when matching `${ ... }` closes.
        if (
            runtime === 'javascript'
            && ch === '}'
            && templateBraceDepths.length > 0
            && braceDepth === templateBraceDepths[templateBraceDepths.length - 1]
        ) {
            templateBraceDepths.pop();
            braceDepth--;
            i++;
            out.push(') + ');
            scanJsTemplateSegment();
            continue;
        }

        // Python comments and prefixed/triple strings.
        if (runtime === 'python') {
            if (ch === '#') {
                const start = i;
                while (i < n && source[i] !== '\n') i++;
                out.push(' ');
                emitNewlines(countNewlines(source.slice(start, i)));
                continue;
            }
            // Optional string prefix: r, u, b, f, fr, rf, br, rb (case-insensitive)
            if ((ch === 'r' || ch === 'R' || ch === 'f' || ch === 'F' || ch === 'b' || ch === 'B' || ch === 'u' || ch === 'U')
                && (i === 0 || !isIdentPart(source[i - 1]))) {
                let pLen = 1;
                const ch2 = source[i + 1];
                if (ch2 && 'rRfFbBuU'.includes(ch2)) pLen = 2;
                const q3 = source.slice(i + pLen, i + pLen + 3);
                const q1 = source[i + pLen];
                if (q3 === '"""' || q3 === "'''") {
                    i += pLen;
                    const raw = readQuoted(q3, true);
                    out.push('"__STR__"');
                    emitNewlines(countNewlines(raw));
                    continue;
                }
                if (q1 === '"' || q1 === "'") {
                    i += pLen;
                    const raw = readQuoted(q1, false);
                    out.push(q1 === '"' ? '"__STR__"' : "'__STR__'");
                    emitNewlines(countNewlines(raw));
                    continue;
                }
            }
            if (source.startsWith('"""', i) || source.startsWith("'''", i)) {
                const q3 = source.slice(i, i + 3);
                const raw = readQuoted(q3, true);
                out.push('"__STR__"');
                emitNewlines(countNewlines(raw));
                continue;
            }
            if (ch === '"' || ch === "'") {
                const raw = readQuoted(ch, false);
                out.push(ch === '"' ? '"__STR__"' : "'__STR__'");
                emitNewlines(countNewlines(raw));
                continue;
            }
            out.push(ch);
            i++;
            continue;
        }

        // C-family line and block comments (C++, Java, JS).
        if (ch === '/' && source[i + 1] === '/') {
            while (i < n && source[i] !== '\n') i++;
            out.push(' ');
            continue;
        }
        if (ch === '/' && source[i + 1] === '*') {
            const start = i;
            i += 2;
            while (i < n && !(source[i] === '*' && source[i + 1] === '/')) i++;
            if (i < n) i += 2;
            out.push(' ');
            emitNewlines(countNewlines(source.slice(start, i)));
            continue;
        }

        // JavaScript regex literals.
        if (runtime === 'javascript' && ch === '/' && REGEX_PRECEDING_TOKENS.has(lastJsToken)) {
            const start = i;
            i++;
            let inClass = false;
            let closed = false;
            while (i < n) {
                const c = source[i];
                if (c === '\\') {
                    i += 2;
                    continue;
                }
                if (c === '\n') break;
                if (c === '[') inClass = true;
                else if (c === ']') inClass = false;
                else if (c === '/' && !inClass) {
                    i++;
                    while (i < n && /[a-zA-Z]/.test(source[i])) i++;
                    closed = true;
                    break;
                }
                i++;
            }
            if (closed) {
                out.push('/__RE__/');
                lastJsToken = '/__RE__/';
                continue;
            }
            i = start;
        }

        // JavaScript template literals.
        if (runtime === 'javascript' && ch === '`') {
            i++;
            scanJsTemplateSegment();
            continue;
        }

        // C++ raw string literals: R"delim(...)delim" (with optional u8/u/U/L prefix).
        if (runtime === 'cpp') {
            let prefixLen = -1;
            if (ch === 'R' && source[i + 1] === '"' && (i === 0 || !isIdentPart(source[i - 1]))) {
                prefixLen = 1;
            } else if ((ch === 'u' || ch === 'U' || ch === 'L') && (i === 0 || !isIdentPart(source[i - 1]))) {
                if (source.startsWith('u8R"', i)) prefixLen = 3;
                else if (source[i + 1] === 'R' && source[i + 2] === '"') prefixLen = 2;
            }
            if (prefixLen > 0) {
                const delimStart = i + prefixLen + 1;
                let p = delimStart;
                while (p < n && p - delimStart <= 16 && source[p] !== '(' && !/[\s\\)]/.test(source[p])) p++;
                if (p < n && source[p] === '(') {
                    const delim = source.slice(delimStart, p);
                    const endMarker = `)${delim}"`;
                    const endIdx = source.indexOf(endMarker, p + 1);
                    const sliceEnd = endIdx === -1 ? n : endIdx + endMarker.length;
                    const nl = countNewlines(source.slice(i, sliceEnd));
                    i = sliceEnd;
                    out.push('"__STR__"');
                    emitNewlines(nl);
                    continue;
                }
            }
        }

        // Java text blocks """..."""
        if (runtime === 'java' && source.startsWith('"""', i)) {
            const raw = readQuoted('"""', true);
            out.push('"__STR__"');
            emitNewlines(countNewlines(raw));
            continue;
        }

        // Standard double/single-quoted strings & char literals.
        if (ch === '"' || ch === "'") {
            const raw = readQuoted(ch, false);
            out.push(ch === '"' ? '"__STR__"' : "'__STR__'");
            emitNewlines(countNewlines(raw));
            lastJsToken = ch;
            continue;
        }

        if (runtime === 'javascript') {
            if (ch === '{') braceDepth++;
            else if (ch === '}' && braceDepth > 0) braceDepth--;
            if (isIdentStart(ch)) {
                let j = i + 1;
                while (j < n && isIdentPart(source[j])) j++;
                const word = source.slice(i, j);
                out.push(word);
                lastJsToken = word;
                i = j;
                continue;
            }
            if (!/\s/.test(ch)) {
                lastJsToken = ch;
            }
        }

        out.push(ch);
        i++;
    }

    return out.join('');
}

function findMatchingBrace(text: string, openIdx: number): number {
    let depth = 0;
    for (let i = openIdx; i < text.length; i++) {
        if (text[i] === '{') depth++;
        else if (text[i] === '}') {
            depth--;
            if (depth === 0) return i;
        }
    }
    return text.length - 1;
}

function findMatchingParen(text: string, openIdx: number): number {
    let depth = 0;
    for (let i = openIdx; i < text.length; i++) {
        if (text[i] === '(') depth++;
        else if (text[i] === ')') {
            depth--;
            if (depth === 0) return i;
        }
    }
    return text.length - 1;
}

function extractBases(raw: string): string[] {
    if (!raw) return [];
    // Remove generic arguments <...> iteratively
    let clean = raw;
    for (let k = 0; k < 4; k++) clean = clean.replace(/<[^<>]*>/g, '');
    return clean
        .split(',')
        .map((part) => part.replace(/\b(?:public|protected|private|virtual|extends|implements)\b/g, '').trim())
        .map((part) => {
            const m = part.match(/([A-Za-z_]\w*)$/);
            return m ? m[1] : '';
        })
        .filter(Boolean);
}

function extractBraceClassMethods(body: string, runtime: PatternRuntime, className: string): string[] {
    const methods = new Set<string>();
    const keywords = new Set(['if', 'else', 'for', 'while', 'switch', 'catch', 'return', 'new', 'throw', 'sizeof', 'typeof', 'delete', 'class', 'struct', 'interface']);
    if (runtime === 'javascript') {
        const re = /(?:^|\n|\}|;)\s*(?:static\s+|async\s+|get\s+|set\s+)*(#?[A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(body)) !== null) {
            if (!keywords.has(m[1])) methods.add(m[1]);
        }
    } else if (runtime === 'java') {
        const re = /(?:^|\n|\}|;)\s*(?:(?:public|private|protected|static|abstract|final|default|synchronized|override|@Override)\s+)*(?:[\w<>\[\], ?.]+\s+)?([A-Za-z_]\w*)\s*\([^;{}]*\)\s*(?:throws\s+[\w., ]+)?(\{|;)/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(body)) !== null) {
            if (!keywords.has(m[1]) && m[1] !== className) methods.add(m[1]);
        }
    } else {
        // C++
        const re = /(?:^|\n|\}|;|:)\s*(?:(?:virtual|inline|static|explicit|constexpr|friend)\s+)*(?:[\w:*&<>\[\] ]+?\s+)?(~?[A-Za-z_]\w*)\s*\([^;{}]*\)\s*(?:const)?(?:\s*override)?(?:\s*final)?(?:\s*noexcept)?(?:\s*=\s*0)?\s*(\{|;)/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(body)) !== null) {
            if (!keywords.has(m[1]) && m[1] !== className) methods.add(m[1]);
        }
    }
    return [...methods];
}

function extractPythonBlock(lines: string[], startLine: number, baseIndent: number): { body: string; endLine: number } {
    const collected: string[] = [];
    let i = startLine + 1;
    let parenDepth = 0;
    while (i < lines.length) {
        const line = lines[i];
        const trimmed = line.trim();
        if (trimmed.length === 0) {
            collected.push(line);
            i++;
            continue;
        }
        const indent = line.match(/^[ \t]*/)?.[0].replace(/\t/g, '    ').length ?? 0;
        if (parenDepth === 0 && indent <= baseIndent) break;
        collected.push(line);
        for (const ch of trimmed) {
            if (ch === '(' || ch === '[' || ch === '{') parenDepth++;
            else if ((ch === ')' || ch === ']' || ch === '}') && parenDepth > 0) parenDepth--;
        }
        i++;
    }
    return { body: collected.join('\n'), endLine: i - 1 };
}

export function extractSymbols(stripped: string, runtime: PatternRuntime): ParsedSymbols {
    const types: TypeSymbol[] = [];
    const functions: FunctionSymbol[] = [];
    const outOfLineMethods = new Map<string, string[]>();

    if (runtime === 'python') {
        const lines = stripped.split('\n');
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            const classMatch = line.match(/^([ \t]*)class\s+([A-Za-z_]\w*)(?:\s*\(([^)]*)\))?\s*:/);
            if (classMatch) {
                const indent = classMatch[1].replace(/\t/g, '    ').length;
                const name = classMatch[2];
                const bases = extractBases(classMatch[3] || '');
                // Handle multi-line class header if ':' wasn't on first line? Covered by regex for standard headers.
                const { body } = extractPythonBlock(lines, i, indent);
                const methods: string[] = [];
                const mRe = /^\s*def\s+([A-Za-z_]\w*)\s*\(/gm;
                let mm: RegExpExecArray | null;
                while ((mm = mRe.exec(body)) !== null) methods.push(mm[1]);
                const hasAbstractDec = /@abstractmethod\b|NotImplementedError\b/.test(body);
                const isAbstractLike = bases.includes('ABC') || bases.includes('Protocol') || hasAbstractDec;
                types.push({
                    name,
                    kind: isAbstractLike ? 'abstract' : 'class',
                    bases,
                    body,
                    methods,
                    isAbstractLike,
                });
                continue;
            }
            const fnMatch = line.match(/^def\s+([A-Za-z_]\w*)\s*\(/);
            if (fnMatch) {
                const { body } = extractPythonBlock(lines, i, 0);
                functions.push({ name: fnMatch[1], body });
            }
        }
        return { types, functions, outOfLineMethods };
    }

    if (runtime === 'cpp') {
        const classRe = /\b(class|struct)\s+([A-Za-z_]\w*)(?:\s*(?:final\s*)?:\s*([^{;]+?))?\s*(\{|;)/g;
        let m: RegExpExecArray | null;
        while ((m = classRe.exec(stripped)) !== null) {
            if (m[4] === ';') continue; // forward declaration
            const kind = m[1] === 'struct' ? 'struct' : 'class';
            const name = m[2];
            const bases = extractBases(m[3] || '');
            const openIdx = m.index + m[0].length - 1;
            const closeIdx = findMatchingBrace(stripped, openIdx);
            const body = stripped.slice(openIdx + 1, closeIdx);
            const hasPureVirtual = /=\s*0\s*;/.test(body);
            const methods = extractBraceClassMethods(body, 'cpp', name);
            types.push({
                name,
                kind: hasPureVirtual ? 'abstract' : kind,
                bases,
                body,
                methods,
                isAbstractLike: hasPureVirtual,
            });
            classRe.lastIndex = closeIdx + 1;
        }
        // Out-of-line C++ methods: Ret ClassName::method(...) { ... }
        const oolRe = /\b([A-Za-z_]\w*)::([A-Za-z_]\w*)\s*\([^)]*\)[^{;]*\{/g;
        while ((m = oolRe.exec(stripped)) !== null) {
            const cls = m[1];
            const meth = m[2];
            const openIdx = m.index + m[0].length - 1;
            const closeIdx = findMatchingBrace(stripped, openIdx);
            const body = stripped.slice(openIdx + 1, closeIdx);
            const arr = outOfLineMethods.get(cls) || [];
            arr.push(body);
            outOfLineMethods.set(cls, arr);
            const sym = types.find((t) => t.name === cls);
            if (sym && !sym.methods.includes(meth)) sym.methods.push(meth);
            oolRe.lastIndex = closeIdx + 1;
        }
        // Top-level functions
        const fnRe = /(?:^|\n)\s*(?:inline\s+|static\s+|virtual\s+)*[\w:*&<>\[\] ]+?\s+([A-Za-z_]\w*)\s*\([^;{}]*\)\s*\{/g;
        while ((m = fnRe.exec(stripped)) !== null) {
            const name = m[1];
            if (['if', 'for', 'while', 'switch', 'catch'].includes(name)) continue;
            const openIdx = m.index + m[0].length - 1;
            const closeIdx = findMatchingBrace(stripped, openIdx);
            functions.push({ name, body: stripped.slice(openIdx + 1, closeIdx) });
        }
        return { types, functions, outOfLineMethods };
    }

    if (runtime === 'java') {
        const classRe = /\b(?:(?:public|private|protected|static|final|sealed|non-sealed)\s+)*(?:(abstract)\s+)?(interface|class|record|enum)\s+([A-Za-z_]\w*)(?:\s*<[^>]*>)?(?:\s+extends\s+([^{]+?))?(?:\s+implements\s+([^{]+?))?\s*\{/g;
        let m: RegExpExecArray | null;
        while ((m = classRe.exec(stripped)) !== null) {
            const isAbstract = !!m[1];
            const rawKind = m[2];
            const name = m[3];
            const bases = [...extractBases(m[4] || ''), ...extractBases(m[5] || '')];
            const openIdx = m.index + m[0].length - 1;
            const closeIdx = findMatchingBrace(stripped, openIdx);
            const body = stripped.slice(openIdx + 1, closeIdx);
            const kind = rawKind === 'interface' ? 'interface' : isAbstract ? 'abstract' : 'class';
            const methods = extractBraceClassMethods(body, 'java', name);
            types.push({
                name,
                kind,
                bases,
                body,
                methods,
                isAbstractLike: kind === 'interface' || kind === 'abstract',
            });
            classRe.lastIndex = closeIdx + 1;
        }
        return { types, functions, outOfLineMethods };
    }

    // JavaScript
    const jsClassRe = /\bclass\s+([A-Za-z_$][\w$]*)(?:\s+extends\s+([^{]+?))?\s*\{/g;
    let m: RegExpExecArray | null;
    while ((m = jsClassRe.exec(stripped)) !== null) {
        const name = m[1];
        const bases = extractBases(m[2] || '');
        const openIdx = m.index + m[0].length - 1;
        const closeIdx = findMatchingBrace(stripped, openIdx);
        const body = stripped.slice(openIdx + 1, closeIdx);
        const methods = extractBraceClassMethods(body, 'javascript', name);
        const throwsNotImpl = /\bthrow\s+(?:new\s+)?Error\b/.test(body);
        types.push({
            name,
            kind: 'class',
            bases,
            body,
            methods,
            isAbstractLike: throwsNotImpl,
        });
        jsClassRe.lastIndex = closeIdx + 1;
    }
    const jsFnRe = /\bfunction\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/g;
    while ((m = jsFnRe.exec(stripped)) !== null) {
        const openIdx = m.index + m[0].length - 1;
        const closeIdx = findMatchingBrace(stripped, openIdx);
        functions.push({ name: m[1], body: stripped.slice(openIdx + 1, closeIdx) });
    }
    return { types, functions, outOfLineMethods };
}

const DEFAULT_DISCRIMINATORS = [
    'type', 'kind', 'mode', 'tier', 'provider', 'channel', 'strategy', 'state', 'status',
    'op', 'action', 'command', 'format', 'gateway', 'template', 'level', 'plan',
];

function getScopeBodies(symbols: ParsedSymbols, stripped: string, names?: string[], exclude?: string[]): Array<{ name: string; body: string }> {
    const out: Array<{ name: string; body: string }> = [];
    const ex = new Set(exclude || []);
    const inc = names && names.length ? new Set(names) : null;

    for (const t of symbols.types) {
        if (ex.has(t.name)) continue;
        if (inc && !inc.has(t.name)) continue;
        const extra = (symbols.outOfLineMethods.get(t.name) || []).join('\n');
        out.push({ name: t.name, body: `${t.body}\n${extra}` });
    }
    for (const f of symbols.functions) {
        if (ex.has(f.name)) continue;
        if (inc && !inc.has(f.name)) continue;
        out.push({ name: f.name, body: f.body });
    }
    if (!inc && out.length === 0) {
        out.push({ name: '<module>', body: stripped });
    }
    return out;
}

function isTypeDispatchCondition(cond: string, discriminators: string[], forbidInstanceof: boolean): boolean {
    if (/["']__STR__["']/.test(cond)) return true;
    if (forbidInstanceof && /\b(?:isinstance|instanceof|typeof|dynamic_cast|typeid|getClass)\b/.test(cond)) return true;
    const discPattern = new RegExp(`\\b(?:${discriminators.map((d) => d.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b.*(?:===?|!==?|\\.equals)`, 'i');
    return discPattern.test(cond);
}

function detectTypeDispatchInBody(body: string, runtime: PatternRuntime, rule: StructuralRule): string | null {
    const discriminators = rule.discriminators?.length ? rule.discriminators : DEFAULT_DISCRIMINATORS;
    const forbidInstanceof = rule.forbidInstanceof !== false;

    // 1. switch (...) { ... } in C++, Java, JS
    if (runtime !== 'python') {
        const switchRe = /\bswitch\s*\(([^)]+)\)\s*\{/g;
        let sm: RegExpExecArray | null;
        while ((sm = switchRe.exec(body)) !== null) {
            const openIdx = sm.index + sm[0].length - 1;
            const closeIdx = findMatchingBrace(body, openIdx);
            const switchBody = body.slice(openIdx + 1, closeIdx);
            const caseCount = (switchBody.match(/\bcase\b/g) || []).length;
            if (caseCount >= 2 || (caseCount >= 1 && isTypeDispatchCondition(sm[1], discriminators, forbidInstanceof))) {
                return `Forbidden switch-based type dispatch (${caseCount} cases)`;
            }
        }
    } else {
        // Python 3.10+ match ...: case ...:
        const matchRe = /^\s*match\s+([^:\n]+):/gm;
        let mm: RegExpExecArray | null;
        while ((mm = matchRe.exec(body)) !== null) {
            const tail = body.slice(mm.index + mm[0].length, mm.index + mm[0].length + 600);
            const caseCount = (tail.match(/^\s*case\s+/gm) || []).length;
            if (caseCount >= 2) {
                return `Forbidden match-based type dispatch (${caseCount} cases)`;
            }
        }
    }

    // 2. if / else if / elif chains
    if (runtime === 'python') {
        const lines = body.split('\n');
        let chainBranches = 0;
        let dispatchBranches = 0;
        let standaloneStringIfs = 0;
        for (const line of lines) {
            const ifM = line.match(/^\s*(if|elif)\s+([^:\n]+):/);
            if (!ifM) {
                if (line.trim() && !/^\s*else\s*:/.test(line)) {
                    // Reset only when leaving an indented block back to same/outer? Approximation: reset on another top statement
                }
                continue;
            }
            const kw = ifM[1];
            const cond = ifM[2];
            const isDispatch = isTypeDispatchCondition(cond, discriminators, forbidInstanceof);
            if (kw === 'if') {
                if (chainBranches >= 2 && dispatchBranches >= 2) {
                    return `Forbidden elif type-dispatch chain (${dispatchBranches} branches)`;
                }
                chainBranches = 1;
                dispatchBranches = isDispatch ? 1 : 0;
                if (/["']__STR__["']/.test(cond) || /\bisinstance\s*\(/.test(cond)) standaloneStringIfs++;
            } else {
                chainBranches++;
                if (isDispatch) dispatchBranches++;
            }
        }
        if (chainBranches >= 2 && dispatchBranches >= 2) {
            return `Forbidden elif type-dispatch chain (${dispatchBranches} branches)`;
        }
        if (standaloneStringIfs >= 2) {
            return `Forbidden sequential type-dispatch if statements (${standaloneStringIfs} branches)`;
        }
    } else {
        // C++, Java, JS: scan `else if (...)` chains and standalone string/type `if` statements.
        const ifRe = /\b(else\s+)?if\s*\(/g;
        let im: RegExpExecArray | null;
        let chainDispatch = 0;
        let standaloneDispatch = 0;
        while ((im = ifRe.exec(body)) !== null) {
            const isElse = !!im[1];
            const openParen = im.index + im[0].length - 1;
            const closeParen = findMatchingParen(body, openParen);
            const cond = body.slice(openParen + 1, closeParen);
            const isDispatch = isTypeDispatchCondition(cond, discriminators, forbidInstanceof);
            if (isElse) {
                if (isDispatch) chainDispatch++;
                if (chainDispatch >= 2) {
                    return `Forbidden else-if type-dispatch chain (${chainDispatch} branches)`;
                }
            } else {
                chainDispatch = isDispatch ? 1 : 0;
                if (/["']__STR__["']/.test(cond) || (forbidInstanceof && /\b(?:instanceof|typeof|dynamic_cast|typeid|getClass)\b/.test(cond))) {
                    standaloneDispatch++;
                }
            }
        }
        if (standaloneDispatch >= 2) {
            return `Forbidden sequential type-dispatch if statements (${standaloneDispatch} branches)`;
        }
    }

    return null;
}

function escapeRegex(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function checkRequireDeclarations(rule: StructuralRule, symbols: ParsedSymbols): StructuralCheckOutcome {
    const reasonCode = rule.reasonCode || 'MISSING_REQUIRED_DECLARATION';
    const typeNames = new Set(symbols.types.map((t) => t.name));
    const fnNames = new Set(symbols.functions.map((f) => f.name));
    const allNames = new Set([...typeNames, ...fnNames]);

    if (rule.classes) {
        for (const entry of rule.classes) {
            const alts = Array.isArray(entry) ? entry : [entry];
            if (!alts.some((name) => allNames.has(name))) {
                return {
                    ruleId: rule.id,
                    kind: rule.kind,
                    passed: false,
                    reasonCode,
                    message: `Missing required class/interface declaration: ${alts.join(' or ')}`,
                };
            }
        }
    }

    if (rule.abstractOrInterface) {
        for (const entry of rule.abstractOrInterface) {
            const alts = Array.isArray(entry) ? entry : [entry];
            const matched = symbols.types.find((t) => alts.includes(t.name));
            if (!matched) {
                return {
                    ruleId: rule.id,
                    kind: rule.kind,
                    passed: false,
                    reasonCode,
                    message: `Missing required abstract base or interface: ${alts.join(' or ')}`,
                };
            }
            const hasSubclasses = symbols.types.some((other) => other.name !== matched.name && other.bases.includes(matched.name));
            if (!matched.isAbstractLike && !hasSubclasses && matched.methods.length === 0) {
                return {
                    ruleId: rule.id,
                    kind: rule.kind,
                    passed: false,
                    reasonCode,
                    message: `Declaration ${matched.name} must serve as an abstract/interface contract`,
                };
            }
        }
    }

    if (rule.methods) {
        for (const mSpec of rule.methods) {
            const methodName = typeof mSpec === 'string' ? mSpec : mSpec.name;
            const owner = typeof mSpec === 'string' ? undefined : mSpec.owner;
            if (owner) {
                const ownerSym = symbols.types.find((t) => t.name === owner);
                if (!ownerSym || !ownerSym.methods.includes(methodName)) {
                    return {
                        ruleId: rule.id,
                        kind: rule.kind,
                        passed: false,
                        reasonCode,
                        message: `Missing required method ${owner}.${methodName}()`,
                    };
                }
            } else {
                const found = symbols.types.some((t) => t.methods.includes(methodName)) || fnNames.has(methodName);
                if (!found) {
                    return {
                        ruleId: rule.id,
                        kind: rule.kind,
                        passed: false,
                        reasonCode,
                        message: `Missing required method ${methodName}()`,
                    };
                }
            }
        }
    }

    if (rule.minInterfaces !== undefined) {
        const ifaceCount = symbols.types.filter((t) => {
            if (t.isAbstractLike) return true;
            return symbols.types.some((other) => other.name !== t.name && other.bases.includes(t.name));
        }).length;
        if (ifaceCount < rule.minInterfaces) {
            return {
                ruleId: rule.id,
                kind: rule.kind,
                passed: false,
                reasonCode,
                message: `Expected at least ${rule.minInterfaces} interface/abstract base types, found ${ifaceCount}`,
            };
        }
    }

    if (rule.minClasses !== undefined && symbols.types.length < rule.minClasses) {
        return {
            ruleId: rule.id,
            kind: rule.kind,
            passed: false,
            reasonCode,
            message: `Expected at least ${rule.minClasses} class/interface declarations, found ${symbols.types.length}`,
        };
    }

    return {
        ruleId: rule.id,
        kind: rule.kind,
        passed: true,
        message: rule.description || 'All required pattern declarations present',
    };
}

function checkForbidTypeDispatch(
    rule: StructuralRule,
    symbols: ParsedSymbols,
    stripped: string,
    runtime: PatternRuntime,
): StructuralCheckOutcome {
    const reasonCode = rule.reasonCode || 'ANTI_PATTERN_TYPE_SWITCH_DETECTED';
    const scopes = getScopeBodies(symbols, stripped, rule.targets, rule.excludeTargets);
    for (const scope of scopes) {
        const hit = detectTypeDispatchInBody(scope.body, runtime, rule);
        if (hit) {
            return {
                ruleId: rule.id,
                kind: rule.kind,
                passed: false,
                reasonCode,
                message: `${scope.name}: ${hit}`,
            };
        }
    }
    return {
        ruleId: rule.id,
        kind: rule.kind,
        passed: true,
        message: rule.description || 'No monolithic type-switch dispatch detected',
    };
}

function checkForbidConcreteCoupling(
    rule: StructuralRule,
    symbols: ParsedSymbols,
    stripped: string,
    runtime: PatternRuntime,
): StructuralCheckOutcome {
    const reasonCode = rule.reasonCode || 'TIGHT_CONCRETE_COUPLING';
    const concretes = (rule.forbiddenConcretes || []).filter(Boolean);
    if (!concretes.length) {
        return { ruleId: rule.id, kind: rule.kind, passed: true, message: 'No concrete coupling constraints' };
    }
    const targetNames = [...(rule.fromClasses || []), ...(rule.fromFunctions || [])];
    const scopes = getScopeBodies(symbols, stripped, targetNames.length ? targetNames : undefined, rule.excludeTargets);
    const alt = concretes.map(escapeRegex).join('|');

    for (const scope of scopes) {
        if (runtime === 'java' || runtime === 'javascript') {
            const re = new RegExp(`\\bnew\\s+(${alt})\\b`);
            const m = scope.body.match(re);
            if (m) {
                return {
                    ruleId: rule.id,
                    kind: rule.kind,
                    passed: false,
                    reasonCode,
                    message: `${scope.name} directly instantiates concrete class ${m[1]}`,
                };
            }
        } else if (runtime === 'cpp') {
            const re = new RegExp(`(?:\\b(?:make_unique|make_shared|new)\\s*(?:<\\s*)?(${alt})\\b|\\b(${alt})\\s+[A-Za-z_]\\w*\\s*[({;]|\\b(${alt})\\s*\\()`);
            const m = scope.body.match(re);
            if (m) {
                const cls = m[1] || m[2] || m[3];
                return {
                    ruleId: rule.id,
                    kind: rule.kind,
                    passed: false,
                    reasonCode,
                    message: `${scope.name} is tightly coupled to concrete class ${cls}`,
                };
            }
        } else {
            // Python: ConcreteClass(...) excluding `class ConcreteClass` or `def ...`
            const re = new RegExp(`(?<!class\\s+)(?<!def\\s+)\\b(${alt})\\s*\\(`);
            const m = scope.body.match(re);
            if (m) {
                return {
                    ruleId: rule.id,
                    kind: rule.kind,
                    passed: false,
                    reasonCode,
                    message: `${scope.name} directly instantiates concrete class ${m[1]}`,
                };
            }
        }
    }

    return {
        ruleId: rule.id,
        kind: rule.kind,
        passed: true,
        message: rule.description || 'Decoupled from concrete implementations',
    };
}

function checkRequireDelegation(
    rule: StructuralRule,
    symbols: ParsedSymbols,
    stripped: string,
    runtime: PatternRuntime,
): StructuralCheckOutcome {
    const reasonCode = rule.reasonCode || 'MISSING_COMPOSITION_DELEGATION';

    if (rule.minSubclasses) {
        for (const req of rule.minSubclasses) {
            const subs = symbols.types.filter((t) => t.name !== req.base && t.bases.includes(req.base));
            if (subs.length < req.count) {
                return {
                    ruleId: rule.id,
                    kind: rule.kind,
                    passed: false,
                    reasonCode,
                    message: `Expected at least ${req.count} subclasses implementing ${req.base}, found ${subs.length}`,
                };
            }
        }
    }

    const fromNames = rule.fromClasses || [];
    if (fromNames.length > 0) {
        const scopes = getScopeBodies(symbols, stripped, fromNames);
        if (scopes.length === 0) {
            return {
                ruleId: rule.id,
                kind: rule.kind,
                passed: false,
                reasonCode,
                message: `Delegator class ${fromNames.join(' / ')} not found`,
            };
        }
        const combinedBody = scopes.map((s) => s.body).join('\n');

        if (rule.collaboratorTypes?.length && rule.requireFieldOrMember !== false) {
            if (runtime === 'cpp' || runtime === 'java') {
                const collabAlt = rule.collaboratorTypes.map(escapeRegex).join('|');
                const collabRe = new RegExp(`\\b(${collabAlt})\\b`);
                if (!collabRe.test(combinedBody)) {
                    return {
                        ruleId: rule.id,
                        kind: rule.kind,
                        passed: false,
                        reasonCode,
                        message: `${fromNames.join('/')} must hold or accept collaborator type (${rule.collaboratorTypes.join(', ')})`,
                    };
                }
            } else if (runtime === 'python') {
                if (!/\bself\.[A-Za-z_]\w*\s*=/.test(combinedBody) && !/\bdef\s+\w+\s*\([^)]*,\s*[A-Za-z_]\w*/.test(combinedBody)) {
                    return {
                        ruleId: rule.id,
                        kind: rule.kind,
                        passed: false,
                        reasonCode,
                        message: `${fromNames.join('/')} must compose a collaborator attribute`,
                    };
                }
            } else {
                if (!/\bthis\.(?:#?[A-Za-z_$][\w$]*)\s*=/.test(combinedBody)) {
                    return {
                        ruleId: rule.id,
                        kind: rule.kind,
                        passed: false,
                        reasonCode,
                        message: `${fromNames.join('/')} must compose a collaborator property`,
                    };
                }
            }
        }

        if (rule.delegatedMethods?.length && rule.requirePolymorphicCall !== false) {
            const methAlt = rule.delegatedMethods.map(escapeRegex).join('|');
            // Match invocation on a collaborator expression (excluding direct `this.m(` / `self.m(` without chained member)
            const callRe = new RegExp(`(?:[A-Za-z_\\]\\)>$][\\w$\\[\\]()]*\\s*(?:->|\\.)\\s*(${methAlt})\\s*\\()`);
            let foundDelegation = false;
            const lines = combinedBody.split('\n');
            for (const line of lines) {
                const match = line.match(callRe);
                if (!match) continue;
                // Ensure it is not merely `this.method(` or `self.method(` calling a local helper;
                // chained `this.strategy.method(` or `self._state.method(` or `obs.method(` or `createTransport()->deliver(` IS valid delegation!
                const directSelfOnly = new RegExp(`\\b(?:this|self)\\s*(?:->|\\.)\\s*(${methAlt})\\s*\\(`);
                const chainedOrExternal = new RegExp(`(?:\\b(?:this|self)\\s*(?:->|\\.)\\s*#?[A-Za-z_]\\w*(?:\\[[^\\]]+\\])?\\s*(?:->|\\.)\\s*(${methAlt})\\s*\\(|\\)\\s*(?:->|\\.)\\s*(${methAlt})\\s*\\(|\\b(?!(?:this|self)\\b)[A-Za-z_]\\w*(?:\\[[^\\]]+\\])?\\s*(?:->|\\.)\\s*(${methAlt})\\s*\\()`);
                if (chainedOrExternal.test(line) || !directSelfOnly.test(line)) {
                    foundDelegation = true;
                    break;
                }
            }
            if (!foundDelegation) {
                return {
                    ruleId: rule.id,
                    kind: rule.kind,
                    passed: false,
                    reasonCode,
                    message: `${fromNames.join('/')} must delegate via polymorphic call (${rule.delegatedMethods.join(', ')})`,
                };
            }
        }
    }

    return {
        ruleId: rule.id,
        kind: rule.kind,
        passed: true,
        message: rule.description || 'Polymorphic composition and delegation verified',
    };
}

function checkRequireEncapsulation(rule: StructuralRule, symbols: ParsedSymbols, runtime: PatternRuntime): StructuralCheckOutcome {
    const reasonCode = rule.reasonCode || 'BROKEN_ENCAPSULATION';
    const targetNames = rule.classesToCheck || rule.fromClasses || [];
    const targetTypes = symbols.types.filter((t) => targetNames.includes(t.name));
    if (targetNames.length && targetTypes.length === 0) {
        return {
            ruleId: rule.id,
            kind: rule.kind,
            passed: false,
            reasonCode,
            message: `Encapsulated class ${targetNames.join(' / ')} not found`,
        };
    }

    const forbidden = rule.forbiddenPublicFields || [];

    for (const sym of targetTypes) {
        if (runtime === 'cpp') {
            // Check public vs private sections. `class` defaults to private; `struct` defaults to public.
            let access: 'public' | 'private' | 'protected' = sym.kind === 'struct' ? 'public' : 'private';
            let hasPrivateField = false;
            const lines = sym.body.split('\n');
            let braceDepth = 0;
            for (const rawLine of lines) {
                const line = rawLine.trim();
                if (braceDepth === 0) {
                    const sec = line.match(/^(public|private|protected)\s*:/);
                    if (sec) {
                        access = sec[1] as 'public' | 'private' | 'protected';
                    } else if (line && !line.startsWith('using ') && !line.startsWith('typedef ') && !line.includes('(') && /;\s*$/.test(line)) {
                        if (access === 'private' || access === 'protected') {
                            hasPrivateField = true;
                        } else if (!/\b(?:static|constexpr|const)\b/.test(line)) {
                            // Public mutable field
                            for (const f of forbidden) {
                                if (new RegExp(`\\b${escapeRegex(f)}\\b`).test(line)) {
                                    return {
                                        ruleId: rule.id,
                                        kind: rule.kind,
                                        passed: false,
                                        reasonCode,
                                        message: `${sym.name} exposes public mutable field ${f}`,
                                    };
                                }
                            }
                            if (rule.requirePrivateFields) {
                                return {
                                    ruleId: rule.id,
                                    kind: rule.kind,
                                    passed: false,
                                    reasonCode,
                                    message: `${sym.name} exposes public mutable state field`,
                                };
                            }
                        }
                    }
                }
                for (const ch of line) {
                    if (ch === '{') braceDepth++;
                    else if (ch === '}' && braceDepth > 0) braceDepth--;
                }
            }
            if (rule.requirePrivateFields && !hasPrivateField && sym.kind === 'struct') {
                return {
                    ruleId: rule.id,
                    kind: rule.kind,
                    passed: false,
                    reasonCode,
                    message: `${sym.name} must encapsulate its internal state in private/protected members`,
                };
            }
        } else if (runtime === 'java') {
            const lines = sym.body.split('\n');
            let braceDepth = 0;
            for (const rawLine of lines) {
                const line = rawLine.trim();
                if (braceDepth === 0 && line && !line.includes('(') && /;\s*$/.test(line) && !line.startsWith('@')) {
                    if (/\bpublic\b/.test(line) && !/\bstatic\s+final\b/.test(line)) {
                        return {
                            ruleId: rule.id,
                            kind: rule.kind,
                            passed: false,
                            reasonCode,
                            message: `${sym.name} exposes public mutable field`,
                        };
                    }
                    for (const f of forbidden) {
                        if (new RegExp(`\\b${escapeRegex(f)}\\b`).test(line) && !/\b(?:private|protected)\b/.test(line)) {
                            return {
                                ruleId: rule.id,
                                kind: rule.kind,
                                passed: false,
                                reasonCode,
                                message: `${sym.name}.${f} must be private or protected`,
                            };
                        }
                    }
                }
                for (const ch of line) {
                    if (ch === '{') braceDepth++;
                    else if (ch === '}' && braceDepth > 0) braceDepth--;
                }
            }
        } else if (runtime === 'python') {
            for (const f of forbidden) {
                const pubAssign = new RegExp(`\\bself\\.${escapeRegex(f)}\\s*=`);
                if (pubAssign.test(sym.body)) {
                    return {
                        ruleId: rule.id,
                        kind: rule.kind,
                        passed: false,
                        reasonCode,
                        message: `${sym.name} exposes public attribute self.${f} instead of _${f}`,
                    };
                }
            }
            if (rule.requirePrivateFields) {
                const assigns = [...sym.body.matchAll(/\bself\.([A-Za-z_]\w*)\s*=/g)].map((m) => m[1]);
                const nonPrivate = assigns.filter((name) => !name.startsWith('_'));
                if (assigns.length > 0 && nonPrivate.length > 0) {
                    return {
                        ruleId: rule.id,
                        kind: rule.kind,
                        passed: false,
                        reasonCode,
                        message: `${sym.name} must encapsulate state using _private attributes (found self.${nonPrivate[0]})`,
                    };
                }
            }
        } else {
            // JavaScript
            for (const f of forbidden) {
                if (new RegExp(`\\bthis\\.${escapeRegex(f)}\\s*=`).test(sym.body)) {
                    return {
                        ruleId: rule.id,
                        kind: rule.kind,
                        passed: false,
                        reasonCode,
                        message: `${sym.name} exposes public property this.${f} instead of #${f} / _${f}`,
                    };
                }
            }
            if (rule.requirePrivateFields) {
                const assigns = [...sym.body.matchAll(/\bthis\.(#?[A-Za-z_$][\w$]*)\s*=/g)].map((m) => m[1]);
                const nonPrivate = assigns.filter((name) => !name.startsWith('#') && !name.startsWith('_'));
                if (assigns.length > 0 && nonPrivate.length > 0) {
                    return {
                        ruleId: rule.id,
                        kind: rule.kind,
                        passed: false,
                        reasonCode,
                        message: `${sym.name} must encapsulate state using #private or _private fields (found this.${nonPrivate[0]})`,
                    };
                }
            }
        }
    }

    return {
        ruleId: rule.id,
        kind: rule.kind,
        passed: true,
        message: rule.description || 'State encapsulation verified',
    };
}

function computeMetrics(stripped: string, symbols: ParsedSymbols, checks: StructuralCheckOutcome[]): PatternStaticMetrics {
    const branchMatches = stripped.match(/\b(?:if|else\s+if|elif|case|for|while|catch)\b/g) || [];
    const branchCount = branchMatches.length;
    const cyclomaticComplexity = 1 + branchCount;
    const interfaceCount = symbols.types.filter((t) => {
        if (t.isAbstractLike) return true;
        return symbols.types.some((other) => other.name !== t.name && other.bases.includes(t.name));
    }).length;
    const couplingFailures = checks.filter((c) => !c.passed && (c.kind === 'forbid_concrete_coupling' || c.kind === 'forbid_type_dispatch')).length;
    const newCount = (stripped.match(/\b(?:new|make_unique|make_shared)\b/g) || []).length;
    const couplingScore = couplingFailures * 10 + newCount;
    const passedChecks = checks.filter((c) => c.passed).length;
    const scoreDelta = passedChecks * 10 - (checks.length - passedChecks) * 15;
    return {
        cyclomaticComplexity,
        couplingScore,
        branchCount,
        interfaceCount,
        scoreDelta,
    };
}

export function analyzeDesignPatternStructure(
    source: string,
    runtime: PatternRuntime,
    rules: readonly StructuralRule[],
): StructuralAnalysisResult {
    const strippedCode = stripCommentsAndStrings(source, runtime);
    const symbols = extractSymbols(strippedCode, runtime);
    const checks: StructuralCheckOutcome[] = [];

    for (const rule of rules) {
        switch (rule.kind) {
            case 'require_declarations':
                checks.push(checkRequireDeclarations(rule, symbols));
                break;
            case 'forbid_type_dispatch':
                checks.push(checkForbidTypeDispatch(rule, symbols, strippedCode, runtime));
                break;
            case 'forbid_concrete_coupling':
                checks.push(checkForbidConcreteCoupling(rule, symbols, strippedCode, runtime));
                break;
            case 'require_delegation':
                checks.push(checkRequireDelegation(rule, symbols, strippedCode, runtime));
                break;
            case 'require_encapsulation':
                checks.push(checkRequireEncapsulation(rule, symbols, runtime));
                break;
            default:
                checks.push({
                    ruleId: rule.id,
                    kind: rule.kind,
                    passed: false,
                    reasonCode: 'UNKNOWN_STRUCTURAL_RULE',
                    message: `Unsupported structural rule kind: ${String(rule.kind)}`,
                });
        }
    }

    const firstFailure = checks.find((c) => !c.passed);
    const metrics = computeMetrics(strippedCode, symbols, checks);
    return {
        passed: !firstFailure,
        ...(firstFailure?.reasonCode ? { reasonCode: firstFailure.reasonCode } : {}),
        checks,
        metrics,
        strippedCode,
    };
}
