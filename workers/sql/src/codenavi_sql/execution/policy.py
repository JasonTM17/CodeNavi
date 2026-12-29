"""Dialect AST allowlist enforced in a bounded parser subprocess.

This policy is defense in depth. A database role and disposable Linux slot are
still mandatory. SQL is never executed by this module and never transpiled.
"""
from __future__ import annotations

import importlib
import json
import os
from pathlib import Path
import subprocess
import sys
import threading
import time
from collections import OrderedDict
from dataclasses import asdict

from ..contracts.payload import Limits
from ..contracts.errors import JudgeError, PolicyError

QUERY_NODES = frozenset("""
Select Union Except Intersect Subquery With CTE From Join Table TableAlias
Identifier Column Star Alias Distinct Where Group Having Order Ordered Limit
Offset Window WindowSpec Paren Tuple Literal Null Boolean EQ NEQ GT GTE LT LTE
And Or Not Is In Between Like ILike Add Sub Mul Div IntDiv Mod Neg Exists Case If
Coalesce Nullif Count Sum Avg Min Max Abs Round Floor Ceil Cast DataType DataTypeParam
Upper Lower Length CharacterLength Substring Concat ConcatWs Trim LTrim RTrim
RowNumber Rank DenseRank Lag Lead FirstValue LastValue NthValue Ntile
DateTrunc TimestampTrunc Extract DateAdd DateSub DateDiff Interval Var
""".split())
AUTHOR_NODES = frozenset("""
Create Schema Table Identifier ColumnDef DataType DataTypeParam ColumnConstraint
NotNullColumnConstraint PrimaryKeyColumnConstraint UniqueColumnConstraint
PrimaryKey UniqueConstraint IndexParameters Insert Values Tuple Literal Null
Boolean Neg
""".split())
SQL_TYPES = frozenset("""
SMALLINT INT BIGINT TINYINT MEDIUMINT DECIMAL NUMERIC FLOAT DOUBLE REAL
BOOLEAN DATE TIMESTAMP TIMESTAMPTZ DATETIME CHAR VARCHAR TEXT
""".split())
DATE_UNITS = {"YEAR", "QUARTER", "MONTH", "WEEK", "DAY", "HOUR", "MINUTE", "SECOND", "DOW", "DOY", "EPOCH"}
RESERVED_TABLE_PREFIXES = ("pg_", "sqlite_", "information_schema", "performance_schema", "mysql", "sys")
VALIDATION_CACHE_MAX_ENTRIES = 256
VALIDATION_CACHE_MAX_BYTES = 4 * 1024 * 1024
_VALIDATION_CACHE = OrderedDict()
_VALIDATION_CACHE_BYTES = 0
_VALIDATION_CACHE_LOCK = threading.Lock()
_PARSER_WARMUP_LOCK = threading.Lock()
_PARSER_WARMED = False
_CHILD_READY_MARKER = "__CODENAVI_SQL_READY__"
_NT_STARTUP_RETRY_LIMIT = 1


def _child_entered_inspect(stderr: str | bytes | None) -> bool:
    if not stderr:
        return False
    text = stderr.decode("utf-8", errors="ignore") if isinstance(stderr, bytes) else stderr
    return _CHILD_READY_MARKER in text


def _validation_cache_get(payload: str) -> dict | None:
    with _VALIDATION_CACHE_LOCK:
        entry = _VALIDATION_CACHE.get(payload)
        if entry is None:
            return None
        _VALIDATION_CACHE.move_to_end(payload)
        return dict(entry[0])


def _validation_cache_put(payload: str, output: dict) -> None:
    global _VALIDATION_CACHE_BYTES
    encoded = json.dumps(output, separators=(",", ":")).encode("utf-8")
    size = len(payload.encode("utf-8")) + len(encoded)
    if size > VALIDATION_CACHE_MAX_BYTES:
        return
    with _VALIDATION_CACHE_LOCK:
        previous = _VALIDATION_CACHE.pop(payload, None)
        if previous is not None:
            _VALIDATION_CACHE_BYTES -= previous[1]
        while _VALIDATION_CACHE and (
            len(_VALIDATION_CACHE) >= VALIDATION_CACHE_MAX_ENTRIES
            or _VALIDATION_CACHE_BYTES + size > VALIDATION_CACHE_MAX_BYTES
        ):
            _, removed = _VALIDATION_CACHE.popitem(last=False)
            _VALIDATION_CACHE_BYTES -= removed[1]
        if len(_VALIDATION_CACHE) < VALIDATION_CACHE_MAX_ENTRIES and _VALIDATION_CACHE_BYTES + size <= VALIDATION_CACHE_MAX_BYTES:
            _VALIDATION_CACHE[payload] = (dict(output), size)
            _VALIDATION_CACHE_BYTES += size


def _inspect(source: str, dialect: str, tables: list[str], limits: Limits, purpose: str = "query") -> dict:
    import sqlglot
    from sqlglot import exp
    from sqlglot.errors import ErrorLevel, ParseError, TokenError
    read = "postgres" if dialect == "postgresql" else "mysql"
    try:
        tokenizer = sqlglot.Dialect.get_or_raise(read).tokenizer()
        tokens = tokenizer.tokenize(source)
        if dialect == "postgresql":
            for i, token in enumerate(tokens):
                if token.token_type.name == "VAR" and token.text.upper() == "IFNULL" and i + 1 < len(tokens) and tokens[i+1].token_type.name == "L_PAREN":
                    raise PolicyError("SQL_FUNCTION_DIALECT_UNSUPPORTED")
        if any(comment.lstrip().startswith(("!", "+")) for token in tokens for comment in token.comments):
            raise PolicyError("SQL_EXECUTABLE_COMMENT")
        statements = sqlglot.parse(source, read=read, error_level=ErrorLevel.RAISE)
    except (ParseError, TokenError, RecursionError, ValueError):
        raise JudgeError("SQL_SYNTAX_ERROR", "RE") from None
    if len(statements) != 1 or statements[0] is None:
        raise PolicyError("SQL_SINGLE_STATEMENT_REQUIRED")
    root = statements[0]
    if purpose == "query":
        if not isinstance(root, (exp.Select, exp.Union, exp.Except, exp.Intersect, exp.Subquery)):
            raise PolicyError()
        allowed = QUERY_NODES
    elif purpose == "schema":
        if not isinstance(root, exp.Create) or str(root.args.get("kind", "")).upper() != "TABLE":
            raise PolicyError("AUTHOR_SCHEMA_POLICY")
        if root.args.get("expression") is not None or root.args.get("replace"):
            raise PolicyError("AUTHOR_SCHEMA_POLICY")
        allowed = AUTHOR_NODES
    elif purpose == "seed":
        if not isinstance(root, exp.Insert) or not isinstance(root.args.get("expression"), exp.Values):
            raise PolicyError("AUTHOR_SEED_POLICY")
        allowed = AUTHOR_NODES - {"Create"}
    else:
        raise PolicyError()
    ctes = {cte.alias_or_name for cte in root.find_all(exp.CTE)}
    if any(name.lower().startswith(RESERVED_TABLE_PREFIXES) for name in ctes):
        raise PolicyError("SQL_TABLE_NOT_ALLOWED")
    declared = set(tables) | ctes
    stack = [(root, 1)]
    nodes = 0
    max_depth = 0
    while stack:
        node, depth = stack.pop()
        nodes += 1
        max_depth = max(max_depth, depth)
        if nodes > limits.max_ast_nodes or depth > limits.max_ast_depth:
            raise PolicyError("SQL_AST_LIMIT_EXCEEDED")
        name = type(node).__name__
        if name not in allowed:
            raise PolicyError("SQL_AST_NODE_NOT_ALLOWED")
        if isinstance(node, exp.Table):
            if node.catalog or node.db or node.name not in declared or not isinstance(node.this, exp.Identifier):
                raise PolicyError("SQL_TABLE_NOT_ALLOWED")
        if isinstance(node, exp.Column) and (node.catalog or node.db):
            raise PolicyError("SQL_COLUMN_SCOPE_NOT_ALLOWED")
        if isinstance(node, exp.DataType):
            if node.this.name not in SQL_TYPES or node.args.get("kind"):
                raise PolicyError("SQL_CAST_NOT_ALLOWED")
        if isinstance(node, exp.Var):
            if node.name.upper() not in DATE_UNITS or not isinstance(node.parent, (exp.Extract, exp.Interval, exp.DateAdd, exp.DateSub, exp.DateDiff, exp.DateTrunc, exp.TimestampTrunc)):
                raise PolicyError("SQL_VARIABLE_NOT_ALLOWED")
        if isinstance(node, exp.Identifier) and len(node.name.encode()) > 128:
            raise PolicyError("SQL_IDENTIFIER_LIMIT")
        stack.extend((child, depth+1) for child in node.iter_expressions())
    return {"nodeCount": nodes, "depth": max_depth, "parserVersion": sqlglot.__version__}


def warm_parser() -> None:
    """Warm the pinned parser installation without parsing untrusted SQL in the parent.

    The child remains the only AST inspector. Importing once in the trusted parent warms
    the shared OS/module cache before the short-lived child pays its interpreter and
    SQLGlot import cost. At worker boot this happens before requests; a lazy direct-caller
    warmup runs inside that caller's wall deadline, so a slow import cannot extend it.
    """
    global _PARSER_WARMED
    if _PARSER_WARMED:
        return
    with _PARSER_WARMUP_LOCK:
        if _PARSER_WARMED:
            return
        try:
            importlib.import_module("sqlglot")
        except Exception:
            raise JudgeError("SQL_PARSER_ERROR") from None
        _PARSER_WARMED = True


def validate_sql(source: str, dialect: str, tables: tuple[str, ...], limits: Limits, *, purpose: str = "query") -> dict:
    if not isinstance(source, str) or not source.strip():
        raise JudgeError("SQL_SYNTAX_ERROR", "RE")
    if len(source.encode("utf-8")) > limits.max_source_bytes:
        raise PolicyError("SQL_SOURCE_LIMIT_EXCEEDED")
    if dialect not in {"postgresql", "mysql"}:
        raise PolicyError("UNSUPPORTED_DIALECT")
    payload = json.dumps({"source": source, "dialect": dialect, "tables": tables, "limits": asdict(limits), "purpose": purpose})
    env = {"PATH": os.defpath, "PYTHONPATH": str(Path(__file__).resolve().parents[2]), "PYTHONHASHSEED": "0"}
    startup_ms = (2000 if os.name == "nt" else 750) if limits.parse_ms >= 500 else 0
    parse_timeout = (limits.parse_ms + startup_ms) / 1000
    data = _validation_cache_get(payload)
    if data is None:
        deadline = time.monotonic() + parse_timeout
        warm_parser()
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise PolicyError("SQL_PARSER_TIMEOUT")
        max_attempts = 1 + _NT_STARTUP_RETRY_LIMIT if os.name == "nt" and limits.parse_ms >= 500 else 1
        result = None
        for attempt in range(max_attempts):
            attempt_timeout = remaining if attempt == 0 else parse_timeout
            try:
                result = subprocess.run([sys.executable, "-m", "codenavi_sql.execution.policy", "--child"], input=payload, text=True, capture_output=True, timeout=attempt_timeout, env=env, check=False)
                break
            except subprocess.TimeoutExpired as exc:
                # On Windows, transient process-spawn / sqlglot-import spikes can exceed
                # parse_timeout before _inspect() even starts; retry once only if the child
                # never emitted its post-import ready marker, so runaway AST parses fail fast.
                if attempt + 1 < max_attempts and not _child_entered_inspect(exc.stderr):
                    continue
                raise PolicyError("SQL_PARSER_TIMEOUT") from None
        if result is None:
            raise PolicyError("SQL_PARSER_TIMEOUT")
        if result.returncode != 0:
            raise JudgeError("SQL_PARSER_RESOURCE_LIMIT")
        try:
            data = json.loads(result.stdout)
        except (ValueError, TypeError):
            raise JudgeError("SQL_PARSER_ERROR") from None
        if "error" not in data or (data.get("verdict") == "RE" and data.get("error") != "SQL_PARSER_ERROR"):
            _validation_cache_put(payload, data)
    if "error" in data:
        raise JudgeError(data["error"], data["verdict"])
    return data


def _child() -> None:
    if os.name != "nt":
        import resource
        resource.setrlimit(resource.RLIMIT_AS, (256*1024*1024, 256*1024*1024))
        resource.setrlimit(resource.RLIMIT_CPU, (2, 2))
        resource.setrlimit(resource.RLIMIT_NOFILE, (32, 32))
    try:
        data = json.loads(sys.stdin.read(2*1024*1024))
        if os.name == "nt":
            # Signal after module import and before untrusted SQL parsing begins.
            import sqlglot  # noqa: F401
            sys.stderr.write(f"{_CHILD_READY_MARKER}\n")
            sys.stderr.flush()
        output = _inspect(data["source"], data["dialect"], data["tables"], Limits.parse(data["limits"]), data["purpose"])
    except JudgeError as exc:
        output = {"error": exc.code, "verdict": exc.verdict}
    except Exception:
        output = {"error": "SQL_PARSER_ERROR", "verdict": "SE"}
    print(json.dumps(output))


if __name__ == "__main__":
    _child()
