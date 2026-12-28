import type { PatternRuntime } from './types.ts';

export interface TypeSymbol {
    name: string;
    kind: 'interface' | 'abstract' | 'class' | 'struct';
    bases: string[];
    body: string;
    methods: string[];
    isAbstractLike: boolean;
}

export interface FunctionSymbol {
    name: string;
    body: string;
}

export interface ParsedSymbols {
    types: TypeSymbol[];
    functions: FunctionSymbol[];
    outOfLineMethods: Map<string, string[]>;
}

export function findMatchingBrace(text: string, openIdx: number): number {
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

export function findMatchingParen(text: string, openIdx: number): number {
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
