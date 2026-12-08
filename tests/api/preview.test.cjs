'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { publicSqlRunPreview, publicRecord } = require('../../apps/api/src/domain/validation.cjs');

const manifest = { mode: 'sql_query', runtimes: ['postgresql'], samples: [{ input: {}, expected: {} }] };
const actual = () => ({
    columns: [{ name: 'value', type: 'integer', nullable: true }],
    rows: [[{ type: 'integer', value: '9007199254740993' }], [{ type: 'null' }]],
    totalRows: 2,
    truncated: false,
});
const feedback = () => [{ datasetId: 'sample-1', actual: actual(), expected: { private: 'NEVER_EXPORT' }, reasonCode: 'NEVER_EXPORT' }];

test('SQL Run preview retains typed precision/null and allowlists public sample data', () => {
    const result = publicSqlRunPreview(feedback(), manifest, 'postgresql', 'run');
    assert.equal(result.rows[0][0].value, '9007199254740993');
    assert.deepEqual(result.rows[1][0], { type: 'null' });
    assert.equal(JSON.stringify(result).includes('NEVER_EXPORT'), false);
    assert.equal(publicSqlRunPreview(feedback(), manifest, 'postgresql', 'submit'), null);
    assert.equal(publicSqlRunPreview(feedback(), manifest, 'mysql', 'run'), null);
    assert.equal(publicSqlRunPreview([{ ...feedback()[0], datasetId: 'hidden-1' }], manifest, 'postgresql', 'run'), null);
    assert.equal(publicSqlRunPreview([...feedback(), ...feedback()], manifest, 'postgresql', 'run'), null);
});

test('preview validates cells and caps rows, text bytes and the total response', () => {
    const data = feedback();
    data[0].actual = {
        columns: [{ name: 'text', type: 'text', nullable: false }],
        rows: Array.from({ length: 40 }, () => [{ type: 'text', value: 'ế'.repeat(400) }]),
        totalRows: 40,
    };
    const result = publicSqlRunPreview(data, manifest, 'postgresql', 'run');
    assert.equal(result.rows.length, 20);
    assert.equal(result.truncated, true);
    assert.ok(Buffer.byteLength(result.rows[0][0].value) <= 512);
    assert.equal(result.rows[0][0].value.includes('\ufffd'), false);
    assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 64 * 1024);
    data[0].actual.rows[0][0].hiddenRows = ['NEVER_EXPORT'];
    assert.equal(publicSqlRunPreview(data, manifest, 'postgresql', 'run'), null);
    const invalid = feedback();
    invalid[0].actual.rows[0][0].value = 9007199254740993;
    assert.equal(publicSqlRunPreview(invalid, manifest, 'postgresql', 'run'), null);
});

test('persisted preview cannot leak into Submit or unfinished record DTOs', () => {
    const preview = publicSqlRunPreview(feedback(), manifest, 'postgresql', 'run');
    const record = { _id: 'r', pid: 1, codenavi: { purpose: 'run', mode: 'sql_query', lifecycle: 'finished', preview } };
    assert.deepEqual(publicRecord(record).preview, preview);
    record.codenavi.purpose = 'submit';
    assert.equal(publicRecord(record).preview, undefined);
    record.codenavi.purpose = 'run';
    record.codenavi.lifecycle = 'running';
    assert.equal(publicRecord(record).preview, undefined);
});
