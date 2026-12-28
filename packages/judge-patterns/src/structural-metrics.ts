import type { PatternStaticMetrics, StructuralCheckOutcome } from './types.ts';
import type { ParsedSymbols } from './symbol-extractor.ts';

export function computeMetrics(stripped: string, symbols: ParsedSymbols, checks: StructuralCheckOutcome[]): PatternStaticMetrics {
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
