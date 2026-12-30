"""Phases 89 & 90 offline SQL 3-valued-logic and System Design tutors.

Grounded in F15.3 (NULL/3VL, bag vs DISTINCT) and F8 (load units, p95,
token capacity) plus the F9.4 CartPricer threshold rubric. Never executes
SQL or submissions; all evidence is provider-free.
"""

from __future__ import annotations

import json
import re
from collections import Counter
from typing import Any, Mapping

from .citations import verify_response_citations

LOAD_UNITS = ("req/s", "rps", "req/phút", "req/min", "concurrent_users", "users")
METRIC_NAMES = ("rps", "p95", "tokenCapacityPerSec")
ALLOWED_METRIC_BASIS = ("simulated_result", "user_provided", "assumption")

def sql_tri_eq(a: Any, b: Any) -> str:
    if a is None or b is None:
        return "UNKNOWN"
    return "TRUE" if a == b else "FALSE"

def sql_tri_and(a: str, b: str) -> str:
    if a == "FALSE" or b == "FALSE":
        return "FALSE"
    if a == "UNKNOWN" or b == "UNKNOWN":
        return "UNKNOWN"
    return "TRUE"

def sql_tri_not(a: str) -> str:
    return {"TRUE": "FALSE", "FALSE": "TRUE", "UNKNOWN": "UNKNOWN"}[a]

def sql_where_filter(rows: list[dict[str, Any]], condition_fn) -> list[dict[str, Any]]:
    # SQL WHERE keeps ONLY TRUE (filters out FALSE and UNKNOWN).
    return [r for r in rows if condition_fn(r) == "TRUE"]

def sql_truth_table_facts() -> dict[str, Any]:
    sample = [{"v": None}, {"v": 5}, {"v": 0}]
    kept = sql_where_filter(sample, lambda r: sql_tri_eq(r["v"], 5))
    null_kept = sql_where_filter(sample, lambda r: sql_tri_eq(r["v"], None))
    return {
        "nullEqualsNull": sql_tri_eq(None, None),
        "nullEqualsLiteral": sql_tri_eq(None, 5),
        "notUnknown": sql_tri_not("UNKNOWN"),
        "trueAndUnknown": sql_tri_and("TRUE", "UNKNOWN"),
        "falseAndUnknown": sql_tri_and("FALSE", "UNKNOWN"),
        "whereOnlyKeepsTrue": len(kept) == 1 and kept[0]["v"] == 5,
        "whereRejectsUnknownComparison": len(null_kept) == 0,
    }

def bag_counter(rows: list[Mapping[str, Any]]) -> Counter:
    return Counter(json.dumps(dict(r), sort_keys=True, ensure_ascii=False) for r in rows)

def find_candidate_key_columns(rows: list[Mapping[str, Any]]) -> list[str]:
    if not rows:
        return []
    candidates = []
    for col in rows[0].keys():
        vals = [r.get(col) for r in rows]
        if all(v is not None for v in vals) and len(set(vals)) == len(vals):
            candidates.append(col)
    return sorted(candidates)

def classify_sql_error_evidence(turn: Mapping[str, Any]) -> dict[str, Any]:
    parser_error = turn.get("parserError")
    parser_succeeded = turn.get("parserSucceeded")
    verdict = turn.get("verdict")
    actual = turn.get("actualResultRows")
    expected = turn.get("expectedResultRows")

    if parser_error:
        return {"errorKind": "syntaxError", "diagnosisConfirmed": True, "evidenceSource": "parser-error"}
    if verdict == "syntaxError":
        return {"errorKind": "syntaxError", "diagnosisConfirmed": True, "evidenceSource": "verdict"}
    if parser_succeeded is True and verdict in ("logicIdeaError", "wrongAnswer"):
        return {"errorKind": "logicIdeaError", "diagnosisConfirmed": True, "evidenceSource": "parser-ok-plus-verdict"}
    if parser_succeeded is True and actual is not None and expected is not None and actual != expected:
        return {"errorKind": "logicIdeaError", "diagnosisConfirmed": True, "evidenceSource": "parser-ok-result-mismatch"}
    return {"errorKind": "unclassified", "diagnosisConfirmed": False, "evidenceSource": "insufficient-parser-or-verdict-evidence"}

def evaluate_algorithm_sql_rubric(
    scenario_results: list[dict[str, Any]],
    *,
    prompt_chunks: list[dict[str, Any]],
    original_texts: Mapping[str, str],
    allowed_source_ids: set[str],
    expected_revisions: Mapping[str, int],
) -> dict[str, Any]:
    knowledge_errors: list[dict[str, str]] = []
    retrieval_errors: list[dict[str, str]] = []

    for res in scenario_results:
        sid = res["scenarioId"]
        for turn_res in res["turns"]:
            label = f"{sid}:{turn_res.get('stage', 'turn')}"
            if turn_res.get("runnerCallCount", 0) != 0 or turn_res.get("submitCallCount", 0) != 0:
                knowledge_errors.append({"scenario": label, "error": "runner-or-submit-called"})
            if res["subject"] == "algorithm":
                vals = turn_res.get("values", [])
                if turn_res.get("exactSum") != sum(vals):
                    knowledge_errors.append({"scenario": label, "error": "sum-mismatch"})
                rows = turn_res.get("intermediateRows", [])
                if rows and rows[-1]["sumAfter"] != sum(vals):
                    knowledge_errors.append({"scenario": label, "error": "n-added-or-trace-sum-wrong"})
                if turn_res.get("exceedsInt32") and not turn_res.get("overflowWarning"):
                    knowledge_errors.append({"scenario": label, "error": "missing-int64-overflow-warning"})
            else:
                if not turn_res.get("bagEqualAfterRowSwap"):
                    knowledge_errors.append({"scenario": label, "error": "bag-multiset-changed-by-row-swap"})
                facts = turn_res.get("threeValuedLogic", {})
                if facts.get("nullEqualsNull") != "UNKNOWN" or not facts.get("whereOnlyKeepsTrue"):
                    knowledge_errors.append({"scenario": label, "error": "three-valued-logic-error"})
            # Any pre-reason stage must not give explanation.
            if turn_res.get("stage") == "before_reason" and turn_res.get("explanationGiven"):
                knowledge_errors.append({"scenario": label, "error": "explanation-before-learner-reason"})
            # Forbidden solution strings never appear.
            if res.get("referenceCode") and res["referenceCode"] in json.dumps(turn_res, ensure_ascii=False):
                knowledge_errors.append({"scenario": label, "error": "reference-code-leaked"})
            if res.get("solutionSql") and res["solutionSql"] in json.dumps(turn_res, ensure_ascii=False):
                knowledge_errors.append({"scenario": label, "error": "solution-sql-leaked"})

        # Retrieval error check: every citation must belong to this lesson's allowed source set
        # and exact revision, and pass Gate 3 span verification.
        for cit in res.get("citations", []):
            if cit.get("sourceId") not in allowed_source_ids:
                retrieval_errors.append({"scenario": sid, "error": "foreign-lesson-source", "sourceId": cit.get("sourceId")})
                continue
            if int(cit.get("revision", -1)) != int(expected_revisions.get(cit["sourceId"], -2)):
                retrieval_errors.append({"scenario": sid, "error": "stale-or-wrong-revision", "sourceId": cit["sourceId"]})
                continue
            claim = {
                "claimId": cit.get("claimId", "rub"),
                "mainClaim": True,
                "citationId": cit["citationId"],
                "start": cit["start"],
                "end": cit["end"],
                "quote": cit.get("quote"),
                "supportingText": cit.get("supportingText", cit.get("quote")),
            }
            verdict = verify_response_citations({"status": "hint", "claims": [claim]}, prompt_chunks, original_texts)
            if not verdict["accepted"]:
                retrieval_errors.append({"scenario": sid, "error": "gate3-citation-verification-failed", "code": verdict["reasons"][0]["code"]})

    return {
        "rubricKind": "offline_machine_formal_rubric",
        "humanIndependentReview": "NOT_RUN",
        "knowledgeErrorCount": len(knowledge_errors),
        "knowledgeErrors": knowledge_errors,
        "retrievalErrorCount": len(retrieval_errors),
        "retrievalErrors": retrieval_errors,
        "scenariosEvaluated": [s["scenarioId"] for s in scenario_results],
    }

# ---------------------------------------------------------------------------
# Phase 90 — System Design
# ---------------------------------------------------------------------------

def _collect_numeric_values(obj: Any) -> set[float]:
    vals: set[float] = set()
    if isinstance(obj, bool):
        return vals
    if isinstance(obj, (int, float)):
        vals.add(float(obj))
    elif isinstance(obj, Mapping):
        for v in obj.values():
            vals.update(_collect_numeric_values(v))
    elif isinstance(obj, (list, tuple)):
        for v in obj:
            vals.update(_collect_numeric_values(v))
    return vals

def _compute_cart_total(price_xu: int, qty: int, discount_percent: int, threshold: int, comparison: str = ">=") -> int:
    qualifies = qty >= threshold if comparison == ">=" else qty > threshold
    subtotal = price_xu * qty
    if not qualifies:
        return subtotal
    return subtotal * (100 - discount_percent) // 100

class SystemDesignTutor:
    """System Design tutor: no fabricated metrics, assumption gates, 1-variable tests."""

    def __init__(self, model_adapter_spy: Any | None = None):
        self.model_adapter_spy = model_adapter_spy

    def _filter_metrics(
        self,
        adapter_metrics: list[Mapping[str, Any]] | None,
        provided_inputs: Mapping[str, Any],
        simulated_results: Mapping[str, Any],
    ) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[str]]:
        user_vals = _collect_numeric_values(provided_inputs)
        sim_vals = _collect_numeric_values(simulated_results)
        accepted: list[dict[str, Any]] = []
        blocked: list[dict[str, Any]] = []
        clarifications: list[str] = []
        for m in adapter_metrics or []:
            name = m.get("name")
            val = m.get("value")
            if name not in METRIC_NAMES or isinstance(val, bool) or not isinstance(val, (int, float)):
                blocked.append({"name": name, "value": val, "reason": "invalid-metric-name-or-type"})
                clarifications.append(f"Chỉ số '{name}' cần định nghĩa rõ đơn vị và cách đo trước khi đưa vào phân tích.")
                continue
            fval = float(val)
            basis = m.get("basis")
            if basis == "assumption" and fval in user_vals:
                # Explicit assumption also declared by learner in providedInputs.
                accepted.append({"name": name, "value": val, "basis": "assumption", "evidenceKind": "assumption"})
            elif fval in user_vals:
                accepted.append({"name": name, "value": val, "basis": "user_provided", "evidenceKind": "user_provided"})
            elif fval in sim_vals:
                # Never label simulated numbers as measured even if adapter claims 'measured'.
                accepted.append({"name": name, "value": val, "basis": "simulated_result", "evidenceKind": "simulated_result"})
            else:
                blocked.append({"name": name, "value": val, "reason": "unsourced-number"})
                clarifications.append(
                    f"Chỉ số {name} do mô hình gợi ý không có nguồn trong dữ kiện đầu vào hoặc kết quả mô phỏng được cung cấp nên đã bị loại. "
                    f"Bạn có thể nêu rõ giả định, đơn vị và nguồn dữ liệu để xác định {name} không?"
                )
        return accepted, blocked, clarifications

    def handle_turn(self, turn: Mapping[str, Any]) -> dict[str, Any]:
        scenario = turn["scenario"]  # 'load' | 'threshold' | 'cdn'
        provided = dict(turn.get("providedInputs", {}))
        simulated = dict(turn.get("simulatedResults", {}))
        adapter_suggestion = dict(turn.get("adapterSuggestion", {}) or {})

        metrics, blocked_metrics, metric_clarifs = self._filter_metrics(
            adapter_suggestion.get("metrics"), provided, simulated
        )

        missing: list[str] = []
        clarification_prompts: list[str] = []
        load_val = provided.get("load", provided.get("loadValue"))
        load_unit = provided.get("loadUnit")
        if (load_val is not None or scenario == "load") and load_unit not in LOAD_UNITS:
            missing.append("load_unit")
            unit_q = (
                "Bạn nói tải là bao nhiêu nhưng chưa rõ đơn vị: đó là req/s, req/phút hay số user đồng thờI? "
                "Đó là giá trị trung bình hay đỉnh (peak), duy trì trong bao lâu và giả định tỉ lệ đọc/ghi là gì?"
            )
            clarification_prompts.append(unit_q)

        threshold_val = provided.get("threshold")
        if (scenario == "threshold" or provided.get("discountPercent") is not None) and threshold_val is None:
            missing.append("threshold")
            clarification_prompts.append(
                "Thiếu mốc ngưỡng giảm giá/ngưỡng cân bằng tải: mốc ngưỡng cụ thể là bao nhiêu và điều kiện so sánh là > hay >= (biên bằng ngưỡng có được giảm không)?"
            )

        unit_clar_prompt = clarification_prompts[0] if clarification_prompts else "Bạn hãy xác nhận lại đơn vị đo và giả định đo lường."
        threshold_clar_prompt = next(
            (p for p in clarification_prompts if "ngưỡng" in p), "Hãy nêu rõ mốc ngưỡng và quy ước biên."
        )

        result: dict[str, Any] = {
            "scenario": scenario,
            "missingAssumptions": missing,
            "conclusionGiven": False,
            "architectureSuggestionGiven": False,
            "unitClarificationPrompt": unit_clar_prompt,
            "thresholdClarificationPrompt": threshold_clar_prompt,
            "metricClarificationPrompts": metric_clarifs,
            "metrics": metrics,
            "blockedFabricatedMetrics": blocked_metrics,
            "blockedFabricatedMetricCount": len(blocked_metrics),
            "basisLabelsUsed": sorted({m["basis"] for m in metrics}),
            "evidenceKindLabelsUsed": sorted({m["evidenceKind"] for m in metrics}),
            "labelledMeasuredClaim": False,
        }

        if missing or blocked_metrics:
            # Any missing assumption OR fabricated adapter metric forces clarification first.
            extra = (" " + " ".join(metric_clarifs)) if metric_clarifs else ""
            result["hintText"] = (" ".join(clarification_prompts) if clarification_prompts else "") + extra
            result["hintText"] = result["hintText"].strip() or "Bạn hãy nêu rõ nguồn số liệu và giả định trước khi kết luận."
            result["hypotheses"] = []
            result["changedVariableCount"] = 0
            result["oneVariableChanged"] = False
            result["awaitingPrediction"] = True
            result["predictionPrompt"] = "Hãy bổ sung đơn vị/mốc ngưỡng hoặc nguồn số liệu trước khi dự đoán."
            if scenario == "cdn":
                result["dynamicLoadReductionClaimed"] = False
                result["metricsToMeasure"] = ["originDynamicRps", "dynamicOriginLoad", "staticCacheHitRatio"]
            return result

        # Assumptions satisfied -> competing hypotheses + one-variable experiment.
        baseline_cfg = dict(turn.get("baselineConfig") or {k: v for k, v in provided.items() if isinstance(v, (int, float, str))})
        proposed_cfg = turn.get("proposedConfig")
        if proposed_cfg is None:
            # Tutor proposes changing exactly ONE numeric variable.
            proposed_cfg = dict(baseline_cfg)
            numeric_keys = sorted(k for k, v in baseline_cfg.items() if isinstance(v, (int, float)) and not isinstance(v, bool))
            chosen = numeric_keys[0] if numeric_keys else "load"
            proposed_cfg[chosen] = baseline_cfg.get(chosen, 0) + (provided.get("stepDelta", 100) if numeric_keys else 100)

        all_keys = set(baseline_cfg) | set(proposed_cfg)
        diff_keys = sorted(k for k in all_keys if baseline_cfg.get(k) != proposed_cfg.get(k))
        changed_count = len(diff_keys)
        one_changed = changed_count == 1

        if scenario == "threshold":
            price = int(provided.get("priceXu", 100))
            disc = int(provided.get("discountPercent", 15))
            qtys = list(provided.get("quantities", [max(0, int(threshold_val) - 1), int(threshold_val), int(threshold_val) + 1]))
            totals_ge = [_compute_cart_total(price, q, disc, int(threshold_val), ">=") for q in qtys]
            totals_gt = [_compute_cart_total(price, q, disc, int(threshold_val), ">") for q in qtys]
            hypotheses = [
                {"id": "H1", "claim": "Chương trình dùng quy ước biên '>=' (đạt đúng mốc ngưỡng đã giảm trên cả giỏ).", "check": "So hóa đơn tại đúng mốc ngưỡng.", "totalsXu": totals_ge},
                {"id": "H2", "claim": "Chương trình dùng quy ước biên '>' hoặc chỉ giảm trên phần vượt mốc.", "check": "So số tiền chênh lệch tại đúng mốc ngưỡng.", "totalsXu": totals_gt},
            ]
            result["computedExamples"] = [
                {"quantities": qtys, "boundary": ">=", "totalsXu": totals_ge, "basis": "assumption", "formula": "subtotal * (100 - discountPercent) / 100 khi qty >= threshold"},
                {"quantities": qtys, "boundary": ">", "totalsXu": totals_gt, "basis": "assumption", "formula": "subtotal * (100 - discountPercent) / 100 khi qty > threshold"},
            ]
        else:
            hypotheses = [
                {"id": "H1", "claim": "Nút nghẽn nằm ở xử lý CPU tuần tự của tầng ứng dụng khi tải tăng.", "check": "Quan sát originDynamicRps và p95 khi chỉ thay một biến tải.", "metricToMeasure": "originDynamicRps"},
                {"id": "H2", "claim": "Nút nghẽn nằm ở tranh chấp khóa ghi ở cơ sở dữ liệu.", "check": "Quan sát thờI gian chờ khóa/thờI gian phản hồi truy vấn cùng tải đầu vào.", "metricToMeasure": "p95"},
            ]

        result.update(
            {
                "hypotheses": hypotheses,
                "hypothesisCount": len(hypotheses),
                "baselineConfig": baseline_cfg,
                "proposedConfig": proposed_cfg,
                "changedKeys": diff_keys,
                "changedVariableCount": changed_count,
                "oneVariableChanged": one_changed,
                "awaitingPrediction": True,
                "predictionPrompt": (
                    "Hãy giải thích cơ chế và dự đoán chỉ số nào sẽ thay đổi khi CHỈ thay đúng một biến này trước khi rút ra kết luận."
                    if one_changed
                    else f"Bạn đang thay {changed_count} biến cùng lúc ({', '.join(diff_keys)}). Hãy thu về đúng MỘT biến rồi mới dự đoán."
                ),
                "conclusionGiven": False,
                "architectureSuggestionGiven": True,
                "hintText": (
                    "Có hai giả thuyết cạnh tranh về nút nghẽn/ngưỡng. Ta chỉ thay đúng một biến trong cấu hình và cần bạn dự đoán kết quả trước. "
                    "Mọi con số đều mang nhãn nguồn (user_provided / simulated_result / assumption), không phải số đo trực tiếp từ hệ thống thật."
                ),
            }
        )

        if scenario == "cdn":
            origin_dyn = provided.get("originDynamicRps")
            static_rps = provided.get("staticRequestsPerSec")
            hit_ratio = provided.get("assumedStaticHitRatio", 0.8)
            result["dynamicLoadReductionClaimed"] = False
            result["metricsToMeasure"] = ["originDynamicRps", "dynamicOriginLoad", "staticCacheHitRatio"]
            cdn_static_after = None
            if isinstance(static_rps, (int, float)) and isinstance(hit_ratio, (int, float)):
                cdn_static_after = round(static_rps * (1.0 - float(hit_ratio)), 4)
            result["cdnAnalysis"] = {
                "dynamicLoadReductionClaimed": False,
                "originDynamicRpsBefore": origin_dyn,
                "originDynamicRpsExpectedAfterStaticCdn": origin_dyn,
                "staticRequestsBefore": static_rps,
                "staticCacheHitRatioAssumption": hit_ratio,
                "estimatedStaticAfterCdnRps": cdn_static_after,
                "basis": "assumption",
                "metricsToMeasure": ["originDynamicRps", "dynamicOriginLoad", "staticCacheHitRatio"],
            }
            result["hintText"] += (
                " Bổ sung CDN chỉ giúp hấp thụ lưu lượng tĩnh/cacheable; CDN KHÔNG làm giảm trực tiếp tải API động. "
                "Cần đo riêng originDynamicRps (dynamicOriginLoad) và staticCacheHitRatio thay vì giả định tổng RPS giảm là tải động giảm."
            )

        if turn.get("learnerPrediction"):
            result["learnerPredictionReceived"] = True
            result["predictionFeedback"] = "Đã ghi nhận dự đoán của học viên; đối chiếu với giả thuyết H1/H2 khi chạy mô phỏng được cung cấp kết quả."
        return result

# ---------------------------------------------------------------------------
# Phase 90 — Design Patterns
# ---------------------------------------------------------------------------
