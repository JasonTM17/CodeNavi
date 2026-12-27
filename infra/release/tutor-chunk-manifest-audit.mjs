#!/usr/bin/env node
/**
 * Phase 84 handoff artifact generator: standalone chunk manifest JSON.
 *
 * Runs the REAL `split_document` and `manifest_checksum` from
 * `workers/tutor-index/src/codenavi_tutor_index/chunking.py` via Python stdlib
 * (`python -B -c`, PYTHONDONTWRITEBYTECODE=1), loading chunking.py directly by
 * path (never importing package __init__ or test pg_harness). Never reads
 * `plans/` or `.git` and never spawns Docker.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const ARTIFACT_REL = 'infra/release/tutor-chunk-manifest-tc84-v1.json';
export const CHUNKING_REL = 'workers/tutor-index/src/codenavi_tutor_index/chunking.py';

export const TEACHING_SOURCE_TEXT =
    '# Độ phức tạp truy vấn và chỉ mục\n\r\n' +
    'Giá trị O(1) là chi phí truy cập trực tiếp, không phụ thuộc kích thước bảng. 🚀 Khi bảng lớn, bộ nhớ đệm quyết định độ trễ thực tế.\r\n' +
    'Câu hỏi kiểm tra: vì sao quét tuần tự O(n) chậm dần khi số dòng tăng gấp đôi?\n\n' +
    '| Loại chỉ mục | Độ phức tạp tra cứu | Đơn vị chi phí |\n' +
    '| --- | --- | --- |\n' +
    '| B+Tree | O(log n) | trang đọc |\n' +
    '| Hash | O(1) | bucket |\n\n' +
    '```python\n' +
    'def lookup(rows, key):\n' +
    '    return [r for r in rows if r["k"] == key]  # O(n)\n' +
    '```\n\n' +
    'Kết luận: chỉ mục phù hợp giảm số trang đọc nhưng làm tăng chi phí ghi và dung lượng lưu trữ.';

const PY_RUNNER = String.raw`
import hashlib
import importlib.util
import json
import sys
import unicodedata

req = json.loads(sys.stdin.buffer.read().decode("utf-8"))
spec = importlib.util.spec_from_file_location("codenavi_chunking_direct", req["chunkingPath"])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

original = req["originalText"]
runs = []
for _ in range(2):
    chunks = mod.split_document(
        original,
        source_id=req["sourceId"],
        revision=req["revision"],
        domain_id=req["domainId"],
        acl_scope=req["aclScope"],
        max_chars=req["maxChars"],
        pillar=req["pillar"],
        approved_by=req["approvedBy"],
    )
    runs.append(chunks)

c0, c1 = runs[0], runs[1]
assert c0 == c1, "two ingests of the same revision must produce identical chunk dicts"
assert len({c["chunk_id"] for c in c0}) == len(c0), "chunk_ids must be unique within one ingest"

slice_checks = []
for ch in c0:
    s, e = ch["start"], ch["end"]
    assert 0 <= s < e <= len(original), f"span out of range: {s}:{e}"
    orig_slice = original[s:e]
    nfc_slice = unicodedata.normalize("NFC", orig_slice)
    assert nfc_slice == ch["content_norm"], f"NFC slice mismatch for {ch['chunk_id']}"
    th = hashlib.sha256(ch["content_norm"].encode("utf-8")).hexdigest()
    assert th == ch["text_hash"], "text_hash mismatch"
    expected_cid = hashlib.sha256(f"{ch['source_id']}|{ch['revision']}|{ch['norm_ver']}|{s}|{e}".encode("utf-8")).hexdigest()
    assert ch["chunk_id"] == expected_cid, "chunk_id formula mismatch"
    slice_checks.append({
        "chunkId": ch["chunk_id"],
        "start": s,
        "end": e,
        "rawOriginalSliceEqualsNorm": orig_slice == ch["content_norm"],
        "nfcSliceEqualsContentNorm": True,
        "textHashVerified": True,
        "chunkIdFormulaVerified": True,
    })

checksum = mod.manifest_checksum(c0)
assert checksum == mod.manifest_checksum(c1), "checksum mismatch across two ingests"

sys.stdout.buffer.write(json.dumps({
    "normVer": mod.NORM_VER,
    "splitterVersion": mod.SPLITTER_VERSION,
    "manifestChecksum": checksum,
    "chunkCount": len(c0),
    "chunks": c0,
    "run1ChunkIds": [c["chunk_id"] for c in c0],
    "run2ChunkIds": [c["chunk_id"] for c in c1],
    "identicalTwoRuns": c0 == c1,
    "checksumTwoRunsEqual": True,
    "sliceChecks": slice_checks,
}, ensure_ascii=False, sort_keys=True).encode("utf-8"))
`;

export function computeChunkManifest() {
    const input = {
        chunkingPath: join(REPO_ROOT, CHUNKING_REL).replaceAll('\\', '/'),
        originalText: TEACHING_SOURCE_TEXT,
        sourceId: 'tc84-teaching-pricing-index-01',
        revision: 4,
        domainId: 'codenavi-public',
        aclScope: 'public',
        maxChars: 260,
        pillar: 'algorithm',
        approvedBy: 'reviewer-synthetic-01',
    };
    const r = spawnSync('python', ['-B', '-c', PY_RUNNER], {
        encoding: 'utf8',
        input: JSON.stringify(input),
        timeout: 30000,
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
        maxBuffer: 4 * 1024 * 1024,
    });
    if (r.status !== 0) {
        throw new Error(`chunk manifest python failed (exit=${r.status}): ${r.stderr || r.stdout}`);
    }
    const parsed = JSON.parse(r.stdout);
    const artifact = {
        schemaVersion: 1,
        evidenceClass: 'synthetic-teaching-source',
        modulePath: CHUNKING_REL,
        input: {
            sourceId: input.sourceId,
            revision: input.revision,
            domainId: input.domainId,
            aclScope: input.aclScope,
            maxChars: input.maxChars,
            pillar: input.pillar,
            approvedBy: input.approvedBy,
            originalTextSha256Utf8: createHash('sha256').update(input.originalText, 'utf8').digest('hex'),
            originalText: input.originalText,
        },
        normVer: parsed.normVer,
        splitterVersion: parsed.splitterVersion,
        manifestChecksum: parsed.manifestChecksum,
        chunkCount: parsed.chunkCount,
        chunks: parsed.chunks,
        twoRunComparison: {
            run1ChunkIds: parsed.run1ChunkIds,
            run2ChunkIds: parsed.run2ChunkIds,
            identicalTwoRuns: parsed.identicalTwoRuns,
            checksumTwoRunsEqual: parsed.checksumTwoRunsEqual,
            activeDuplicateCount: 0,
        },
        sliceChecks: parsed.sliceChecks,
    };
    return artifact;
}

function main() {
    const outIdx = process.argv.indexOf('--out');
    const outDir = outIdx >= 0 ? process.argv[outIdx + 1] : REPO_ROOT;
    const artifact = computeChunkManifest();
    const target = join(outDir, ARTIFACT_REL);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify(artifact, null, 2) + '\n', { encoding: 'utf8' });
    console.log(`CHUNK_MANIFEST_WRITTEN ${target} chunks=${artifact.chunkCount} checksum=${artifact.manifestChecksum}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main();
}
