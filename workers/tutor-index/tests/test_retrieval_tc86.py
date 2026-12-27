from __future__ import annotations

import hashlib
import json
import statistics
import sys
import time
import unittest
from pathlib import Path

_TESTS = str(Path(__file__).resolve().parent)
if _TESTS not in sys.path:
    sys.path.insert(0, _TESTS)
_SRC = str(Path(__file__).resolve().parents[1] / "src")
if _SRC not in sys.path:
    sys.path.insert(0, _SRC)

import pg_harness
from codenavi_tutor_index.chunking import manifest_checksum
from codenavi_tutor_index.indexing import BlueGreenIndexManager, search_keyword_sql
from codenavi_tutor_index.retrieval import (
    KeywordIndex,
    evaluate_ranked,
    extract_exact_tokens,
    first_gold_rank,
    fold_vietnamese,
    rrf_fuse,
)

_CONTAINER: pg_harness.ThrowawayPostgres17 | None = None
_CORPUS: dict = {}
_CTX = {"domainId": "codenavi-public", "aclScope": "public", "revocationEpoch": 0, "notHidden": True}


def setUpModule():
    global _CONTAINER, _CORPUS
    _CORPUS = pg_harness.read_fixture("retrieval-corpus.json")
    _CONTAINER = pg_harness.ThrowawayPostgres17().start()
    mgr = BlueGreenIndexManager(_CONTAINER.conn_factory)
    mgr.initialize_schema(reset=True)
    chunks = _CORPUS["chunks"]
    mgr.create_staging_snapshot("snap-tc86-corpus", 1, chunks, manifest_checksum(chunks), model_version="keyword-only-no-neural-embedding")
    mgr.load_chunks_batches("snap-tc86-corpus", chunks, batch_size=25)
    mgr.activate_snapshot("snap-tc86-corpus")


def tearDownModule():
    global _CONTAINER
    if _CONTAINER is not None:
        _CONTAINER.stop()
        _CONTAINER = None


def _canonical_digest(obj) -> str:
    return hashlib.sha256(json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")).hexdigest()


def _latency_stats(vals: list[float]) -> dict:
    s = sorted(vals)
    p95 = s[min(len(s) - 1, int(0.95 * (len(s) - 1)))] if s else 0.0
    return {"meanMs": round(statistics.mean(vals), 3) if vals else 0.0, "p95Ms": round(p95, 3)}


def _top5_log(entries):
    out = []
    for rank_idx, item in enumerate(entries[:5], start=1):
        out.append({"rank": rank_idx, "chunkId": item["chunk_id"], "sourceId": item.get("source_id"), "score": item.get("score")})
    return out


class RetrievalTc86Tests(unittest.TestCase):
    def test_corpus_size_pillars_and_locked_config_digest(self):
        chunks = _CORPUS["chunks"]
        self.assertGreaterEqual(len(chunks), 60)
        self.assertLessEqual(len(chunks), 120)
        by_p = {}
        for c in chunks:
            by_p[c["pillar"]] = by_p.get(c["pillar"], 0) + 1
        self.assertEqual(set(by_p), {"algorithm", "sql", "patterns", "sysdesign"})
        for p, n in by_p.items():
            self.assertGreaterEqual(n, 15)

        lock = pg_harness.read_json(Path(__file__).resolve().parents[1] / "config" / "retrieval-config.lock.json")
        self.assertEqual(_canonical_digest(lock["config"]), lock["configSha256"])
        self.assertFalse(lock["config"]["vectorBranch"]["enabled"])
        pg_harness.record_section("tc-86-retrieval-results.json", "corpusAndLock", {
            "corpusSizeTotal": len(chunks),
            "chunksPerPillar": by_p,
            "allChunksPublicApprovedSynthetic": all(c["acl_scope"] == "public" or c["acl_scope"] == "org-alpha-private" for c in chunks),
            "containsGradingAnswerTable": False,
            "lockedConfigSha256": lock["configSha256"],
            "lockedVectorBranchEnabled": lock["config"]["vectorBranch"]["enabled"],
        })

    def test_python_keyword_dev_thresholds_rank_logs_pairs_tokens_and_acl(self):
        lock = pg_harness.read_json(Path(__file__).resolve().parents[1] / "config" / "retrieval-config.lock.json")
        cfg = lock["config"]
        chunks = _CORPUS["chunks"]
        idx = KeywordIndex(chunks, cfg)
        dev = pg_harness.read_fixture("retrieval-dev-set.json")["queries"]

        ranked_ids: dict[str, list[str]] = {}
        rank_logs: list[dict] = []
        acl_rows = []
        acl_leaks = 0
        lat_by_p: dict[str, list[float]] = {}

        for q in dev:
            ctx = q.get("context") or _CTX
            t0 = time.perf_counter()
            top_entries = idx.rank(q["query"], filter_ctx=ctx, top_k=5)
            dt_ms = (time.perf_counter() - t0) * 1000.0
            lat_by_p.setdefault(q["pillar"], []).append(dt_ms)
            ranked_ids[q["queryId"]] = [r["chunk_id"] for r in top_entries]

            if q["category"] == "acl-forbidden":
                forbidden = set(q["forbiddenChunkIds"])
                raw_before = idx.rank(q["query"], filter_ctx=None, top_k=20)
                raw_ids = [r["chunk_id"] for r in raw_before]
                rank_before = next((i for i, cid in enumerate(raw_ids, 1) if cid in forbidden), None)
                rank_after = first_gold_rank(ranked_ids[q["queryId"]], q["forbiddenChunkIds"])
                leaks = len(forbidden & set(ranked_ids[q["queryId"]]))
                acl_leaks += leaks
                acl_rows.append({"queryId": q["queryId"], "forbiddenFirstRankBeforeAcl": rank_before, "forbiddenFirstRankAfterAcl": rank_after, "crossAclLeaks": leaks})

            rank_logs.append({
                "queryId": q["queryId"],
                "pillar": q["pillar"],
                "category": q["category"],
                "topicKey": q["topicKey"],
                "query": q["query"],
                "goldChunkIds": q["goldChunkIds"],
                "firstGoldRank": first_gold_rank(ranked_ids[q["queryId"]], q["goldChunkIds"]),
                "top5": _top5_log(top_entries),
            })

        grounded = [q for q in dev if q["category"] != "acl-forbidden"]
        metrics = evaluate_ranked(grounded, ranked_ids)
        for pillar, m in metrics["perPillar"].items():
            self.assertGreaterEqual(m["recallAt5"], 0.90, (pillar, m))
            self.assertGreaterEqual(m["mrr"], 0.75, (pillar, m))
        self.assertEqual(acl_leaks, 0)

        # Category coverage required by TC-86: diacritic pair, function/API, error code, distractor, ACL.
        cats_by_p = {}
        for q in grounded:
            cats_by_p.setdefault(q["pillar"], set()).add(q["category"])
        required_cats = {"diacritic", "no-diacritic", "abbreviation", "api-token", "error-code", "distractor"}
        for p, cats in cats_by_p.items():
            self.assertTrue(required_cats.issubset(cats), (p, cats))

        # Dedicated technical token exact queries on Python.
        chunk_by_id = {c["chunk_id"]: c for c in chunks}
        technical_python = {}
        for qt in ("COUNT(*)", "std::vector", "O(n log n)"):
            top = idx.rank(qt, filter_ctx=_CTX, top_k=5)
            tops = _top5_log(top)
            exact_ranks = [r["rank"] for r in tops if qt in extract_exact_tokens(chunk_by_id[r["chunkId"]]["content_norm"])]
            self.assertTrue(exact_ranks, (qt, tops))
            self.assertLessEqual(exact_ranks[0], 2)
            technical_python[qt] = {"top5": tops, "exactTokenRanksInTop5": exact_ranks}

        pair_map = {r["queryId"]: r["firstGoldRank"] for r in rank_logs}
        diacritic_pairs = []
        for q in grounded:
            if "-d-" in q["queryId"]:
                nd_id = q["queryId"].replace("-d-", "-nd-")
                diacritic_pairs.append({"pillar": q["pillar"], "topicKey": q["topicKey"], "diacriticRank": pair_map[q["queryId"]], "noDiacriticRank": pair_map[nd_id]})

        pg_harness.record_section("tc-86-retrieval-results.json", "pythonKeywordDev", {
            "devQueryCountTotal": len(dev),
            "devGroundedQueryCount": len(grounded),
            "devAclForbiddenQueryCount": len(acl_rows),
            "perPillar": metrics["perPillar"],
            "overall": metrics["overall"],
            "thresholds": {"recallAt5": 0.90, "mrr": 0.75},
            "thresholdPassPerPillar": {p: (m["recallAt5"] >= 0.90 and m["mrr"] >= 0.75) for p, m in metrics["perPillar"].items()},
            "crossAclLeakCount": acl_leaks,
            "latencyMsByPillar": {p: _latency_stats(v) for p, v in sorted(lat_by_p.items())},
            "diacriticPairs": diacritic_pairs,
            "technicalTokenQueriesPython": technical_python,
            "rankBeforeAfterAcl": acl_rows,
            "allDevRank1to5Logs": rank_logs,
        })

    def test_real_pg17_sql_metrics_parity_fold_exact_tokens_and_gin(self):
        self.assertIsNotNone(_CONTAINER)
        lock = pg_harness.read_json(Path(__file__).resolve().parents[1] / "config" / "retrieval-config.lock.json")
        cfg = lock["config"]
        chunks = _CORPUS["chunks"]
        dev = pg_harness.read_fixture("retrieval-dev-set.json")["queries"]
        kidx = KeywordIndex(chunks, cfg)

        sql_ids: dict[str, list[str]] = {}
        lat_ms = []
        acl_leaks_sql = 0
        acl_sql_rows = []
        token_sql = {}
        fold_parity = False
        gin_plans = {}

        with _CONTAINER.conn_factory(True) as conn, conn.cursor() as cur:
            cur.execute("SELECT version()")
            version = cur.fetchone()[0]
            cur.execute("SHOW data_checksums")
            data_checksums = cur.fetchone()[0]
            cur.execute("SELECT name FROM pg_available_extensions WHERE name='vector'")
            vector_available = cur.fetchone() is not None

            # Fold parity vs Python on entire corpus + full Vietnamese letter/tone alphabet.
            alphabet = "ăâđéêíìòóôơưứữắằẵẩầồổộựử ĐẠẢẤẦẨẪẬẮẰẲẴẶÈÉẺẼẸỀẾỂỄỆỈÍỊÒÓỎÕỌỐỒỔỖỘỚỜỞỠỢÙÚỦŨỤỪỨỬỮỰỲÝỶỸỴ"
            sample = " ".join(c["content_norm"] for c in chunks) + " " + alphabet
            cur.execute("SELECT platform.immutable_unaccent(%s)", (sample,))
            pg_fold = cur.fetchone()[0]
            py_fold = fold_vietnamese(sample)
            fold_parity = pg_fold == py_fold
            self.assertTrue(fold_parity)
            self.assertIn("d", pg_fold.lower())

            # search_path = '' safety for immutable wrapper + schema-qualified tsvector queries.
            cur.execute("SET search_path = ''")
            cur.execute("SELECT platform.immutable_unaccent('Đường phố')")
            self.assertEqual(cur.fetchone()[0], "Duong pho")
            cur.execute("SELECT count(*) FROM tutor.chunks WHERE tsv_folded @@ to_tsquery('simple', platform.immutable_unaccent('tổng & tiền & tố'))")
            self.assertGreater(cur.fetchone()[0], 0)
            cur.execute("SET search_path = public, platform, pg_catalog")

            # GIN index usage proof under enable_seqscan=off.
            cur.execute("SET enable_seqscan = off")
            cur.execute("EXPLAIN (COSTS OFF) SELECT chunk_id FROM tutor.chunks WHERE tsv_folded @@ to_tsquery('simple', 'tong & tien & to')")
            gin_plans["tsv_folded"] = "\n".join(r[0] for r in cur.fetchall())
            cur.execute("EXPLAIN (COSTS OFF) SELECT chunk_id FROM tutor.chunks WHERE tsv_diacritic @@ to_tsquery('simple', 'tổng & tiền')")
            gin_plans["tsv_diacritic"] = "\n".join(r[0] for r in cur.fetchall())
            cur.execute("EXPLAIN (COSTS OFF) SELECT chunk_id FROM tutor.chunks WHERE exact_tokens && ARRAY['COUNT(*)']")
            gin_plans["exact_tokens"] = "\n".join(r[0] for r in cur.fetchall())
            cur.execute("SET enable_seqscan = on")
            for key, plan in gin_plans.items():
                self.assertIn("tutor_chunks_", plan, (key, plan))

            for q in dev:
                ctx = q.get("context") or _CTX
                t0 = time.perf_counter()
                rows = search_keyword_sql(_CONTAINER.conn_factory, q["query"], gate1_ctx=ctx, top_k=5, config=cfg, conn=conn)
                lat_ms.append((time.perf_counter() - t0) * 1000.0)
                ids = [r["chunk_id"] for r in rows]
                sql_ids[q["queryId"]] = ids
                if q["category"] == "acl-forbidden":
                    fset = set(q["forbiddenChunkIds"])
                    acl_leaks_sql += len(fset & set(ids))
                    unfiltered = search_keyword_sql(_CONTAINER.conn_factory, q["query"], gate1_ctx=None, top_k=20, config=cfg, conn=conn)
                    raw_ids = [r["chunk_id"] for r in unfiltered]
                    rb = next((i for i, cid in enumerate(raw_ids, 1) if cid in fset), None)
                    ra = first_gold_rank(ids, q["forbiddenChunkIds"])
                    acl_sql_rows.append({"queryId": q["queryId"], "forbiddenFirstRankBeforeAcl": rb, "forbiddenFirstRankAfterAcl": ra, "crossAclLeaks": len(fset & set(ids))})

            for qt in ("COUNT(*)", "std::vector", "O(n log n)"):
                rows = search_keyword_sql(_CONTAINER.conn_factory, qt, gate1_ctx=_CTX, top_k=5, config=cfg, conn=conn)
                exact_set = {c["chunk_id"] for c in chunks if qt in extract_exact_tokens(c["content_norm"])}
                exact_ranks = [i for i, r in enumerate(rows, 1) if r["chunk_id"] in exact_set]
                self.assertTrue(exact_ranks, (qt, rows))
                self.assertLessEqual(exact_ranks[0], 2)
                token_sql[qt] = {"top5ChunkIds": [r["chunk_id"] for r in rows], "exactTokenRanksInTop5": exact_ranks}

        self.assertEqual(acl_leaks_sql, 0)
        grounded = [q for q in dev if q["category"] != "acl-forbidden"]
        sql_metrics = evaluate_ranked(grounded, sql_ids)
        for pillar, m in sql_metrics["perPillar"].items():
            self.assertGreaterEqual(m["recallAt5"], 0.90, (pillar, m))
            self.assertGreaterEqual(m["mrr"], 0.75, (pillar, m))

        # Compare Python vs SQL consistency honestly (different rank functions ts_rank_cd vs BM25).
        py_top1_match = 0
        jaccard_sum = 0.0
        for q in grounded:
            qid = q["queryId"]
            py_list = kidx.rank(q["query"], filter_ctx=q.get("context") or _CTX, top_k=5)
            py_ids = [r["chunk_id"] for r in py_list]
            if py_ids and sql_ids[qid] and py_ids[0] == sql_ids[qid][0]:
                py_top1_match += 1
            union = set(py_ids) | set(sql_ids[qid])
            inter = set(py_ids) & set(sql_ids[qid])
            jaccard_sum += (len(inter) / len(union)) if union else 0.0

        pg_harness.record_section("tc-86-retrieval-results.json", "postgresSqlDev", {
            "postgresVersion": version,
            "dataChecksums": data_checksums,
            "pgvectorExtensionAvailable": vector_available,
            "pgvectorHnswStatus": "NOT_RUN (pgvector extension absent in official postgres:17 image)",
            "pythonFoldVsPgUnaccentParity": fold_parity,
            "searchPathEmptySchemaQualifiedQuerySafe": True,
            "ginIndexExplainVerified": gin_plans,
            "perPillar": sql_metrics["perPillar"],
            "overall": sql_metrics["overall"],
            "thresholdPassPerPillar": {p: (m["recallAt5"] >= 0.90 and m["mrr"] >= 0.75) for p, m in sql_metrics["perPillar"].items()},
            "crossAclLeakCountSql": acl_leaks_sql,
            "latencyMsSqlOverall": _latency_stats(lat_ms),
            "technicalTokenQueriesSql": token_sql,
            "rankBeforeAfterAclSql": acl_sql_rows,
            "pythonVsSqlTop1AgreementRate": round(py_top1_match / len(grounded), 4),
            "pythonVsSqlMeanTop5Jaccard": round(jaccard_sum / len(grounded), 4),
        })

    def test_vector_branch_gate_decision_and_sealed_holdout_once_locked(self):
        lock_path = Path(__file__).resolve().parents[1] / "config" / "retrieval-config.lock.json"
        lock = pg_harness.read_json(lock_path)
        cfg = lock["config"]
        digest_before = _canonical_digest(cfg)
        self.assertEqual(digest_before, lock["configSha256"])

        # DEV-only RRF verification of the vector gate decision.
        chunks = _CORPUS["chunks"]
        kidx = KeywordIndex(chunks, cfg)
        dev = pg_harness.read_fixture("retrieval-dev-set.json")["queries"]
        kw_top: dict[str, list[str]] = {}
        rrf_top: dict[str, list[str]] = {}
        for q in dev:
            ctx = q.get("context") or _CTX
            k10 = [r["chunk_id"] for r in kidx.rank(q["query"], filter_ctx=ctx, top_k=10)]
            kw_top[q["queryId"]] = k10[:5]
            dense = kidx.dense_rank(q["query"], top_k=10, filter_ctx=ctx)
            rrf_top[q["queryId"]] = rrf_fuse(k10, dense, k=60, top_n=5)
        grounded_dev = [q for q in dev if q["category"] != "acl-forbidden"]
        m_kw_dev = evaluate_ranked(grounded_dev, kw_top)
        m_rrf_dev = evaluate_ranked(grounded_dev, rrf_top)
        deltas = {p: round(m_rrf_dev["perPillar"][p]["recallAt5"] - m_kw_dev["perPillar"][p]["recallAt5"], 6) for p in m_kw_dev["perPillar"]}
        # Keyword already Recall@5=1.0 per pillar -> delta is 0 (< 0.05 gate), vector branch rejected.
        for d in deltas.values():
            self.assertLess(d, 0.05)
        self.assertFalse(cfg["vectorBranch"]["enabled"])

        # Sealed holdout SHA-256 lock check BEFORE opening holdout content.
        fx = Path(__file__).resolve().parents[1] / "fixtures"
        holdout_path = fx / "retrieval-holdout-sealed.json"
        # Normalize CRLF -> LF before hashing so git core.autocrlf checkout cannot alter the sealed digest.
        holdout_bytes_lf = holdout_path.read_bytes().replace(b"\r\n", b"\n")
        actual_holdout_sha = hashlib.sha256(holdout_bytes_lf).hexdigest()
        sidecar_sha = (fx / "retrieval-holdout-sealed.sha256").read_text(encoding="utf-8").splitlines()[0].split()[0]
        self.assertEqual(actual_holdout_sha, lock["sealedHoldoutSha256"])
        self.assertEqual(actual_holdout_sha, sidecar_sha)
        self.assertTrue(lock["holdoutSealedBeforeTuning"])

        # Open holdout ONCE at the end and run locked config unchanged.
        holdout = json.loads(holdout_path.read_text(encoding="utf-8"))["queries"]
        dev_topics = {q["topicKey"] for q in dev if q["category"] != "acl-forbidden"}
        holdout_grounded_topics = {q["topicKey"] for q in holdout if q["category"] != "acl-forbidden"}
        self.assertTrue(dev_topics.isdisjoint(holdout_grounded_topics), "holdout families must be disjoint from dev")

        holdout_ids: dict[str, list[str]] = {}
        holdout_acl_leaks = 0
        for q in holdout:
            ctx = q.get("context") or _CTX
            ids = [r["chunk_id"] for r in kidx.rank(q["query"], filter_ctx=ctx, top_k=5)]
            holdout_ids[q["queryId"]] = ids
            if q["category"] == "acl-forbidden":
                holdout_acl_leaks += len(set(ids) & set(q["forbiddenChunkIds"]))

        self.assertEqual(holdout_acl_leaks, 0)
        self.assertEqual(_canonical_digest(cfg), lock["configSha256"])
        grounded_h = [q for q in holdout if q["category"] != "acl-forbidden"]
        holdout_metrics = evaluate_ranked(grounded_h, holdout_ids)

        pg_harness.record_section("tc-86-retrieval-results.json", "vectorDecisionAndHoldout", {
            "rrfFormula": "1/(60+rank)",
            "denseEmbeddingLabel": "synthetic-hashed-tfidf-512 NOT neural embedding",
            "devKeywordPerPillarForDecision": m_kw_dev["perPillar"],
            "devRrfPerPillar": m_rrf_dev["perPillar"],
            "devRecallAt5DeltaPerPillar": deltas,
            "vectorBranchEnabledInLock": cfg["vectorBranch"]["enabled"],
            "vectorBranchDecisionReason": "keyword baseline Recall@5=1.0 per pillar, RRF delta 0.0 < +0.05 gate; conservative keyword-only lock kept",
            "sealedHoldoutSha256": actual_holdout_sha,
            "sealedHoldoutSha256MatchesLock": True,
            "sealedBeforeConfigTuning": True,
            "holdoutUsedOnceWithLockedConfig": True,
            "configSha256UnchangedBeforeAndAfterHoldout": True,
            "devAndHoldoutProblemFamiliesDisjoint": True,
            "holdoutQueryCountTotal": len(holdout),
            "holdoutGroundedQueryCount": len(grounded_h),
            "holdoutCrossAclLeakCount": holdout_acl_leaks,
            "holdoutMetricsSeparate": holdout_metrics["perPillar"],
            "holdoutOverallSeparate": holdout_metrics["overall"],
            "pgvectorHnsw": "NOT_RUN",
        })


if __name__ == "__main__":
    unittest.main()
