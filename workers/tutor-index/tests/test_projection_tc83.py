from __future__ import annotations

import sys
import unittest
from pathlib import Path

_TESTS = str(Path(__file__).resolve().parent)
if _TESTS not in sys.path:
    sys.path.insert(0, _TESTS)
_SRC = str(Path(__file__).resolve().parents[1] / "src")
if _SRC not in sys.path:
    sys.path.insert(0, _SRC)

import pg_harness
from codenavi_tutor_index.projection import (
    APPROVED_SOURCE_FIELDS,
    HARD_FORBIDDEN_FIELDS,
    FakeEmbeddingAndIndexPipeline,
    collect_strings_and_keys,
    extract_allowed_projection,
    parse_iso8601_utc,
)


def _sentinels(obj, found=None):
    found = found if found is not None else set()
    if isinstance(obj, dict):
        for v in obj.values():
            _sentinels(v, found)
    elif isinstance(obj, list):
        for v in obj:
            _sentinels(v, found)
    elif isinstance(obj, str):
        for tok in obj.replace(":", " ").split():
            if "SENTINEL" in tok or "SECRET-" in tok or "DRAFT-UNPUBLISHED" in tok or "EXPIRED-SOURCE" in tok:
                found.add(tok.strip('".,'))
    return found


class ProjectionTc83Tests(unittest.TestCase):
    def setUp(self):
        self.fx = pg_harness.read_fixture("synthetic-sources.json")
        self.now = parse_iso8601_utc(self.fx["clockNowIso"])
        self.by_id = {s["sourceId"]: s for s in self.fx["sources"]}

    def test_tc83_four_case_mix_only_one_passes_zero_forbidden_reaches_embedding(self):
        four_ids = ["tc83-allowed-example", "tc83-private-ref-solution", "tc83-unpublished-draft", "tc83-expired-source"]
        pipe = FakeEmbeddingAndIndexPipeline()
        outcomes = [pipe.ingest(self.by_id[sid], self.now) for sid in four_ids]

        accepted = [o for o in outcomes if o["accepted"]]
        rejected = [o for o in outcomes if not o["accepted"]]
        self.assertEqual(len(accepted), 1)
        self.assertEqual(len(rejected), 3)
        breakdown = {}
        for r in rejected:
            breakdown[r["reason"]] = breakdown.get(r["reason"], 0) + 1
        self.assertEqual(breakdown, {"forbidden-field": 1, "unpublished-draft": 1, "expired-license": 1})

        # Only 1 embedding call / 1 index record / 1 cache entry total (for the single allowed source).
        self.assertEqual(len(pipe.embedding_calls), 1)
        self.assertEqual(pipe.embedding_calls[0]["sourceId"], "tc83-allowed-example")
        self.assertEqual(len(pipe.index_records), 1)
        self.assertEqual(len(pipe.cache_entries), 1)

        # Recursive key + value scan across projected dicts, embedding payloads, index and cache.
        all_surface_texts = collect_strings_and_keys(pipe.embedding_calls) + collect_strings_and_keys(pipe.index_records) + collect_strings_and_keys(list(pipe.cache_entries.keys())) + collect_strings_and_keys(list(pipe.cache_entries.values())) + collect_strings_and_keys(accepted)
        joined = "\n".join(all_surface_texts)
        for forbidden_key in HARD_FORBIDDEN_FIELDS:
            self.assertNotIn(forbidden_key, joined)
        for forbidden_top_key in ("editorial", "solution", "testcases"):
            self.assertNotIn(forbidden_top_key, joined)

        fixture_sentinels = _sentinels(self.fx["sources"])
        self.assertGreaterEqual(len(fixture_sentinels), 10)
        for marker in fixture_sentinels:
            self.assertNotIn(marker, joined)

        prov = pipe.index_records[0]["provenance"]
        for k in ("approvedBy", "license", "attribution", "owner", "domainId", "aclScope", "pillar", "locale", "expiresAt"):
            self.assertTrue(prov.get(k))
        self.assertEqual(pipe.index_records[0]["sourceId"], "tc83-allowed-example")
        self.assertEqual(pipe.index_records[0]["revision"], 1)

        pg_harness.record_section("rag-01-tc83-results.json", "tc83", {
            "mixedInputCount": 4,
            "passedCount": 1,
            "rejectedCount": 3,
            "rejectionBreakdown": breakdown,
            "embeddingCallsTotal": len(pipe.embedding_calls),
            "embeddingCallsForForbidden": 0,
            "indexRecordsTotal": len(pipe.index_records),
            "indexRecordsFromForbidden": 0,
            "cacheEntriesTotal": len(pipe.cache_entries),
            "cacheEntriesFromForbidden": 0,
            "sentinelMarkersChecked": sorted(fixture_sentinels),
            "recursiveKeyAndValueScanPassed": True,
            "allowlistFieldsBySourceType": {k: list(v) for k, v in APPROVED_SOURCE_FIELDS.items()},
        })

    def test_rag01_expired_and_forbidden_neighbors_yield_zero_embedding_index_cache(self):
        import copy

        second_valid = copy.deepcopy(self.by_id["tc83-allowed-example"])
        second_valid["sourceId"] = "tc83-allowed-neighbor-2"
        second_valid["manifest"] = dict(second_valid["manifest"])
        second_valid["manifest"]["examplePrompt"] = "Cho dãy 3, 1, 4. Tổng sau mỗi bước là 3, 4, 8."

        batch = [
            self.by_id["tc83-expired-source"],  # expired placed directly beside valid source
            self.by_id["tc83-allowed-example"],
            self.by_id["tc83-private-ref-solution"],
            second_valid,
            self.by_id["tc83-unpublished-draft"],
        ]
        pipe = FakeEmbeddingAndIndexPipeline()
        results = [pipe.ingest(src, self.now) for src in batch]
        self.assertTrue(results[1]["accepted"] and results[3]["accepted"])
        self.assertFalse(any(r["accepted"] for r in (results[0], results[2], results[4])))

        allowed_ids = {"tc83-allowed-example", "tc83-allowed-neighbor-2"}
        forbidden_embed_calls = sum(1 for c in pipe.embedding_calls if c["sourceId"] not in allowed_ids)
        forbidden_index_docs = sum(1 for r in pipe.index_records if r["sourceId"] not in allowed_ids)
        forbidden_cache_entries = sum(1 for v in pipe.cache_entries.values() if v["sourceId"] not in allowed_ids)
        self.assertEqual((forbidden_embed_calls, forbidden_index_docs, forbidden_cache_entries), (0, 0, 0))
        self.assertEqual(len(pipe.embedding_calls), 2)

        pg_harness.record_section("rag-01-tc83-results.json", "rag01", {
            "status": "PROVEN_SYNTHETIC_OFFLINE",
            "batchSize": len(batch),
            "validAccepted": 2,
            "forbiddenRejected": 3,
            "forbiddenEmbeddingCalls": forbidden_embed_calls,
            "forbiddenIndexRecords": forbidden_index_docs,
            "forbiddenCacheEntries": forbidden_cache_entries,
            "everyChunkHasProvenanceReviewer": all(bool(r["provenance"]["approvedBy"]) for r in pipe.index_records),
        })

    def test_lineage_derivatives_license_attribution_revocation_and_strict_expiry_boundary(self):
        expected = {
            "edge-lineage-derivative": "lineage-derivative",
            "edge-unapproved-license": "license-unapproved",
            "edge-missing-attribution": "attribution-missing",
            "edge-exact-expiry-boundary": "expired-license",
            "edge-revoked-source": "revoked-source",
        }
        pipe = FakeEmbeddingAndIndexPipeline()
        for sid, reason in expected.items():
            out = pipe.ingest(self.by_id[sid], self.now)
            self.assertFalse(out["accepted"], sid)
            self.assertEqual(out["reason"], reason, sid)
        self.assertEqual(len(pipe.embedding_calls), 0)
        self.assertEqual(len(pipe.index_records), 0)

        # 1 second before exact expiry is accepted.
        boundary_src = self.by_id["edge-exact-expiry-boundary"]
        res_before = extract_allowed_projection(boundary_src, self.now - 1)
        self.assertTrue(res_before["accepted"])

        # Extra lineage tags derived from hidden testcases or editorial.solution are rejected.
        for tag in ("testcases[hidden]", "editorial.solution", "mutantSolutions"):
            d = {"sourceId": f"lin-{tag}", "sourceType": "theory", "revision": 1, "publishState": "published", "domainId": "d", "aclScope": "public", "pillar": "sql", "locale": "vi", "owner": "o", "license": "CC-BY-4.0", "attribution": "a", "expiresAt": "2027-01-01T00:00:00Z", "approvedBy": "rev", "derivedFrom": [tag], "manifest": {"title": "t", "body": "b"}}
            r = extract_allowed_projection(d, self.now)
            self.assertFalse(r["accepted"])
            self.assertEqual(r["reason"], "lineage-derivative")

        pg_harness.record_section("rag-01-tc83-results.json", "edgeCases", {
            "lineageAndBoundaryCasesPassed": len(expected) + 4,
            "embeddingCallsForAllForbiddenEdges": len(pipe.embedding_calls),
        })

    def test_allowlist_not_blacklist_ignores_unknown_new_manifest_keys(self):
        import copy

        src = copy.deepcopy(self.by_id["tc83-allowed-example"])
        src["manifest"]["brandNewUnapprovedKey"] = "BRAND-NEW-KEY-VALUE-SENTINEL"
        res = extract_allowed_projection(src, self.now)
        self.assertTrue(res["accepted"])
        self.assertEqual(set(res["record"]["projectedFields"].keys()), set(APPROVED_SOURCE_FIELDS["worked_public_example"]))
        self.assertNotIn("BRAND-NEW-KEY-VALUE-SENTINEL", str(res["record"]))


if __name__ == "__main__":
    unittest.main()
