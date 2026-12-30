"""Lossless SQL semantic cells and bounded positional results."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, timezone
from decimal import Decimal, InvalidOperation
import json
import math
import re
from typing import Any, Iterable

from .payload import Column, Limits, SEMANTIC_TYPES, strict_keys
from .errors import ConfigurationError, JudgeError, OutputLimit

Cell = tuple[str, Any]
_INTEGER = re.compile(r"-?(?:0|[1-9][0-9]*)\Z")
_DECIMAL = re.compile(r"-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?\Z")

CANONICAL_CSRF_ERROR_CODE = "CSRF_INVALID"
CANONICAL_CANCEL_STATE = "canceled"
CANONICAL_PROBLEM_ID_FIELD = "problemId"
CANONICAL_LIFECYCLES = frozenset({"queued", "preparing", "compiling", "running", "checking", "finished", "canceled"})


def validate_csrf_error_code(code: Any) -> str:
    if code != CANONICAL_CSRF_ERROR_CODE:
        raise ConfigurationError("LEGACY_OR_INVALID_CSRF_CODE")
    return code


def validate_cancel_state(state: Any) -> str:
    if state != CANONICAL_CANCEL_STATE:
        raise ConfigurationError("LEGACY_OR_INVALID_CANCEL_STATE")
    return state


def validate_job_wire_keys(payload: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(payload, dict) or "pid" in payload:
        raise ConfigurationError("LEGACY_OR_INVALID_JOB_WIRE_KEY")
    if "lifecycle" in payload and payload["lifecycle"] not in CANONICAL_LIFECYCLES:
        raise ConfigurationError("LEGACY_OR_INVALID_LIFECYCLE")
    return payload


def _numeric(value: Any, kind: str) -> int | Decimal:
    if not isinstance(value, str) or len(value) > 1024:
        raise JudgeError("INVALID_TYPED_VALUE", "RE")
    if kind == "integer":
        if not _INTEGER.fullmatch(value):
            raise JudgeError("INVALID_TYPED_VALUE", "RE")
        return int(value)
    if not _DECIMAL.fullmatch(value):
        raise JudgeError("INVALID_TYPED_VALUE", "RE")
    try:
        number = Decimal(value)
    except InvalidOperation as exc:
        raise JudgeError("INVALID_TYPED_VALUE", "RE") from exc
    if not number.is_finite() or abs(number.as_tuple().exponent) > 1024:
        raise JudgeError("INVALID_TYPED_VALUE", "RE")
    return number


def decode_cell(raw: Any, column: Column, limits: Limits) -> Cell:
    data = strict_keys(raw, {"type", "value"}, {"type"})
    kind = data["type"]
    if kind == "null":
        if len(data) != 1:
            raise JudgeError("INVALID_TYPED_VALUE", "RE")
        return ("null", None)
    if kind != column.type or kind not in SEMANTIC_TYPES or "value" not in data:
        raise JudgeError("COLUMN_TYPE_MISMATCH", "WA")
    value = data["value"]
    if kind == "boolean":
        if type(value) is not bool:
            raise JudgeError("INVALID_TYPED_VALUE", "RE")
        return (kind, value)
    if not isinstance(value, str):
        raise JudgeError("INVALID_TYPED_VALUE", "RE")
    if len(value.encode("utf-8")) > limits.max_cell_bytes:
        raise OutputLimit("CELL_LIMIT_EXCEEDED")
    if kind in {"integer", "decimal", "float"}:
        return (kind, _numeric(value, kind))
    if kind == "text":
        return (kind, value)
    try:
        if kind == "date":
            if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
                raise ValueError
            return (kind, date.fromisoformat(value))
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if kind == "timestamp" and parsed.tzinfo is None:
            return (kind, parsed)
        if kind == "instant" and parsed.tzinfo is not None:
            return (kind, parsed.astimezone(timezone.utc))
    except (ValueError, OverflowError) as exc:
        raise JudgeError("INVALID_TYPED_VALUE", "RE") from exc
    raise JudgeError("INVALID_TYPED_VALUE", "RE")


def wire_cell(cell: Cell) -> dict:
    kind, value = cell
    if kind == "null":
        return {"type": "null"}
    if kind in {"integer", "decimal", "float"}:
        value = str(value)
    elif kind in {"date", "timestamp", "instant"}:
        value = value.isoformat()
    return {"type": kind, "value": value}


def driver_cell(value: Any, kind: str) -> dict:
    """No lossy coercions: a physical codec maps first, then values are checked."""
    if value is None:
        return {"type": "null"}
    if kind == "boolean" and type(value) is bool:
        return {"type": kind, "value": value}
    if kind == "integer" and type(value) is int:
        return {"type": kind, "value": str(value)}
    if kind == "decimal" and isinstance(value, Decimal):
        return {"type": kind, "value": str(value)}
    if kind == "float" and type(value) is float and math.isfinite(value):
        return {"type": kind, "value": repr(value)}
    if kind == "text" and isinstance(value, str):
        return {"type": kind, "value": value}
    if kind == "date" and type(value) is date:
        return {"type": kind, "value": value.isoformat()}
    if kind in {"timestamp", "instant"} and isinstance(value, datetime):
        if kind == "instant" and value.tzinfo is None:
            # MySQL TIMESTAMP is a UTC instant because the driver session is UTC.
            value = value.replace(tzinfo=timezone.utc)
        return {"type": kind, "value": value.isoformat()}
    raise JudgeError("UNSUPPORTED_RESULT_TYPE", "RE")


@dataclass(frozen=True)
class Table:
    columns: tuple[Column, ...]
    rows: tuple[tuple[Cell, ...], ...]
    byte_count: int

    def wire(self) -> dict:
        return {"columns": [c.wire() for c in self.columns], "rows": [[wire_cell(c) for c in row] for row in self.rows]}

    def preview(self, limits: Limits) -> dict:
        rows = []
        truncated_cells = False
        preview_size = len(json.dumps([c.wire() for c in self.columns]).encode())
        for row in self.rows[:limits.preview_rows]:
            values = []
            for cell in row:
                value = wire_cell(cell)
                if cell[0] == "text" and len(cell[1].encode()) > limits.preview_cell_bytes:
                    value = {"type": "text", "value": cell[1].encode()[:limits.preview_cell_bytes].decode("utf-8", "ignore"), "truncated": True}
                    truncated_cells = True
                values.append(value)
            row_bytes = len(json.dumps(values, ensure_ascii=False, separators=(",", ":")).encode())
            if preview_size + row_bytes > limits.preview_bytes:
                truncated_cells = True
                break
            preview_size += row_bytes
            rows.append(values)
        return {"columns": [c.wire() for c in self.columns], "rows": rows, "totalRows": len(self.rows), "truncated": truncated_cells or len(rows) < len(self.rows)}


def collect(columns: tuple[Column, ...], rows: Iterable[list | tuple], limits: Limits) -> Table:
    result = []
    total = len(json.dumps([c.wire() for c in columns], ensure_ascii=False).encode())
    for raw in rows:
        if len(result) >= limits.max_rows:
            raise OutputLimit()
        if not isinstance(raw, (list, tuple)) or len(raw) != len(columns):
            raise JudgeError("COLUMN_COUNT_MISMATCH", "WA")
        byte_count = len(json.dumps(raw, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode())
        total += byte_count
        if total > limits.max_bytes:
            raise OutputLimit()
        cells = tuple(decode_cell(cell, column, limits) for cell, column in zip(raw, columns))
        if any(c[0] == "null" and not col.nullable for c, col in zip(cells, columns)):
            raise JudgeError("NULLABILITY_MISMATCH", "WA")
        result.append(cells)
    if total > limits.max_bytes:
        raise OutputLimit()
    return Table(columns, tuple(result), total)


def parse_table(raw: Any, limits: Limits, *, oracle: bool = False) -> Table:
    try:
        data = strict_keys(raw, {"columns", "rows"}, {"columns", "rows"})
        if not isinstance(data["columns"], list) or not 1 <= len(data["columns"]) <= 64 or not isinstance(data["rows"], list):
            raise ConfigurationError("INVALID_RESULT")
        return collect(tuple(Column.parse(c) for c in data["columns"]), data["rows"], limits)
    except JudgeError as exc:
        if oracle:
            raise ConfigurationError("INVALID_ORACLE_RESULT") from exc
        raise
