import type { PatternRuntime, StructuralCheckOutcome, StructuralRule } from './types.ts';
import type { ParsedSymbols } from './symbol-extractor.ts';
import { escapeRegex, getScopeBodies } from './structural-rule-utils.ts';

export function checkRequireDelegation(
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
