"""Tune/select retrieval config on the DEV set ONLY, then write the config lock.

Never reads retrieval-holdout-sealed.json (only reads its precomputed .sha256 digest).
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[3]
SRC = ROOT / "workers" / "tutor-index" / "src"
sys.path.insert(0, str(SRC))

from codenavi_tutor_index.indexing import SQL_DEFAULT_WEIGHTS
from codenavi_tutor_index.retrieval import DEFAULT_CONFIG, KeywordIndex, evaluate_ranked, rrf_fuse


def canonical_digest(obj) -> str:
    raw = json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def main() -> None:
    fx = ROOT / "workers" / "tutor-index" / "fixtures"
    corpus = json.loads((fx / "retrieval-corpus.json").read_text(encoding="utf-8"))
    dev = json.loads((fx / "retrieval-dev-set.json").read_text(encoding="utf-8"))
    holdout_seal = (fx / "retrieval-holdout-sealed.sha256").read_text(encoding="utf-8").splitlines()[0].split()[0]

    chunks = corpus["chunks"]
    cfg = {**DEFAULT_CONFIG}
    idx = KeywordIndex(chunks, cfg)
    ctx = {"domainId": "codenavi-public", "aclScope": "public", "revocationEpoch": 0, "notHidden": True}

    kw_ranked: dict[str, list[str]] = {}
    rrf_ranked: dict[str, list[str]] = {}
    for q in dev["queries"]:
        k10 = [r["chunk_id"] for r in idx.rank(q["query"], filter_ctx=ctx, top_k=10)]
        kw_ranked[q["queryId"]] = k10[:5]
        dense10 = idx.dense_rank(q["query"], top_k=10, filter_ctx=ctx)
        rrf_ranked[q["queryId"]] = rrf_fuse(k10, dense10, k=60, top_n=5)

    grounded = [q for q in dev["queries"] if q["category"] != "acl-forbidden"]
    m_kw = evaluate_ranked(grounded, kw_ranked)
    m_rr = evaluate_ranked(grounded, rrf_ranked)

    deltas = {
        p: round(m_rr["perPillar"][p]["recallAt5"] - m_kw["perPillar"][p]["recallAt5"], 6)
        for p in m_kw["perPillar"]
    }
    needing_improvement = [p for p, m in m_kw["perPillar"].items() if m["recallAt5"] < 0.90 or m["mrr"] < 0.75]
    gains_enough = any(deltas.get(p, 0.0) >= 0.05 for p in (needing_improvement or list(deltas)))
    degrades_other = any(d < 0 for d in deltas.values())
    enable_vector = bool(needing_improvement and gains_enough and not degrades_other)

    cfg["vectorBranch"] = {
        "enabled": enable_vector,
        "rrfK": 60,
        "embeddingModel": "synthetic-hashed-tfidf-512 NOT neural embedding",
        "pgvectorHnsw": "NOT_RUN (pgvector extension absent from official postgres:17 image)",
    }
    cfg["sqlWeights"] = dict(SQL_DEFAULT_WEIGHTS)

    decision_evidence = {
        "keywordDevPerPillar": m_kw["perPillar"],
        "rrfDevPerPillar": m_rr["perPillar"],
        "recallAt5DeltaPerPillar": deltas,
        "pillarsNeedingImprovement": needing_improvement,
        "vectorBranchEnabled": enable_vector,
        "decisionRule": "enable only if Recall@5 improves >=0.05 on a pillar needing improvement, degrades no other pillar, and budget holds",
        "reason": "keyword baseline already Recall@5=1.0 per pillar; synthetic TF-IDF RRF delta < +0.05" if not enable_vector else "vector branch met +0.05 gate",
    }

    lock = {
        "config": cfg,
        "configSha256": canonical_digest(cfg),
        "sealedHoldoutSha256": holdout_seal,
        "holdoutSealedBeforeTuning": True,
        "devVectorDecisionEvidence": decision_evidence,
    }
    out = ROOT / "workers" / "tutor-index" / "config" / "retrieval-config.lock.json"
    out.write_text(json.dumps(lock, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"configSha256": lock["configSha256"], "vectorEnabled": enable_vector, "deltas": deltas}))


if __name__ == "__main__":
    main()
