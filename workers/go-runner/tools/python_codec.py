#!/usr/bin/env python3
"""Strict job-v1 / result-v1 codec validator for TC-46 (Python, stdlib only).

CLI contract matches Go `contract-codec` and Kotlin `KotlinCodec`:
  python python_codec.py [--now ISO] [--max-bytes N] <input.json>
  python python_codec.py --self-test

Exits 0 when evaluation completes (Node test compares decision arrays).
"""
import json
import math
import re
import sys
from datetime import datetime, timezone

CODE_OK = "OK"
ERR_UNSUPPORTED_VERSION = "ERR_UNSUPPORTED_VERSION"
ERR_DEADLINE_EXPIRED = "ERR_DEADLINE_EXPIRED"
ERR_INVALID_GENERATION = "ERR_INVALID_GENERATION"
ERR_MISSING_FIELD = "ERR_MISSING_FIELD"
ERR_UNKNOWN_MODE = "ERR_UNKNOWN_MODE"
ERR_INVALID_FIELD = "ERR_INVALID_FIELD"
ERR_PAYLOAD_TOO_LARGE = "ERR_PAYLOAD_TOO_LARGE"
ERR_INFRA_VERDICT_CONFLICT = "ERR_INFRA_VERDICT_CONFLICT"

MAX_SAFE_INT = 9007199254740991
SCHEMA_VERSION_V1 = "job-v1"

JOB_REQUIRED = [
    "schemaVersion", "jobId", "recordId", "domainId", "attemptId",
    "generation", "leaseToken", "sequence", "mode", "purpose",
    "runtimeId", "revisionId",
]
JOB_ALLOWED = set(JOB_REQUIRED) | {
    "pillar", "problemId", "priority", "traceparent", "deadlineAt", "limits",
}

RESULT_REQUIRED = [
    "schemaVersion", "jobId", "recordId", "attemptId", "generation",
    "leaseToken", "sequence", "verdict", "reasonCode", "infraErrorCode",
    "phaseTimingsMs",
]
RESULT_ALLOWED = set(RESULT_REQUIRED) | {
    "domainId", "lifecycle", "timeMs", "memoryKiB", "passed", "total",
}

LIMITS_REQUIRED = {
    "cpuQuotaMs", "wallMs", "memoryLimitBytes", "pidsLimit",
    "fsizeBytes", "nofile", "network",
}
LIMITS_ALLOWED = LIMITS_REQUIRED | {"readonlyRootfs"}
TIMINGS_ALLOWED = {"compile", "run", "check", "cleanup", "total"}
TIMING_PHASES = ("compile", "run", "check", "cleanup")

MODES = {
    "stdin_stdout", "function", "class_sequence",
    "sql_query", "system_design", "design_pattern",
}
PILLARS = {"algorithm", "sql", "system_design", "design_pattern"}
RUNTIMES = {"cpp", "python", "java", "javascript", "postgresql", "mysql", "sysdesign_sim"}
PURPOSES = {"run", "submit"}
VERDICTS = {"AC", "WA", "CE", "RE", "TLE", "MLE", "OLE", "SE"}
LIFECYCLES = {"queued", "preparing", "compiling", "running", "checking", "finished", "canceled"}
INFRA_ERROR_CODES = {
    "SANDBOX_TIMEOUT", "CLEANUP_FAILED", "IMAGE_MISSING",
    "GOJUDGE_UNAVAILABLE", "SQL_WORKER_UNAVAILABLE", "CAPABILITY_UNAVAILABLE",
}
MODE_PILLAR = {
    "stdin_stdout": "algorithm",
    "function": "algorithm",
    "class_sequence": "algorithm",
    "sql_query": "sql",
    "system_design": "system_design",
    "design_pattern": "design_pattern",
}

RE_JOB_ID = re.compile(r"([a-f0-9]{24}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})")
RE_DOMAIN_ID = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*")
RE_ATTEMPT_ID = re.compile(r"[a-zA-Z0-9_-]+")
RE_LEASE_TOKEN = re.compile(r"[a-zA-Z0-9_-]+")
RE_REASON_CODE = re.compile(r"[A-Z][A-Z0-9_]{0,79}")
RE_TRACEPARENT = re.compile(r"00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}")
RE_DEADLINE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z")
RE_INT64_DEC = re.compile(r"-?(?:0|[1-9][0-9]*)")


def is_int_in(v, lo, hi):
    # Python bool subclasses int: type(v) is int excludes True/False.
    if type(v) is int:
        return lo <= v <= hi
    # Draft 2020-12 integer includes 2.0 (matches Number.isInteger).
    if type(v) is float and math.isfinite(v) and v.is_integer():
        return lo <= v <= hi
    return False


def is_non_negative_ms(v):
    return type(v) in (int, float) and math.isfinite(v) and 0 <= v <= MAX_SAFE_INT


def str_matches(v, min_len, max_len, rx):
    return isinstance(v, str) and min_len <= len(v) <= max_len and rx.fullmatch(v) is not None


def parse_utc_instant(s):
    # Strict YYYY-MM-DDTHH:mm:ss.sssZ (schema pattern) with real calendar check.
    if not isinstance(s, str) or RE_DEADLINE.fullmatch(s) is None:
        raise ValueError("deadline format mismatch")
    return datetime.strptime(s, "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=timezone.utc)


def _reject_constant(_val):
    raise ValueError("NaN/Infinity forbidden in strict JSON")


def parse_json_object(raw_text):
    try:
        obj = json.loads(raw_text, parse_constant=_reject_constant)
    except (ValueError, RecursionError):
        return None
    if type(obj) is not dict:
        return None
    return obj


def check_max_bytes(raw_bytes, max_bytes):
    if max_bytes > 0 and len(raw_bytes) > max_bytes:
        return ERR_PAYLOAD_TOO_LARGE
    return CODE_OK


def validate_job_map(m, now_dt):
    for k in JOB_REQUIRED:
        if k not in m:
            return ERR_MISSING_FIELD
    if m["schemaVersion"] != SCHEMA_VERSION_V1 or not isinstance(m["schemaVersion"], str):
        return ERR_UNSUPPORTED_VERSION
    if not is_int_in(m["generation"], 1, MAX_SAFE_INT):
        return ERR_INVALID_GENERATION
    mode = m["mode"]
    if not isinstance(mode, str) or mode not in MODES:
        return ERR_UNKNOWN_MODE
    if "deadlineAt" in m:
        ds = m["deadlineAt"]
        if not isinstance(ds, str):
            return ERR_INVALID_FIELD
        try:
            dl_dt = parse_utc_instant(ds)
        except ValueError:
            return ERR_INVALID_FIELD
        if now_dt >= dl_dt:
            return ERR_DEADLINE_EXPIRED
    for k in m:
        if k not in JOB_ALLOWED:
            return ERR_INVALID_FIELD
    if (
        not str_matches(m["jobId"], 24, 36, RE_JOB_ID)
        or not str_matches(m["recordId"], 24, 36, RE_JOB_ID)
        or not str_matches(m["domainId"], 1, 160, RE_DOMAIN_ID)
        or not str_matches(m["attemptId"], 16, 128, RE_ATTEMPT_ID)
        or not str_matches(m["leaseToken"], 32, 256, RE_LEASE_TOKEN)
    ):
        return ERR_INVALID_FIELD
    if not is_int_in(m["sequence"], 0, MAX_SAFE_INT):
        return ERR_INVALID_FIELD
    if not isinstance(m["purpose"], str) or m["purpose"] not in PURPOSES:
        return ERR_INVALID_FIELD
    if not isinstance(m["runtimeId"], str) or m["runtimeId"] not in RUNTIMES:
        return ERR_INVALID_FIELD
    if not str_matches(m["revisionId"], 1, 128, RE_ATTEMPT_ID):
        return ERR_INVALID_FIELD
    if "pillar" in m:
        p = m["pillar"]
        if not isinstance(p, str) or p not in PILLARS or p != MODE_PILLAR.get(mode):
            return ERR_INVALID_FIELD
    if "problemId" in m:
        if not is_int_in(m["problemId"], 1, MAX_SAFE_INT):
            return ERR_INVALID_FIELD
    if "priority" in m:
        if not any(is_int_in(m["priority"], pv, pv) for pv in (1, 5, 10, 50)):
            return ERR_INVALID_FIELD
    if "traceparent" in m:
        tp = m["traceparent"]
        if not isinstance(tp, str) or RE_TRACEPARENT.fullmatch(tp) is None:
            return ERR_INVALID_FIELD
    if "limits" in m:
        lm = m["limits"]
        if type(lm) is not dict or not LIMITS_REQUIRED.issubset(lm.keys()) or not set(lm.keys()).issubset(LIMITS_ALLOWED):
            return ERR_INVALID_FIELD
        for k in ("cpuQuotaMs", "wallMs", "memoryLimitBytes", "pidsLimit", "fsizeBytes", "nofile"):
            if not is_int_in(lm[k], 1, MAX_SAFE_INT):
                return ERR_INVALID_FIELD
        if not isinstance(lm["network"], str) or lm["network"] != "none":
            return ERR_INVALID_FIELD
        if "readonlyRootfs" in lm and type(lm["readonlyRootfs"]) is not bool:
            return ERR_INVALID_FIELD
    return CODE_OK


def decode_and_validate_job_max_bytes(raw_bytes, now_dt, max_bytes=0):
    if check_max_bytes(raw_bytes, max_bytes) != CODE_OK:
        return None, ERR_PAYLOAD_TOO_LARGE
    try:
        raw_text = raw_bytes.decode("utf-8")
    except UnicodeDecodeError:
        return None, ERR_INVALID_FIELD
    m = parse_json_object(raw_text)
    if m is None:
        return None, ERR_INVALID_FIELD
    code = validate_job_map(m, now_dt)
    if code != CODE_OK:
        return None, code
    return m, CODE_OK


def validate_result_map(m):
    for k in RESULT_REQUIRED:
        if k not in m:
            return ERR_MISSING_FIELD
    sv = m["schemaVersion"]
    if not isinstance(sv, str) or sv != SCHEMA_VERSION_V1:
        return ERR_UNSUPPORTED_VERSION
    if not is_int_in(m["generation"], 1, MAX_SAFE_INT):
        return ERR_INVALID_GENERATION
    infra = m["infraErrorCode"]
    if infra is not None:
        v = m["verdict"]
        if not isinstance(v, str) or v != "SE":
            return ERR_INFRA_VERDICT_CONFLICT
    for k in m:
        if k not in RESULT_ALLOWED:
            return ERR_INVALID_FIELD
    if (
        not str_matches(m["jobId"], 24, 36, RE_JOB_ID)
        or not str_matches(m["recordId"], 24, 36, RE_JOB_ID)
        or not str_matches(m["attemptId"], 16, 128, RE_ATTEMPT_ID)
        or not str_matches(m["leaseToken"], 32, 256, RE_LEASE_TOKEN)
    ):
        return ERR_INVALID_FIELD
    if "domainId" in m and not str_matches(m["domainId"], 1, 160, RE_DOMAIN_ID):
        return ERR_INVALID_FIELD
    if not is_int_in(m["sequence"], 0, MAX_SAFE_INT):
        return ERR_INVALID_FIELD
    v = m["verdict"]
    if not isinstance(v, str) or v not in VERDICTS:
        return ERR_INVALID_FIELD
    if "lifecycle" in m:
        lc = m["lifecycle"]
        if not isinstance(lc, str) or lc not in LIFECYCLES:
            return ERR_INVALID_FIELD
    if not str_matches(m["reasonCode"], 1, 80, RE_REASON_CODE):
        return ERR_INVALID_FIELD
    if infra is not None and (not isinstance(infra, str) or infra not in INFRA_ERROR_CODES):
        return ERR_INVALID_FIELD
    tm = m["phaseTimingsMs"]
    if type(tm) is not dict or "total" not in tm or not set(tm.keys()).issubset(TIMINGS_ALLOWED):
        return ERR_INVALID_FIELD
    for k in TIMINGS_ALLOWED:
        if k in tm and not is_non_negative_ms(tm[k]):
            return ERR_INVALID_FIELD
    total = tm["total"]
    for ph in TIMING_PHASES:
        if ph in tm and tm[ph] > total:
            return ERR_INVALID_FIELD
    for k in ("timeMs", "memoryKiB"):
        if k in m and not is_non_negative_ms(m[k]):
            return ERR_INVALID_FIELD
    for k in ("passed", "total"):
        if k in m and not is_int_in(m[k], 0, MAX_SAFE_INT):
            return ERR_INVALID_FIELD
    return CODE_OK


def validate_result_max_bytes(raw_bytes, max_bytes=0):
    if check_max_bytes(raw_bytes, max_bytes) != CODE_OK:
        return None, ERR_PAYLOAD_TOO_LARGE
    try:
        raw_text = raw_bytes.decode("utf-8")
    except UnicodeDecodeError:
        return None, ERR_INVALID_FIELD
    m = parse_json_object(raw_text)
    if m is None:
        return None, ERR_INVALID_FIELD
    code = validate_result_map(m)
    if code != CODE_OK:
        return None, code
    return m, CODE_OK


# --- Wire-payload codec helpers ($int64, -0.0, Unicode astral, maxBytes) ---

class Int64Tagged:
    def __init__(self, value):
        self.value = int(value)


def parse_int64_str(s):
    if type(s) is not str or RE_INT64_DEC.fullmatch(s) is None:
        raise ValueError("invalid decimal $int64 string")
    n = int(s, 10)
    if n < -(2 ** 63) or n > 2 ** 63 - 1:
        raise ValueError("int64 overflow/underflow")
    return n


def parse_int64_tagged(raw_text):
    obj = json.loads(raw_text)
    if type(obj) is not dict or len(obj) != 1 or "$int64" not in obj:
        raise ValueError("expected single-key $int64 object")
    return parse_int64_str(obj["$int64"])


def format_int64_tagged(n):
    n = int(n)
    if n < -(2 ** 63) or n > 2 ** 63 - 1:
        raise ValueError("int64 out of range")
    return '{"$int64":"' + str(n) + '"}'


def is_negative_zero(f):
    return f == 0.0 and math.copysign(1.0, f) < 0.0


def run_wire_self_test():
    max_str = "9223372036854775807"
    min_str = "-9223372036854775808"
    max_val = parse_int64_tagged(format_int64_tagged(int(max_str)))
    min_val = parse_int64_tagged(format_int64_tagged(int(min_str)))
    max_rt = str(max_val)
    min_rt = str(min_val)

    def rejected(txt):
        try:
            parse_int64_tagged(txt)
            return False
        except (ValueError, TypeError, json.JSONDecodeError):
            return True

    int64_part = {
        "max": max_str,
        "min": min_str,
        "maxRoundTrip": max_rt,
        "minRoundTrip": min_rt,
        "maxMatches": max_rt == max_str,
        "minMatches": min_rt == min_str,
        "overflowRejected": rejected('{"$int64":"9223372036854775808"}'),
        "underflowRejected": rejected('{"$int64":"-9223372036854775809"}'),
        "leadingZeroRejected": rejected('{"$int64":"01"}'),
        "nonStringRejected": rejected('{"$int64":1}'),
    }

    nz_map = json.loads('{"v": -0.0}')
    nz_val = float(nz_map["v"])
    # Python json.dumps(-0.0) -> '-0.0', preserving sign lexically.
    nz_ser = json.dumps(nz_map, separators=(",", ":"))
    nz_rt_val = float(json.loads(nz_ser)["v"])
    pos_val = float(json.loads('{"v": 0.0}')["v"])
    neg_part = {
        "decodedIsNegativeZero": is_negative_zero(nz_val),
        "roundTripIsNegativeZero": is_negative_zero(nz_rt_val),
        "positiveZeroIsNotNegative": not is_negative_zero(pos_val),
        "distinctFromPositiveZero": math.copysign(1.0, nz_val) != math.copysign(1.0, pos_val),
        "isNegativeZero": is_negative_zero(nz_val) and is_negative_zero(nz_rt_val),
        "reserializedHasMinusSign": "-0.0" in nz_ser,
        "reserialized": nz_ser,
    }

    sample = "CodeNavi \U0001f600\U0001f680"
    u_ser = json.dumps({"text": sample}, ensure_ascii=False, separators=(",", ":"))
    u_rt = json.loads(u_ser)["text"]
    utf16_len = len(u_rt.encode("utf-16-le")) // 2
    astral_cp = next((ord(ch) for ch in u_rt if ord(ch) > 0xFFFF), 0)
    uni_part = {
        "input": sample,
        "roundTrip": u_rt,
        "roundTripEquals": u_rt == sample,
        "codePointCount": len(u_rt),
        "utf16Length": utf16_len,
        "astralFirstCodePoint": astral_cp,
        "utf8ByteLength": len(u_rt.encode("utf-8")),
    }

    limit = 32
    large = '{"probe":"' + "x" * 64 + '"}'
    small = '{"probe":1}'
    large_code = check_max_bytes(large.encode("utf-8"), limit)
    mb_part = {
        "limitBytes": limit,
        "payloadBytes": len(large.encode("utf-8")),
        "smallAccepted": check_max_bytes(small.encode("utf-8"), limit) == CODE_OK,
        "largeRejectedCode": large_code,
        "rejected": large_code == ERR_PAYLOAD_TOO_LARGE,
    }

    return {
        "int64": int64_part,
        "negativeZero": neg_part,
        "unicode": uni_part,
        "maxBytes": mb_part,
    }


def parse_iso_now(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00")).astimezone(timezone.utc)


def main(argv):
    now_str = "2027-01-01T00:00:00.000Z"
    max_bytes = 1048576
    self_test = False
    positional = []
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--self-test":
            self_test = True
            i += 1
        elif a == "--now":
            now_str = argv[i + 1]
            i += 2
        elif a == "--max-bytes":
            max_bytes = int(argv[i + 1])
            i += 2
        else:
            positional.append(a)
            i += 1

    if self_test:
        sys.stdout.buffer.write(json.dumps(run_wire_self_test(), ensure_ascii=False, separators=(",", ":")).encode("utf-8") + b"\n")
        return 0

    if len(positional) != 1:
        sys.stderr.write("usage: python_codec.py [--now ISO] [--max-bytes N] <input.json>\n")
        return 2
    now_dt = parse_iso_now(now_str)
    with open(positional[0], "r", encoding="utf-8") as fh:
        cases = json.load(fh)

    out = []
    for item in cases:
        raw = item["raw"]
        if isinstance(raw, str):
            raw_bytes = raw.encode("utf-8")
        else:
            raw_bytes = json.dumps(raw, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        kind = item.get("kind", "job")
        if kind == "result":
            _, code = validate_result_max_bytes(raw_bytes, max_bytes)
        else:
            _, code = decode_and_validate_job_max_bytes(raw_bytes, now_dt, max_bytes)
        out.append({"caseId": item["caseId"], "accepted": code == CODE_OK, "code": code})

    sys.stdout.buffer.write(json.dumps(out, ensure_ascii=False, separators=(",", ":")).encode("utf-8") + b"\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
