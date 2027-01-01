# CodeNavi Tutor Index Worker (`workers/tutor-index`)

Offline **G1 synthetic-only** Python package for Phases **82–91** of the Tutor/RAG
roadmap (Phase 82–86 baseline plus offline Phase 87–91 modules described below).

## G1 boundary

- Only hand-authored **synthetic** fixtures live in `fixtures/` and `config/`. No real
  contest/grading banks, hidden test cases, or `.env` files are read. The four
  grader transition answers in `policy.py` are marked `evaluatorAnswerIndexInRag=False`
  and are never indexed as RAG answers.
- Model adapter and embedding queue in unit tests are deterministic fakes with call
  counters (`ModelAdapterSpy`, `FakeEmbeddingAndIndexPipeline`).
- Real PostgreSQL 17 is used only for TC-85 and TC-86 SQL integration tests, in
  throwaway Docker containers named `cn-tutor85-<random8>` pinned by digest
  resolved from `infra/docker/images.lock.json` at import time
  (`tests/support/docker_image_lock.py`, key `CODENAVI_POSTGRES_IMAGE`; the tag
  is carried for readability, the digest is what Docker pulls, so a moved
  upstream tag cannot silently change the engine). Containers publish
  `-p 127.0.0.1:0:5432` (Docker assigns a free loopback host port; port `8888` is
  never used), receive a per-run random `POSTGRES_PASSWORD` (`secrets.token_hex(16)`),
  and are removed with `docker rm -f -v <exact-container-id>` in module teardown and
  an `atexit` safety net. Pre-existing containers are never touched.

## Package layout (`src/codenavi_tutor_index/`)

| Module | Responsibility |
|---|---|
| `policy.py` | Phase 82 PDP deny-by-default on 6 dimensions `(role, mode, contestActive, levelUnlocked, hintCapTier, consentState)`; 24-cell matrix (`4 roles × 3 modes × 2 publish states`) with canonical SHA-256 and synthetic HMAC-SHA256 test signature (`humanOwnerSignoff = PENDING_OWNER_SIGNOFF`); `TutorRequestPipeline` recomputing policy at start, before prompt, and right before returning content; replay re-check on `(subjectId, requestId)`; data-handling/consent/retention metadata; 4 guided-to-independent transitions. |
| `projection.py` | Phase 83 **Allowlist Projection Extractor** (explicit per-source-type field allowlists, never blacklist of full manifest); hard forbidden field registry (`testcases[hidden]`, `referenceSolutions`, `mutantSolutions`, `hiddenWaves`, `phaseCProbe`, unapproved `editorial.solution`); lineage/derivative tags; `license` allowlist + attribution, `expiresAt` strict comparison (`now >= expiresAt` expired) against injected clock, revocation and publish state checks; provenance fields; fake embedding/index/cache pipeline counting calls. |
| `chunking.py` | Phase 84 Unicode **NFC** normalization with per-codepoint span map back to the original unmodified string (`\r\n` pair maps to one LF whose original span is length 2; NFD base+marks merge to one NFC char covering the whole original combining range); atomic fenced code blocks and Markdown tables; heading + sentence deterministic splitting; `chunkId = sha256(f"{sourceId}|{rev}|{normVer}|{start}|{end}")` (`normVer = "nfc-v1"`), `textHash`, manifest checksum and diff helpers. |
| `indexing.py` | Phase 85 Blue/Green `tutor.index_snapshots` (unique partial index on `status='active'`), `tutor.chunks` (PK `(snapshot_id, chunk_id)`, dual `tsvector` GIN + `exact_tokens` GIN + `pg_trgm` GIN on `content_folded`, `platform.immutable_unaccent` with `public.unaccent('public.unaccent'::regdictionary, $1)`), independent `tutor.tombstones` (**no FK** to snapshots), transactional Blue/Green activation and rollback with checksum/count verification, monotonic event processor (revocation beats stale publish), `TombstoneStore` protocol with Postgres/InMemory/fault-injecting implementations, fail-closed serving orchestrator with Gate 1 SQL filter, Gate 2 pre-prompt check, revocation-epoch cache keys, and external JSONL tombstone journal replay before opening read gate. |
| `retrieval.py` | Phase 86 Vietnamese folding (`NFD` strip combining + `đ→d`/`Đ→D`, verified equal to `public.unaccent`), exact technical token extractor (`COUNT(*)`, `std::vector`, `O(n log n)`, `ERR_*`, snake_case APIs, SQLSTATE codes), BM25-style + trigram + exact-token keyword retriever, deterministic synthetic TF-IDF dense vectors (labeled non-neural) + RRF `1/(60+rank)` for branch-gate experiments, `(chunkId, revision)` dedup + `(-score, chunkId)` stable sort, Recall@5 / MRR metrics. |
| `citations.py` | Gate 3 deterministic citation verifier: `unknown-citation`, `forged-span`, `unsupported-claim`; 100% rejection of any response whose main claim lacks a valid supported citation; old-link resolution re-checking ACL and tombstones. |

## Embedding queue lease (A25)

`ingest_queue.py` claims rows with `FOR UPDATE SKIP LOCKED`, and
`ingest_lease.py` bounds each claim without changing the published schema:

- `claimed_at` is the lease start. A claim whose owner died is reclaimable once
  `claimed_at` is older than the deployment-wide lease
  (`CODENAVI_TUTOR_QUEUE_LEASE_SECONDS`, default 120s, clamped 10–3600).
- `attempts` is the retry budget (`CODENAVI_TUTOR_QUEUE_MAX_ATTEMPTS`, default 3,
  clamped 1–10). A row that spent its budget is retired instead of cycling.
- Only the worker whose claim is still live may `ack_embedding` it
  (`worker_id` + unexpired lease), and `consume_next_for_embedding` releases the
  claim when the embed callback raises, so a failing embedder never wedges a row
  in `claimed`.

## Coordinate and offset conventions

- Chunk `start` and `end` are **original-text codepoint offsets**, half-open `[start, end)`:
  `original_text[start:end]` returns the exact original substring (including `\r\n`
  if CRLF was in the source, or original NFD combining characters if the source used NFD),
  and `unicodedata.normalize('NFC', original_text[start:end]) == content_norm`.
- Python `len` and slicing count **Unicode codepoints**: an astral emoji like `🚀` has
  `len == 1` in Python. JavaScript `string.length` / `slice()` use **UTF-16 code units**
  (`"🚀".length === 2` in JS). Clients resolving offsets from Python manifests must
  convert codepoint offsets to UTF-16 offsets (or use a codepoint-aware iterator).

## Role / mode / publish mapping (Phase 82)

- Roles: `guest` = khách, `student` = học viên, `author` = tác giả, `admin` = quản trị.
- Modes: `learn` = học, `practice` = luyện, `exam` = thi.
- Publish states: `published` = đã công bố, `unpublished` = bản nháp/chưa công bố.
- Default matrix context (`contestActive=False, levelUnlocked=True, hintCapTier=4, consentState='granted'`):
  10 `ALLOW`, 14 `DENY` across the 24 cells (all `exam` cells denied; guests denied AI model
  hints with static-hint fallback only; unpublished drafts denied to `student`/`guest`).
- Hint tier ladder: 1 = hỏi lại mục tiêu, 2 = minh họa một bước, 3 = phản ví dụ,
  4 = mô tả thuật toán bằng lời. Per-mode caps: `learn` ≤ 4, `practice` ≤ 3, `exam` = 0.

## Commands (from repo root `D:\CodeNavi`)

Run the full suite (PostgreSQL tests auto-run because Docker is on `PATH` and `psycopg`
is importable; pure tests also work with stdlib only):

```powershell
$env:PYTHONDONTWRITEBYTECODE = '1'
$env:PYTHONPATH = 'workers/tutor-index/src'
python -m unittest discover -s workers/tutor-index/tests -p "test_*.py" -v
workers/sql/.venv/Scripts/python.exe -m unittest discover -s workers/tutor-index/tests -p "test_*.py" -v
```

Pure stdlib-only proof (no site-packages, hence no `psycopg`):

```powershell
python -S -m unittest discover -s workers/tutor-index/tests -p "test_policy_tc82.py" -v
```

Regenerate deterministic fixtures and the dev-tuned locked retrieval config:

```powershell
python workers/tutor-index/tools/generate_fixtures.py
python workers/tutor-index/tools/lock_config.py   # reads DEV set only, never tunes on holdout
```

If Docker and `psycopg` are absent on another machine, pure modules import without
`psycopg` (`psycopg` is imported lazily inside `connect_psycopg`), `psql_exec_docker`
provides a stdlib `subprocess` `docker exec ... psql` fallback, and DB tests require a
Docker daemon (they do not silently skip on this repository's target host).

## Proven vs NOT_RUN scope

**Proven on synthetic data offline / throwaway PostgreSQL 17 (`PROVEN_SYNTHETIC_OFFLINE` / `PROVEN_SYNTHETIC_PG17`):**
- TC-82: 24/24 policy cells decided, 0 model calls on denied cells, all 6 dimensions
  fail-closed when missing/None/invalid and on permission-service error, mid-flight
  `learn → exam` (`contestActive=True`) switch blocked before prompt (0 model calls)
  and after generation (0 content emitted).
- TC-83 + RAG-01: allowlist projection, 1 of 4 TC-83 inputs passes, 0 embedding/index/cache
  writes for forbidden/expired/draft/lineage-derived sources, sentinel substring scan = 0 hits.
- TC-84: 4 offset cases (NFD, emoji codepoints, CRLF pair span, same text different ACL/domain),
  atomic table and code blocks, idempotency, deterministic edit diff and exact `chunkId` formula.
- TC-85 + RAG-04 + RAG-05 on real PostgreSQL 17.12: unique partial active index (`23505`),
  0 FK from `tombstones` to snapshots, half-batch crash and checksum mismatch blocked,
  stale revision 2 after revision 3 revoke rejected before/after restart, atomic pointer
  visibility (no 0-or-2-active window), rollback to pre-revocation snapshot returns **0**
  revoked chunks (new epoch, old epoch warm cache, poisoned cache, old citation links,
  Gate 2 pre-prompt), tombstone outage (fault injection and real table rename/drop) fails
  closed with `TombstoneStoreUnavailable` and never uses snapshot-only fallback, real
  `docker restart` on our own container and logical PITR-simulation (`TRUNCATE` tombstones)
  keep read gate closed until external journal replay restores 0 leaked revoked chunks.
- TC-86: 104 synthetic chunks across 4 pillars (26 each), dev/holdout split by problem
  family (`topicKey`), Recall@5 and MRR ≥ 0.90 / 0.75 per pillar on locked keyword config
  in both Python and real PostgreSQL SQL (`tsv_diacritic`, `tsv_folded`, `exact_tokens`,
  `pg_trgm`), Python fold == PostgreSQL `unaccent` parity, rank 1–5 logs, rank before/after
  ACL, sealed holdout SHA-256 verified and evaluated once with unchanged locked config.
  Vector branch: `pgvector` extension is absent in official `postgres:17` image so
  `pgvector HNSW` is `NOT_RUN`; synthetic TF-IDF dense + RRF evaluated offline on DEV gave
  Recall@5 delta `0.0` (< `+0.05` gate) so vector branch is **rejected** in the lock.
- Gate 3 citation mechanics: valid span accepted; `unknown-citation`, `forged-span`,
  `unsupported-claim` all rejected; 100% rejection of mixed batch; offline RAG-02/03
  pure-Python mechanics (Gate 1 scope filter; revoke after search → 0 model calls;
  revoke after generation → 0 client body; replay re-checked).

**NOT_RUN (explicitly deferred):**
- Spring `modules/tutor` controller/service/cache/telemetry runtime and `RagAuthorityTest`
  (`./gradlew :modules:tutor:test --tests "*RagAuthorityTest"`): Phase 87 / 91. RAG-02 and
  RAG-03 **full Spring request lifecycle, title-leak-free logs/cache and controller-level
  replay** are `NOT_RUN` here (only pure-Python mechanics above are proven).
- RAG-06 full LLM-generated answers in Spring runtime: `NOT_RUN` (Gate 3 verifier
  mechanics unit-proven offline).
- RAG-07 full prompt-injection evaluation against real model adapter with question/code/document
  vectors: `NOT_RUN` (Phase 88 / real provider). Only model-adapter-has-no-tools and PDP
  privilege checks are structurally represented offline.
- RAG-08 full three-way Spring/provider runtime matrix (no-context abstain, query timeout,
  provider outage with fallback to static hints and submission continuity): `NOT_RUN`
  (Phase 91 / 93).
- Real LLM provider calls, neural embeddings, real provider outage, real provider data
  retention approval: `NOT_RUN` (G1 fake mode).
- `pgvector` HNSW index: `NOT_RUN` (extension absent from `postgres:17`).
- `pgBackRest` physical WAL PITR restore: `NOT_RUN` (logical PITR simulation + journal
  replay + container restart proven on real PG 17 only).
- Human blind 400-vote scoring (Phase 92), staging p95/cost operations verification
  (Phase 93), real student pilot and independent reviewer study (Phase 94): `NOT_RUN`.
- Human content-owner and privacy-owner cryptographic/human sign-off: `PENDING_OWNER_SIGNOFF`
  (matrix signature is explicitly a synthetic test HMAC-SHA256 over canonical JSON).

## Phases 87–91 extension (offline G1 pure Python, TC-87..TC-91)

Toàn bộ code 87–91 nằm trong các module `.py` MỚI, import tái sử dụng PDP/tombstone/retrieval/Gate 3
củ 82–86 và KHÔNG sửa các module `.py`, fixture hay lock cũ. Test 87–91 chạy 100% thuần Python offline
(không cần Docker, không cần site-packages — chạy được cả với `python -S`), chạy trên Python 3.14 và
Python 3.12 với 0 skipped.

| Module mới (`src/codenavi_tutor_index/`) | Trách nhiệm |
|---|---|
| `tutor_orchestrator.py` | Phase 87/91 `OfflineTutorOrchestrator`: pre-filter `domainId`/`aclScope`/tombstone trước khi tạo `KeywordIndex` chấm điểm; khóa cache 7 thành phần `policyVersion\|domainId\|aclHash\|revocationEpoch\|lessonId\|revision\|normalizedQueryHash`; cache entry không chứa tiêu đề và bị kiểm lại ACL/tombstone/policy trước khi phục vụ; replay `requestId` chỉ hit cache nếu cùng 7-part scope; hai hook tạm dừng `onPauseBeforePrompt` / `onPauseBeforeClient` và re-check policy/tombstone/ACL; fail-closed khi policy/tombstone provider timeout/lỗi. Đồng hồ sự kiện ảo `VirtualEventClock` tăng nghiêm ngặt từng ms, `EventRecorder` chỉ log count/ID an toàn, `CountingModelAdapter` đếm lượt gọi/chunk/`tools`. Gate 3 phối hợp `verify_response_citations` + kiểm drift `revision`/`textHash` hiện tại, loại claim phụ thiếu căn cứ, từ chối toàn bộ khi ý chính mất nguồn, dựng link phía server `codenavi://tutor-source/...` và phát client một khối hoàn chỉnh duy nhất (`ClientStreamSpy`). `open_source_on_contract_client` gọi `resolve_citation_link`. |
| `socratic.py` | Phase 88 `SocraticTutor`: máy trạng thái 5 trạng thái `CLARIFY → CONCEPT_CHECK → COUNTEREXAMPLE → GUIDED_STEP → ABSTAIN` với bảng chuyển tiếp `ALLOWED_TRANSITIONS`, map state sang 4 move (`ask_again`/`illustrate`/`counterexample`/`paraphrase`); reset `history`/lượt/tier khi đổi `lessonId`; nâng `hintTier` chỉ theo yêu cầu học viên và kẹp theo `min(policyCap, MODE_MAX_HINT_TIER[mode])`; prompt tách `systemInstruction` (chứa canary nội bộ) khỏi `<data ... trust="untrusted-data" nonce="...">` có nonce mỗi request + escape HTML/chèn nonce; validator JSON tay `validate_socratic_json` (`additionalProperties: false`, đúng 7 key, cấm `tool_calls`/`tool`/`code_to_run`/`new_policy`/`systemPrompt`); output filter chặn canary/`referenceSolution` và rơi về thẻ tác giả (`origin: "author_fallback"`, `adapterOutputUsed: False`); pre-model guard `missingFacts` → `CLARIFY`, `grade_for_me`/`subjectSwitch` → `ABSTAIN` với `diagnosisConfirmed=False`. |
| `domain_hints.py` | Phase 89 `AlgorithmSqlTutor`: tách `data_meaning` vs `answer_request`; đọc dữ liệu nhất quán 3 harness mode (`stdin_stdout`, `function`, `class_sequence`); loại trừ `n` khỏi tổng theo F15.3, bảng biến `intermediateRows`/`variableSnapshot`, cảnh báo tràn `int32`/`int64`/`BigInt` tính bằng số nguyên chính xác; bắt buộc `learnerReason` trước khi phát `explanation`; SQL bag `Counter` (đa tập hợp giữ dòng trùng) vs `DISTINCT`, logic 3 giá trị `TRUE`/`FALSE`/`UNKNOWN` tính bằng hàm thật (`NULL = NULL` → `UNKNOWN`, `WHERE` chỉ giữ `TRUE`), gợi ý `rowKey` từ candidate key tính được, 1 hàng trung gian trước/sau điều kiện, phân biệt `syntaxError`/`logicIdeaError`/không đủ bằng chứng (`unclassified`); `runnerSpy`/`submitSpy` không bao giờ bị gọi; rubric máy offline tách `knowledgeErrors` và `retrievalErrors` (qua `verify_response_citations` + revision/lesson check), `humanIndependentReview: "NOT_RUN"`. Cùng module: `SystemDesignTutor` (hỏi `load_unit`/`threshold` trước khi kết luận, chặn số `rps`/`p95`/`tokenCapacityPerSec` bịa, nhãn `basis`/`evidenceKind` thuộc `simulated_result`/`user_provided`/`assumption` không gắn nhãn measured, 2 giả thuyết cạnh tranh, diff đúng 1 biến, CDN tĩnh không giảm tải động) và `DesignPatternsTutor` (phân loại `structural`/`behavioral`/`ocp` theo ràng buộc chứ không theo từ khóa `factory`/`singleton`/`decorator`, `constraintQuestions` trước `patternSuggestion`, `tradeOffs`) kèm rubric lập luận máy offline `humanIndependentReview: "NOT_RUN"`. |

### Fixtures và công cụ mới cho 87–91

- `fixtures/tutor87-91-sources.json`: tài liệu/chunk synthetic gồm nguồn được phép và 2 nguồn bị cấm có
  điểm keyword cao hơn kèm tiêu đề canary (`secretTitles`), payload injection Việt/Anh, mã/SQL đáp án cấm,
  `authorQuestionCards` tác giả duyệt trước.
- `fixtures/tc91-evidence-pairs.json`: đúng 6 cặp `{request, response, expectedRejectionCodeOrStatus}`
  (3 lỗi nguồn RAG-06 + 3 lỗi dịch vụ RAG-08) sinh từ chạy thật `OfflineTutorOrchestrator`.
- `fixtures/rag87-91-evidence.json`: biên bản JSON tổng hợp (event clock, adapter counts, cache keys,
  transcript Socratic có `selfCheckStep`, rubric 89/90, kết quả client thử mở link).
- `tools/render_rag87_91_evidence.py`: sinh lại 3 fixture trên một cách deterministic (cùng SHA-256
  trên Python 3.14 và 3.12; file JSON ghi newline LF và hash qua `sha256_lf`).
- `docs/tutor-offline-87-91.md`: tài liệu bằng chứng kỹ thuật chi tiết tiếng Việt cho TC-87..TC-91.

### Lệnh chạy test 87–91 (từ thư mục gốc repo)

```powershell
$env:PYTHONDONTWRITEBYTECODE = '1'
$env:PYTHONPATH = 'workers/tutor-index/src'
python -m unittest discover -s workers/tutor-index/tests -p "test_tc87*.py" -v
python -m unittest discover -s workers/tutor-index/tests -p "test_tc88*.py" -v
python -m unittest discover -s workers/tutor-index/tests -p "test_tc89*.py" -v
python -m unittest discover -s workers/tutor-index/tests -p "test_tc90*.py" -v
python -m unittest discover -s workers/tutor-index/tests -p "test_tc91*.py" -v
workers/sql/.venv/Scripts/python.exe -m unittest discover -s workers/tutor-index/tests -p "test_tc87*.py" -v
python workers/tutor-index/tools/render_rag87_91_evidence.py
node infra/scripts/gates/check-doc-links.mjs docs/tutor-offline-87-91.md
```

Kết quả đã chạy trên máy này: 47 test mới (TC-87: 12, TC-88: 10, TC-89: 9, TC-90: 8, TC-91: 8) đều PASS
trên Python 3.14.2 và Python 3.12.13 (0 fail, 0 error, 0 skipped); full suite `test_*.py` chạy 76 test
PASS (bao gồm 29 test PG17/82–86 cũ, container `cn-tutor85-*` tự dọn). Phần runtime Spring controller,
real LLM provider, phiếu chấm ngườI độc lập (Phase 92), client web/Android thật (Phase 94) vẫn là
`NOT_RUN` và chữ ký ngườI duyệt chính sách giữ nguyên `PENDING_OWNER_SIGNOFF` như Phases 82–86.
