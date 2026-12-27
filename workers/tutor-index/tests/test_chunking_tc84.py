from __future__ import annotations

import hashlib
import sys
import unicodedata
import unittest
from pathlib import Path

_TESTS = str(Path(__file__).resolve().parent)
if _TESTS not in sys.path:
    sys.path.insert(0, _TESTS)
_SRC = str(Path(__file__).resolve().parents[1] / "src")
if _SRC not in sys.path:
    sys.path.insert(0, _SRC)

import pg_harness
from codenavi_tutor_index.chunking import (
    NORM_VER,
    SPLITTER_VERSION,
    chunk_id,
    diff_chunk_ids,
    normalize_nfc_with_map,
    split_document,
)
from codenavi_tutor_index.retrieval import KeywordIndex


def assert_all_spans_roundtrip(tc, chunks, original):
    for ch in chunks:
        s, e = ch["start"], ch["end"]
        tc.assertTrue(0 <= s < e <= len(original), ch)
        slice_orig = original[s:e]
        tc.assertEqual(unicodedata.normalize("NFC", slice_orig), ch["content_norm"])
        tc.assertEqual(ch["text_hash"], hashlib.sha256(ch["content_norm"].encode("utf-8")).hexdigest())
        expected_cid = hashlib.sha256(f"{ch['source_id']}|{ch['revision']}|{NORM_VER}|{s}|{e}".encode("utf-8")).hexdigest()
        tc.assertEqual(ch["chunk_id"], expected_cid)
        self_norm = unicodedata.normalize("NFC", slice_orig)
        tc.assertEqual(self_norm, ch["content_norm"])


class ChunkingTc84Tests(unittest.TestCase):
    def test_case1_nfd_combining_diacritics_map_to_exact_original_span(self):
        nfd_part = unicodedata.normalize("NFD", "Quy hoạch động: tổng tiền tố và phân tích.")
        original = "Tài liệu NFD sau đây:\n" + nfd_part + "\n" + "Phần NFC: Quy hoạch động tối ưu bộ nhớ. Chạy kiểm thử."
        self.assertNotEqual(nfd_part, unicodedata.normalize("NFC", nfd_part))
        norm_full, spans = normalize_nfc_with_map(original)
        self.assertIn("Quy hoạch động", norm_full)
        self.assertLess(len(norm_full), len(original))  # combining sequences merged

        chunks = split_document(original, source_id="tc84-nfd", revision=3, max_chars=110)
        assert_all_spans_roundtrip(self, chunks, original)
        # Find normalized position of merged phrase and verify original slice at that span holds raw NFD.
        target = "tổng tiền tố"
        npos = norm_full.index(target)
        ostart = spans[npos][0]
        oend = spans[npos + len(target) - 1][1]
        self.assertEqual(unicodedata.normalize("NFC", original[ostart:oend]), target)
        self.assertNotEqual(original[ostart:oend], target)  # source was NFD decomposed
        self.assertTrue(any(target in ch["content_norm"] for ch in chunks))

        pg_harness.record_section("tc-84-chunking-results.json", "case1NfdCombining", {
            "passed": True,
            "chunkCount": len(chunks),
            "originalLengthCodepoints": len(original),
            "normalizedLengthCodepoints": len(norm_full),
            "nfdOriginalSpanPreserved": True,
            "nfcSliceEqualsChunkContentNorm": True,
            "halfOpenCodepointInterval": True,
        })

    def test_case2_emoji_astral_codepoint_offsets_not_utf16_units(self):
        original = "Minh họa 🚀📚😀 đồ thị. Bước thứ hai xử lý đỉnh. 🎯 Kết thúc bài toán."
        self.assertEqual(len("🚀"), 1)
        self.assertEqual(len("🚀".encode("utf-16-le")) // 2, 2)  # JS String.length would report 2
        chunks = split_document(original, source_id="tc84-emoji", revision=1, max_chars=35)
        self.assertGreater(len(chunks), 1)
        assert_all_spans_roundtrip(self, chunks, original)
        emoji_chunks = [ch for ch in chunks if "🚀" in ch["content_norm"]]
        self.assertEqual(len(emoji_chunks), 1)
        ch = emoji_chunks[0]
        self.assertIn("🚀📚😀", original[ch["start"]:ch["end"]])
        # Opening link at emoji position resolves exact codepoint boundary.
        epos = original.index("🚀")
        self.assertTrue(ch["start"] <= epos and epos + 1 <= ch["end"])

        pg_harness.record_section("tc-84-chunking-results.json", "case2EmojiCodepoints", {
            "passed": True,
            "chunkCount": len(chunks),
            "pythonLenEmoji": 1,
            "utf16CodeUnitsEmoji": 2,
            "exactOriginalSpanWithEmoji": original[ch["start"]:ch["end"]],
        })

    def test_case3_crlf_maps_back_to_full_crlf_pair_in_original(self):
        original = "Tiêu đề bài học\r\n\r\nDòng một có dấu tiếng Việt.\r\nDòng hai tiếp tục nội dung.\r\n\r\nDòng ba kết thúc nội dung phụ."
        norm_full, spans = normalize_nfc_with_map(original)
        self.assertNotIn("\r", norm_full)
        self.assertIn("\n", norm_full)

        chunks = split_document(original, source_id="tc84-crlf", revision=2, max_chars=75)
        self.assertGreater(len(chunks), 1)
        assert_all_spans_roundtrip(self, chunks, original)
        self.assertTrue(any("\r\n" in original[ch["start"]:ch["end"]] for ch in chunks))
        # Explicit two-codepoint CRLF span: find LF in norm_full and check span length == 2 in original.
        lf_pos = norm_full.index("\n")
        s_lf, e_lf = spans[lf_pos]
        self.assertEqual(e_lf - s_lf, 2)
        self.assertEqual(original[s_lf:e_lf], "\r\n")

        pg_harness.record_section("tc-84-chunking-results.json", "case3Crlf", {
            "passed": True,
            "chunkCount": len(chunks),
            "normalizedCrlfPairSpanInOriginal": [s_lf, e_lf],
            "originalSliceEqualsExactCrlf": original[s_lf:e_lf] == "\r\n",
            "chunksContainingOriginalCrlf": sum(1 for ch in chunks if "\r\n" in original[ch["start"]:ch["end"]]),
        })

    def test_case4_identical_text_different_acl_or_domain_distinct_chunk_ids(self):
        text = "Cùng một đoạn lý thuyết về tổng tiền tố O(1) cho hai phạm vi truy cập khác nhau. Nội dung giống hệt nhau."
        a = split_document(text, source_id="src-acl-A", revision=1, domain_id="codenavi-public", acl_scope="public")[0]
        b = split_document(text, source_id="src-acl-B", revision=1, domain_id="codenavi-public", acl_scope="org-alpha-private")[0]
        c = split_document(text, source_id="src-dom-C", revision=1, domain_id="tenant-other", acl_scope="public")[0]
        ids = {a["chunk_id"], b["chunk_id"], c["chunk_id"]}
        self.assertEqual(len(ids), 3)
        self.assertNotEqual(a["content_norm"], "")  # same text, same content hash, different IDs
        self.assertEqual(a["text_hash"], b["text_hash"])
        self.assertEqual(a["start"], b["start"])

        idx = KeywordIndex([a, b, c])
        for ctx in (
            {"domainId": "codenavi-public", "aclScope": "public", "revocationEpoch": 0, "notHidden": True},
        ):
            res = idx.rank("tổng tiền tố O(1)", filter_ctx=ctx, top_k=10)
            r_ids = {r["chunk_id"] for r in res}
            self.assertIn(a["chunk_id"], r_ids)
            self.assertNotIn(b["chunk_id"], r_ids)
            self.assertNotIn(c["chunk_id"], r_ids)
            self.assertEqual(len(res), 1)
        # Missing Gate 1 dimensions -> fail-closed empty result.
        for k in ("domainId", "aclScope", "revocationEpoch", "notHidden"):
            bad_ctx = {"domainId": "codenavi-public", "aclScope": "public", "revocationEpoch": 0, "notHidden": True}
            del bad_ctx[k]
            self.assertEqual(idx.rank("tổng tiền tố", filter_ctx=bad_ctx), [])

        pg_harness.record_section("tc-84-chunking-results.json", "case4SameTextDifferentAcl", {
            "passed": True,
            "distinctChunkIds": len(ids),
            "sameContentHash": True,
            "gate1ReturnedOnlyAllowedChunk": True,
            "crossAclOrDomainLeakCount": 0,
        })

    def test_atomic_markdown_table_and_fenced_code_block_never_split(self):
        original = (
            "# Bảng số liệu và đoạn code\n\n"
            "Đoạn mở đầu giới thiệu kết quả đo lường hệ thống.\n\n"
            "| Chỉ số | Giá trị | Đơn vị |\n"
            "|---|---:|---|\n"
            "| Độ trễ p95 | 120 | ms |\n"
            "| Tải tĩnh | 480 | RPS |\n"
            "| Tải động | 240 | RPS |\n"
            "| Chi phí | 900 | xu |\n\n"
            "```python\n"
            "def sum_prefix(arr):\n"
            "    total = 0.0  # 0.5.1 dot inside comment.\n"
            "    for x in arr:\n"
            "        total += x\n"
            "    return total\n"
            "```\n\n"
            "Đoạn kết thúc sau khối mã nguồn. Kiểm tra lại số liệu đơn vị ms và RPS."
        )
        chunks = split_document(original, source_id="atomic-doc", revision=1, max_chars=260)
        assert_all_spans_roundtrip(self, chunks, original)

        table_rows = [
            "| Chỉ số | Giá trị | Đơn vị |",
            "|---|---:|---|",
            "| Độ trễ p95 | 120 | ms |",
            "| Tải tĩnh | 480 | RPS |",
            "| Tải động | 240 | RPS |",
            "| Chi phí | 900 | xu |",
        ]
        table_chunks = [ch for ch in chunks if "| Độ trễ p95 | 120 | ms |" in ch["content_norm"]]
        self.assertEqual(len(table_chunks), 1)
        tbl = table_chunks[0]["content_norm"]
        for row in table_rows:
            self.assertIn(row, tbl)
        self.assertNotIn("Đoạn mở đầu", tbl)
        self.assertNotIn("```python", tbl)

        code_chunks = [ch for ch in chunks if "def sum_prefix" in ch["content_norm"]]
        self.assertEqual(len(code_chunks), 1)
        code_txt = code_chunks[0]["content_norm"]
        for line in ("def sum_prefix(arr):", "total = 0.0", "total += x", "return total"):
            self.assertIn(line, code_txt)
        self.assertEqual(code_txt.count("```"), 2)  # opening and closing fence in the same chunk

        pg_harness.record_section("tc-84-chunking-results.json", "atomicBlocks", {
            "passed": True,
            "chunkCount": len(chunks),
            "tableRowsAllInSingleChunk": True,
            "tableHeaderAndUnitsKept": True,
            "codeBlockOpenAndCloseInSingleChunk": True,
            "maxCharsConfig": 260,
        })

    def test_idempotent_reingest_and_edit_one_example_diff(self):
        ex1 = "Ví dụ một: tổng hai số a và b trả về a cộng b."
        ex2_old = "Giá trị mẫu bằng 12. Kết quả kiểm tra đạt chuẩn."
        ex2_new = "Giá trị mẫu bằng 12, kết quả kiểm tra đạt chuẩn."  # equal length; span boundary merges
        ex3 = "Ví dụ ba: kiểm tra biên với danh sách rỗng."
        self.assertEqual(len(ex2_old), len(ex2_new))
        doc1 = f"{ex1}\n\n{ex2_old}\n\n{ex3}\n"
        doc2 = f"{ex1}\n\n{ex2_new}\n\n{ex3}\n"
        max_chars = 45

        c1a = split_document(doc1, source_id="edit-src", revision=5, max_chars=max_chars)
        c1b = split_document(doc1, source_id="edit-src", revision=5, max_chars=max_chars)
        self.assertEqual([c["chunk_id"] for c in c1a], [c["chunk_id"] for c in c1b])
        active_table: dict[str, dict] = {}
        for ch in c1a:
            active_table[ch["chunk_id"]] = ch
        size_after_first = len(active_table)
        for ch in c1b:
            active_table[ch["chunk_id"]] = ch
        self.assertEqual(len(active_table), size_after_first)
        assert_all_spans_roundtrip(self, c1b, doc1)

        c2 = split_document(doc2, source_id="edit-src", revision=5, max_chars=max_chars)
        assert_all_spans_roundtrip(self, c2, doc2)
        diff = diff_chunk_ids(c1a, c2)
        changed_old = len(diff["changed_or_removed_chunk_ids"])
        added_new = len(diff["added_chunk_ids"])
        unchanged = len(diff["unchanged_chunk_ids"])
        # Preceding and succeeding examples keep identical chunkIds; overlapping example chunks change.
        self.assertGreater(changed_old, 0)
        self.assertGreater(added_new, 0)
        self.assertEqual(unchanged, 2)
        head1 = [ch for ch in c1a if "Ví dụ một" in ch["content_norm"]][0]
        head2 = [ch for ch in c2 if "Ví dụ một" in ch["content_norm"]][0]
        self.assertEqual(head1["chunk_id"], head2["chunk_id"])
        tail1 = [ch for ch in c1a if "danh sách rỗng" in ch["content_norm"]][0]
        tail2 = [ch for ch in c2 if "danh sách rỗng" in ch["content_norm"]][0]
        self.assertEqual(tail1["chunk_id"], tail2["chunk_id"])

        # Formula properties: textHash changes on in-place text edit with identical span;
        # bumping rev changes all chunkIds because rev is part of the sha256 formula.
        ex2_alt = "Giá trị mẫu bằng 34. Kết quả kiểm tra đạt chuẩn."
        doc_alt = f"{ex1}\n\n{ex2_alt}\n\n{ex3}\n"
        c_alt = split_document(doc_alt, source_id="edit-src", revision=5, max_chars=max_chars)
        self.assertEqual([ch["chunk_id"] for ch in c_alt], [ch["chunk_id"] for ch in c1a])
        self.assertNotEqual(c_alt[1]["text_hash"], c1a[1]["text_hash"])

        c_rev6 = split_document(doc1, source_id="edit-src", revision=6, max_chars=max_chars)
        self.assertTrue(set(ch["chunk_id"] for ch in c1a).isdisjoint(ch["chunk_id"] for ch in c_rev6))

        pg_harness.record_section("tc-84-chunking-results.json", "idempotencyAndEdit", {
            "idempotentChunkIdsIdentical": True,
            "duplicateActiveChunksAfterDoubleIngest": 0,
            "totalChunksBeforeEdit": size_after_first,
            "overlappingOldChunkIdsChangedOrRemoved": changed_old,
            "overlappingNewChunkIdsAdded": added_new,
            "unchangedPrecedingAndSucceedingChunkIdsCount": unchanged,
            "formulaNote": "chunkId hashes sourceId|rev|normVer|start|end; in-place equal-span text edit updates textHash with same chunkId, rev bump re-versions all chunkIds",
            "formulaBumpRevChangesAllIds": True,
        })

    def test_manifest_fields_complete(self):
        original = "Đoạn văn kiểm tra metadata. Câu hai của tài liệu."
        ch = split_document(original, source_id="meta-src", revision=7, domain_id="dom-1", acl_scope="acl-1", revocation_epoch=4)[0]
        for key in ("chunk_id", "source_id", "revision", "domain_id", "acl_scope", "revocation_epoch", "start", "end", "norm_ver", "splitter_version", "text_hash", "content_norm"):
            self.assertIn(key, ch)
        self.assertEqual(ch["norm_ver"], NORM_VER)
        self.assertEqual(ch["splitter_version"], SPLITTER_VERSION)
        self.assertEqual(ch["revocation_epoch"], 4)
        self.assertEqual(ch["chunk_id"], chunk_id("meta-src", 7, ch["start"], ch["end"]))


if __name__ == "__main__":
    unittest.main()
