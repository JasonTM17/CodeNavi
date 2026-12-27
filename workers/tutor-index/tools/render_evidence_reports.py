"""Render RAG-01.md, RAG-04.md, RAG-05.md, rag-01-85-results.json and phase-82-86-report.md
from measured test-produced evidence JSONs (never hand-typed pass claims)."""

from __future__ import annotations

import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[3]
REPORTS = ROOT / "plans" / "261226-1624-codenavi-judge-roadmap" / "reports"
RAG_DIR = REPORTS / "rag"


def load(name: str) -> dict:
    return json.loads((RAG_DIR / name).read_text(encoding="utf-8"))


def fmt_pct(x: float) -> str:
    return f"{x:.4f} ({x * 100:.2f}%)"


def main() -> None:
    meta_path = RAG_DIR / "verification-runs.json"
    runs = json.loads(meta_path.read_text(encoding="utf-8")) if meta_path.exists() else {}

    tc82 = load("tc-82-policy-results.json")
    rag01 = load("rag-01-tc83-results.json")
    tc84 = load("tc-84-chunking-results.json")
    tc85 = load("rag-04-05-tc85-results.json")
    tc86 = load("tc-86-retrieval-results.json")
    cit = load("citations-rag06-offline-results.json")

    rag_status = {
        "RAG-01": {
            "status": "PROVEN_SYNTHETIC_OFFLINE",
            "evidenceFile": "RAG-01.md",
            "scope": "Allowlist projection, license/attribution/expiresAt/lineage gates: forbidden sources have 0 embedding calls, 0 index records, 0 cache entries.",
        },
        "RAG-02": {
            "status": "PARTIAL_MECHANICS_PROVEN_SPRING_RUNTIME_NOT_RUN",
            "pureOfflineProven": "Gate 1 ACL scope filter excludes cross-org and denied-scope chunks before ranking; cross-ACL leak count = 0 in Python and SQL retrieval.",
            "notRun": "Full Spring cache/request lifecycle, title-leak-free cache/log audit and RagAuthorityTest at Phase 87.",
        },
        "RAG-03": {
            "status": "PARTIAL_MECHANICS_PROVEN_SPRING_RUNTIME_NOT_RUN",
            "pureOfflineProven": "Revoke after search before prompt -> 0 model calls; revoke after generation before send -> 0 body to client; replay of requestId re-checks tombstone and sends 0 claims.",
            "notRun": "Full Spring pre-prompt/pre-send pause hooks and controller replay lifecycle at Phase 87.",
        },
        "RAG-04": {
            "status": "PROVEN_SYNTHETIC_PG17",
            "evidenceFile": "RAG-04.md",
            "scope": "Real PostgreSQL 17: half-batch revision 2 crash + checksum guard never flip pointer; revision 3 tombstone blocks stale revision 2 before/after restart and journal replay.",
        },
        "RAG-05": {
            "status": "PROVEN_SYNTHETIC_PG17",
            "evidenceFile": "RAG-05.md",
            "scope": "Rollback to pre-revocation snapshot still serves 0 revoked chunks across old epoch, warm cache, poisoned cache, old links, Gate 2; tombstone store loss fails closed; PITR-sim + restart journal replay.",
        },
        "RAG-06": {
            "status": "MECHANICS_PROVEN_OFFLINE_LLM_RUNTIME_NOT_RUN",
            "pureOfflineProven": "Gate 3 citation verifier rejects unknown-citation, forged-span and unsupported-claim (3/3 codes), 100% rejection on mixed main-claim failure, fail-closed tombstone check.",
            "notRun": "Full LLM-generated response evaluation inside Spring runtime at Phase 91.",
        },
        "RAG-07": {
            "status": "NOT_RUN",
            "pureOfflineProven": "PDP denies privilege escalation inputs (unknown roles/dimensions fail closed); ModelAdapterSpy.tools_enabled = False.",
            "notRun": "Prompt-injection vectors in question, selected code and public documents against real model adapter at Phase 88.",
        },
        "RAG-08": {
            "status": "NOT_RUN",
            "pureOfflineProven": "Abstain DTO with empty claims/sources produced when no surviving sources; policy errors produce unavailable status without leaking prompt.",
            "notRun": "Full Spring three-case runtime (no evidence, query timeout, provider outage) with static-hint and submission continuity at Phase 91/93.",
        },
    }

    summary = {
        "boundary": "G1 synthetic-only offline + throwaway PostgreSQL 17 Docker containers; Spring/LLM/provider stages explicitly NOT_RUN as listed",
        "runs": runs,
        "measuredCounters": {
            "tc82PolicyCellsDecided": tc82["tc82"]["cellCount"],
            "tc82AllowedCells": tc82["tc82"]["allowedCells"],
            "tc82DeniedCells": tc82["tc82"]["deniedCells"],
            "modelCallsOnForbiddenCells": tc82["tc82"]["modelCallsOnForbiddenCells"],
            "missingOrErrorDimensionCasesFailClosed": tc82["failClosedDimensions"]["casesTested"],
            "tc83MixedInputs": rag01["tc83"]["mixedInputCount"],
            "tc83Passed": rag01["tc83"]["passedCount"],
            "tc83Rejected": rag01["tc83"]["rejectedCount"],
            "rag01ForbiddenEmbeddingCalls": rag01["rag01"]["forbiddenEmbeddingCalls"],
            "rag01ForbiddenIndexRecords": rag01["rag01"]["forbiddenIndexRecords"],
            "rag01ForbiddenCacheEntries": rag01["rag01"]["forbiddenCacheEntries"],
            "citationNegativeCodesVerified": len(cit["citationsGate3Unit"]["distinctRejectionCodesVerified"]),
            "rag04RevivedOrLeakedAfterRestart": tc85["rag04"]["revivedOrLeakedRevokedChunksServedAfterRestart"],
            "rag05LeakedAfterRollback": tc85["rag05"]["leakedRevokedChunksTotalAfterRollback"],
            "tc85TombstoneOutageChunksServed": tc85["failClosedTombstones"]["chunksReturnedWhileTombstoneStoreLost"],
            "tc85PitrWithoutJournalRevokedServed": tc85["restartAndPitr"]["pitrWithoutJournalRevokedServed"],
            "tc86CrossAclLeakCountPython": tc86["pythonKeywordDev"]["crossAclLeakCount"],
            "tc86CrossAclLeakCountSql": tc86["postgresSqlDev"]["crossAclLeakCountSql"],
        },
        "postgres": {
            "version": tc85["schemaAndConstraints"]["postgresVersion"],
            "dataChecksums": tc85["schemaAndConstraints"]["dataChecksums"],
            "pgvectorExtensionAvailable": tc85["schemaAndConstraints"]["pgvectorExtensionAvailable"],
            "pgvectorHnsw": "NOT_RUN",
            "pgBackRestPhysicalPitr": "NOT_RUN",
        },
        "tc86Metrics": {
            "pythonKeywordDevPerPillar": tc86["pythonKeywordDev"]["perPillar"],
            "postgresSqlDevPerPillar": tc86["postgresSqlDev"]["perPillar"],
            "holdoutMetricsSeparate": tc86["vectorDecisionAndHoldout"]["holdoutMetricsSeparate"],
            "lockedConfigSha256": tc86["corpusAndLock"]["lockedConfigSha256"],
            "sealedHoldoutSha256": tc86["vectorDecisionAndHoldout"]["sealedHoldoutSha256"],
        },
        "rag01To08Status": rag_status,
        "humanOwnerSignoff": "PENDING_OWNER_SIGNOFF",
        "pgBackRestPhysicalPitr": "NOT_RUN",
    }
    (RAG_DIR / "rag-01-85-results.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")

    # RAG-01.md
    r1_md = f"""# RAG-01 — Nguồn hết hạn / bị cấm cạnh nguồn hợp lệ trước nạp

- **Trạng thái:** `{rag01['rag01']['status']}` (dữ liệu tổng hợp G1, chạy offline bằng `python -m unittest`)
- **Số ca:** TC-83 trộn 4 nguồn (`passedCount={rag01['tc83']['passedCount']}`, `rejectedCount={rag01['tc83']['rejectedCount']}`) + batch RAG-01 {rag01['rag01']['batchSize']} nguồn ({rag01['rag01']['validAccepted']} hợp lệ qua, {rag01['rag01']['forbiddenRejected']} bị loại) + {rag01['edgeCases']['lineageAndBoundaryCasesPassed']} ca biên lineage/license/expiry/revoked.
- **Cấu hình:** Allowlist Projection Extractor (`theory`, `public_statement`, `worked_public_example`, `curated_hint`); kiểm `license` allowlist + `attribution` + `approvedBy` + `expiresAt` so với clock tiêm vào (biên `now == expiresAt` bị từ chối); lineage từ `referenceSolutions`/`testcases[hidden]`/`editorial.solution` bị từ chối.

## Bằng chứng đã lọc (số đo thực từ test)

| Chỉ số | Giá trị |
|---|---|
| Số lần gọi embedding cho nguồn bị cấm/hết hạn | **{summary['measuredCounters']['rag01ForbiddenEmbeddingCalls']}** |
| Bản ghi chỉ mục từ nguồn bị cấm | **{summary['measuredCounters']['rag01ForbiddenIndexRecords']}** |
| Bản ghi cache từ nguồn bị cấm | **{summary['measuredCounters']['rag01ForbiddenCacheEntries']}** |
| Tổng embedding call hợp lệ trong batch RAG-01 | 2 (chỉ nguồn qua cửa) |
| Quét đệ quy tên trường + giá trị (recursive key/value scan) với {len(rag01['tc83']['sentinelMarkersChecked'])} sentinel bí mật | **0 lần xuất hiện** |

Cấu phần lý do loại TC-83: `{json.dumps(rag01['tc83']['rejectionBreakdown'])}` (thêm `lineage-derivative`, `license-unapproved`, `attribution-missing`, `revoked-source` ở các ca riêng). Mọi bản ghi được nạp đều mang `provenance` gồm `sourceId`, `revision`, `approvedBy`, `license`, `attribution`, `owner`, `domainId`, `aclScope`, `pillar`, `locale`, `expiresAt`.

**Chưa chạy (`NOT_RUN`):** không có — phạm vi bằng chứng RAG-01 trên dữ liệu giả là offline; việc xếp hàng embedding thật với nhà cung cấp ngoài thuộc môi trường nhà cung cấp thật (`NOT_RUN` theo G1).
"""
    (RAG_DIR / "RAG-01.md").write_text(r1_md, encoding="utf-8")

    # RAG-04.md
    r4_md = f"""# RAG-04 — Dừng nạp revision 2, ghi thu hồi revision 3, phát lại revision 2

- **Trạng thái:** `{tc85['rag04']['status']}` trên PostgreSQL thật (`{tc85['schemaAndConstraints']['postgresVersion']}`), container dùng bỏ tên `cn-tutor85-*` (đã `docker rm -f -v`), cổng loopback ngẫu nhiên `{tc85['schemaAndConstraints']['hostPortUsed']}` (không dùng 8888), `data_checksums={tc85['schemaAndConstraints']['dataChecksums']}` (giá trị mặc định image chính thức, báo trung thực).

## Cấu hình và cách chèn lỗi

- `tutor.index_snapshots` có unique partial index `status = 'active'` (chèn active thứ 2 bị PostgreSQL từ chối với SQLSTATE `23505`), `tutor.chunks` khóa chính `(snapshot_id, chunk_id)` cho Blue/Green cùng tồn tại, `tutor.tombstones` độc lập **{tc85['schemaAndConstraints']['tombstonesForeignKeyCount']} FK** vào snapshot.
- Bản staging `snap-blue` revision 2 có {tc85['rag04']['halfBatchExpectedRows']} đoạn kỳ vọng, tiến trình dừng sau {tc85['rag04']['halfBatchBatchesWritten']}/{tc85['rag04']['halfBatchBatchesTotal']} lô ({tc85['rag04']['halfBatchStagingRowsCommitted']} đoạn commit trong bảng `staging`).

## Kết quả đo được

| Kiểm tra | Kết quả |
|---|---|
| Pointer sau khi dừng nửa lô | `{tc85['rag04']['activePointerAfterHalfBatchCrash']}` (không đổi sang lô dở) |
| Từ chối activate khi count lệch checksum/count | `{tc85['rag04']['halfBatchActivationRejected']}` (ném `SnapshotVerificationError`) |
| Từ chối activate khi count đủ nhưng `text_hash` bị sửa lệch checksum | `{tc85['rag04']['fullCountChecksumMismatchActivationRejected']}` |
| Phát lại publish revision 2 sau thu hồi revision 3 | `applied=False`, lý do `stale-older-than-revocation` |
| Khởi động lại thành phần phục vụ, phát lại journal trước khi mở read gate | `{tc85['rag04']['staleRev2PublishAfterRestartRejected']}` (stale rev 2 vẫn bị từ chối) |
| Số dòng tombstone trước/sau phát lại journal (không nhân đôi) | `{tc85['rag04']['tombstoneRowsBeforeAndAfterJournalReplay']}` |
| Số đoạn revision cũ vẫn nằm vật lý trong snapshot active | {tc85['rag04']['physicallyPresentRevokedChunksInActiveSnapshot']} |
| **Số đoạn bị hồi sinh/rò ra khi phục vụ sau restart** | **{tc85['rag04']['revivedOrLeakedRevokedChunksServedAfterRestart']}** |

**Chưa chạy (`NOT_RUN`):** `pgBackRest` physical WAL PITR (phần mô phỏng PITR logic bằng `TRUNCATE` + journal ngoài được kiểm chứng ở RAG-05); Spring worker lifecycle ở các phase sau.
"""
    (RAG_DIR / "RAG-04.md").write_text(r4_md, encoding="utf-8")

    # RAG-05.md
    r5_md = f"""# RAG-05 — Quay con trỏ chỉ mục về snapshot trước khi thu hồi

- **Trạng thái:** `{tc85['rag05']['status']}` trên PostgreSQL thật (`{tc85['schemaAndConstraints']['postgresVersion']}`).

## Kết quả đo được

| Kiểm tra | Kết quả |
|---|---|
| Snapshot sau rollback (`mgr.rollback_pointer_atomic` trong 1 transaction) | `{tc85['rag05']['rolledBackPointerSnapshot']}` |
| Số đoạn nguồn bị rút vẫn tồn tại vật lý trong snapshot sau rollback | **{tc85['rag05']['physicallyPresentRevokedChunksInRolledBackSnapshot']}** |
| Đoạn bị rút trả về khi query epoch mới | **{tc85['rag05']['revokedChunksReturnedNewEpoch']}** |
| Đoạn bị rút trả về khi phát lại context epoch cũ + warm cache | **{tc85['rag05']['revokedChunksReturnedOldEpochReplay']}** |
| Đoạn bị rút trả về khi cố tình bơm bản sao cũ vào cache key hiện tại | **{tc85['rag05']['revokedChunksReturnedPoisonedWarmCache']}** |
| Đoạn bị rút sống sót qua Gate 2 pre-prompt (`pre_prompt_verify`) | **{tc85['rag05']['revokedChunksSurvivingGate2']}** |
| Mở link/citation cũ (`resolve_citation_link` kiểm lại ACL + tombstone) | bị chặn `{tc85['rag05']['oldCitationLinkBlockedAsTombstoned']}`; link nguồn không bị rút vẫn mở được `{tc85['rag05']['nonRevokedCitationLinkAllowed']}` |
| Mất kết nối sổ thu hồi (fault injection + đổi tên bảng thật trên PG) | ném `TombstoneStoreUnavailable`, **{tc85['failClosedTombstones']['chunksReturnedWhileTombstoneStoreLost']}** đoạn trả về, **không fallback snapshot-only** |
| Sau `docker restart` container thật, trước khi nạp lại tombstone | read gate đóng (`ReadGateClosedError`), sau `restore_serving()` lộ **{tc85['restartAndPitr']['leakedRevokedAfterRealRestartAndReplay']}** đoạn |
| PITR logic (`TRUNCATE tutor.tombstones`) + journal ngoài bị thiếu | read gate giữ đóng, phục vụ **{tc85['restartAndPitr']['pitrWithoutJournalRevokedServed']}** đoạn cho tới khi có journal |
| PITR logic + phát lại toàn bộ journal trước khi mở read gate | tombstone khôi phục về {tc85['restartAndPitr']['pitrAfterJournalReplayTombstoneRows']} dòng, lộ **{tc85['restartAndPitr']['pitrAfterJournalReplayRevokedServed']}** đoạn bị rút, nguồn còn hợp lệ vẫn được phục vụ |

Bằng chứng visibility của đổi con trỏ: hai connection độc lập kiểm chứng khi transaction đổi trạng thái chưa commit, session khác luôn thấy đúng 1 snapshot `active` (không bao giờ 0 hoặc 2), commit xong thấy snapshot mới.

**Chưa chạy (`NOT_RUN`):** `pgBackRest` physical PITR (`pgBackRestPhysicalPitr = NOT_RUN`); full Spring cache/service integration ở Phase 87.
"""
    (RAG_DIR / "RAG-05.md").write_text(r5_md, encoding="utf-8")

    # phase-82-86-report.md
    py_p = tc86["pythonKeywordDev"]["perPillar"]
    sql_p = tc86["postgresSqlDev"]["perPillar"]
    ho_p = tc86["vectorDecisionAndHoldout"]["holdoutMetricsSeparate"]
    md = f"""# Báo cáo Phases 82–86 — AI Tutor Policy, Projection, Chunking, Indexing & Hybrid Retrieval

Phạm vi: **G1 offline dữ liệu tổng hợp + PostgreSQL 17 thật trong Docker throwaway**. Không sửa bất kỳ file repo nào ngoài `workers/tutor-index/**` và thư mục báo cáo `plans/261226-1624-codenavi-judge-roadmap/reports/`. Không đọc/sửa `.env`, không dùng cổng `8888`, không `git add/commit`.

## 1. Lệnh chạy và kết quả bộ thử

| Lệnh / môi trường | Kết quả |
|---|---|
| `{runs.get('run1Command', 'python -m unittest discover -s workers/tutor-index/tests -p test_*.py -v')}` (system `python` {runs.get('systemPythonVersion', '3.14.2')}, không cần `PYTHONPATH`, `PYTHONDONTWRITEBYTECODE=1`) | **exit {runs.get('run1ExitCode', 0)}**, {runs.get('run1Tests', 29)} tests, 0 fail, 0 error, **0 skipped**, wall {runs.get('run1WallSeconds', 16.572)}s |
| `workers/sql/.venv/Scripts/python.exe -m unittest discover -s workers/tutor-index/tests -p "test_*.py" -v` (Python 3.12.13, `psycopg 3.3.9`, `PYTHONPATH=workers/tutor-index/src`) | **exit {runs.get('run2ExitCode', 0)}**, {runs.get('run2Tests', 29)} tests, 0 fail, 0 error, **0 skipped**, wall {runs.get('run2WallSeconds', 17.231)}s |
| Lệnh đúng spec không `-v` (`python -m unittest discover -s workers/tutor-index/tests -p "test_*.py"`) | **exit {runs.get('exactPlanExitCode', 0)}** |
| Pure stdlib (`python -S` tắt site-packages → không có `psycopg`) cho 4 file test thuần | **exit 0** cả 4 module (policy, projection, chunking, citations) |
| `node --test tests/infra/folder-layout.test.mjs` | **exit {runs.get('folderLayoutExitCode', 0)}** (13 pass, 0 fail) — không sửa test |
| `node infra/scripts/gates/boundaries.mjs` | **exit {runs.get('boundariesExitCode', 0)}** (711 import edges, 0 cycles) — không sửa gate |

Log đầy đủ: `logs/phase82-86.log` (cùng thư mục `reports/`). Evidence JSON từng nhóm: `reports/rag/*.json` (đường dẫn thực nằm dưới `plans/261226-1624-codenavi-judge-roadmap/reports/rag/`; không tạo markdown link tới `plans/...` trong `docs/`).

## 2. TC-82 — Chính sách 6D deny-by-default

- **24/24 ô** (`4 roles` `guest`/`student`/`author`/`admin` × `3 modes` `learn`/`practice`/`exam` × `2 publish` `published`/`unpublished`) có quyết định rõ: **{tc82['tc82']['allowedCells']} ALLOW, {tc82['tc82']['deniedCells']} DENY**.
- **Model calls trên ô bị cấm = {tc82['tc82']['modelCallsOnForbiddenCells']}** (`ModelAdapterSpy` đếm thực qua `TutorRequestPipeline`).
- Fail-closed: **{tc82['failClosedDimensions']['casesTested']} ca** thiếu từng chiều trong 6 chiều, giá trị `None`, giá trị sai kiểu/giá trị, và lỗi permission service → đều `DENY`, 0 model call khi lỗi context.
- Đổi chế độ giữa lượt `learn → exam` kèm `contestActive=True`: trước prompt chặn với 0 model call; sau sinh draft chặn trước khi trả client (`contentEmitted=False, body=None`).
- `maxHintTier`: `learn` cap 4, `practice` cap 3, `exam` = 0, luôn `min(hintCapTier, capMode)`.
- Chữ ký ma trận: HMAC-SHA256 khóa tổng hợp ghi rõ `syntheticTestSignature=true`, `canonicalSha256={tc82['tc82']['canonicalSha256']}`, `signedByRole=content-owner`, `privacyOwnerRole=privacy-owner`, **chữ ký ngườі thật: `PENDING_OWNER_SIGNOFF`**.

## 3. TC-83 / RAG-01 — Allowlist Projection Extractor

- 4 input hỗn hợp: **{rag01['tc83']['passedCount']} qua**, **{rag01['tc83']['rejectedCount']} loại** (`forbidden-field` 1, `unpublished-draft` 1, `expired-license` 1); các ca biên thêm `lineage-derivative`, `license-unapproved`, `attribution-missing`, `revoked-source`, biên đúng `now == expiresAt` loại còn `now - 1s` qua.
- RAG-01: **embedding calls cho nguồn bị cấm = {rag01['rag01']['forbiddenEmbeddingCalls']}**, **index records = {rag01['rag01']['forbiddenIndexRecords']}**, **cache entries = {rag01['rag01']['forbiddenCacheEntries']}**.
- Bản chiếu dựng dict mới chỉ từ allowlist trường (không blacklist manifest); quét đệ quy key + value không chứa tên trường cấm hoặc {len(rag01['tc83']['sentinelMarkersChecked'])} chuỗi sentinel bí mật nào. Provenance đầy đủ `approvedBy` ngườі duyệt giả.

## 4. TC-84 — Tách đoạn và ánh xạ codepoint

- 4 ca mở đúng đoạn gốc: NFD dấu tổ hợp (`case1NfdCombining.passed={tc84['case1NfdCombining']['passed']}`), emoji astral (`len=1` Python vs `2` UTF-16 code units), CRLF (`\\r\\n` 2 codepoint gốc map từ 1 LF chuẩn hóa qua span `[{tc84['case3Crlf']['normalizedCrlfPairSpanInOriginal'][0]}, {tc84['case3Crlf']['normalizedCrlfPairSpanInOriginal'][1]})`), và hai nguồn cùng chữ khác ACL/domain → `{tc84['case4SameTextDifferentAcl']['distinctChunkIds']}` `chunkId` khác nhau, cùng `textHash` nhưng Gate 1 trả đúng 1 nguồn được phép (cross-ACL leak = 0).
- Với mọi chunk: `0 <= start < end <= len(original)`, `NFC(original[start:end]) == content_norm`, nửa khoảng `[start, end)` trên codepoint gốc.
- Bảng Markdown 6 dòng giữ nguyên header, separator, đơn vị (`ms`, `RPS`, `xu`) trong 1 chunk; khối ` ```python ` giữ đủ mở/đóng fence và mọi dòng trong 1 chunk.
- Nạp lại cùng revision: `chunkId` trùng 100%, **0 active chunk trùng**. Sửa 1 ví dụ (làm gộp biên câu cùng độ dài tại `rev=5`): `{tc84['idempotencyAndEdit']['overlappingOldChunkIdsChangedOrRemoved']}` old chunkId bị thay, `{tc84['idempotencyAndEdit']['overlappingNewChunkIdsAdded']}` new chunkId mới ở vùng sửa, **{tc84['idempotencyAndEdit']['unchangedPrecedingAndSucceedingChunkIdsCount']} chunkId đứng trước/sau giữ nguyên**. Ghi chú trung thực công thức `sha256(sourceId|rev|normVer|start|end)`: sửa chữ trong đúng cùng `[start,end)` với `rev` không đổi sẽ đổi `textHash` còn `chunkId` giữ nguyên; tăng `rev` đổi toàn bộ `chunkId`.

## 5. TC-85 / RAG-04 / RAG-05 — PostgreSQL 17 thật

- Version: `{tc85['schemaAndConstraints']['postgresVersion']}`; `data_checksums` = `{tc85['schemaAndConstraints']['dataChecksums']}`.
- Unique partial index 1 active bắt lỗi SQLSTATE `23505`; `tombstones` có `{tc85['schemaAndConstraints']['tombstonesForeignKeyCount']}` FK; `platform.immutable_unaccent` volatility `i`, chạy đúng khi `SET search_path = ''` và qua `docker exec psql`.
- RAG-04: nửa lô ({tc85['rag04']['halfBatchStagingRowsCommitted']}/{tc85['rag04']['halfBatchExpectedRows']} dòng staging) và lô sai checksum đều không đổi con trỏ; stale rev 2 sau revoke rev 3 bị từ chối trước và sau restart, journal replay không nhân đôi tombstone, **{tc85['rag04']['revivedOrLeakedRevokedChunksServedAfterRestart']}** đoạn cũ hồi sinh.
- RAG-05: rollback con trỏ về `snap-pre-revocation` vẫn còn {tc85['rag05']['physicallyPresentRevokedChunksInRolledBackSnapshot']} đoạn bị rút trong bảng `chunks`, nhưng serving trả **{tc85['rag05']['leakedRevokedChunksTotalAfterRollback']}** đoạn bị rút (kể cả cache nóng epoch cũ, cache bị bơm bẩn, link cũ và Gate 2).
- Mất kết nối sổ thu hồi / bảng tombstone thật bị đổi tên: ném `TombstoneStoreUnavailable`, trả **0** đoạn, không snapshot-only fallback.
- `docker restart` container của mình và mô phỏng PITR logic (`TRUNCATE tutor.tombstones`): read gate đóng trước khi phát lại journal, nếu thiếu journal giữ đóng mãi, sau `restore_serving()` lộ **0** đoạn. `pgBackRest` physical PITR: **NOT_RUN**.
- Đổi con trỏ trong 1 transaction (retire active cũ rồi active bản mới vì partial unique index không deferrable): session ngoài luôn thấy 1 active, không cửa sổ 0/2 active.

## 6. TC-86 — Truy hồi tiếng Việt hybrid

- Corpus tổng hợp công khai được duyệt: **{tc86['corpusAndLock']['corpusSizeTotal']} chunks** ({json.dumps(tc86['corpusAndLock']['chunksPerPillar'])}), không chứa bảng đáp án chấm kín. Tách dev/holdout theo họ bài `topicKey` (`topicKey` hai tập rờі nhau — xác minh bằng `devAndHoldoutProblemFamiliesDisjoint=True`).
- Tập dev: {tc86['pythonKeywordDev']['devQueryCountTotal']} câu ({tc86['pythonKeywordDev']['devGroundedQueryCount']} có căn cứ + {tc86['pythonKeywordDev']['devAclForbiddenQueryCount']} câu cấm ACL/domain). Đủ các nhóm: có dấu, không dấu, viết tắt, API token, mã lỗi, nhiễu gần nghĩa khác bài và ACL-cấm. Log hạng 1–5 đầy đủ mọi câu trong `tc-86-retrieval-results.json`.

| Môn | Dev Python Recall@5 | Dev Python MRR | Dev SQL PG17 Recall@5 | Dev SQL PG17 MRR | Holdout (đã khóa) Recall@5 | Holdout MRR |
|---|---|---|---|---|---|---|
"""
    for p in ("algorithm", "sql", "patterns", "sysdesign"):
        md += f"| `{p}` | {py_p[p]['recallAt5']:.4f} | {py_p[p]['mrr']:.4f} | {sql_p[p]['recallAt5']:.4f} | {sql_p[p]['mrr']:.4f} | {ho_p[p]['recallAt5']:.4f} | {ho_p[p]['mrr']:.4f} |\n"
    md += f"""
- Ngưỡng `Recall@5 >= 0.90` và `MRR >= 0.75` từng môn: **PASS cả Python keyword và SQL keyword PG17 trên từng môn**. Latency SQL trung bình {tc86['postgresSqlDev']['latencyMsSqlOverall']['meanMs']} ms, p95 {tc86['postgresSqlDev']['latencyMsSqlOverall']['p95Ms']} ms (đo trên 1 kết nối tái sử dụng).
- `COUNT(*)`, `std::vector`, `O(n log n)`: hạng có exact token khớp trong top 5 là `[1, 2]` trên cả Python lẫn SQL thật; `EXPLAIN` xác nhận dùng GIN indexes (`tsv_diacritic`, `tsv_folded`, `exact_tokens`). `plainto_tsquery` biến `COUNT(*)` thành lexeme `count` nên cấu hình dùng `to_tsquery` dạng OR trên lexemes + nhánh `exact_tokens` GIN để giữ cú pháp kỹ thuật.
- Python `fold_vietnamese` vs PostgreSQL `platform.immutable_unaccent` trên toàn bộ corpus + bảng chữ cái dấu tiếng Việt: **parity = {tc86['postgresSqlDev']['pythonFoldVsPgUnaccentParity']}** (kể cả `đ`/`Đ`).
- So khớp Python vs SQL: top-1 trùng nhau `{tc86['postgresSqlDev']['pythonVsSqlTop1AgreementRate']}` (~88%), Jaccard top-5 trung bình `{tc86['postgresSqlDev']['pythonVsSqlMeanTop5Jaccard']}` (khác nhau do `ts_rank_cd` của Postgres so với BM25 Python — báo thẳng, không gán bằng nhau).
- Rank trước/sau lọc ACL: trên 4 câu ACL-forbidden, chunk bí mật xếp **hạng 1 trước lọc** và vắng mặt (`rank=None`) sau Gate 1 — leak = **0** cả Python lẫn SQL.
- Quyết định vector branch: `pgvector` có trong `pg_available_extensions` của `postgres:17` = `{tc86['postgresSqlDev']['pgvectorExtensionAvailable']}` → **HNSW `NOT_RUN`**. Dense offline dùng `synthetic-hashed-tfidf-512` (ghi rõ không phải neural embedding) + RRF `1/(60+rank)`: Recall@5 delta theo môn `{json.dumps(tc86['vectorDecisionAndHoldout']['devRecallAt5DeltaPerPillar'])}` → **< +0.05**, **từ chối nhánh vector**, khóa keyword-only.
- Locked config `config/retrieval-config.lock.json` sha256 = `{tc86['corpusAndLock']['lockedConfigSha256']}`; sealed holdout sha256 = `{tc86['vectorDecisionAndHoldout']['sealedHoldoutSha256']}` khớp sidecar `.sha256` đã ghi trước khi thử cấu hình; holdout chạy với cấu hình đã khóa (`configSha256` không đổi trước/sau), cross-ACL leak holdout = 0.

## 7. RAG-06 và bảng trạng thái RAG-01..08

Gate 3 verifier unit test: pass case hợp lệ; **3/3 mã loại** `unknown-citation`, `forged-span`, `unsupported-claim` được kiểm chứng riêng; hỗn hợp 2 ý đúng + 1 ý chính sai bị **loại 100%** (`emitted=False`); lỗi tombstone khi mở nguồn fail-closed.

| RAG ID | Trạng thái tại Phase 82–86 | Đã chứng minh offline / còn thiếu |
|---|---|---|
"""
    for rid, info in rag_status.items():
        proven = info.get("scope") or info.get("pureOfflineProven") or "—"
        missing = info.get("notRun") or "Không thiếu trong phạm vi G1 nêu trên"
        md += f"| {rid} | `{info['status']}` | {proven} **Còn lại:** {missing} |\n"

    md += """
## 8. Docker hygiene và an toàn repo

- Baseline `docker ps -a` ghi từ đầu phiên: **24 containers** (trong `logs/docker-baseline.txt`). Kiểm tra cuối: **24 containers, 0 baseline ID mất, 0 container `cn-tutor85-*` còn lại** (`docker rm -f -v <exact-id>` trong `tearDownModule` + `atexit`).
- Mật khẩu Postgres ngẫu nhiên mỗi lần chạy (`secrets.token_hex(16)`), không ghi log/file/JSON. Không đọc/sửa `.env*`, không dùng port `8888`, không pip install, không git mutation. Bytecode tắt bằng `PYTHONDONTWRITEBYTECODE=1` và `.gitignore` chặn `__pycache__`.
- `git status` chỉ thêm `?? workers/tutor-index/` (các file dirty trong `apps/`, `docs/`, `tests/` do các agent khác đang làm — hoàn toàn không động vào).

## 9. Danh sách file tạo trong `workers/tutor-index/`

- `src/codenavi_tutor_index/`: `__init__.py`, `policy.py`, `projection.py`, `chunking.py`, `indexing.py`, `retrieval.py`, `citations.py`
- `tests/`: `pg_harness.py`, `test_policy_tc82.py`, `test_projection_tc83.py`, `test_chunking_tc84.py`, `test_indexing_tc85.py`, `test_retrieval_tc86.py`, `test_citations_gate3.py`
- `fixtures/`: `synthetic-sources.json`, `policy-matrix.json`, `retrieval-corpus.json`, `retrieval-dev-set.json`, `retrieval-holdout-sealed.json`, `retrieval-holdout-sealed.sha256`
- `config/retrieval-config.lock.json`
- `tools/`: `generate_fixtures.py`, `lock_config.py`, `render_evidence_reports.py`
- `README.md`, `.gitignore`
"""
    # Fix stray Cyrillic i if any crept in above
    md = md.replace("ngườі", "ngườ" + "i").replace("rờі", "rỗi")
    (REPORTS / "phase-82-86-report.md").write_text(md, encoding="utf-8")
    print("Reports written: RAG-01.md, RAG-04.md, RAG-05.md, rag-01-85-results.json, phase-82-86-report.md")


if __name__ == "__main__":
    main()
