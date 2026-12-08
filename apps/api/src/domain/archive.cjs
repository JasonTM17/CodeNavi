'use strict';
const { inflateRawSync } = require('node:zlib');
const { fail, assertImportPath, MAX_MANIFEST_BYTES } = require('./validation.cjs');
const MAX_ARCHIVE = 8 * 1024 * 1024;
function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}
/** Bounded single-manifest ZIP importer. It never extracts files to a filesystem. */
function readManifestZip(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22 || buffer.length > MAX_ARCHIVE) fail('INVALID_ARCHIVE_SIZE', 413);
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50 && i + 22 + buffer.readUInt16LE(i + 20) === buffer.length) { end = i; break; }
  }
  if (end < 0 || buffer.readUInt16LE(end + 4) || buffer.readUInt16LE(end + 6)) fail('INVALID_ARCHIVE');
  const count = buffer.readUInt16LE(end + 10);
  const centralSize = buffer.readUInt32LE(end + 12);
  const centralOffset = buffer.readUInt32LE(end + 16);
  if (count !== 1 || buffer.readUInt16LE(end + 8) !== count || centralOffset + centralSize !== end) fail('MANIFEST_ONLY_ARCHIVE_REQUIRED');
  const c = centralOffset;
  if (c + 46 > end || buffer.readUInt32LE(c) !== 0x02014b50) fail('INVALID_ARCHIVE');
  const flags = buffer.readUInt16LE(c + 8);
  const method = buffer.readUInt16LE(c + 10);
  const checksum = buffer.readUInt32LE(c + 16);
  const compressed = buffer.readUInt32LE(c + 20);
  const expanded = buffer.readUInt32LE(c + 24);
  const nameLength = buffer.readUInt16LE(c + 28);
  const extraLength = buffer.readUInt16LE(c + 30);
  const commentLength = buffer.readUInt16LE(c + 32);
  const disk = buffer.readUInt16LE(c + 34);
  const attrs = buffer.readUInt32LE(c + 38);
  const local = buffer.readUInt32LE(c + 42);
  if (flags & 1 || flags & 0x40 || ![0, 8].includes(method) || disk) fail('UNSUPPORTED_ARCHIVE');
  if ((attrs >>> 16 & 0xf000) === 0xa000) fail('ARCHIVE_SYMLINK');
  if (!expanded || expanded > MAX_MANIFEST_BYTES || compressed > MAX_ARCHIVE
      || expanded > Math.max(4096, compressed * 200)) fail('ARCHIVE_BUDGET_EXCEEDED', 413);
  if (c + 46 + nameLength + extraLength + commentLength !== end) fail('INVALID_ARCHIVE');
  const name = buffer.subarray(c + 46, c + 46 + nameLength).toString('utf8');
  assertImportPath(name);
  if (name !== 'manifest.json') fail('MANIFEST_ONLY_ARCHIVE_REQUIRED');
  if (local + 30 > c || buffer.readUInt32LE(local) !== 0x04034b50
      || buffer.readUInt16LE(local + 6) !== flags || buffer.readUInt16LE(local + 8) !== method) fail('INVALID_LOCAL_HEADER');
  const localNameLength = buffer.readUInt16LE(local + 26);
  const localExtraLength = buffer.readUInt16LE(local + 28);
  const start = local + 30 + localNameLength + localExtraLength;
  if (start + compressed > c || buffer.subarray(local + 30, local + 30 + localNameLength).toString('utf8') !== name) fail('INVALID_LOCAL_HEADER');
  let output;
  try {
    const input = buffer.subarray(start, start + compressed);
    output = method === 0 ? Buffer.from(input) : inflateRawSync(input, { maxOutputLength: MAX_MANIFEST_BYTES });
  } catch { fail('ARCHIVE_DECOMPRESSION_FAILED'); }
  if (output.length !== expanded || crc32(output) !== checksum) fail('ARCHIVE_CHECKSUM_MISMATCH');
  try { return JSON.parse(output.toString('utf8')); } catch { fail('INVALID_MANIFEST_JSON'); }
}
module.exports = { readManifestZip, crc32, MAX_ARCHIVE };
