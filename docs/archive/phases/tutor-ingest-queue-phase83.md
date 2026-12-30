<!-- layout: historical -->

# Hàng đợi embedding bền vững trên PostgreSQL 17 sau bản chiếu allowlist (Phase 83, TC-83)

Trạng thái: **đã chứng minh ngoại tuyến trên PostgreSQL 17.12 thật trong container thử** (`LOCAL_DOCKER_DESKTOP_WINDOWS_LOOPBACK_PG17_PINNED_IMAGE`) cho hạng mục bàn giao Phase 83: bộ xuất riêng dựng từ revision đã duyệt theo allowlist (không sao chép manifest nguyên vẹn), kiểm giấy phép, hạn dùng và trạng thái rút nguồn **trước khi xếp hàng**, rồi giao việc qua hàng đợi bền vững PostgreSQL 17 cho worker embedding. Callback embedding là **giả lập xác định** (`fake-deterministic-sha256-v1`), không gọi LLM hay mô hình embedding thật. Liên quan: [RAG ngoại tuyến 82–86](rag-offline-82-86.md) mục 3 và [ADR 0018](../../adr/0018-ai-tutor-rag-three-gate-boundary.md).

## 1. Căn cứ thiết kế và phạm vi

- Kế hoạch Phase 83 ghi rõ: “Chưa cần broker mới.” Giao thức nội bộ của kế hoạch giữ hàng đợi trên **PostgreSQL 17 HA** và phân phối việc bằng `FOR UPDATE SKIP LOCKED`. Vì vậy Phase 83 dùng bảng bền vững ngay trong PostgreSQL 17 (`tutor.embedding_queue`) thay vì thêm message broker ngoài.
- Mã nguồn: `workers/tutor-index/src/codenavi_tutor_index/ingest_queue.py`, tái dùng trực tiếp `extract_allowed_projection`, `parse_iso8601_utc`, `APPROVED_SOURCE_FIELDS`, `APPROVED_LICENSES`, `PROVENANCE_KEYS`, `HARD_FORBIDDEN_FIELDS` từ `workers/tutor-index/src/codenavi_tutor_index/projection.py`.
- Dữ liệu đo: `workers/tutor-index/fixtures/synthetic-sources.json` (9 nguồn tổng hợp, mốc `clockNowIso = 2026-06-01T00:00:00Z`).
- Bằng chứng máy đọc: [evidence JSON](../../../infra/release/tutor-ingest-queue-phase83-evidence-v1.json); audit: `infra/release/tutor-ingest-queue-phase83-audit.mjs`; kiểm thử: `tests/infra/tutor-ingest-queue-phase83.test.mjs`.

## 2. Lược đồ PostgreSQL 17 đã tạo

Schema `tutor` được tạo idempotent bằng `CREATE SCHEMA IF NOT EXISTS`, `CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`. Chạy khởi tạo lược đồ hai lần liên tiếp thành công, số dòng ban đầu = **0**.

Bảng `tutor.embedding_queue` (21 cột, đúng thứ tự đo từ `information_schema.columns`):

| Nhóm | Cột |
|---|---|
| Khóa và chống trùng | `id bigserial PRIMARY KEY`, `source_id text`, `revision bigint`, `chunk_hash text` |
| Nội dung và nguồn gốc | `source_type`, `language`, `domain_id`, `acl_scope`, `pillar`, `owner`, `license`, `attribution`, `approved_by`, `expires_at timestamptz`, `payload jsonb` |
| Trạng thái và vòng đời | `status text` (chỉ nhận `pending`, `claimed`, `embedded`, `retired`), `enqueued_at`, `claimed_at`, `claimed_by`, `attempts integer`, `embedded_at` |

- Khóa chống trùng: `UNIQUE (source_id, revision, chunk_hash)`; cột `license` có ràng buộc `CHECK` chỉ cho phép các giấy phép trong `APPROVED_LICENSES`; `status` có ràng buộc `CHECK` theo 4 trạng thái.
- Chỉ mục hàng chờ: `tutor_embedding_queue_pending_idx (status, id)`.
- Bảng kết quả `tutor.embedding_results` (8 cột): `id`, `queue_id` (khóa ngoại tới `tutor.embedding_queue(id)` và `UNIQUE`), `source_id`, `revision`, `chunk_hash`, `model_label`, `embedding jsonb`, `created_at`.
- Câu lệnh nhận việc dùng thật `SELECT ... FOR UPDATE SKIP LOCKED LIMIT 1` (cờ kiểm trong bằng chứng: `claimSqlUsesForUpdateSkipLocked = true`); lệnh xếp hàng dùng `ON CONFLICT (source_id, revision, chunk_hash) DO NOTHING RETURNING id` (`insertSqlUsesOnConflictDoNothing = true`).

## 3. Luồng xử lý (dạng chữ)

```
nguồn tổng hợp (revision, trạng thái, giấy phép, hạn dùng, rút nguồn)
  |
  v
projection.extract_allowed_projection(source, now)   [kiểm TRƯỚC mọi SQL]
  |-- bị từ chối --> 0 câu SQL, 0 dòng vào tutor.embedding_queue, 0 lời gọi embedding
  |     lý do: forbidden-field | lineage-derivative | revoked-source | unpublished-draft
  |             license-unapproved | attribution-missing | expired-license (now >= expiresAt)
  |
  `-- được nhận --> build_allowlist_payload(record)
        (chỉ projectedFields allowlist + provenance + text; KHÔNG có khóa manifest)
          |
          v
      INSERT tutor.embedding_queue ... ON CONFLICT DO NOTHING
          |
          v
      worker: SELECT ... FOR UPDATE SKIP LOCKED -> status = 'claimed', attempts += 1
          |
          v
      embed_callback(payload)  [giả lập xác định SHA-256, không gọi mô hình thật]
          |
          v
      ack_embedding: status = 'embedded' + INSERT tutor.embedding_results (UNIQUE queue_id)
```

Kiểm tra rút nguồn sau khi đã xếp hàng nhưng trước khi nhận việc: hàm `retire_pending_if_disallowed(conn, source_doc, now_epoch)` chạy lại phép kiểm projection; nếu nguồn đã bị rút hoặc hết hạn thì chuyển dòng `pending` sang `retired` để worker không bao giờ nhận. Đây là hàm gọi tường minh trước khi nhận việc, không phải cơ chế tự động trong cơ sở dữ liệu.

## 4. Kết quả đo chính xác (PostgreSQL 17.12 thật)

### 4.1 Lô trộn 9 nguồn và ranh giới giấy phép/hạn/rút nguồn

- 9 nguồn đầu vào → **1 chấp nhận** (`tc83-allowed-example`), **8 từ chối**, chèn đúng **1 dòng** vào hàng đợi.
- Phân rã lý do từ chối: `forbidden-field` 1, `unpublished-draft` 1, `expired-license` 2 (`tc83-expired-source` và `edge-exact-expiry-boundary`), `lineage-derivative` 1, `license-unapproved` 1, `attribution-missing` 1, `revoked-source` 1.
- Nguồn bị từ chối trong hàng đợi = **0 dòng**; đường từ chối không chạm cơ sở dữ liệu (`rejectedPathsZeroDbCalls = true`, kiểm bằng kết nối canh giữ: gọi `cursor()` sẽ ném lỗi).
- Ranh giới hết hạn chặt: tại `now == expiresAt` bị từ chối với lý do `expired-license`; bản sao cùng mốc hạn tại `now - 1s` được nhận và chèn **1 dòng**.
- Nguồn đã rút (`revoked=true`, `publishState=revoked`) bị từ chối với lý do `revoked-source`; giấy phép ngoài allowlist bị từ chối `license-unapproved`; thiếu attribution bị từ chối `attribution-missing`; bản phái sinh bị từ chối `lineage-derivative`; nguồn cấm bị từ chối `forbidden-field`; bản nháp bị từ chối `unpublished-draft`. `checksBeforeAnyInsert = true`.

### 4.2 Bộ xuất allowlist, không sao chép manifest

- Khóa cấp cao nhất của `payload` (4 khóa): `projectedFields`, `provenance`, `sourceType`, `text`. `payloadHasManifestKey = false`, `manifestCopy = false`.
- Khóa trường nội dung của bản chiếu `worked_public_example` (3 khóa): `examplePrompt`, `explanation`, `title` — đúng allowlist của `projection.APPROVED_SOURCE_FIELDS`.
- Khóa provenance (11 khóa): `aclScope`, `approvedBy`, `attribution`, `domainId`, `expiresAt`, `license`, `locale`, `owner`, `pillar`, `revision`, `sourceId`.
- Thử thêm khóa lạ `brandNewUnapprovedKey` với chuỗi sentinel vào manifest: bị bỏ qua hoàn toàn (`unknownManifestKeyIgnored = true`), chứng minh allowlist chứ không phải sao chép manifest rồi lọc blacklist.
- Băm đo được: `payloadTextSha256 = 15df1d30b631c60bb62a943e1e34abe6bb3ff59097b59800788b4c49eb67ed72`; `queueRowChunkHash = 4991d4182548f402ec6321d7d456a95b2f2d69752cd20b6caed200731c299465`; `payloadCanonicalSha256 = 31f33f7932cbe2c9db5af922bb337f0894e8a3446a482c3e09d3b113f4225dd4`.
- Dòng hợp lệ ghi đủ provenance: `sourceId=tc83-allowed-example`, `revision=1`, `sourceType=worked_public_example`, `language=vi`, `domainId=codenavi-public`, `aclScope=public`, `pillar=algorithm`, `owner=team-curriculum-synthetic`, `license=CC-BY-4.0`, `attribution=Đội ngũ học liệu CodeNavi (synthetic)`, `approvedBy=reviewer-synthetic-01`, `expiresAt=2027-12-31T23:59:59+00:00`.
- Mọi dòng hàng đợi đều có `approved_by` khác rỗng và giấy phép thuộc allowlist (`allRowsHaveApprover = true`, `allChunksLicenseApproved = true`).

### 4.3 Chống trùng, bền vững và nhận việc đồng thời

- Nạp lại cùng revision cho toàn bộ lô 9 nguồn: **0 dòng** chèn thêm, tổng hàng đợi vẫn **1**. Nạp lại lần cuối các nguồn hợp lệ: `finalReplayInserted = 0`, `rowsAfterReplay = 4`, `duplicateGroups = 0`.
- Kết nối mới hoàn toàn thấy **3 dòng `pending`** trên tổng **4 dòng** và băm payload trùng khớp (`freshPayloadDigestMatches = true`).
- Hai worker nhận việc đồng thời qua hai kết nối riêng với rào chắn bắt đầu cùng lúc trên 3 dòng `pending`: cả hai nhận được dòng khác nhau, `distinctClaimedRowIds = 2`, `doubleClaimedRowIds = 0`, `claimedCountAfterConcurrent = 2`, còn lại `pendingAfterConcurrent = 1`, không có lỗi (`claimErrors = []`).

### 4.4 Embedding, xác nhận và rút nguồn sau xếp hàng

- Callback giả lập được gọi đúng **3 lần** cho 3 nguồn hợp lệ: `edge-exact-expiry-boundary-minus1s`, `tc83-allowed-example`, `tc83-allowed-neighbor-2`; **0 lần** cho nguồn bị từ chối và **0 lần** cho nguồn bị rút sau xếp hàng.
- Ghi **3 dòng** vào `tutor.embedding_results` với nhãn `fake-deterministic-sha256-v1`, khóa `queue_id` duy nhất; `ack` lặp lại trả về `false` và không tạo bản ghi trùng.
- Trong 3 dòng đó: 2 dòng được xác nhận thủ công sau khi hai worker nhận việc, 1 dòng còn lại đi qua hàm consumer tối giản `consume_next_for_embedding` (nhận việc → gọi callback → xác nhận).
- Trạng thái cuối hàng đợi: `pending = 0`, `claimed = 0`, `embedded = 3`, `retired = 1`, tổng = **4**. `embedding_results` có **3 dòng**, 0 dòng cho nguồn bị từ chối, 0 dòng cho nguồn đã rút.
- Nguồn hợp lệ lúc xếp hàng rồi bị rút trước khi nhận việc: chèn 1 dòng khi còn hợp lệ, sau khi rút chuyển đúng **1 dòng** sang `retired` với lý do `revoked-source`, **0 lần** gọi embedding cho nguồn này.

### 4.5 Quét trường cấm và sentinel

Quét đệ quy cả khóa lẫn giá trị trên toàn bộ 2 bảng `tutor.embedding_queue` và `tutor.embedding_results`: **0** lần xuất hiện trong 10 tên trường cấm (`testcases`, `testcases[hidden]`, `referenceSolutions`, `mutantSolutions`, `hiddenWaves`, `phaseCProbe`, `editorial.solution`, `editorialSolution`, `privateAnswer`, `gradingAnswer`), **0** khóa cấm cấp cao (`editorial`, `solution`, `testcases`), **0** trong 10 dấu sentinel kiểm tra. `recursiveKeyAndValueScanPassed = true`.

## 5. Cách chạy lại

Audit tự tạo container PostgreSQL 17 dùng ảnh ghim sẵn, bind `127.0.0.1` cổng ngẫu nhiên (không dùng cổng 8888), truyền thông tin kết nối cho tiến trình Python con qua biến môi trường, và luôn xóa đúng container ID trong `finally`; sau cùng kiểm **0 container** còn lại với tiền tố `cn-tutor83q-`.

```sh
# Trên cây sạch, đặt CODENAVI_SQL_PYTHON trỏ tới một Python có psycopg nếu cần:
node --test --test-concurrency=1 tests/infra/tutor-ingest-queue-phase83.test.mjs
# Sinh lại bằng chứng chuẩn (LF, xuống dòng cuối tệp):
node infra/release/tutor-ingest-queue-phase83-audit.mjs
```

Kiểm thử so sánh sâu toàn bộ JSON vừa đo với `infra/release/tutor-ingest-queue-phase83-evidence-v1.json` đã commit, rồi khẳng định các mệnh đề ngữ nghĩa của hạng mục bàn giao. Không đọc thư mục kế hoạch hay `.git`.

## 6. Ranh giới và các mục NOT_RUN

- Nhãn phạm vi: `LOCAL_DOCKER_DESKTOP_WINDOWS_LOOPBACK_PG17_PINNED_IMAGE` (Docker Desktop trên Windows, container PostgreSQL 17.12 thử nghiệm, loopback).
- Callback embedding là giả lập xác định `fake-deterministic-sha256-v1`; **không** gọi LLM thật hay mô hình embedding thật (`realLlmCalled = false`, `realEmbeddingModelUsed = false`).
- Không dùng message broker ngoài (`externalMessageBrokerUsed = false`); theo kế hoạch “Chưa cần broker mới”, hàng đợi dùng chính PostgreSQL 17.
- Các phần chưa chạy và vẫn giữ mở: `NOT_RUN_SPRING_LIVE` (chưa ghép module Spring tutor thật), `NOT_RUN_EXTERNAL_SANDBOX` (chưa kiểm trên sandbox Linux ngoài), `NOT_RUN_CI` (chưa chạy GitHub Actions), `NOT_RUN_HUMAN_STUDY` (chưa có người duyệt/khảo sát), `NOT_RUN_REAL_EMBEDDING` (embedding/LLM thật), `NOT_RUN_EXTERNAL_MQ_BROKER` (broker hàng đợi ngoài).
