import type { PatternRuntime, StructuralCheckOutcome, StructuralRule } from './types.ts';
import type { ParsedSymbols } from './symbol-extractor.ts';
import { escapeRegex, getScopeBodies } from './structural-rule-utils.ts';

export function checkForbidConcreteCoupling(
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
