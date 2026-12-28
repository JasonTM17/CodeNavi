import type { PatternRuntime, StructuralCheckOutcome, StructuralRule } from './types.ts';
import type { ParsedSymbols } from './symbol-extractor.ts';
import { escapeRegex } from './structural-rule-utils.ts';

export function checkRequireEncapsulation(rule: StructuralRule, symbols: ParsedSymbols, runtime: PatternRuntime): StructuralCheckOutcome {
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
