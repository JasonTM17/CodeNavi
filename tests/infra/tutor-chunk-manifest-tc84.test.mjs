import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { computeChunkManifest, ARTIFACT_REL, TEACHING_SOURCE_TEXT } from '../../infra/release/tutor-chunk-manifest-audit.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const sha256Hex = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

test('TC-84 handoff: committed chunk manifest artifact matches fresh real Python split_document byte-for-byte', () => {
    const committedRaw = readFileSync(resolve(ROOT, ARTIFACT_REL), 'utf8');
    assert.ok(committedRaw.endsWith('\n'), 'artifact ends with newline');
    assert.ok(!committedRaw.includes('\r'), 'artifact uses LF only');
    const fresh = computeChunkManifest();
    assert.equal(committedRaw, JSON.stringify(fresh, null, 2) + '\n', 'committed manifest must equal deterministic fresh export');
    assert.equal(fresh.input.originalText, TEACHING_SOURCE_TEXT);
    assert.equal(fresh.evidenceClass, 'synthetic-teaching-source');
});

test('TC-84 handoff: two ingests of same revision produce identical chunkId list and checksum, 0 active duplicates', () => {
    const a = computeChunkManifest();
    const b = computeChunkManifest();
    assert.equal(a.manifestChecksum, b.manifestChecksum);
    assert.deepEqual(a.twoRunComparison.run1ChunkIds, a.twoRunComparison.run2ChunkIds);
    assert.equal(a.twoRunComparison.identicalTwoRuns, true);
    assert.equal(a.twoRunComparison.checksumTwoRunsEqual, true);
    assert.ok(a.chunkCount >= 3, 'expected multiple chunks covering text, table and code');
    assert.equal(a.chunks.length, a.chunkCount);
    assert.equal(new Set(a.chunks.map((c) => c.chunk_id)).size, a.chunkCount, '0 duplicate chunk_ids');
});

test('TC-84 handoff: independent JS codepoint slice, NFC, text_hash and chunk_id formula verify for every chunk', () => {
    const a = computeChunkManifest();
    const codepoints = [...a.input.originalText];
    assert.equal(codepoints.length, a.input.originalText.length - 1, 'fixture contains 1 astral codepoint (emoji) verifying codepoint not UTF-16 offset convention');
    assert.equal(sha256Hex(a.input.originalText), a.input.originalTextSha256Utf8);

    for (let i = 0; i < a.chunks.length; i += 1) {
        const ch = a.chunks[i];
        const { start, end } = ch;
        assert.ok(Number.isInteger(start) && Number.isInteger(end) && 0 <= start && start < end && end <= codepoints.length);
        const jsSlice = codepoints.slice(start, end).join('');
        assert.equal(jsSlice.normalize('NFC'), ch.content_norm, `JS codepoint slice NFC equals content_norm for chunk ${i}`);
        assert.equal(sha256Hex(ch.content_norm), ch.text_hash);
        assert.equal(ch.chunk_id, sha256Hex(`${ch.source_id}|${ch.revision}|${ch.norm_ver}|${start}|${end}`));
        assert.equal(ch.acl_scope, a.input.aclScope);
        assert.equal(ch.domain_id, a.input.domainId);
        const sc = a.sliceChecks[i];
        assert.equal(sc.chunkId, ch.chunk_id);
        assert.equal(sc.start, start);
        assert.equal(sc.end, end);
        assert.equal(sc.nfcSliceEqualsContentNorm, true);
        assert.equal(sc.textHashVerified, true);
        assert.equal(sc.chunkIdFormulaVerified, true);
    }
});

test('TC-84 handoff: fenced code block and small Markdown table are never split mid-block', () => {
    const a = computeChunkManifest();
    const texts = a.chunks.map((c) => c.content_norm);
    const codeChunk = texts.find((t) => t.includes('def lookup(rows, key):'));
    assert.ok(codeChunk, 'code block exists in manifest');
    assert.ok(codeChunk.trim().startsWith('```python') && codeChunk.trim().endsWith('```'), 'entire fenced code block kept in one chunk');

    const tableChunk = texts.find((t) => t.includes('| B+Tree | O(log n) | trang đọc |'));
    assert.ok(tableChunk, 'table chunk exists');
    assert.ok(tableChunk.includes('| Hash | O(1) | bucket |') && tableChunk.includes('Loại chỉ mục'), 'table header and all rows stay in one chunk');
});
