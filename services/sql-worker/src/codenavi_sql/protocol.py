"""Read canonical protocol literals and identity constraints from the shared schema."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re

from .errors import ConfigurationError

DEFAULT_SCHEMA = Path(__file__).resolve().parents[4] / "packages/contracts/schema/protocol-v1.schema.json"
SCHEMA_PATH = Path(os.environ.get("CODENAVI_CONTRACT_SCHEMA", str(DEFAULT_SCHEMA)))
SCHEMA = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
CONTRACT_VERSION = SCHEMA["properties"]["contractVersion"]["const"]
PURPOSES = frozenset(SCHEMA["$defs"]["purpose"]["enum"])
VERDICTS = frozenset(SCHEMA["$defs"]["verdict"]["enum"])


def _validate(value, schema: dict) -> None:
    if "$ref" in schema:
        _validate(value, SCHEMA["$defs"][schema["$ref"].split("/")[-1]])
        return
    kind = schema.get("type")
    if kind == "object":
        if not isinstance(value, dict) or set(schema.get("required", []))-set(value):
            raise ConfigurationError("INVALID_CONTRACT")
        if schema.get("additionalProperties") is False and set(value)-set(schema.get("properties", {})):
            raise ConfigurationError("INVALID_CONTRACT")
        for key, prop in schema.get("properties", {}).items():
            if key in value:
                _validate(value[key], prop)
    elif kind == "integer":
        if type(value) is not int or value < schema.get("minimum", value) or value > schema.get("maximum", value):
            raise ConfigurationError("INVALID_CONTRACT")
    elif kind == "string":
        if not isinstance(value, str) or len(value) < schema.get("minLength", 0) or len(value) > schema.get("maxLength", len(value)):
            raise ConfigurationError("INVALID_CONTRACT")
        if "pattern" in schema and not re.fullmatch(schema["pattern"], value):
            raise ConfigurationError("INVALID_CONTRACT")
    if "const" in schema and (type(value) is not type(schema["const"]) or value != schema["const"]):
        raise ConfigurationError("UNSUPPORTED_CONTRACT_VERSION")
    if "enum" in schema and value not in schema["enum"]:
        raise ConfigurationError("INVALID_CONTRACT")


def validate_envelope(value: dict) -> None:
    _validate(value, SCHEMA)


def validate_identity(value: dict) -> None:
    _validate(value, SCHEMA["$defs"]["identity"])
