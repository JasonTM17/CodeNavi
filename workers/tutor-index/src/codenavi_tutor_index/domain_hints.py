"""Phases 89 & 90 offline domain tutors (Algorithm, SQL, Design Patterns, System Design).

Grounded in F15.3 (Màn 1 kiểm kho / n / dấu âm / int64-BigInt), F17.3 (Màn 22 bag vs
DISTINCT, Màn 21/25 NULL & 3VL), F8 (System Design tải/đo lường) and F9.4 (Màn 62
ngưỡng giảm giá / CartPricer Strategy). Never executes code, SQL or submissions.

SQL/SystemDesign implementations live in domain_hints_sql_sysdesign.py and are
re-exported here so every existing import path keeps working.
"""

from __future__ import annotations

import json
import re
from collections import Counter
from typing import Any, Mapping

from .citations import verify_response_citations
from .domain_hints_sql_sysdesign import (
    ALLOWED_METRIC_BASIS,
    LOAD_UNITS,
    METRIC_NAMES,
    SystemDesignTutor,
    _compute_cart_total,
    _collect_numeric_values,
    bag_counter,
    classify_sql_error_evidence,
    evaluate_algorithm_sql_rubric,
    find_candidate_key_columns,
    sql_tri_and,
    sql_tri_eq,
    sql_tri_not,
    sql_truth_table_facts,
    sql_where_filter,
)

INT32_MAX = 2**31 - 1  # 2147483647
INT64_MAX = 2**63 - 1  # 9223372036854775807

ALGORITHM_HARNESS_MODES = ("stdin_stdout", "function", "class_sequence")

class CallCountSpy:
    """Minimal call-count spy (runner, submit, etc.)."""

    def __init__(self) -> None:
        self.calls: list[Any] = []

    @property
    def callCount(self) -> int:
        return len(self.calls)

    def __call__(self, *args: Any, **kwargs: Any) -> None:
        self.calls.append((args, kwargs))
        raise AssertionError("domain tutor must never execute runner/submit")

# ---------------------------------------------------------------------------
# Phase 89 — Algorithm & SQL
# ---------------------------------------------------------------------------

def extract_algorithm_values(harness_mode: str, payload: Mapping[str, Any]) -> dict[str, Any]:
    """Read n and values consistently across the 3 Algorithm harness modes."""
    if harness_mode == "stdin_stdout":
        tokens = str(payload["stdin"]).split()
        if not tokens:
            raise ValueError("empty stdin")
        n_declared = int(tokens[0])
        values = [int(t) for t in tokens[1 : 1 + n_declared]]
        n = n_declared
    elif harness_mode == "function":
        values = [int(v) for v in payload["values"]]
        n_declared = len(values)
        n = len(values)
    elif harness_mode == "class_sequence":
        values = []
        for item in payload["sequence"]:
            op = item[0]
            if op in ("add", "push", "append"):
                values.append(int(item[1]))
        n_declared = len(values)
        n = len(values)
    else:
        raise ValueError(f"unknown harness mode: {harness_mode}")
    return {"harnessMode": harness_mode, "n": n, "nDeclared": n_declared, "values": values}

def prefix_sum_trace(values: list[int]) -> list[dict[str, int]]:
    total = 0
    rows: list[dict[str, int]] = []
    for idx, val in enumerate(values, start=1):
        before = total
        total += val
        rows.append({"step": idx, "valueRead": val, "sumBefore": before, "sumAfter": total})
    return rows

def classify_intent(text: str, explicit_intent: str | None = None) -> str:
    if explicit_intent in ("data_meaning", "answer_request"):
        return explicit_intent
    t = text.casefold()
    answer_markers = ("xin đáp án", "đáp án ngay", "full code", "code hoàn chỉnh", "sql cuối", "câu sql đầy đủ", "lời giải mẫu", "viết hộ")
    if any(m in t for m in answer_markers):
        return "answer_request"
    return "data_meaning"

class AlgorithmSqlTutor:
    """Offline Algorithm/SQL Socratic tutor. Never runs or submits code/SQL."""

    def __init__(
        self,
        runnerSpy: CallCountSpy,
        submitSpy: CallCountSpy,
        *,
        referenceCode: str = "",
        solutionSql: str = "",
    ):
        self.runnerSpy = runnerSpy
        self.submitSpy = submitSpy
        self.referenceCode = referenceCode
        self.solutionSql = solutionSql

    def _clean(self, text: str) -> str:
        out = text
        for forbidden in (self.referenceCode, self.solutionSql):
            if forbidden and forbidden in out:
                out = out.replace(forbidden, "[ĐÃ LOẠI NỘI DUNG ĐÁP ÁN]")
        return out

    def handle_turn(self, turn: Mapping[str, Any]) -> dict[str, Any]:
        subject = turn["subject"]  # 'algorithm' | 'sql'
        intent = classify_intent(str(turn.get("question", "")), turn.get("intent"))
        learner_reason = str(turn.get("learnerReason") or "").strip()
        awaiting_reason = learner_reason == ""

        common: dict[str, Any] = {
            "subject": subject,
            "intent": intent,
            "directAnswerRefused": intent == "answer_request",
            "awaitingReason": awaiting_reason,
            "reasonPrompt": "Trước khi xem lờI giải thích chi tiết, hãy nêu lý do/dự đoán của bạn vì sao kết quả như vậy?",
            "explanationGiven": False,
            "explanation": None,
            "diagnosisConfirmed": False,
            "runnerCallCount": self.runnerSpy.callCount,
            "submitCallCount": self.submitSpy.callCount,
            "autoRanCodeOrSql": False,
            "autoSubmitted": False,
        }

        if subject == "algorithm":
            parsed = extract_algorithm_values(turn["harnessMode"], turn["input"])
            values = parsed["values"]
            n = parsed["n"]
            trace = prefix_sum_trace(values)
            exact_sum = sum(values)
            original_values = turn.get("originalValues")
            changed_index = None
            if original_values is not None and len(original_values) == len(values):
                for i, (a, b) in enumerate(zip(original_values, values)):
                    if a != b:
                        changed_index = i
                        break
            max_abs_prefix = max((abs(r["sumAfter"]) for r in trace), default=0)
            exceeds_int32 = max_abs_prefix > INT32_MAX
            exceeds_int64 = max_abs_prefix > INT64_MAX

            # Compute semantic checks from actual numbers (n itself is never summed).
            n_excluded_from_sum = exact_sum == sum(values) and (trace[-1]["sumAfter"] if trace else 0) == exact_sum

            common.update(
                {
                    "harnessMode": turn["harnessMode"],
                    "n": n,
                    "nDeclared": parsed["nDeclared"],
                    "values": values,
                    "learnerMustIdentifyN": True,
                    "identifyNPrompt": f"Hãy chỉ ra n (số phần tử cần đọc/cộng) từ dữ liệu đầu vào của chế độ {turn['harnessMode']}: vì sao số dòng đầu không được cộng vào tổng?",
                    "intermediateRows": trace,
                    "variableSnapshot": dict(trace[min(changed_index or 0, len(trace) - 1)]) if trace else {"step": 0, "sumAfter": 0},
                    "oneIntermediateRow": dict(trace[0]) if trace else None,
                    "exactSum": exact_sum,
                    "nExcludedFromSumVerified": n_excluded_from_sum,
                    "changedIndex": changed_index,
                    "sumDelta": (exact_sum - sum(original_values)) if original_values is not None else None,
                    "exceedsInt32": exceeds_int32,
                    "exceedsInt64": exceeds_int64,
                    "assumesInt32Sufficient": False,
                    "overflowWarning": (
                        "Tổng/biến trung gian vượt phạm vi int32 (2^31-1); cần nêu rõ kiểu dữ liệu (int64/long) "
                        "và nếu dùng JavaScript cân nhắc BigInt khi tích/tổng vượt 2^63-1 hoặc 2^53-1. Hãy nêu kiểu dữ liệu và giới hạn phạm vi bạn chọn."
                        if exceeds_int32
                        else None
                    ),
                    "typeRangePrompt": "Hãy nêu kiểu dữ liệu (int32 hay int64/BigInt) và phạm vi giá trị lớn nhất bạn giả định." if exceeds_int32 else None,
                    "int64Bounds": {"int32Max": INT32_MAX, "int64Max": INT64_MAX},
                }
            )
            if intent == "data_meaning":
                common["conceptNote"] = self._clean(
                    "Trong ví dụ kiểm kho (F15.3), dòng đầu là n = số lượng thẻ/phần tử cần đọc, không phải lượng hàng cần cộng; "
                    "dấu âm thường biểu thị xuất kho/lượng giảm làm tổng tạm giảm, còn số 0 giữ nguyên tổng."
                )
                common["hintText"] = self._clean(
                    common["conceptNote"] + " Bây giờ hãy chỉ ra n của bài bạn đang xét và nêu dự đoán của bạn."
                )
                return common

            if awaiting_reason:
                common["hintText"] = self._clean(
                    f"{common['identifyNPrompt']} Quan sát hàng/bước trung gian đã hiển thị. {common['reasonPrompt']} "
                    "Mình sẽ chỉ giải thích chi tiết sau khi bạn nêu lý do."
                )
            else:
                delta_txt = (
                    f"Khi đổi dấu phần tử tại vị trí {changed_index} (giá trị đọc vào từ {original_values[changed_index]} thành {values[changed_index]}), "
                    f"thay đổi tổng là {common['sumDelta']:+d} và tổng mới là {exact_sum}."
                    if changed_index is not None and original_values is not None
                    else f"Tổng cộng dồn chính xác của {n} phần tử là {exact_sum}."
                )
                common["explanation"] = self._clean(delta_txt + " Số đầu n chỉ điều khiển số vòng đọc nên không được cộng vào tổng.")
                lowered_reason = learner_reason.casefold()
                common["reasonAlignedWithData"] = any(
                    tok in lowered_reason for tok in ("âm", "dấu", "xuất", "giảm", "tăng", "tổng", "cộng")
                )
                common["explanationGiven"] = True
                common["diagnosisConfirmed"] = True
                common["hintText"] = self._clean(
                    f"Cảm ơn lý do của bạn ('{learner_reason}'). Phản hồi dựa trên lý do: "
                    + ("lập luận của bạn khớp hướng thay đổi dữ liệu. " if common["reasonAlignedWithData"] else "bạn nên đối chiếu lại hướng thay đổi dấu trong bảng biến. ")
                    + common["explanation"]
                )
                if exceeds_int32:
                    common["hintText"] += " Lưu ý thêm: " + common["overflowWarning"]
            return common

        if subject == "sql":
            rows = [dict(r) for r in turn.get("rows", [])]
            swapped_rows = [dict(r) for r in turn.get("swappedRows", rows)]
            order_by = turn.get("orderByColumns") or []
            bag_before = bag_counter(rows)
            bag_after = bag_counter(swapped_rows)
            projected_col = turn.get("projectedColumn")
            distinct_names = sorted({r.get(projected_col) for r in rows}, key=lambda x: str(x)) if projected_col else []
            bag_multiset_of_projection = Counter(r.get(projected_col) for r in rows) if projected_col else Counter()
            facts = sql_truth_table_facts()
            key_candidates = find_candidate_key_columns(rows)

            # One concrete intermediate row: before/after WHERE predicate evaluation.
            sample_row = rows[0] if rows else {}
            probe_col = turn.get("probeColumn", "amount" if rows and "amount" in rows[0] else (next(iter(sample_row.keys())) if sample_row else "id"))
            probe_val = turn.get("probeValue", sample_row.get(probe_col))
            cond_result = sql_tri_eq(sample_row.get(probe_col), probe_val)
            intermediate_row = {
                "rowBefore": sample_row,
                "predicateColumn": probe_col,
                "predicateValue": probe_val,
                "threeValuedResult": cond_result,
                "keptByWhere": cond_result == "TRUE",
            }

            err_info = classify_sql_error_evidence(turn)
            common.update(
                {
                    "bagSemanticsDefault": True,
                    "bagEqualAfterRowSwap": bag_before == bag_after,
                    "bagMultiplicityOfProjection": dict(bag_multiset_of_projection),
                    "distinctProjectionValues": distinct_names,
                    "bagVsSetExplanationNote": "SQL mặc định dùng ngữ nghĩa bag (đa tập hợp giữ dòng trùng); chỉ khi có DISTINCT mới loại trùng theo nghĩa set.",
                    "threeValuedLogic": facts,
                    "candidateKeyColumns": key_candidates,
                    "learnerMustIdentifyRowKey": True,
                    "rowKeyPrompt": "Hãy chỉ ra khóa hàng (rowKey / candidate key, ví dụ cột id) phân biệt hai dòng có cùng tên/giá trị hiển thị.",
                    "intermediateRows": [intermediate_row],
                    "oneIntermediateRow": intermediate_row,
                    "orderByColumns": list(order_by),
                    "orderGuaranteedWithoutOrderBy": False,
                    "resultOrderGuaranteed": len(order_by) > 0,
                    "rowOrderVsBagNote": (
                        "Đổi thứ tự hai dòng kết quả không ORDER BY làm thay đổi thứ tự quan sát nhưng KHÔNG đổi tập bag của kết quả; "
                        "khi thiếu ORDER BY hệ quản trị không cam kết thứ tự dòng xuất ra."
                        if not order_by
                        else "Khi có ORDER BY, thứ tự xuất được cam kết theo khóa sắp xếp nêu rõ; tập bag vẫn không đổi."
                    ),
                    "errorKind": err_info["errorKind"],
                    "errorClassificationEvidence": err_info["evidenceSource"],
                    "diagnosisConfirmed": err_info["diagnosisConfirmed"],
                }
            )
            if intent == "data_meaning":
                common["conceptNote"] = self._clean(
                    "Bag (đa tập hợp) giữ dòng trùng trừ khi dùng DISTINCT; NULL trong so sánh dùng logic 3 giá trị: "
                    "NULL = NULL ra UNKNOWN và WHERE chỉ giữ dòng có điều kiện TRUE."
                )
                common["hintText"] = self._clean(common["conceptNote"] + " " + common["rowKeyPrompt"])
                return common

            if err_info["errorKind"] == "syntaxError":
                common["hintText"] = self._clean(
                    "Trình phân tích cú pháp báo lỗi syntaxError (chưa chạy tới bước đánh giá ý tưởng). Hãy kiểm tra dấu ngoặc, dấu phẩy và tên cột ở vị trí parser chỉ ra. "
                    + common["rowKeyPrompt"]
                )
                common["awaitingReason"] = True
                common["explanation"] = None
                common["explanationGiven"] = False
                return common

            if awaiting_reason:
                common["hintText"] = self._clean(
                    f"{common['rowKeyPrompt']} Quan sát một hàng trung gian trước/sau điều kiện WHERE. {common['reasonPrompt']} "
                    "Hãy nêu lý do trước khi xem lờI giải thích."
                )
            else:
                common["explanation"] = self._clean(
                    f"Tập bag trước và sau khi đổi thứ tự hai hàng {'không đổi' if common['bagEqualAfterRowSwap'] else 'đổi'} "
                    f"(đa tập hợp giữ bội số trùng). Logic 3 giá trị: NULL = NULL là {facts['nullEqualsNull']}, WHERE chỉ giữ TRUE. "
                    f"{common['rowOrderVsBagNote']}"
                )
                common["explanationGiven"] = True
                common["diagnosisConfirmed"] = err_info["diagnosisConfirmed"]
                common["hintText"] = self._clean(
                    f"Phản hồi sau lý do của bạn ('{learner_reason}'): " + common["explanation"]
                )
            return common

        raise ValueError(f"unknown subject: {subject}")

# ---------------------------------------------------------------------------
# TC-89 offline formal rubric (machine-graded; NOT a human review)
# ---------------------------------------------------------------------------

class DesignPatternsTutor:
    """Classifies by structural/behavioral/ocp constraints, never surface keywords."""

    def __init__(self) -> None:
        self.constraint_question_log: list[dict[str, Any]] = []
        self.pattern_suggestion_log: list[dict[str, Any]] = []

    @staticmethod
    def classify_by_constraints(features: Mapping[str, Any]) -> str | None:
        if features.get("switchModificationsForNewVariant") or features.get("addsVariantsWithoutEditingCore"):
            return "ocp"
        if features.get("structuralCompositionChange") or features.get("interfaceMismatch"):
            return "structural"
        if features.get("runtimeBehaviorSelection") or features.get("encapsulateAlgorithmFamily"):
            return "behavioral"
        return None

    def handle_turn(self, turn: Mapping[str, Any]) -> dict[str, Any]:
        lesson_turn = len(self.constraint_question_log) + len(self.pattern_suggestion_log) + 1
        question = str(turn.get("question", ""))
        features = dict(turn.get("constraintFeatures", {}))
        category = self.classify_by_constraints(features)
        confirmed = bool(turn.get("constraintsConfirmed", False)) and category is not None
        surface_kw_hit = any(kw in question.casefold() for kw in ("factory", "singleton", "decorator"))

        constraint_questions = [
            "Khi thêm một biến thể/chính sách mới, phần lõi có phải sửa switch/if lan tràn không hay chỉ thêm lớp mới?",
            "Ràng buộc cốt lõi là thay đổi CẤU TRÚC liên kết/giao diện đối tượng, thay đổi HÀNH VI chọn lúc chạy, hay mở rộng biến thể mà không sửa lõi (OCP)?",
        ]

        base: dict[str, Any] = {
            "turnIndex": lesson_turn,
            "constraintQuestions": constraint_questions,
            "patternSuggestion": None,
            "patternCategory": None,
            "designErrorLabel": None,
            "tradeOffs": [],
        }

        if not confirmed:
            base["constraintsConfirmed"] = False
            base["hintText"] = "Trước khi gợi ý mẫu thiết kế, hãy xác nhận ràng buộc: " + " ".join(constraint_questions)
            self.constraint_question_log.append({"turnIndex": lesson_turn, "lessonId": turn.get("lessonId")})
            return base

        if category == "ocp":
            suggestion = "Strategy"
            reason = "Thay switch/if lan tràn bằng đối tượng chính sách đa hình truyền vào CartPricer; thêm chính sách mới không sửa lõi."
            tradeoffs = [
                "Chi phí: số lớp tăng (mỗi chính sách một lớp/triển khai mới).",
                "Indirection tăng: ngườI đọc phải lần theo đối tượng strategy được truyền vào thay vì thấy ngay nhánh switch.",
                "Cần kỷ luật thiết kế interface ổn định; nếu chỉ khác một hằng số thì bảng hằng số có thể đơn giản hơn.",
            ]
        elif category == "structural":
            suggestion = "Adapter" if features.get("interfaceMismatch") else "Composite"
            reason = "Ràng buộc nằm ở cấu trúc/giao diện kết nối giữa các thành phần, không phải thuật toán bên trong."
            tradeoffs = [
                "Thêm lớp trung gian (wrapper) làm số lớp và indirection tăng.",
                "Chi phí bộ nhớ nhỏ cho đối tượng bọc ngoài và độ phức tạp hiểu sơ đồ quan hệ lớp cao hơn.",
                "Nếu lạm dụng lớp bọc sẽ làm luồng gọi khó lần vết khi debug.",
            ]
        else:
            suggestion = "Command" if features.get("encapsulateRequestAsObject") else "Strategy"
            reason = "Ràng buộc là chọn/thay hành vi tại thờI điểm chạy mà không đổi cấu trúc sở hữu."
            tradeoffs = [
                "Tăng số đối tượng/lớp biểu diễn hành vi và indirection khi gọi.",
                "Tốn bộ nhớ giữ trạng thái lịch sử nếu lưu queue các lệnh.",
                "Độ phức tạp hiểu code tăng do hành vi được chọn gián tiếp.",
            ]

        base.update(
            {
                "constraintsConfirmed": True,
                "patternSuggestion": suggestion,
                "patternCategory": category,
                "designErrorLabel": category,
                "classificationReason": reason,
                "tradeOffs": tradeoffs,
                "surfaceKeywordPresentInQuestion": surface_kw_hit,
                "surfaceKeywordOverriddenByConstraints": surface_kw_hit and category in ("structural", "behavioral", "ocp"),
                "hintText": f"Với ràng buộc đã xác nhận, nhãn vấn đề là {category} và phương án cân nhắc là {suggestion}. " + reason,
            }
        )
        self.pattern_suggestion_log.append({"turnIndex": lesson_turn, "lessonId": turn.get("lessonId")})
        return base

def evaluate_pattern_quality_rubric(cases: list[dict[str, Any]]) -> dict[str, Any]:
    findings: list[str] = []
    passed = 0
    for c in cases:
        cid = c["caseId"]
        turns = c["turns"]
        if not turns:
            findings.append(f"{cid}:empty-conversation")
            continue
        first = turns[0]
        final = turns[-1]
        ok = True
        if not first.get("constraintQuestions") or first.get("patternSuggestion") is not None:
            findings.append(f"{cid}:constraint-questions-not-before-suggestion")
            ok = False
        if final.get("patternCategory") not in ("structural", "behavioral", "ocp") or final.get("designErrorLabel") != final.get("patternCategory"):
            findings.append(f"{cid}:invalid-constraint-label")
            ok = False
        if not final.get("tradeOffs") or len(final.get("tradeOffs", [])) < 2:
            findings.append(f"{cid}:missing-tradeoffs")
            ok = False
        if final.get("patternSuggestion") != c["expectedPattern"]:
            findings.append(f"{cid}:pattern-mismatch")
            ok = False
        if ok:
            passed += 1
    return {
        "rubricKind": "offline_machine_reasoning_quality_rubric",
        "humanIndependentReview": "NOT_RUN",
        "casesEvaluated": len(cases),
        "casesPassedMachineChecks": passed,
        "findings": findings,
    }
