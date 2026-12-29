"""Phase 86 Vietnamese keyword/hybrid retrieval, folding, tokens, metrics.

Pure Python BM25-style + exact-token + trigram scoring mirrors the PostgreSQL 17
keyword configuration (tsvector simple + unaccent tsvector + exact_tokens[] + pg_trgm).
"""

from __future__ import annotations

import hashlib
import math
import re
import unicodedata
from collections import Counter
from typing import Any, Mapping

_EXACT_COMPLEXITY = re.compile(r"O\(\s*[^()\n]{1,30}\s*\)")
_EXACT_SQL_FN = re.compile(r"\b(?:COUNT|SUM|AVG|MIN|MAX)\s*\(\s*(?:\*|[A-Za-z_][A-Za-z0-9_.]*)\s*\)", re.IGNORECASE)
_EXACT_QUALIFIED = re.compile(r"\b[A-Za-z_][A-Za-z0-9_]*(?:::[A-Za-z_][A-Za-z0-9_]*)+\b")
_EXACT_ERR = re.compile(r"\bERR_[A-Z0-9_]+\b")
_EXACT_IDENT = re.compile(r"\b[a-zA-Z][a-zA-Z0-9]*_[a-zA-Z0-9_]+\b")
_SQLSTATE_RE = re.compile(r"\b(?:23505|23503|22001|42601|40001|23502)\b")


def fold_vietnamese(text: str) -> str:
    """NFD strip combining marks + đ->d (matches PostgreSQL public.unaccent for Vietnamese)."""
    decomposed = unicodedata.normalize("NFD", text)
    stripped = "".join(ch for ch in decomposed if unicodedata.combining(ch) == 0)
    return stripped.replace("đ", "d").replace("Đ", "D")


def normalize_folded(text: str) -> str:
    return fold_vietnamese(text).lower()


def extract_exact_tokens(text: str) -> list[str]:
    found: set[str] = set()
    for rx in (_EXACT_COMPLEXITY, _EXACT_SQL_FN, _EXACT_QUALIFIED, _EXACT_ERR, _EXACT_IDENT, _SQLSTATE_RE):
        for m in rx.finditer(text):
            tok = re.sub(r"\s+", " ", m.group(0).strip())
            if rx is _EXACT_COMPLEXITY:
                tok = "O(" + re.sub(r"\s+", " ", tok[2:-1]).strip() + ")"
            if rx is _EXACT_SQL_FN:
                tok = re.sub(r"^(count|sum|avg|min|max)", lambda m: m.group(1).upper(), tok, flags=re.IGNORECASE)
            found.add(tok)
    return sorted(found)


def folded_word_tokens(text: str) -> list[str]:
    return re.findall(r"[0-9a-z_]+", normalize_folded(text))


def diacritic_word_tokens(text: str) -> list[str]:
    return re.findall(r"[^\W_]+", text.lower(), flags=re.UNICODE)


def trigram_similarity(a: str, b: str) -> float:
    if not a or not b:
        return 0.0
    ta = {a[i : i + 3] for i in range(max(1, len(a) - 2))} if len(a) >= 3 else {a}
    tb = {b[i : i + 3] for i in range(max(1, len(b) - 2))} if len(b) >= 3 else {b}
    union = len(ta | tb)
    return len(ta & tb) / union if union else 0.0


def tfidf_embed(text: str, dim: int = 512) -> list[float]:
    """Deterministic synthetic hashed-token TF-IDF vector (NOT a neural embedding)."""
    counts = Counter(folded_word_tokens(text))
    vec = [0.0] * dim
    for tok, tf in counts.items():
        h = int.from_bytes(hashlib.sha256(tok.encode("utf-8")).digest()[:8], "big")
        bucket = h % dim
        sign = 1.0 if ((h >> 32) & 1) == 0 else -1.0
        vec[bucket] += sign * (1.0 + math.log(tf))
    norm = math.sqrt(sum(v * v for v in vec)) or 1.0
    return [v / norm for v in vec]


DEFAULT_CONFIG: dict[str, Any] = {
    "name": "keyword-dual-fts-exact-trgm-v1",
    "k1": 1.5,
    "b": 0.75,
    "foldedWeight": 1.0,
    "diacriticWeight": 0.5,
    "exactTokenBonus": 25.0,
    "trigramWeight": 1.5,
    "phraseBonus": 4.0,
    "synonyms": {},
    "vectorBranch": {
        "enabled": False,
        "rrfK": 60,
        "embeddingModel": "synthetic-hashed-tfidf-512 NOT neural embedding",
        "pgvectorHnsw": "NOT_RUN",
    },
}


class KeywordIndex:
    def __init__(self, chunks: list[dict[str, Any]], config: Mapping[str, Any] | None = None):
        self.chunks = list(chunks)
        self.config = {**DEFAULT_CONFIG, **(config or {})}
        self._fold_tokens = [folded_word_tokens(c["content_norm"]) for c in self.chunks]
        self._diac_tokens = [diacritic_word_tokens(c["content_norm"]) for c in self.chunks]
        self._exact = [set(extract_exact_tokens(c["content_norm"])) for c in self.chunks]
        self._fold_text = [normalize_folded(c["content_norm"]) for c in self.chunks]
        self._tf = [Counter(toks) for toks in self._fold_tokens]
        self._dtf = [Counter(toks) for toks in self._diac_tokens]
        n = max(1, len(self.chunks))
        df_f: Counter = Counter()
        df_d: Counter = Counter()
        for toks in self._fold_tokens:
            df_f.update(set(toks))
        for toks in self._diac_tokens:
            df_d.update(set(toks))
        self._df_f = df_f
        self._df_d = df_d
        self._fold_lens = [len(toks) for toks in self._fold_tokens]
        self._diac_lens = [len(toks) for toks in self._diac_tokens]
        self._avg_f = sum(self._fold_lens) / n or 1.0
        self._avg_d = sum(self._diac_lens) / n or 1.0
        self._N = n
        self._dense = [tfidf_embed(c["content_norm"]) for c in self.chunks]

    def _bm25(
        self,
        qtokens: list[str],
        tf_list: list[Counter],
        avgdl: float,
        df_map: Counter,
        doc_lengths: list[int] | None = None,
    ) -> list[float]:
        k1 = float(self.config["k1"])
        b = float(self.config["b"])
        qtf = Counter(qtokens)
        scores = [0.0] * len(self.chunks)
        for tok, qcount in qtf.items():
            df = df_map.get(tok, 0)
            if df == 0:
                continue
            idf = math.log(1.0 + (self._N - df + 0.5) / (df + 0.5))
            for i, tf in enumerate(tf_list):
                f = tf.get(tok, 0)
                if f:
                    dl = doc_lengths[i] if doc_lengths is not None else len(self._fold_tokens[i])
                    denom = f + k1 * (1.0 - b + b * (dl / avgdl))
                    scores[i] += (idf * f * (k1 + 1.0) / denom) * (1.0 + math.log(qcount))
        return scores

    def score_all(self, query: str) -> list[float]:
        syn = self.config.get("synonyms") or {}
        q_fold_toks = folded_word_tokens(query)
        expanded_fold: list[str] = []
        syn_weights: dict[str, float] = {}
        for t in q_fold_toks:
            expanded_fold.append(t)
            syn_weights[t] = 1.0
            for s in syn.get(t, []):
                for st in folded_word_tokens(s):
                    expanded_fold.append(st)
                    syn_weights[st] = max(syn_weights.get(st, 0.0), 0.6)

        # Base BM25 on non-expanded tokens, plus 0.6-weighted BM25 on synonym additions.
        base_toks = [t for t in q_fold_toks]
        f_scores = self._bm25(base_toks, self._tf, self._avg_f, self._df_f, self._fold_lens)
        extra_toks = list({t for t in expanded_fold if t not in set(base_toks)})
        if extra_toks:
            extra_scores = self._bm25(extra_toks, self._tf, self._avg_f, self._df_f, self._fold_lens)
            f_scores = [a + 0.6 * b for a, b in zip(f_scores, extra_scores)]

        q_diac_toks = diacritic_word_tokens(query)
        d_scores = self._bm25(q_diac_toks, self._dtf, self._avg_d, self._df_d, self._diac_lens) if any(fold_vietnamese(c) != c for c in q_diac_toks) else [0.0] * len(self.chunks)

        q_exact = set(extract_exact_tokens(query))
        q_fold_str = normalize_folded(query).strip()

        scores = []
        for i in range(len(self.chunks)):
            s = (
                float(self.config["foldedWeight"]) * f_scores[i]
                + float(self.config["diacriticWeight"]) * d_scores[i]
            )
            if q_exact:
                hit = q_exact & self._exact[i]
                if hit:
                    s += float(self.config["exactTokenBonus"]) * len(hit)
            if q_fold_str and len(q_fold_str) >= 3:
                s += float(self.config["trigramWeight"]) * trigram_similarity(q_fold_str, self._fold_text[i])
                if len(q_fold_str) >= 10 and q_fold_str in self._fold_text[i]:
                    s += float(self.config["phraseBonus"])
            scores.append(s)
        return scores

    @staticmethod
    def passes_gate1(chunk: Mapping[str, Any], filter_ctx: Mapping[str, Any] | None) -> bool:
        if filter_ctx is None:
            return True
        for key in ("domainId", "aclScope", "revocationEpoch", "notHidden"):
            if key not in filter_ctx or filter_ctx[key] is None:
                return False
        if chunk.get("domain_id") != filter_ctx["domainId"]:
            return False
        if chunk.get("acl_scope") != filter_ctx["aclScope"]:
            return False
        if int(chunk.get("revocation_epoch", 0)) > int(filter_ctx["revocationEpoch"]):
            return False
        if bool(chunk.get("not_hidden", True)) is not bool(filter_ctx["notHidden"]):
            return False
        return True

    def rank(
        self,
        query: str,
        filter_ctx: Mapping[str, Any] | None = None,
        excluded_source_ids: set[str] | None = None,
        top_k: int | None = 5,
    ) -> list[dict[str, Any]]:
        scores = self.score_all(query)
        excluded_source_ids = excluded_source_ids or set()
        ranked: list[tuple[float, str, int, int]] = []
        for i, ch in enumerate(self.chunks):
            if ch["source_id"] in excluded_source_ids:
                continue
            if not self.passes_gate1(ch, filter_ctx):
                continue
            ranked.append((scores[i], ch["chunk_id"], ch["revision"], i))

        # Dedup by (chunkId, revision), stable deterministic tie-break by chunkId.
        seen: set[tuple[str, int]] = set()
        dedup: list[tuple[float, str, int, int]] = []
        for item in sorted(ranked, key=lambda x: (-x[0], x[1], x[2])):
            key = (item[1], item[2])
            if key in seen:
                continue
            seen.add(key)
            dedup.append(item)
        if top_k is not None:
            dedup = dedup[:top_k]
        return [
            {"chunk_id": cid, "score": round(sc, 6), "revision": rev, "source_id": self.chunks[idx]["source_id"]}
            for sc, cid, rev, idx in dedup
        ]

    def dense_rank(self, query: str, top_k: int = 20, filter_ctx: Mapping[str, Any] | None = None) -> list[str]:
        qv = tfidf_embed(query)
        sims = []
        for i, ch in enumerate(self.chunks):
            if not self.passes_gate1(ch, filter_ctx):
                continue
            dot = sum(a * b for a, b in zip(qv, self._dense[i]))
            sims.append((dot, ch["chunk_id"]))
        sims.sort(key=lambda x: (-x[0], x[1]))
        return [cid for _, cid in sims[:top_k]]


def rrf_fuse(
    keyword_ids: list[str],
    dense_ids: list[str],
    k: int = 60,
    top_n: int | None = 5,
) -> list[str]:
    scores: dict[str, float] = {}
    for rank_idx, cid in enumerate(keyword_ids, start=1):
        scores[cid] = scores.get(cid, 0.0) + 1.0 / (k + rank_idx)
    for rank_idx, cid in enumerate(dense_ids, start=1):
        scores[cid] = scores.get(cid, 0.0) + 1.0 / (k + rank_idx)
    ordered = sorted(scores.items(), key=lambda kv: (-kv[1], kv[0]))
    ids = [cid for cid, _ in ordered]
    return ids[:top_n] if top_n is not None else ids


def recall_at_k(ranked_ids: list[str], gold_ids: list[str], k: int = 5) -> float:
    if not gold_ids:
        return 0.0
    top = set(ranked_ids[:k])
    return sum(1 for g in gold_ids if g in top) / len(gold_ids)


def reciprocal_rank(ranked_ids: list[str], gold_ids: list[str]) -> float:
    gold = set(gold_ids)
    for idx, cid in enumerate(ranked_ids, start=1):
        if cid in gold:
            return 1.0 / idx
    return 0.0


def first_gold_rank(ranked_ids: list[str], gold_ids: list[str]) -> int | None:
    gold = set(gold_ids)
    for idx, cid in enumerate(ranked_ids, start=1):
        if cid in gold:
            return idx
    return None


def aggregate_metrics(rows: list[dict[str, Any]]) -> dict[str, Any]:
    if not rows:
        return {"count": 0, "recallAt5": 0.0, "mrr": 0.0}
    n = len(rows)
    return {
        "count": n,
        "recallAt5": round(sum(r["recallAt5"] for r in rows) / n, 6),
        "mrr": round(sum(r["rr"] for r in rows) / n, 6),
    }


def evaluate_ranked(
    queries: list[dict[str, Any]],
    ranked_by_qid: Mapping[str, list[str]],
) -> dict[str, Any]:
    per_pillar: dict[str, list[dict[str, Any]]] = {}
    rows_all = []
    per_query = []
    for q in queries:
        ranked = list(ranked_by_qid.get(q["queryId"], []))
        r5 = recall_at_k(ranked, q["goldChunkIds"], 5)
        rr = reciprocal_rank(ranked, q["goldChunkIds"])
        row = {"queryId": q["queryId"], "recallAt5": r5, "rr": rr}
        rows_all.append(row)
        per_pillar.setdefault(q["pillar"], []).append(row)
        per_query.append({"queryId": q["queryId"], "pillar": q["pillar"], "category": q.get("category"), "top5": ranked[:5], "ranksFound": [rank for rank in (first_gold_rank(ranked, q["goldChunkIds"]),) if rank is not None]})
    by_p = {p: aggregate_metrics(rs) for p, rs in sorted(per_pillar.items())}
    return {"overall": aggregate_metrics(rows_all), "perPillar": by_p, "perQuery": per_query}
