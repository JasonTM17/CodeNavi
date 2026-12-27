/** Pure scope accounting for the live algorithm matrix. No I/O, no sandbox access. */

export const FAST_PROBLEM_PREFIXES = ['01-', '08-', '17-'] as const;

export interface MatrixScopeRun {
    problem?: string;
    title?: string;
    runtime: string;
    kind: string;
}

export interface MatrixScopeDetail {
    selectedProblems: number;
    expectedPairs: number;
    executedPairs: number;
    missingPairs: number;
    reason: 'complete' | 'pairs-missing' | 'gate-failed';
}

export function listProblemFolders(folders: readonly string[]): string[] {
    return folders.filter((name) => /^\d\d-/.test(name)).sort();
}

export function selectProblemFolders(folders: readonly string[], fullScan: boolean): string[] {
    return fullScan ? [...folders] : folders.filter((name) => FAST_PROBLEM_PREFIXES.some((prefix) => name.startsWith(prefix)));
}

export function describeScopeLabel(fullScan: boolean, selectedProblems: number, runtimeCount: number): string {
    return `${fullScan ? 'all-' : ''}${selectedProblems}-problems-${runtimeCount}-runtimes`;
}

export function describeScope(
    selected: readonly string[],
    runs: readonly MatrixScopeRun[],
    runtimeCount: number,
    gateFailed: boolean,
): MatrixScopeDetail {
    const expectedPairs = selected.length * runtimeCount;
    const pairKey = (run: MatrixScopeRun) => `${run.problem ?? run.title}:${run.runtime}`;
    const referencePairs = new Set(runs.filter((run) => run.kind === 'reference').map(pairKey));
    const mutantPairs = new Set(runs.filter((run) => run.kind === 'mutant').map(pairKey));
    const executedPairs = [...referencePairs].filter((pair) => mutantPairs.has(pair)).length;
    const missingPairs = Math.max(0, expectedPairs - executedPairs);
    return {
        selectedProblems: selected.length,
        expectedPairs,
        executedPairs,
        missingPairs,
        reason: gateFailed ? 'gate-failed' : missingPairs > 0 ? 'pairs-missing' : 'complete',
    };
}
