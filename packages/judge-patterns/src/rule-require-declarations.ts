import type { StructuralCheckOutcome, StructuralRule } from './types.ts';
import type { ParsedSymbols } from './symbol-extractor.ts';

export function checkRequireDeclarations(rule: StructuralRule, symbols: ParsedSymbols): StructuralCheckOutcome {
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
