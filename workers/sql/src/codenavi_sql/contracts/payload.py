"""Versioned, strict internal contracts shared with the native Hydro adapter.

No caller may select an engine command, local artifact path, credential, or verdict.
"""
from __future__ import annotations

from dataclasses import dataclass, fields
from decimal import Decimal, InvalidOperation
import hashlib
import json
import re
from typing import Any, Literal

from .errors import ConfigurationError

SEMANTIC_TYPES = {"integer", "decimal", "float", "boolean", "text", "date", "timestamp", "instant"}
IDENTIFIER = re.compile(r"[a-z][a-z0-9_]{0,62}\Z")


def strict_keys(value: Any, allowed: set[str], required: set[str] | None = None) -> dict:
    if not isinstance(value, dict) or set(value) - allowed or (required or set()) - set(value):
        raise ConfigurationError("INVALID_CONTRACT")
    return value


def bounded_int(value: Any, minimum: int, maximum: int, code: str = "INVALID_LIMIT") -> int:
    if type(value) is not int or not minimum <= value <= maximum:
        raise ConfigurationError(code)
    return value


def text(value: Any, maximum: int = 200, *, nonempty: bool = True) -> str:
    if not isinstance(value, str) or (nonempty and not value):
        raise ConfigurationError("INVALID_CONTRACT")
    try:
        size = len(value.encode("utf-8"))
    except UnicodeError:
        raise ConfigurationError("INVALID_CONTRACT") from None
    if size > maximum:
        raise ConfigurationError("INVALID_CONTRACT")
    return value


@dataclass(frozen=True)
class Limits:
    total_ms: int = 120_000
    max_source_bytes: int = 65_536
    max_ast_nodes: int = 20_000
    max_ast_depth: int = 128
    parse_ms: int = 1_000
    query_ms: int = 2_000
    lock_ms: int = 250
    prepare_ms: int = 20_000
    compare_ms: int = 2_000
    max_rows: int = 10_000
    max_bytes: int = 8 * 1024 * 1024
    max_cell_bytes: int = 65_536
    preview_bytes: int = 65_536
    max_feedback_bytes: int = 262_144
    preview_rows: int = 50
    preview_cell_bytes: int = 512
    max_tolerant_rows: int = 200
    max_match_checks: int = 100_000

    @classmethod
    def parse(cls, value: Any) -> "Limits":
        data = strict_keys(value, {f.name for f in fields(cls)})
        ceilings = cls()
        kwargs = {key: bounded_int(val, 1, getattr(ceilings, key)) for key, val in data.items()}
        result = cls(**kwargs)
        if result.max_cell_bytes > result.max_bytes or result.preview_rows > result.max_rows:
            raise ConfigurationError("INVALID_LIMIT")
        return result


@dataclass(frozen=True)
class Column:
    name: str
    type: str
    nullable: bool = True

    @classmethod
    def parse(cls, value: Any) -> "Column":
        data = strict_keys(value, {"name", "type", "nullable"}, {"name", "type"})
        name = text(data["name"], 256)
        if not isinstance(data["type"], str) or data["type"] not in SEMANTIC_TYPES or type(data.get("nullable", True)) is not bool:
            raise ConfigurationError("UNSUPPORTED_COLUMN_TYPE")
        return cls(name, data["type"], data.get("nullable", True))

    def wire(self) -> dict:
        return {"name": self.name, "type": self.type, "nullable": self.nullable}


@dataclass(frozen=True)
class TieKey:
    index: int
    direction: Literal["asc", "desc"] = "asc"
    nulls: Literal["first", "last"] = "last"


@dataclass(frozen=True)
class Comparison:
    mode: str = "bag"
    check_column_names: bool = False
    match_columns_by_name: bool = False
    absolute_tolerance: Decimal = Decimal(0)
    relative_tolerance: Decimal = Decimal(0)
    tie_keys: tuple[TieKey, ...] = ()

    @classmethod
    def parse(cls, value: Any, columns: tuple[Column, ...]) -> "Comparison":
        data = strict_keys(value, {"mode", "checkColumnNames", "matchColumnsByName", "absoluteTolerance", "relativeTolerance", "tieKeys"})
        mode = data.get("mode", "bag")
        if not isinstance(mode, str) or mode not in {"bag", "ordered", "ordered_with_ties"}:
            raise ConfigurationError("INVALID_COMPARISON")
        flags = [data.get("checkColumnNames", False), data.get("matchColumnsByName", False)]
        if any(type(flag) is not bool for flag in flags):
            raise ConfigurationError("INVALID_COMPARISON")
        if flags[1] and len({c.name for c in columns}) != len(columns):
            raise ConfigurationError("DUPLICATE_COLUMN_NAME")
        tolerances = []
        for key in ("absoluteTolerance", "relativeTolerance"):
            raw = data.get(key, "0")
            if not isinstance(raw, str) or len(raw) > 64:
                raise ConfigurationError("INVALID_TOLERANCE")
            try:
                number = Decimal(raw)
            except InvalidOperation as exc:
                raise ConfigurationError("INVALID_TOLERANCE") from exc
            if not number.is_finite() or not Decimal(0) <= number <= Decimal(1):
                raise ConfigurationError("INVALID_TOLERANCE")
            tolerances.append(number)
        keys = []
        raw_keys = data.get("tieKeys", [])
        if not isinstance(raw_keys, list) or len(raw_keys) > len(columns):
            raise ConfigurationError("INVALID_TIE_KEYS")
        for raw in raw_keys:
            item = strict_keys(raw, {"index", "direction", "nulls"}, {"index", "direction", "nulls"})
            index = bounded_int(item["index"], 0, len(columns)-1, "INVALID_TIE_KEYS")
            if not isinstance(item["direction"], str) or not isinstance(item["nulls"], str) or item["direction"] not in {"asc", "desc"} or item["nulls"] not in {"first", "last"}:
                raise ConfigurationError("INVALID_TIE_KEYS")
            if columns[index].type == "float":
                raise ConfigurationError("FLOAT_TIE_KEY_UNSUPPORTED")
            keys.append(TieKey(**item))
        if len({k.index for k in keys}) != len(keys) or bool(keys) != (mode == "ordered_with_ties"):
            raise ConfigurationError("INVALID_TIE_KEYS")
        return cls(mode, *flags, *tolerances, tuple(keys))


@dataclass(frozen=True)
class SqlSpec:
    dialect: str
    tables: tuple[str, ...]
    columns: tuple[Column, ...]
    comparison: Comparison
    limits: Limits

    @classmethod
    def parse(cls, value: Any) -> "SqlSpec":
        data = strict_keys(value, {"dialect", "tables", "columns", "comparison", "limits"}, {"dialect", "tables", "columns"})
        if not isinstance(data["dialect"], str) or data["dialect"] not in {"postgresql", "mysql"}:
            raise ConfigurationError("UNSUPPORTED_DIALECT")
        tables = data["tables"]
        if not isinstance(tables, list) or not 1 <= len(tables) <= 64 or any(not isinstance(t, str) or not IDENTIFIER.fullmatch(t) for t in tables) or len(set(tables)) != len(tables):
            raise ConfigurationError("INVALID_TABLES")
        if not isinstance(data["columns"], list) or not 1 <= len(data["columns"]) <= 64:
            raise ConfigurationError("INVALID_COLUMNS")
        columns = tuple(Column.parse(c) for c in data["columns"])
        return cls(data["dialect"], tuple(tables), columns, Comparison.parse(data.get("comparison", {}), columns), Limits.parse(data.get("limits", {})))


def dataset_digest(datasets: list[dict]) -> str:
    """Digest binds fixtures, expected rows, visibility and order, not mutable source."""
    return "sha256:" + hashlib.sha256(json.dumps(datasets, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()).hexdigest()
