/**
 * Contract tests for `apps/web/src/domain/compile-diagnostics.mjs` (plan F1,
 * row `Lỗi theo dòng`). The bar is "never jump to a wrong line": only proven
 * user diagnostics with a numeric line inside the source are jumpable, and no
 * host path or hidden input value may survive into a message.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    COMPILE_DIAGNOSTIC_CODES,
    DIAGNOSTIC_PROVENANCES,
    MAX_DIAGNOSTICS,
    MAX_MESSAGE_CHARS,
    mapDiagnostics,
    isStale,
    ceSummary,
} from '../../apps/web/src/domain/compile-diagnostics.mjs';
import { digestSource } from '../../apps/web/src/domain/ide-history.mjs';

const SOURCE = Array.from({ length: 10 }, (_, index) => `line ${index + 1}`).join('\n');
const SOURCE_DIGEST = digestSource(SOURCE);

function codeOf(fn) {
    try {
        fn();
    } catch (error) {
        return { code: error.code };
    }
    return null;
}

function diagnosticAt(payload, options = {}) {
    return mapDiagnostics(payload, { source: SOURCE, ...options }).diagnostics[0];
}

test('a compiler diagnostic in the learner file is jumpable at its proven line', () => {
    const diag = diagnosticAt({
        verdict: 'CE',
        diagnostics: [
            { severity: 'error', line: 3, column: 5, file: 'submission.py', message: 'bad token' },
        ],
    });
    assert.equal(diag.severity, 'error');
    assert.equal(diag.code, 'COMPILE_ERROR');
    assert.equal(diag.provenance, 'user');
    assert.equal(diag.line, 3);
    assert.equal(diag.column, 5);
    assert.equal(diag.jumpable, true);
    assert.equal(diag.file, 'submission.py');
    assert.equal(diag.sourceDigest, SOURCE_DIGEST);
    assert.equal(diag.message, 'bad token');

    // Explicit provenance is also proof when the payload marks it.
    const explicit = diagnosticAt({ diagnostics: [{ provenance: 'user', line: '7', message: 'x' }] });
    assert.equal(explicit.provenance, 'user');
    assert.equal(explicit.line, 7);
    assert.equal(explicit.jumpable, true);

    // The payload `sourceFile` (HarnessPlan field) proves its own file.
    const viaSourceFile = diagnosticAt({
        sourceFile: 'Main.java',
        diagnostics: [{ line: 4, file: 'Main.java', message: 'x' }],
    });
    assert.equal(viaSourceFile.provenance, 'user');
    assert.equal(viaSourceFile.jumpable, true);
});

test('jumpability stops at the source range and non-numeric lines are never jumped', () => {
    assert.equal(MAX_MESSAGE_CHARS, 500);
    assert.equal(diagnosticAt({ diagnostics: [{ line: 10, file: 'submission.py', message: 'x' }] }).jumpable, true);
    assert.equal(diagnosticAt({ diagnostics: [{ line: 11, file: 'submission.py', message: 'x' }] }).jumpable, false);
    assert.equal(diagnosticAt({ diagnostics: [{ line: 0, file: 'submission.py', message: 'x' }] }).line, null);
    assert.equal(diagnosticAt({ diagnostics: [{ line: -3, file: 'submission.py', message: 'x' }] }).jumpable, false);
    assert.equal(diagnosticAt({ diagnostics: [{ line: 'abc', file: 'submission.py', message: 'x' }] }).line, null);
    assert.equal(
        diagnosticAt(
            { diagnostics: [{ line: 6, file: 'submission.py', message: 'x' }] },
            { maxSourceLines: 5 },
        ).jumpable,
        false,
    );
    assert.equal(
        diagnosticAt(
            { diagnostics: [{ line: 5, file: 'submission.py', message: 'x' }] },
            { maxSourceLines: 5 },
        ).jumpable,
        true,
    );
});

test('wrapper, runner and system messages are never jumpable even with a number', () => {
    const wrapper = diagnosticAt({ diagnostics: [{ line: 2, column: 1, file: 'runner.py', message: 'harness' }] });
    assert.equal(wrapper.provenance, 'wrapper');
    assert.equal(wrapper.code, 'WRAPPER_ERROR');
    assert.equal(wrapper.line, 2);
    assert.equal(wrapper.jumpable, false);

    assert.equal(diagnosticAt({ diagnostics: [{ line: 2, file: 'Main.java', message: 'x' }] }).provenance, 'wrapper');
    assert.equal(diagnosticAt({ diagnostics: [{ line: 2, file: 'main.cpp', message: 'x' }] }).provenance, 'wrapper');

    const unknownFile = diagnosticAt({ diagnostics: [{ line: 4, file: 'infra/collector.py', message: 'x' }] });
    assert.equal(unknownFile.provenance, 'system');
    assert.equal(unknownFile.code, 'SYSTEM_ERROR');
    assert.equal(unknownFile.jumpable, false);

    const system = mapDiagnostics(
        { verdict: 'SE', supportCode: 'EXECUTOR_UNAVAILABLE', stderr: 'executor crashed' },
        { source: SOURCE },
    ).diagnostics[0];
    assert.equal(system.provenance, 'system');
    assert.equal(system.code, 'EXECUTOR_UNAVAILABLE');
    assert.equal(system.line, null);
    assert.equal(system.jumpable, false);

    const explicitSystem = diagnosticAt({ diagnostics: [{ provenance: 'system', line: 4, message: 'x' }] });
    assert.equal(explicitSystem.jumpable, false);

    // Payload-wide provenance applies when the raw entry carries none.
    const payloadWrapper = diagnosticAt({ provenance: 'wrapper', diagnostics: [{ line: 1, message: 'x' }] });
    assert.equal(payloadWrapper.provenance, 'wrapper');
    assert.equal(payloadWrapper.jumpable, false);
});

test('host paths and hidden input values never reach a rendered message', () => {
    const hostPath = 'C:\\Users\\Admin\\AppData\\Local\\Temp\\codenavi-canary-9f3\\submission.py';
    const posixPath = '/home/agent/secret-canary/solution.py';
    const canaryMarker = 'canary-9f3-marker';
    const payload = {
        verdict: 'CE',
        diagnostics: [
            {
                severity: 'error',
                line: 3,
                file: hostPath,
                message: `boom at ${hostPath}:3:5: error: expected ${canaryMarker}, at ${posixPath}:2`,
            },
            { line: 1, message: '\u001b[31mfatal error\u001b[0m' },
            { line: 1, file: 'C:\\tmp\\canary-9f3-secret.py', message: `leak ${canaryMarker}` },
        ],
        hiddenInput: canaryMarker,
        input: canaryMarker,
        expected: `${canaryMarker}-output`,
    };
    const report = mapDiagnostics(payload, { source: SOURCE });
    const [first, second, third] = report.diagnostics;
    assert.equal(first.message.includes('[path]'), true);
    assert.equal(first.message.includes('[hidden]'), true);
    // The raw line suffix of a stripped path does not bring the path back.
    assert.equal(first.message.includes('codenavi-canary-9f3'), false);
    assert.equal(first.message.includes('/home/agent'), false);
    assert.equal(second.message, 'fatal error');
    assert.equal(third.message, 'leak [hidden]');
    assert.equal(third.file, null);
    const serialised = JSON.stringify(report);
    for (const canary of ['C:', 'codenavi-canary-9f3', '/home/agent', 'canary-9f3-marker', 'secret-canary']) {
        assert.equal(serialised.includes(canary), false, `canary survived: ${canary}`);
    }
});

test('spaced host paths are redacted while ordinary code text is untouched', () => {
    const spacedWindows = 'C:\\Users\\Admin\\My Documents\\secret-canary\\submission.py';
    const spacedWindowsNoExt = 'C:\\Users\\Admin\\My Documents\\secret-canary\\notes';
    const spacedPosix = '/home/agent/My Documents/secret-canary dir/solution.py';
    const spacedPosixNoExt = '/home/agent/My Documents/secret-canary dir/notes';
    const report = mapDiagnostics(
        {
            diagnostics: [
                { line: 2, message: `open ${spacedWindows}:2:3: fatal error` },
                { line: 2, message: `open ${spacedWindowsNoExt}:2: fatal error` },
                { line: 2, message: `at ${spacedPosix}:2: error: missing` },
                { line: 2, message: `at ${spacedPosixNoExt}:2: error: missing` },
                { line: 2, message: 'a + b\nstd::vector<int>\nx = 1' },
            ],
        },
        { source: SOURCE },
    );
    const [winFile, winNoExt, posixFile, posixNoExt, legit] = report.diagnostics;
    assert.equal(winFile.message, 'open [path]:2:3: fatal error');
    assert.equal(winNoExt.message, 'open [path]:2: fatal error');
    assert.equal(posixFile.message, 'at [path]:2: error: missing');
    assert.equal(posixNoExt.message, 'at [path]:2: error: missing');
    assert.equal(legit.message, 'a + b std::vector<int> x = 1');
    assert.equal(legit.message.includes('[path]'), false);
    const serialised = JSON.stringify(report);
    for (const canary of ['My Documents', 'secret-canary', 'secret-canary dir', 'C:', '/home']) {
        assert.equal(serialised.includes(canary), false, `canary survived: ${canary}`);
    }
});

test('UNC paths are redacted and plain URLs, regex literals and code stay intact', () => {
    const uncExt = '\\\\server\\share dir\\sub\\main.cpp';
    const uncNoExt = '\\\\server\\share dir\\sub\\notes';
    const posixExt = '/home/agent/My Documents/secret-canary dir/solution.py';
    const posixNoExt = '/home/agent/My Documents/secret-canary dir/notes';
    const report = mapDiagnostics(
        {
            diagnostics: [
                { line: 1, message: `${uncExt}:9: error: boom` },
                { line: 1, message: `at ${uncNoExt}, line 9` },
                { line: 1, message: `File "${uncNoExt}", line 9` },
                { line: 1, message: `at ${posixExt}:2: error: x` },
                { line: 1, message: `at ${posixNoExt}:2: error: y` },
                { line: 1, message: `File "${posixNoExt}", line 2` },
                { line: 1, message: 'GET /api/v1/users' },
                { line: 1, message: '/foo/bar/' },
                { line: 1, message: 'a + b' },
                { line: 1, message: '#include <bits/stdc++.h>' },
                { line: 1, message: 'std::vector<int>' },
            ],
        },
        { source: SOURCE },
    );
    const messages = report.diagnostics.map((diag) => diag.message);
    assert.deepEqual(messages.slice(0, 6), [
        '[path]:9: error: boom',
        'at [path], line 9',
        'File "[path]", line 9',
        'at [path]:2: error: x',
        'at [path]:2: error: y',
        'File "[path]", line 2',
    ]);
    // Code and URLs keep their exact text: no path redaction fires.
    assert.deepEqual(messages.slice(6), [
        'GET /api/v1/users',
        '/foo/bar/',
        'a + b',
        '#include <bits/stdc++.h>',
        'std::vector<int>',
    ]);
    const serialised = JSON.stringify(report);
    for (const canary of ['server', 'share dir', 'secret-canary', 'My Documents', 'main.cpp', 'solution.py']) {
        assert.equal(serialised.includes(canary), false, `canary survived: ${canary}`);
    }
});

test('a diagnostic is stale after any edit to the source', () => {
    const report = mapDiagnostics(
        { diagnostics: [{ line: 2, file: 'submission.py', message: 'x' }] },
        { source: SOURCE },
    );
    const diag = report.diagnostics[0];
    assert.equal(isStale(diag, SOURCE_DIGEST), false);
    assert.equal(isStale(diag, report.sourceDigest), false);
    assert.equal(isStale(diag, digestSource(`${SOURCE}\n// edited`)), true);
    assert.equal(isStale(diag, digestSource(`${SOURCE} `)), true);
    assert.equal(isStale(diag, undefined), true);
    assert.equal(isStale({ sourceDigest: null }, SOURCE_DIGEST), true);
    assert.equal(isStale(null, SOURCE_DIGEST), true);
    // The digest is computed once and reused when the caller already has it.
    assert.equal(mapDiagnostics({}, { sourceDigest: SOURCE_DIGEST }).sourceDigest, SOURCE_DIGEST);
});

test('ceSummary separates code errors from wrapper and system errors without inventing lines', () => {
    assert.deepEqual(DIAGNOSTIC_PROVENANCES, ['user', 'wrapper', 'system']);

    const user = mapDiagnostics(
        { diagnostics: [{ line: 3, file: 'submission.py', message: 'x' }] },
        { source: SOURCE },
    );
    const userSummary = ceSummary(user.diagnostics);
    assert.equal(userSummary.kind, 'user');
    assert.equal(userSummary.count, 1);
    assert.equal(userSummary.counts.user, 1);
    assert.equal(userSummary.line, 3);
    assert.equal(userSummary.hasProvenLine, true);
    assert.deepEqual(userSummary.title, { vi: 'Lỗi trong mã của bạn', en: 'Error in your code' });

    const wrapper = mapDiagnostics(
        { diagnostics: [{ line: 2, file: 'runner.py', message: 'x' }] },
        { source: SOURCE },
    );
    const wrapperSummary = ceSummary(wrapper.diagnostics);
    assert.equal(wrapperSummary.kind, 'wrapper');
    assert.equal(wrapperSummary.line, null);
    assert.equal(wrapperSummary.hasProvenLine, false);

    const system = mapDiagnostics({ verdict: 'SE', stderr: 'down' }, { source: SOURCE });
    const systemSummary = ceSummary(system.diagnostics);
    assert.equal(systemSummary.kind, 'system');
    assert.equal(systemSummary.line, null);
    assert.equal(systemSummary.hasProvenLine, false);

    // A user error outside the proven range must not donate its unproven line.
    const outOfRange = mapDiagnostics(
        { diagnostics: [{ line: 99, file: 'submission.py', message: 'x' }] },
        { source: SOURCE },
    );
    const outSummary = ceSummary(outOfRange.diagnostics);
    assert.equal(outSummary.kind, 'user');
    assert.equal(outSummary.line, null);

    // Mixed payloads keep the code error in front but count every provenance.
    const mixed = mapDiagnostics(
        {
            diagnostics: [
                { line: 4, file: 'submission.py', message: 'mine' },
                { line: 2, file: 'runner.py', message: 'harness' },
                { line: 1, message: 'infra' },
            ],
        },
        { source: SOURCE },
    );
    const mixedSummary = ceSummary(mixed.diagnostics);
    assert.equal(mixedSummary.kind, 'user');
    assert.equal(mixedSummary.count, 3);
    assert.deepEqual(mixedSummary.counts, { user: 1, wrapper: 1, system: 1 });
    assert.equal(mixedSummary.line, 4);

    assert.equal(ceSummary(null).kind, 'unknown');
    assert.equal(ceSummary('CE').kind, 'unknown');
    assert.equal(ceSummary([]).kind, 'unknown');
    const unknown = ceSummary([]);
    assert.equal(unknown.count, 0);
    assert.equal(unknown.line, null);
    assert.deepEqual(unknown.counts, { user: 0, wrapper: 0, system: 0 });
    assert.equal(unknown.title.vi, 'Không có thông báo biên dịch');
});

test('diagnostics are capped, compileError is normalised, and bad options fail loudly', () => {
    assert.equal(MAX_DIAGNOSTICS, 50);
    const many = Array.from({ length: MAX_DIAGNOSTICS + 10 }, () => ({
        line: 1,
        file: 'submission.py',
        message: 'x',
    }));
    const capped = mapDiagnostics({ diagnostics: many }, { source: SOURCE });
    assert.equal(capped.diagnostics.length, 50);
    assert.equal(capped.truncated, true);
    assert.equal(capped.diagnostics.every((diag) => diag.jumpable), true);
    assert.equal(mapDiagnostics({ diagnostics: many.slice(0, 50) }, { source: SOURCE }).truncated, false);

    const compileError = mapDiagnostics(
        { verdict: 'CE', compileLine: 2, compileError: { message: 'syntax', file: 'submission.cpp' } },
        { source: SOURCE },
    );
    assert.equal(compileError.diagnostics.length, 1);
    assert.equal(compileError.diagnostics[0].line, 2);
    assert.equal(compileError.diagnostics[0].provenance, 'user');
    assert.equal(compileError.diagnostics[0].jumpable, true);

    const empty = mapDiagnostics(null);
    assert.equal(empty.diagnostics.length, 0);
    assert.equal(empty.unknown, true);
    assert.equal(empty.sourceDigest, null);
    assert.equal(empty.maxSourceLines, 0);

    assert.equal(
        codeOf(() => mapDiagnostics({}, { maxSourceLines: 'all' }))?.code,
        COMPILE_DIAGNOSTIC_CODES.INVALID_OPTIONS,
    );
    assert.equal(
        codeOf(() => mapDiagnostics({}, { source: 5 }))?.code,
        COMPILE_DIAGNOSTIC_CODES.INVALID_OPTIONS,
    );
    assert.equal(
        codeOf(() => mapDiagnostics({}, { sourceDigest: 7 }))?.code,
        COMPILE_DIAGNOSTIC_CODES.INVALID_DIGEST,
    );
});
