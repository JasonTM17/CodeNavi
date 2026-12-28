import type { PatternRuntime } from './types.ts';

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
