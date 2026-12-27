import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import {
    describeScope,
    describeScopeLabel,
    listProblemFolders,
    selectProblemFolders,
} from './matrix-scope.ts';

const RUNTIMES = ['cpp', 'python', 'java', 'javascript'];

function runsFor(problem: string, title: string, skipMutantRuntime?: string) {
    return RUNTIMES.flatMap((runtime) => [
        { problem, title, runtime, kind: 'reference' },
        ...(runtime === skipMutantRuntime ? [] : [{ problem, title, runtime, kind: 'mutant' }]),
    ]);
}

test('a complete reference+mutant set reports every pair executed', () => {
    const selected = ['01-warehouse-totals', '02-delivery-windows'];
    const runs = [...runsFor(selected[0], 'Warehouse totals'), ...runsFor(selected[1], 'Delivery windows')];
    assert.deepEqual(describeScope(selected, runs, RUNTIMES.length, false), {
        selectedProblems: 2,
        expectedPairs: 8,
        executedPairs: 8,
        missingPairs: 0,
        reason: 'complete',
    });
});

test('one runtime without a recorded mutant leaves a missing pair', () => {
    const selected = ['01-warehouse-totals'];
    const runs = runsFor(selected[0], 'Warehouse totals', 'java');
    assert.deepEqual(describeScope(selected, runs, RUNTIMES.length, false), {
        selectedProblems: 1,
        expectedPairs: 4,
        executedPairs: 3,
        missingPairs: 1,
        reason: 'pairs-missing',
    });
});

test('two problems sharing one free-text title are counted as separate pairs', () => {
    const selected = ['21-trapping-rainwater', '22-largest-histogram'];
    const runs = [...runsFor(selected[0], 'Shared title'), ...runsFor(selected[1], 'Shared title')];
    assert.deepEqual(describeScope(selected, runs, RUNTIMES.length, false), {
        selectedProblems: 2,
        expectedPairs: 8,
        executedPairs: 8,
        missingPairs: 0,
        reason: 'complete',
    });
});

test('duplicate run cells for one problem/runtime pair are counted once', () => {
    const selected = ['01-warehouse-totals'];
    const pair = runsFor(selected[0], 'Warehouse totals');
    assert.deepEqual(describeScope(selected, [...pair, ...pair], RUNTIMES.length, false), {
        selectedProblems: 1,
        expectedPairs: 4,
        executedPairs: 4,
        missingPairs: 0,
        reason: 'complete',
    });
});

test('a failed gate reports the selected scope with zero executed pairs', () => {
    const selected = Array.from({ length: 32 }, (_, index) => `${String(index + 1).padStart(2, '0')}-problem`);
    assert.deepEqual(describeScope(selected, [], RUNTIMES.length, true), {
        selectedProblems: 32,
        expectedPairs: 128,
        executedPairs: 0,
        missingPairs: 128,
        reason: 'gate-failed',
    });
});

test('the scope label derives both problem and runtime counts', () => {
    assert.equal(describeScopeLabel(false, 3, 4), '3-problems-4-runtimes');
    assert.equal(describeScopeLabel(true, 32, 4), 'all-32-problems-4-runtimes');
});

test('problem folder selection keeps numbered problems and the fast prefixes', () => {
    const folders = ['README.md', '05-pair-indices', '01-warehouse-totals', 'catalog.json', '17-bounded-cache', '08-first-threshold'];
    const numbered = listProblemFolders(folders);
    assert.deepEqual(numbered, ['01-warehouse-totals', '05-pair-indices', '08-first-threshold', '17-bounded-cache']);
    assert.deepEqual(selectProblemFolders(numbered, false), ['01-warehouse-totals', '08-first-threshold', '17-bounded-cache']);
    assert.deepEqual(selectProblemFolders(numbered, true), numbered);

    const catalog = readdirSync(resolve('content/problems/algorithms'));
    const realNumbered = listProblemFolders(catalog);
    assert.equal(selectProblemFolders(realNumbered, false).length, 3);
    assert.ok(realNumbered.length > 3);
});
