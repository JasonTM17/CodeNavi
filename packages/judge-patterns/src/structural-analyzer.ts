import type { PatternRuntime, StructuralAnalysisResult, StructuralCheckOutcome, StructuralRule } from './types.ts';
import { stripCommentsAndStrings } from './source-scanner.ts';
import { extractSymbols } from './symbol-extractor.ts';
import { checkRequireDeclarations } from './rule-require-declarations.ts';
import { checkForbidTypeDispatch } from './rule-forbid-type-dispatch.ts';
import { checkForbidConcreteCoupling } from './rule-forbid-concrete-coupling.ts';
import { checkRequireDelegation } from './rule-require-delegation.ts';
import { checkRequireEncapsulation } from './rule-require-encapsulation.ts';
import { computeMetrics } from './structural-metrics.ts';

export { stripCommentsAndStrings, extractSymbols };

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
