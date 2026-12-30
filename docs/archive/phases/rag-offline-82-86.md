<!-- layout: historical -->

# Nền tảng trợ giảng AI và RAG ngoại tuyến G1 (Phases 82–86 — dữ liệu tổng hợp, chưa ghép Spring)

Trạng thái: **phần pipeline ngoại tuyến G1 tại `workers/tutor-index` đã được chứng minh trên dữ liệu tổng hợp và PostgreSQL 17.12 thật trong container thử (`PASS` cho TC-82, TC-83/RAG-01, TC-84, TC-85/RAG-04/RAG-05 và TC-86 offline)**. Ranh giới quyền và 3 cổng phòng thủ tuân theo [ADR 0018](../../adr/0018-ai-tutor-rag-three-gate-boundary.md) và [ADR 0015](../../adr/0015-spring-pure-postgresql-modular-monolith.md).

Không có module Spring tutor (`RagAuthorityTest` ở Phase 87/91), không có nhà cung cấp LLM thật, không dùng câu trả lễu của AI để chấm điểm/sao/tiến độ, không lập chỉ mục bảng đáp án đánh giá ngườI chấm. Chi tiết kiến trúc và cách chạy nằm trong `workers/tutor-index/README.md`.

## 1. Lệnh kiểm chứng và kết quả chạy lại trên tree cô lập

Từ gốc repo (lệnh bàn giao theo plan dòng 4377):

```sh
python -m unittest discover -s workers/tutor-index/tests -p "test_*.py"
```

- **System Python 3.14.2**: `Ran 29 tests` — **29 pass, 0 fail, 0 error, 0 skipped** (bao gồm cả container PostgreSQL 17 thật; test dùng `psycopg` lazy hoặc fallback stdlib `docker exec ... psql`).
- **Python 3.12.13 trong môi trường ảo Python của workers/sql** (thư mục .venv cục bộ không commit): cùng lệnh với biến môi trường PYTHONPATH trỏ tới workers/tutor-index/src — **29/29 pass, 0 skipped**.
- Chạy với `python -S` (tắt site-packages, không có `psycopg`): các module thuần policy/projection/chunking/citation vẫn pass — chứng minh phần lõi thuần Python stdlib hoạt động độc lập.
- Các test PG tự tạo container tên riêng ngẫu nhiên `cn-tutor85-*` với cổng host ngẫu nhiên `-p 127.0.0.1:0:5432` (không dùng cổng 8888), mật khẩu ngẫu nhiên mỗi lượt không ghi log, và xóa đúng container ID của mình trong `tearDownModule`/`atexit`. Toàn bộ 24 container có sẵn trên máy được kiểm không bị đụng; sau test **0 container `cn-tutor85-*` còn lại**.

## 2. Phase 82 / TC-82 — PDP chính sách deny-by-default 6 chiều

- Bộ 6 chiều bắt buộc: `(role, mode, contestActive, levelUnlocked, hintCapTier, consentState)`. Thiếu bất kỳ chiều nào, giá trị `None`/`invalid` hoặc lỗi dịch vụ quyền đều trả DENY (**20 ca fail-closed** đã kiểm, 0 lần gọi mô hình trên ca lỗi context).
- Ma trận 24 ô = 4 vai trò (`guest`=khách, `student`=học viên, `author`=tác giả, `admin`=quản trị) × 3 chế độ (`learn`, `practice`, `exam`) × 2 trạng thái công bố (`published`, `unpublished`). Dưới ngữ cảnh mặc định ghi trong ma trận: **10 ALLOW, 14 DENY** (toàn bộ 8 ô `exam` DENY; khách DENY gợi ý mô hình chỉ còn gợi ý tĩnh; nội dung chưa công bố DENY với học viên/khách).
- Đếm bằng spy model adapter chạy thật trên pipeline cả 24 ô: **0 lần gọi mô hình cho ô bị cấm** (10 lần gọi đúng cho 10 ô được phép).
- Đổi chế độ giữa lượt `learn → exam` với `contestActive=True`: chặn trước khi ghép prompt (0 lần gọi mô hình, không phát nội dung) và chặn trước khi trả client sau khi sinh (`contentEmitted=False`, `body=None`).
- Trần mức gợi ý `maxHintTier = min(hintCapTier, modeCap)` với `learn=4, practice=3, exam=0`.
- Chữ ký ma trận là **chữ ký kiểm thử tổng hợp** (`HMAC-SHA256-test-key`, cờ `syntheticTestSignature=true`, kèm vai trò `content-owner` và `privacy-owner` và cờ `humanOwnerSignoff=PENDING_OWNER_SIGNOFF`) — không tuyên bố chữ ký con ngườI thật.
- Cả 4 ca chuyển từ được hướng dẫn sang tự làm đã kiểm đúng số liệu kế hoạch: `[0,-3,8]` với n=3 ra `5`; mặt hàng `Bút` (id 1, 2) phân biệt bản sao tên; giá 100 xu giảm 15% từ 10 món ra `900 / 850 / 935` xu cho 9/10/11 món; màn CDN 720 RPS 41→42 đổi 1 yếu tố giữ seed. Đáp án đánh giá ngườI chấm **không** nằm trong chỉ mục RAG (`evaluatorAnswerIndexInRag=false`).

## 3. Phase 83 / TC-83 và RAG-01 — Allowlist Projection, loại trước mọi embedding

- **Allowlist Projection Extractor** dựng dict mới chỉ từ danh sách trường được duyệt (lý thuyết, đề công khai, ví dụ được phép, gợi ý đã biên tập) — tuyệt đối không copy nguyên manifest rồi blacklist.
- TC-83 trộn 4 nguồn: **1 ví dụ được phép qua, 3 nguồn bị loại** đúng lý do (`forbidden-field`, `unpublished-draft`, `expired-license`). Batch RAG-01 đặt nguồn bị cấm/hết hạn ngay cạnh nguồn hợp lệ: **0 lần gọi embedding, 0 bản ghi chỉ mục, 0 mục cache** cho nguồn bị loại.
- Quét đệ quy cả khóa lẫn giá trị chuỗi tìm **0** tên trường cấm (`referenceSolutions`, `testcases` ẩn, `mutantSolutions`, `hiddenWaves`, `phaseCProbe`, `editorial.solution` chưa duyệt) và **0** chuỗi sentinel bí mật trong dict chiếu, payload embedding, chỉ mục hay cache.
- Chặn thêm cả bản phái sinh từ nguồn cấm (`lineage-derivative` / `derivedFromForbidden`), giấy phép ngoài allowlist, thiếu attribution, nguồn đã thu hồi, và ranh giới hết hạn chặt (`now == expiresAt` bị loại, `now - 1s` được nhận). Mọi đoạn sống sót đều truy về `approvedBy`, `owner`, `license`, `revision`, `attribution`.

## 4. Phase 84 / TC-84 — Tách đoạn NFC theo điểm mã và ánh xạ về bản gốc

Cả 4 ca kiểm thỏa `0 <= start < end <= len(original)` và `unicodedata.normalize('NFC', original[start:end]) == content_norm`:

1. **Dấu tiếng Việt dạng NFD tổ hợp** → hợp nhất thành NFC trong văn bản chuẩn nhưng lát cắt `[start, end)` trên **bản gốc** vẫn mở đúng chuỗi codepoint gốc (bảng ánh xạ offset codepoint đầy đủ).
2. **Emoji astral (`🚀`)** → chỉ số đếm theo điểm mã Unicode (Python `len=1` đúng; tài liệu ghi rõ khác biệt độ dài UTF-16 `2` của JavaScript để consumer JS dùng đúng quy ước chuyển đổi khi mở nguồn — Phase 91).
3. **CRLF (`\r\n`)** → chuẩn hóa 2 điểm mã gốc thành 1 LF chuẩn nhưng khoảng gốc ánh xạ về đúng 2 điểm mã (`original[s:e] == "\r\n"`).
4. **Hai nguồn giống hệt chữ khác `aclScope`/`domainId`** → sinh `chunkId` khác nhau (`chunkId = sha256(sourceId|rev|normVer|start|end)`) dù `textHash` giống nhau; Gate 1 chỉ trả đoạn thuộc phạm vi quyền, thiếu chiều Gate 1 trả rỗng (`fail-closed`), **0 lộ chéo**.

Bảng Markdown 6 dòng (gồm tiêu đề cột, dòng gạch ngang và đơn vị `ms`/`RPS`/`xu`) và khối code fenced nằm **nguyên khối** không bị cắt giữa. Nạp lại cùng revision cho danh sách `chunkId` y hệt và **0** bản trùng active. Sửa đúng một ví dụ ở cùng `rev`: 2 đoạn chồng lấn đổi/biến mất, 1 đoạn mới thêm, **2** `chunkId` trước và sau đoạn sửa giữ nguyên (lưu ý tính chất công thức kế hoạch: sửa chữ trong cùng khoảng `[start,end)` tại cùng `rev` giữ `chunkId` và đổi `textHash` — đã ghi chú trong README tài liệu gói).

## 5. Phase 85 / TC-85 và RAG-04, RAG-05 — Blue/Green và Sổ Thu Hồi Độc Lập trên PostgreSQL 17.12 thật

Chạy trên container `postgres:17` thật (`SELECT version()` = **PostgreSQL 17.12**; `SHOW data_checksums` = `off` vì mặc định initdb của image chính thức — ghi thật; bật checksums qua `POSTGRES_INITDB_ARGS=--data-checksums` đã được `docs/version-catalog.md` chứng minh riêng):

- **Schema**: `tutor.index_snapshots` có **unique partial index** chỉ cho `status='active'` — chèn/update snapshot active thứ hai bị PostgreSQL từ chối bằng SQLSTATE **`23505`** (`UniqueViolation`); trạng thái ngoài enum bị `23514`. Bảng `tutor.tombstones` có **0 foreign key** (kiểm qua `information_schema` và `pg_constraint`) tới `index_snapshots`.
- **Hàm unaccent bất biến an toàn `pg_restore`**: `platform.immutable_unaccent` có `provolatile='i'` với thân `public.unaccent('public.unaccent'::regdictionary, $1)` — chạy đúng cả dưới `SET search_path = ''` và qua `psql` subprocess.
- **RAG-04**: revision 2 dừng sau 3/6 lô (chỉ 15/30 dòng nằm trong staging) → kiểm đếm/checksum từ chối kích hoạt, con trỏ `active` giữ nguyên `snap-green`; lô đủ số dòng nhưng checksum lệch cũng bị từ chối. Sự kiện publish rev 2 phát lại sau revoke rev 3 bị loại (`stale-older-than-revocation`) trước lẫn sau restart dịch vụ; replay journal tạo 0 dòng tombstone trùng; dù các dòng rev 2 cũ vẫn nằm vật lý trong snapshot active, **0 đoạn cũ bị phục vụ lại**.
- **RAG-05**: quay con trỏ active về `snap-pre-revocation` (vật lý vẫn chứa 3 đoạn đã rút) → **0 đoạn rút** xuất hiện dưới epoch mới, khi replay epoch cũ, trong cache nóng, trong mục cache bị đầu độc cố ý, hay qua bước kiểm Gate 2 `pre_prompt_verify`. Link trích dẫn cũ tới đoạn rút bị chặn (`tombstoned`) trong khi link nguồn chưa rút vẫn mở. Test 2 kết nối đồng thờI chứng minh độc giả đồng thờI chỉ thấy đúng 1 snapshot active (không thấy 0 hay 2) trong lúc chuyển con trỏ chưa commit.
- **Mất sổ thu hồi thì fail-closed**: cả khi wrapper lỗi kết nối lẫn khi đổi tên bảng thật trong container, truy vấn ném `TombstoneStoreUnavailable` (Gate 2 cũng fail-closed), trả **0** kết quả — tuyệt đối không có fallback truy vấn "snapshot trần".
- **Restart container thật** (`docker restart` đúng container của test) và **mô phỏng PITR logic** (cắt bảng `tutor.tombstones` về trạng thái trống trước thu hồi): cổng đọc đóng cho tới khi `restore_serving()` phát lại nhật ký JSONL ngoài; khi thiếu nhật ký cổng đọc đóng vĩnh viễn; sau khi phát lại đủ tombstone thì **0** đoạn rút được phục vụ và nguồn chưa rút vẫn phục vụ bình thường. **`pgBackRest` PITR vật lý vẫn `NOT_RUN`** (không tuyên bố đã chạy pgBackRest thật).

## 6. Phase 86 / TC-86 — Truy xuất tiếng Việt lai và đo Recall/MRR

- **Corpus tổng hợp 104 đoạn** (26 mỗi môn `algorithm`, `sql`, `patterns`, `sysdesign`), chỉ chứa nội dung công khai được duyệt giả định. Tập dev **88 câu** chia theo họ đề `topicKey` (22 câu mỗi môn gồm 8 có dấu, 8 không dấu, viết tắt, token API, mã lỗi, 2 câu nhiễu gần nghĩa khác bài, và câu truy vấn bị cấm ACL), tách rờI hoàn toàn họ đề với tập giữ lại (sealed holdout).
- **Bảng kết quả so với ngưỡng Recall@5 ≥ 0.90 và MRR ≥ 0.75**:

| Môn | Python keyword Recall@5 / MRR | PostgreSQL 17 SQL keyword Recall@5 / MRR | Sealed holdout (sau khóa config) Recall@5 / MRR |
|---|---|---|---|
| `algorithm` | 1.0000 / 0.8016 | 1.0000 / 0.8571 | 1.0000 / 1.0000 |
| `sql` | 1.0000 / 0.9286 | 1.0000 / 0.9762 | 1.0000 / 0.9167 |
| `patterns` | 1.0000 / 0.8571 | 1.0000 / 0.8968 | 1.0000 / 1.0000 |
| `sysdesign` | 1.0000 / 0.9286 | 1.0000 / 0.9619 | 1.0000 / 0.9167 |

Cả hai nhánh Python keyword và SQL PostgreSQL 17 thật đều **PASS ngưỡng ở mọi môn**. Độ trễ truy vấn SQL (trên 1 kết nối tái dùng nội bộ máy ảo container) trung bình `14.717 ms`, p95 `27.318 ms` (chỉ là số đo môi trường test này). Python fold tiếng Việt và `immutable_unaccent` của Postgres khớp **100%** trên toàn corpus và bảng chữ cái dấu Việt đầy đủ gồm `đ/Đ`.

- **Token kỹ thuật & GIN**: các truy vấn `COUNT(*)`, `std::vector`, `O(n log n)` đưa đoạn khớp exact-token vào hạng `[1, 2]` trong top 5 trên cả Python lẫn SQL Postgres; `EXPLAIN` xác nhận dùng GIN index scan trên `tsv_diacritic`, `tsv_folded` và `exact_tokens`. SQL dùng `to_tsquery('simple', OR)` kết hợp nhánh `exact_tokens` GIN và `pg_trgm` (tài liệu gói giải thích lý do không dùng `plainto_tsquery` thuần AND cho ký hiệu `COUNT(*)`).
- **Lọc ACL trước hạng và sau hạng**: cross-ACL leak = **0** trên Python, SQL và holdout. Log đối chiếu thứ hạng trước/sau Gate 1: đoạn mirror riêng tư bị cấm đứng **hạng #1 trước Gate 1** và hoàn toàn biến mất (`None`, không nằm trong top kết quả) **sau Gate 1** ở cả 4 truy vấn ACL. Log hạng 1–5 đầy đủ cho cả 88 truy vấn dev được lưu trong bản ghi kiểm phiên (gitignored).
- **Trung thực về chất lượng & vector**:
  - Độ trùng khớp top-1 giữa Python BM25 và SQL `ts_rank_cd` là **0.881** (trung bình Jaccard top-5 là `0.54`) — ghi thật khác biệt hàm xếp hạng, không che số.
  - Image `postgres:17` chính thức **không** có extension `vector` (`pg_available_extensions` = False) → **`pgvector` HNSW `NOT_RUN`**.
  - Thử nhánh dense mô phỏng bằng hashed TF-IDF 512 chiều (ghi rõ không phải embedding thần kinh) với RRF `1/(60+rank)` trên tập dev cho delta Recall@5 = **`0.0`** mỗi môn (`< +0.05` ngưỡng bắt buộc) → **loại nhánh vector**, khóa cấu hình **keyword-only**.
  - `config/retrieval-config.lock.json` có `configSha256 = f4cf0601b5fac637c29f5960df8fd268d64722837438f7529263ec3f041d8bd6` — không đổi trước và sau khi đo holdout; hash niêm phong tập holdout (`6e238a86...`) khớp tệp seal `.sha256` ghi trước khi chỉnh cấu hình.

## 7. Gate 3 trích lại đoạn (cơ chế RAG-06 offline) và bảng trạng thái RAG-01..08

Bộ kiểm chứng Gate 3 offline chấp nhận trích lại hợp lệ và từ chối đúng **3 lý do** (`unknown-citation` gồm chunk không nằm trong prompt được phép hoặc thất bại kiểm tombstone; `forged-span` gồm khoảng vượt biên và nội dung trích lệch văn bản; `unsupported-claim` gồm ý chính thiếu nguồn và phần nhận định không được đoạn hỗ trợ). Gói hỗn hợp 2 ý đúng + 1 ý xấu bị **loại 100% toàn bộ câu trả lờI** (`emitted=False`, không phát từng token).

| Mã RAG | Trạng thái đã chứng minh | Phần còn `NOT_RUN` |
|---|---|---|
| RAG-01 | `PROVEN_SYNTHETIC_OFFLINE` | — |
| RAG-02 | Lọc phạm vi Gate 1 loại đoạn khác tổ chức/quyền trước hạng offline | Vòng đờI cache/tiêu đề/log Spring thật và `RagAuthorityTest` (Phase 87) |
| RAG-03 | Thu hồi sau tìm kiếm (0 lần gọi mô hình) và sau sinh/phát lại (0 nội dung tới client) trong model thuần Python | Pause/replay/cache trên Spring thật (Phase 87) |
| RAG-04 | `PROVEN_SYNTHETIC_PG17` (lô nửa chừng + rev cũ sau revoke trên PG 17.12 thật) | `pgBackRest` PITR vật lý thật |
| RAG-05 | `PROVEN_SYNTHETIC_PG17` (rollback con trỏ, cache nóng/bị đầu độc, restart + journal replay) | `pgBackRest` PITR vật lý thật |
| RAG-06 | Cơ chế kiểm tra citationId/khoảng điểm mã 3 lý do loại unit-tested offline | Đối chiếu ý–nguồn bằng mô hình thật trên Spring (Phase 91) |
| RAG-07 | PDP fail-closed quyền và cờ `tools_enabled=False` kiểm unit | Prompt injection chống lại model adapter thật (Phase 88) |
| RAG-08 | Hình dạng DTO `abstain`/`unavailable` kiểm unit | Ma trận timeout/provider ngừng dịch vụ trên Spring (Phase 91/93) |

Đầy đủ 8 biên bản RAG vẫn chưa thể coi là đạt nghiệm thu sản phẩm: các biên bản tổng hợp từ test offline của phiên được lưu trong thư mục làm việc gitignored (`plans/` — không commit lên git và không link trực tiếp từ `docs/`). Số đo chất lượng ở đây là chất lượng **truy xuất từ khóa trên corpus tổng hợp**, không chứng minh chất lượng câu trả lờI của mô hình LLM.

## 8. Phạm vi lớn còn `NOT_RUN` ngoài mốc 82–86

- **Phase 87**: `RagAuthorityTest` và `:modules:tutor:test` trên Spring thật, cache key 7 thành phần `(policyVersion|domainId|aclHash|revocationEpoch|lessonId|revision|normalizedQueryHash)` trên hệ Spring, sự kiện đổi chủ thể trên cùng thiết bị qua HTTP thật.
- **Phases 88–91**: state machine Socratic với model adapter thật, prompt-injection RAG-07, trợ giảng từng môn tích hợp giáo trình 53–75, trả gói hoàn chỉnh qua API Spring và kiểm chữ ký quyền mở nguồn từ client.
- **Phases 92–94, 100**: chấm mù 400 phiếu × 2 ngườI chấm độc lập trên 200 câu giữ lại đóng băng (tập holdout nhỏ ở trên là holdout truy xuất của Phase 86, **không** phải tập kiểm 200 câu của Phase 92), đo p95 ≤ 8s và trần cắt 12 giây với nhà cung cấp thật, chi phí thật, và thí điểm học viên tự giải không AI trên staging.
