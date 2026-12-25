"""Trusted full-result comparison, with exact bags and bounded perfect matching."""
from __future__ import annotations

from collections import Counter, defaultdict
from dataclasses import dataclass
from decimal import Decimal, localcontext
from time import monotonic

from ..contracts.codec import Cell, Table
from ..contracts.payload import Comparison, Limits
from ..contracts.errors import ConfigurationError


@dataclass(frozen=True)
class ComparisonResult:
    equal: bool
    reason_code: str


class Budget:
    def __init__(self, limits: Limits) -> None:
        self.deadline = monotonic() + limits.compare_ms / 1000
        self.checks = 0
        self.max_checks = limits.max_match_checks

    def check(self, *, match: bool = False) -> None:
        if match:
            self.checks += 1
        if self.checks > self.max_checks or monotonic() > self.deadline:
            raise ConfigurationError("COMPARATOR_BUDGET_EXCEEDED")


def cell_equal(left: Cell, right: Cell, policy: Comparison) -> bool:
    if left[0] != right[0]:
        return False
    if left[0] != "float":
        return left == right
    with localcontext() as ctx:
        ctx.prec = 4096
        a, b = left[1], right[1]
        return abs(a-b) <= max(policy.absolute_tolerance, policy.relative_tolerance * max(abs(a), abs(b)))


def row_equal(left: tuple, right: tuple, policy: Comparison) -> bool:
    return all(cell_equal(a, b, policy) for a, b in zip(left, right))


def bag_equal(expected: tuple, actual: tuple, policy: Comparison, limits: Limits, budget: Budget) -> bool:
    budget.check()
    if len(expected) != len(actual):
        return False
    if not (policy.absolute_tolerance or policy.relative_tolerance):
        return Counter(expected) == Counter(actual)
    if len(expected) > limits.max_tolerant_rows:
        raise ConfigurationError("TOLERANT_MATCHING_LIMIT")
    if not expected:
        return True
    exact_indices = [i for i, cell in enumerate(expected[0]) if cell[0] != "float"]
    # NULL in a float column may change kind between rows. Do not partition on it.
    exact_indices = [i for i in exact_indices if all(r[i][0] != "float" for r in expected + actual)]
    right_buckets: dict[tuple, list[int]] = defaultdict(list)
    for j, row in enumerate(actual):
        right_buckets[tuple(row[i] for i in exact_indices)].append(j)
    edges = []
    for left in expected:
        adjacent = []
        for j in right_buckets[tuple(left[i] for i in exact_indices)]:
            budget.check(match=True)
            if row_equal(left, actual[j], policy):
                adjacent.append(j)
        if not adjacent:
            return False
        edges.append(adjacent)
    # Augmenting paths (bounded N<=200). This is complete bipartite matching,
    # unlike sorting or greedy matching, which can reject valid tolerant bags.
    owner: dict[int, int] = {}
    def augment(start: int) -> bool:
        queue = [start]
        visited_left = {start}
        via: dict[int, tuple[int, int]] = {}
        for left in queue:
            budget.check()
            for right in edges[left]:
                if right not in owner:
                    owner[right] = left
                    while left != start:
                        previous_left, previous_right = via[left]
                        owner[previous_right] = previous_left
                        left = previous_left
                    return True
                previous = owner[right]
                if previous not in visited_left:
                    visited_left.add(previous)
                    via[previous] = (left, right)
                    queue.append(previous)
        return False
    return all(augment(i) for i in range(len(expected)))


def _key(row: tuple, policy: Comparison) -> tuple:
    return tuple(row[key.index] for key in policy.tie_keys)


def _key_compare(left: tuple, right: tuple, policy: Comparison) -> int:
    for a, b, rule in zip(left, right, policy.tie_keys):
        if a == b:
            continue
        if a[0] == "null" or b[0] == "null":
            return (-1 if a[0] == "null" else 1) * (1 if rule.nulls == "first" else -1)
        if a[0] != b[0]:
            raise ConfigurationError("INVALID_TIE_TYPES")
        result = -1 if a[1] < b[1] else 1
        return result if rule.direction == "asc" else -result
    return 0


def _groups(rows: tuple, policy: Comparison, *, oracle: bool = False) -> list:
    result: list = []
    for row in rows:
        key = _key(row, policy)
        if not result or result[-1][0] != key:
            if result and _key_compare(result[-1][0], key, policy) >= 0:
                if oracle:
                    raise ConfigurationError("INVALID_ORACLE_ORDER")
                return []
            result.append((key, [row]))
        else:
            result[-1][1].append(row)
    return result


def compare(expected: Table, actual: Table, policy: Comparison, limits: Limits) -> ComparisonResult:
    budget = Budget(limits)
    if len(expected.columns) != len(actual.columns):
        return ComparisonResult(False, "COLUMN_COUNT_MISMATCH")
    if policy.match_columns_by_name:
        names = [c.name for c in actual.columns]
        target = [c.name for c in expected.columns]
        if len(set(names)) != len(names) or len(set(target)) != len(target) or set(names) != set(target):
            return ComparisonResult(False, "COLUMN_NAME_MISMATCH")
        order = [names.index(name) for name in target]
        actual = Table(tuple(actual.columns[i] for i in order), tuple(tuple(r[i] for i in order) for r in actual.rows), actual.byte_count)
    if any(a.type != b.type for a, b in zip(expected.columns, actual.columns)):
        return ComparisonResult(False, "COLUMN_TYPE_MISMATCH")
    if policy.check_column_names and any(a.name != b.name for a, b in zip(expected.columns, actual.columns)):
        return ComparisonResult(False, "COLUMN_NAME_MISMATCH")
    if len(expected.rows) != len(actual.rows):
        return ComparisonResult(False, "ROW_COUNT_MISMATCH")
    if policy.mode == "ordered":
        equal = True
        for a, b in zip(expected.rows, actual.rows):
            budget.check()
            if not row_equal(a, b, policy):
                equal = False
                break
    elif policy.mode == "ordered_with_ties":
        eg = _groups(expected.rows, policy, oracle=True)
        ag = _groups(actual.rows, policy)
        equal = len(eg) == len(ag)
        if equal:
            equal = all(a[0] == b[0] and bag_equal(tuple(a[1]), tuple(b[1]), policy, limits, budget) for a, b in zip(eg, ag))
    else:
        equal = bag_equal(expected.rows, actual.rows, policy, limits, budget)
    budget.check()
    return ComparisonResult(equal, "ACCEPTED" if equal else "RESULT_MISMATCH")
