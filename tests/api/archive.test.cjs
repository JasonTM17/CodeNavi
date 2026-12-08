'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { deflateRawSync } = require('node:zlib');
const { readManifestZip, crc32 } = require('../../apps/api/src/domain/archive.cjs');

function zip(input, name = 'manifest.json', attrs = 0) {
    const raw = Buffer.from(input);
    const data = deflateRawSync(raw);
    const filename = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(raw), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(filename.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc32(raw), 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(filename.length, 28);
    central.writeUInt32LE(attrs >>> 0, 38);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50);
    end.writeUInt16LE(1, 8);
    end.writeUInt16LE(1, 10);
    end.writeUInt32LE(central.length + filename.length, 12);
    end.writeUInt32LE(local.length + filename.length + data.length, 16);
    return Buffer.concat([local, filename, data, central, filename, end]);
}

test('bounded ZIP imports exact JSON without filesystem writes', () => assert.deepEqual(readManifestZip(zip('{"contractVersion":1}')), { contractVersion: 1 }));
test('ZIP rejects path traversal and symlinks', () => {
    assert.throws(() => readManifestZip(zip('{}', '../manifest.json')));
    assert.throws(() => readManifestZip(zip('{}', 'manifest.json', 0xa1ff0000)));
});
test('ZIP rejects huge expansion and corrupted CRC', () => {
    assert.throws(() => readManifestZip(zip(JSON.stringify({ data: 'A'.repeat(2000000) }))));
    const corrupt = zip('{}');
    corrupt[corrupt.length - 22 - Buffer.byteLength('manifest.json') - 46 + 16] ^= 1;
    assert.throws(() => readManifestZip(corrupt));
});
test('ZIP rejects invalid bounds, multiple files and malformed JSON', () => {
    assert.throws(() => readManifestZip(Buffer.alloc(20)));
    assert.throws(() => readManifestZip(zip('not JSON')));
    const multi = zip('{}');
    multi.writeUInt16LE(2, multi.length - 12);
    assert.throws(() => readManifestZip(multi));
});
