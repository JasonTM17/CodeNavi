import type { PatternRuntime, StructuralCheckOutcome, StructuralRule } from './types.ts';
import type { ParsedSymbols } from './symbol-extractor.ts';
import { findMatchingBrace, findMatchingParen } from './symbol-extractor.ts';
import { getScopeBodies } from './structural-rule-utils.ts';

const DEFAULT_DISCRIMINATORS = [
    'type', 'kind', 'mode', 'tier', 'provider', 'channel', 'strategy', 'state', 'status',
    'op', 'action', 'command', 'format', 'gateway', 'template', 'level', 'plan',
];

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

export function checkForbidTypeDispatch(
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
