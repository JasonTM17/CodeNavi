# CodeNavi Tutor Index Worker (`workers/tutor-index`)

Offline **G1 synthetic-only** Python package for Phases **82–86** of the Tutor/RAG
roadmap (`plans/261226-1624-codenavi-judge-roadmap/plan.md` lines 4339–4511).

## G1 boundary

- Only hand-authored **synthetic** fixtures live in `fixtures/` and `config/`. No real
  contest/grading banks, hidden test cases, or `.env` files are read. The four
  grader transition answers in `policy.py` are marked `evaluatorAnswerIndexInRag=False`
  and are never indexed as RAG answers.
- Model adapter and embedding queue in unit tests are deterministic fakes with call
  counters (`ModelAdapterSpy`, `FakeEmbeddingAndIndexPipeline`).
- Real PostgreSQL 17 is used only for TC-85 and TC-86 SQL integration tests, in
  throwaway Docker containers named `cn-tutor85-<random8>` pinned by digest
  (`postgres@sha256:00bac32e...a57`, image tag `postgres:17`). Containers publish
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
