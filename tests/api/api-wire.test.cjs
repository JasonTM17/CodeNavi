'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { apiJson } = require('../../apps/api/src/domain/validation.cjs');

test('API JSON preserves signed zero, int64 strings, Unicode and native timestamp DTOs', () => {
    const body = {
        manifest: { samples: [{ input: [-0, { $int64: '9007199254740993' }], expected: -0 }], title: 'Tiếng Việt 🧭' },
        createdAt: new Date('2026-11-27T00:00:00Z'),
    };
    const bytes = apiJson(body);
    assert.ok(Buffer.isBuffer(bytes));
    const decoded = JSON.parse(bytes.toString('utf8'));
    assert.ok(Object.is(decoded.manifest.samples[0].input[0], -0));
    assert.ok(Object.is(decoded.manifest.samples[0].expected, -0));
    assert.equal(decoded.manifest.samples[0].input[1].$int64, '9007199254740993');
    assert.equal(decoded.manifest.title, body.manifest.title);
    assert.equal(decoded.createdAt, '2026-11-27T00:00:00.000Z');
});

test('API wire encoding rejects malformed/cyclic DTOs without guessing a representation', () => {
    const cyclic = {};
    cyclic.self = cyclic;
    for (const value of [cyclic, { value: NaN }, { value: undefined }, { value: 1n }, { value: new Date(NaN) }, { value: Array(1) }]) {
        assert.throws(() => apiJson(value), (error) => error.status === 500);
    }
});

test('standalone backend server writes pre-serialized Buffer from domain.apiJson without reserialization', () => {
    // The single JSON writer now lives in the transport layer so every context
    // route shares it. Assert both halves: the writer emits the pre-serialized
    // buffer, and nothing on the HTTP surface re-encodes a body itself.
    const httpSource = readFileSync('apps/api/src/platform/http/response.ts', 'utf8');
    assert.match(httpSource, /const encoded = domain\.apiJson\(body\);[\s\S]*res\.end\(encoded\);/);

    const surface = [
        'apps/api/src/app.ts',
        'apps/api/src/transport/api-context.ts',
        'apps/api/src/contexts/identity/http.ts',
        'apps/api/src/contexts/catalog/http.ts',
        'apps/api/src/contexts/authoring/http.ts',
        'apps/api/src/contexts/submission/http.ts',
        'apps/api/src/contexts/judging/http.ts',
        'apps/api/src/contexts/leaderboard/http.ts',
        'apps/api/src/contexts/contest/http.ts',
    ];
    for (const file of surface) {
        assert.doesNotMatch(readFileSync(file, 'utf8'), /JSON\.stringify\(/, `${file} must not re-serialize a response body`);
    }
});
