from __future__ import annotations

import math
import sys
import unittest
from pathlib import Path

_SRC = str(Path(__file__).resolve().parents[1] / "src")
if _SRC not in sys.path:
    sys.path.insert(0, _SRC)

from codenavi_tutor_index.retrieval import KeywordIndex, extract_exact_tokens


class RetrievalRegressionTests(unittest.TestCase):
    def test_extract_exact_tokens_normalizes_sql_function_case(self):
        tokens = extract_exact_tokens("Use count(*), sum(amount), and Avg(score) with COUNT(id).")
        self.assertIn("COUNT(*)", tokens)
        self.assertIn("SUM(amount)", tokens)
        self.assertIn("AVG(score)", tokens)
        self.assertIn("COUNT(id)", tokens)
        self.assertNotIn("count(*)", tokens)

    def test_bm25_uses_matching_diacritic_doc_lengths(self):
        chunks = [
            {"chunk_id": "c1", "revision": 1, "source_id": "s1", "content_norm": "tổng_tiền_tố ___ ___ ___ ___ ___ ___"},
            {"chunk_id": "c2", "revision": 1, "source_id": "s2", "content_norm": "tổng x y z a b c d e f"},
        ]
        idx = KeywordIndex(chunks)
        # Folded tokens differ in length from diacritic tokens because underscores split in diacritic_word_tokens.
        self.assertNotEqual(len(idx._fold_tokens[0]), len(idx._diac_tokens[0]))
        actual = idx._bm25(["tổng"], idx._dtf, idx._avg_d, idx._df_d, idx._diac_lens)
        k1 = float(idx.config["k1"])
        b = float(idx.config["b"])
        idf = math.log(1.0 + (idx._N - idx._df_d["tổng"] + 0.5) / (idx._df_d["tổng"] + 0.5))
        expected_c1 = idf * 1 * (k1 + 1.0) / (1 + k1 * (1.0 - b + b * (len(idx._diac_tokens[0]) / idx._avg_d)))
        self.assertAlmostEqual(actual[0], expected_c1, places=9)
        self.assertNotEqual(idx._bm25(["tổng"], idx._dtf, idx._avg_d, idx._df_d, idx._diac_lens)[0],
                            idx._bm25(["tổng"], idx._dtf, idx._avg_d, idx._df_d, idx._fold_lens)[0])


if __name__ == "__main__":
    unittest.main()
