from decimal import Decimal
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'workers/sql/src'))
from codenavi_sql.contracts.codec import collect, parse_table, driver_cell
from codenavi_sql.grading.comparator import compare
from codenavi_sql.contracts.payload import Column, Comparison, Limits, TieKey
from codenavi_sql.contracts.errors import JudgeError, ConfigurationError, OutputLimit

L = Limits()

def table(values, kind="integer", name="value"):
    return collect((Column(name, kind),), [[{"type": "null"} if v is None else {"type": kind, "value": v if kind in {"text", "boolean"} else str(v)}] for v in values], L)

class ComparatorTests(unittest.TestCase):
    def test_numeric_wire_values_respect_cell_byte_limit(self):
        for kind in ("integer", "decimal", "float"):
            with self.subTest(kind=kind):
                columns = (Column("v", kind),)
                limits = Limits(max_cell_bytes=3)
                collect(columns, [[{"type": kind, "value": "123"}]], limits)
                with self.assertRaises(OutputLimit):
                    collect(columns, [[{"type": kind, "value": "1234"}]], limits)

    def test_bigint_does_not_round(self):
        self.assertFalse(compare(table([2**60]), table([2**60+1]), Comparison(), L).equal)

    def test_decimal_not_rounded(self):
        self.assertFalse(compare(table(["1.000000000000000000000000000001"], "decimal"), table(["1.000000000000000000000000000002"], "decimal"), Comparison(), L).equal)

    def test_decimal_scales_equal(self):
        self.assertTrue(compare(table(["1.0"], "decimal"), table(["1.00"], "decimal"), Comparison(), L).equal)

    def test_duplicates_are_counted(self):
        self.assertFalse(compare(table([1, 1, 2]), table([1, 2, 2]), Comparison(), L).equal)

    def test_bag_permutation(self):
        self.assertTrue(compare(table([1, 1, 2]), table([2, 1, 1]), Comparison(), L).equal)

    def test_ordered_permutation(self):
        self.assertFalse(compare(table([1, 2]), table([2, 1]), Comparison(mode="ordered"), L).equal)

    def test_null_not_text(self):
        self.assertFalse(compare(table([None], "text"), table(["NULL"], "text"), Comparison(), L).equal)

    def test_null_not_zero(self):
        self.assertFalse(compare(table([None]), table([0]), Comparison(), L).equal)

    def test_null_not_false(self):
        self.assertFalse(compare(table([None], "boolean"), table([False], "boolean"), Comparison(), L).equal)

    def test_text_preserves_whitespace_and_case(self):
        for value in ["A", " a", "a ", "a\n"]:
            self.assertFalse(compare(table(["a"], "text"), table([value], "text"), Comparison(), L).equal)

    def test_unicode_not_normalized(self):
        self.assertFalse(compare(table(["é"], "text"), table(["e\u0301"], "text"), Comparison(), L).equal)

    def test_empty_still_checks_column_count(self):
        actual = collect((Column("a", "integer"), Column("b", "integer")), [], L)
        self.assertEqual(compare(table([]), actual, Comparison(), L).reason_code, "COLUMN_COUNT_MISMATCH")

    def test_empty_still_checks_column_type(self):
        self.assertFalse(compare(table([]), table([], "text"), Comparison(), L).equal)

    def test_alias_optional(self):
        self.assertTrue(compare(table([1], name="a"), table([1], name="b"), Comparison(), L).equal)

    def test_alias_required(self):
        self.assertFalse(compare(table([1], name="a"), table([1], name="b"), Comparison(check_column_names=True), L).equal)

    def test_duplicate_aliases_preserved(self):
        columns = (Column("v", "integer"), Column("v", "integer"))
        left = collect(columns, [[{"type": "integer", "value": "1"}, {"type": "integer", "value": "2"}]], L)
        right = collect(columns, [[{"type": "integer", "value": "2"}, {"type": "integer", "value": "2"}]], L)
        self.assertFalse(compare(left, right, Comparison(), L).equal)

    def test_named_mapping_requires_unique_columns(self):
        columns = (Column("v", "integer"), Column("v", "integer"))
        with self.assertRaises(ConfigurationError):
            Comparison.parse({"matchColumnsByName": True}, columns)

    def test_full_result_after_preview(self):
        expected = list(range(60))
        actual = expected.copy()
        actual[51] = 999
        self.assertFalse(compare(table(expected), table(actual), Comparison(), L).equal)
        self.assertTrue(table(expected).preview(L)["truncated"])

    def test_output_row_limit(self):
        with self.assertRaises(OutputLimit):
            collect((Column("v", "integer"),), [[{"type": "integer", "value": "1"}]] * 3, Limits(max_rows=2, preview_rows=1))

    def test_cell_limit(self):
        with self.assertRaises(OutputLimit):
            collect((Column("v", "text"),), [[{"type": "text", "value": "canary"}]], Limits(max_cell_bytes=2))

    def test_preview_has_independent_byte_ceiling(self):
        output = table(["x" * 500 for _ in range(50)], "text")
        preview = output.preview(Limits(preview_bytes=1024))
        self.assertTrue(preview["truncated"])
        self.assertLess(len(preview["rows"]), 50)
        self.assertEqual(len(output.rows), 50)

    def test_invalid_oracle_is_configuration_error(self):
        with self.assertRaises(ConfigurationError) as error:
            parse_table({"columns": [{"name": "v", "type": "integer"}], "rows": [[{"type": "integer", "value": "x"}]]}, L, oracle=True)
        self.assertEqual(error.exception.verdict, "SE")

    def test_tolerant_matching_not_greedy(self):
        policy = Comparison(absolute_tolerance=Decimal("0.1"))
        self.assertTrue(compare(table(["0", "0.15"], "float"), table(["0.1", "-0.1"], "float"), policy, L).equal)

    def test_tolerant_matching_needs_distinct_owners(self):
        policy = Comparison(absolute_tolerance=Decimal("0.1"))
        self.assertFalse(compare(table(["0.15", "0.15"], "float"), table(["0.1", "-0.1"], "float"), policy, L).equal)

    def test_tolerant_budget(self):
        with self.assertRaises(ConfigurationError):
            compare(table(["0"] * 201, "float"), table(["0"] * 201, "float"), Comparison(absolute_tolerance=Decimal("0.1")), L)

    def test_relative_tolerance(self):
        self.assertTrue(compare(table(["1000"], "float"), table(["1000.01"], "float"), Comparison(relative_tolerance=Decimal("0.0001")), L).equal)

    def test_nonfinite_rejected(self):
        for value in ["NaN", "Infinity", "-Infinity"]:
            with self.assertRaises(JudgeError):
                table([value], "float")

    def test_signed_zero(self):
        self.assertTrue(compare(table(["-0.0"], "float"), table(["0.0"], "float"), Comparison(), L).equal)

    def test_instant_offsets_compare_by_instant(self):
        self.assertTrue(compare(table(["2026-01-01T00:00:00+00:00"], "instant"), table(["2026-01-01T07:00:00+07:00"], "instant"), Comparison(), L).equal)

    def test_local_timestamp_rejects_timezone(self):
        with self.assertRaises(JudgeError):
            table(["2026-01-01T00:00:00+00:00"], "timestamp")

    def test_driver_never_coerces_boolean_to_integer(self):
        with self.assertRaises(JudgeError):
            driver_cell(True, "integer")

    def test_ties_group_order_and_multiplicity(self):
        columns = (Column("score", "integer"), Column("name", "text"))
        def rows(raw):
            return collect(columns, [[{"type": "integer", "value": str(a)}, {"type": "text", "value": b}] for a, b in raw], L)
        policy = Comparison(mode="ordered_with_ties", tie_keys=(TieKey(0, "desc", "last"),))
        expected = rows([(2, "a"), (2, "b"), (1, "c")])
        self.assertTrue(compare(expected, rows([(2, "b"), (2, "a"), (1, "c")]), policy, L).equal)
        self.assertFalse(compare(expected, rows([(1, "c"), (2, "a"), (2, "b")]), policy, L).equal)
        self.assertFalse(compare(expected, rows([(2, "b"), (2, "b"), (1, "c")]), policy, L).equal)

    def test_invalid_oracle_tie_order_is_configuration_error(self):
        policy = Comparison(mode="ordered_with_ties", tie_keys=(TieKey(0, "asc", "last"),))
        with self.assertRaises(ConfigurationError):
            compare(table([2, 1]), table([2, 1]), policy, L)

    def test_ties_null_position(self):
        policy = Comparison(mode="ordered_with_ties", tie_keys=(TieKey(0, "desc", "first"),))
        self.assertTrue(compare(table([None, 2, 1]), table([None, 2, 1]), policy, L).equal)
        self.assertFalse(compare(table([None, 2, 1]), table([2, 1, None]), policy, L).equal)

if __name__ == "__main__":
    unittest.main()
