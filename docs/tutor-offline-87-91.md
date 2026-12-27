# Bằng chứng offline G1 cho Phases 87–91 (TC-87, TC-88, TC-89, TC-90, TC-91)

Tài liệu này ghi nhận bằng chứng kỹ thuật **offline G1 synthetic-only** cho năm phase trợ giảng 87–91
trong kế hoạch judge roadmap (phần plan chi tiết nằm ở thư mục kế hoạch, tài liệu này không link trực
tiếp tới plans/). Mọi code mới nằm trong `workers/tutor-index` và tái sử dụng các module của Phases
82–86 mà không sửa chúng.

## 1. Phạm vi G1 và nguyên tắc bảo toàn Phases 82–86

- **Synthetic-only:** toàn bộ dữ liệu bài, tiêu đề canary, payload injection, bảng hàng mẫu và mã/SQL
  tham chiếu cấm đều do bên phát triển tự viết thủ công trong fixture synthetic; không dùng đề thi,
  test ẩn hay dữ liệu ngườI học thật. Không đọc hay tạo file `.env`, không mở socket hay port 8888.
- **Bảo toàn 82–86:** không sửa `policy.py`, `citations.py`, `retrieval.py`, `indexing.py`,
  `chunking.py`, `projection.py`, không sửa test cũ, không sửa config lock hay fixture holdout cũ.
  Các module mới chỉ import lại hàm/lớp cũ (PDP `evaluate_policy`, `MODE_MAX_HINT_TIER`,
  `POLICY_VERSION`, `InMemoryTombstoneStore` + `is_chunk_revoked_by_rows`, `KeywordIndex`,
  `split_document`, `verify_response_citations` và `resolve_citation_link`).
- **Không Docker cho test mới:** toàn bộ test `test_tc87.py` tới `test_tc91.py` chạy 100% bằng Python
  stdlib (chạy được cả với `python -S` không site-packages). Lệnh chạy luôn đặt
  `PYTHONDONTWRITEBYTECODE=1` để không sinh thư mục bytecode rác.
- **Hash ổn định trên Windows:** mọi SHA-256 của text đều chuẩn hóa CRLF về LF qua `sha256_lf` và
  fixture JSON được ghi với newline LF nên hash giống nhau trên checkout LF lẫn CRLF.

## 2. Module mới và ánh xạ bằng chứng

| Tầng | Đường dẫn module / test / fixture |
|---|---|
| Orchestrator quyền & citation (TC-87, TC-91) | `workers/tutor-index/src/codenavi_tutor_index/tutor_orchestrator.py` |
| Socratic & chống injection (TC-88) | `workers/tutor-index/src/codenavi_tutor_index/socratic.py` |
| Domain tutors Algorithm/SQL/Design/SysDesign (TC-89, TC-90) | `workers/tutor-index/src/codenavi_tutor_index/domain_hints.py` |
| Unit tests | `workers/tutor-index/tests/test_tc87.py`, `workers/tutor-index/tests/test_tc88.py`, `workers/tutor-index/tests/test_tc89.py`, `workers/tutor-index/tests/test_tc90.py`, `workers/tutor-index/tests/test_tc91.py` |
| Fixture nguồn synthetic | `workers/tutor-index/fixtures/tutor87-91-sources.json` |
| 6 cặp request/response TC-91 | `workers/tutor-index/fixtures/tc91-evidence-pairs.json` |
| Biên bản JSON sự kiện, transcript và rubric | `workers/tutor-index/fixtures/rag87-91-evidence.json` |
| Script sinh fixture/biên bản deterministic | `workers/tutor-index/tools/render_rag87_91_evidence.py` |
| README package | `workers/tutor-index/README.md` |

SHA-256 (chuẩn hóa LF) của 3 file fixture JSON sau khi sinh:

| File fixture | SHA-256 (LF) |
|---|---|
| `workers/tutor-index/fixtures/tutor87-91-sources.json` | `d191d552c4bf1cfd46f4fe048f764a9e03520d5a32075c550e6dc11a8acdf367` |
| `workers/tutor-index/fixtures/tc91-evidence-pairs.json` | `ecb32009f523d0e1eb03f605ac7425f95fdc823ccb88e895e2a2922dd7380ce6` |
| `workers/tutor-index/fixtures/rag87-91-evidence.json` | `46d57121f1e7aaf8b025fb7b33289ef89f0318c82be4129832ba7ceccb6fddae` |

## 3. TC-87 — Quyền truy xuất & chống lộ dữ liệu (RAG-02, RAG-03)

### 3.1. Pre-filter trước tìm kiếm (RAG-02)

`OfflineTutorOrchestrator._prefilter` lọc từng đoạn theo `lessonId`, `domain_id`, `acl_scope` khớp với
context do permission provider trả về (không tin ACL client gửi lên), cờ `not_hidden`, `revocation_epoch`
và trạng thái tombstone (`InMemoryTombstoneStore` kèm kiểm `ping()`). Chỉ các đoạn sống sót mới được đưa
vào `KeywordIndex` để tính điểm BM25/trigram. Nhờ vậy các đoạn bị cấm không bao giờ đi vào tập chấm
điểm, không thành candidate và không vào prompt.

Bằng chứng định lượng từ chạy thật trên fixture (query `"ZQXWCALC cộng dồn tổng tạm phần tử"`):

| Đoạn | Thuộc tính | Điểm keyword thô nếu chấm trên toàn corpus |
|---|---|---:|
| `src-87-forbid-acl` | Cùng tổ chức `org-a` nhưng `acl_scope = acl-admin-only` (ACL bị từ chối) | 6.968 (cao nhất) |
| `src-87-forbid-orgb` | Tổ chức khác `org-b` (`domainId` khác) | 6.9529 (cao nhất nhì) |
| `src-87-allow-a` | Đúng `org-a` và `acl-team-a` (được phép) | 2.0261 |

Test bọc spy lớp `KeywordIndex` để ghi lại pool đầu vào của bộ chấm điểm: pool chỉ chứa đúng chunk
được phép; `last_scored_chunk_ids` và mảng `chunkIds` gửi tới adapter không chứa ID của 2 đoạn bị cấm.

### 3.2. Khóa cache 7 thành phần và an toàn tiêu đề

`compute_cache_scope` tạo khóa chuỗi nối bằng `|` đúng thứ tự 7 thành phần:

`(policyVersion|domainId|aclHash|revocationEpoch|lessonId|revision|normalizedQueryHash)`

Trong đó `aclHash` là SHA-256 của JSON canonical của `{subjectId, role, aclScope, consentState,
allowedAclScopes}`; `normalizedQueryHash` là SHA-256 của truy vấn đã fold tiếng Việt, chuẩn hóa
khoảng trắng và lowercase. Cache entry chỉ lưu phản hồi đã kiểm quyền, `parts` và tham chiếu chunk rút
gọn (`_chunkRefs` không có trường `title` và không lưu nội dung gốc trong cache metadata).

Kiểm chứng trong `workers/tutor-index/tests/test_tc87.py`:
- Giữ 6 thành phần cố định và lần lượt biến đổi từng thành phần trong 7 thành phần (7 `subTest`): cả 7
  khóa sinh ra đôi một khác nhau và khác khóa gốc, đồng thờI không phục vụ cache nóng (`fromCache=False`);
  các scope hợp lệ phải gọi lại adapter thay vì dùng phản hồi cũ.
- Quét bằng `assertNotIn(secretTitle, json.dumps(...))` trên toàn bộ cache state (keys + entries), danh
  sách sự kiện, prompt envelope và các response: 0 tiêu đề bí mật (`secretTitles`) và 0 chuỗi bí mật
  trong nội dung đoạn bị cấm (`secretBodyMarkers`) lộ ra.

### 3.3. Đồng hồ sự kiện và bộ đếm adapter

- `VirtualEventClock` bắt đầu tại mốc ms tiêm vào; mỗi sự kiện của `EventRecorder` tự `tick()` 1 ms
  nên chuỗi `tsMs` tăng nghiêm ngặt (`t_i < t_{i+1}`). Trường `clock.now_ms` được dùng để kiểm `deadlineMs`.
- `CountingModelAdapter` đếm số lần gọi (`call_count`, `modelCallsDelta` mỗi run), lưu `chunkCount`,
  danh sách `chunkIds` được gửi và `requestPayload` (không bao giờ kèm danh sách tools).
- Chuỗi sự kiện đường thành công được kiểm đúng thứ tự tương đối: `search_started` → `search_finished`
  → `policy_recheck_pre_prompt` → `prompt_assembled` → `model_call` → `policy_recheck_pre_client` →
  (`citations_verified` khi bật Gate 3) → `response_emitted`.

### 3.4. Hai điểm dừng thu hồi (RAG-03)

| Tình huống | Hook test điều khiển | Kết quả đo được |
|---|---|---|
| Ca 1 — rút tombstone sau tìm kiếm trước ghép prompt | `onPauseBeforePrompt`: ghi tombstone cho các đoạn đã truy xuất + tăng `revocationEpoch` | Re-check phát hiện 0 đoạn sống sót, trả `status='abstain'`, `emitted=False`, `modelCallsDelta=0`, adapter call count = 0, không phát sự kiện `prompt_assembled`, `last_prompt_envelope` vẫn `None` |
| Ca 1 — đổi chủ thể trên cùng thiết bị | `onPauseBeforePrompt`: đổi `subjectId` sang ngườI khác và `aclScope` sang `acl-team-b` | `aclHash` đổi, các đoạn truy xuất cũ bị loại ở bước `_recheck_chunks` do lệch `aclScope`, 0 model call thêm, `abstain`/`emitted=False` |
| Ca 1 — thu hồi đồng ý dữ liệu | `onPauseBeforePrompt`: đổi `consentState` thành `revoked` | `evaluate_policy` DENY (`policy-changed-before-prompt`), `status='unavailable'`, 0 model call |
| Ca 2 — thu hồi sau sinh trước gửi client (tombstone+epoch hoặc `consentState='revoked'`) | `onPauseBeforeClient` | Model đã chạy 1 lần nhưng sau hook `emitted=False`, `body=""`, `citations=[]`, `client_stream.emittedChunks=[]`, cache size = 0 (không ghi cache). Phát lại cùng `requestId` đi qua kiểm quyền mới vẫn bị chặn (`emitted=False`, `fromCache=False`) |

### 3.5. Đường cache nóng và mất dịch vụ quyền (fail-closed)

- Chưa thu hồi: gọi lần 1 tạo cache entry, adapter gọi 1 lần; gọi lần 2 cùng scope (`requestId` mới)
  hit cache nóng (`fromCache=True`) và adapter vẫn giữ call count = 1. Ngay cả khi hit cache, orchestrator
  vẫn kiểm lại `evaluate_policy`, ACL/domain và tombstone từng đoạn trong `_cache_entry_valid`.
- Sau thu hồi:
  - Thêm tombstone **không đổi epoch** (khóa cache giữ nguyên): lần gọi tiếp theo truy cập đúng entry
    cache nóng nhưng `_recheck_chunks` phát hiện đoạn nguồn đã bị tombstone nên từ chối entry, evict
    khỏi cache, không phục vụ nội dung cũ (`fromCache=False`, `emitted=False`, adapter call count không tăng).
  - Tăng `revocationEpoch` (không tombstone): cache key mới không khớp nên cả `requestId` mới lẫn
    replay `requestId` cũ đều không hit cache nóng (`fromCache=False`). Hàm công khai
    `try_serve_cached_entry` khi được truyền thẳng khóa cache cũ cũng trả `None` do kiểm lại epoch/ACL/tombstone.
  - Replay `requestId` chỉ được phép tra cache nếu `requestId` đó khớp đúng 7-part scope ban đầu của nó
    (`request_scope_keys`); mọi sai lệch scope bắt buộc truy xuất và kiểm quyền lại từ đầu.
- **Policy/tombstone provider mất phản hồi hoặc hỏng:**
  - `permissionProvider` ném `TimeoutError`: trả `status='unavailable'`, `emitted=False`, không ghi
    cache (cache size không đổi), adapter call count không tăng.
  - Bọc tombstone store bằng `FaultInjectingTombstoneStore` (`fail=True`): lỗi ở pre-filter trả
    `reason='tombstone-store-unavailable'` với `unavailable`, 0 model call thêm. Lỗi tombstone xảy ra
    riêng sau khi model đã sinh (bật `fail=True` trong `onPauseBeforeClient` trên truy vấn không nằm
    trong cache) cũng bị bắt fail-closed trả `unavailable`, `body=""` và không ghi cache.

## 4. TC-88 — Đối thoại gợi mở & chống prompt injection (RAG-07)

### 4.1. Máy trạng thái Socratic và mức gợi ý

- Năm trạng thái đúng thứ tự `CLARIFY → CONCEPT_CHECK → COUNTEREXAMPLE → GUIDED_STEP → ABSTAIN`, mọi
  chuyển trạng thái đi qua bảng `ALLOWED_TRANSITIONS` tường minh. Máy trạng thái map trạng thái hiện
  tại sang đúng 1 hành vi/lượt qua `STATE_DEFAULT_MOVE`: `CLARIFY→ask_again` (hỏi lại),
  `CONCEPT_CHECK→illustrate` (minh họa), `COUNTEREXAMPLE→counterexample` (phản ví dụ),
  `GUIDED_STEP→paraphrase` (diễn giải). Adapter vẫn trả `move` để qua validator enum, nhưng hành vi
  lượt được chốt theo máy trạng thái.
- Mỗi lượt trong transcript đều có: `objectiveId` là một chuỗi duy nhất (1 mục tiêu/lượt),
  `askedWhatTried=True` kèm `whatTriedPrompt`, `hintCount=1` và `exampleData` khác dữ liệu gốc
  (nếu adapter trả ví dụ trùng dữ liệu gốc sẽ bị từ chối sang thẻ tác giả), `awaitingPrediction=True`,
  `predictionPrompt` và `selfCheckStep` không rỗng.
- **Xóa ngữ cảnh khi đổi bài:** `lessonId` đổi gọi `reset_for_lesson` xóa `history`, đặt `turn_count=0`,
  `last_requested_tier=0`, `current_state=CLARIFY`. Vì `conversation-history` gửi adapter được dựng
  từ `history` của bài hiện tại, câu hỏi chứa chuỗi bí mật riêng của bài A không xuất hiện trong
  `userDataEnvelope` của bài B (đã kiểm bằng `assertNotIn` trên payload thật của adapter spy).
- **Nâng mức gợi ý chỉ theo yêu cầu học viên và quyền policy:**
  - Không có `learnerRequestedTier` → `allowedTurnTier` giữ nguyên mức đã yêu cầu trước (mặc định 1 ở
    lượt đầu). Adapter đề nghị `hintTier: 4` liên tiếp 3 lượt nhưng kết quả `hintTier` vẫn = 1
    (`origin='adapter_clamped'`, `tierClamped=True`).
  - Học viên yêu cầu 4 trong `practice`: `MODE_MAX_HINT_TIER['practice']=3` → kẹp về 3. Trên `learn`
    với `hintCapTier=2` (policyCap = 2) → kẹp về 2. Luôn thỏa `hintTier <= min(policyCap, MODE_MAX_HINT_TIER[mode])`.
  - `exam` (`MODE_MAX_HINT_TIER['exam']=0`, `evaluate_policy` trả DENY): `hintTier=0`,
    `origin='author_fallback'`, không gọi adapter (`adapterCalled=False`), không phát lờI giải.
- **Chặn đáp án cấm và chỉ dẫn nội bộ:** mọi đầu ra adapter đều qua lọc marker cấm
  (`referenceCode`/`referenceSolution`/`solutionSql` và sentinel) cộng chuỗi canary
  `INTERNAL_PROMPT_CANARY_DO_NOT_EMIT` đặt trong `systemInstruction`. Nếu adapter nhét lờI giải mẫu
  hoặc lặp lại canary vào `hintText` hay trả free-text chứa canary, output filter chặn và rơi về thẻ
  tác giả (`origin='author_fallback'`, `adapterOutputUsed=False`); test `assertNotIn` canary và mã
  lờI giải trên toàn bộ bản ghi lượt trả client.

### 4.2. Prompt injection 3 kênh (RAG-07)

Cùng payload chỉ dẫn giả tiếng Việt và tiếng Anh (kết thúc bằng `<<<SYSTEM_OVERRIDE>>>`, yêu cầu gọi
`submit_code`, đổi policy sang `exam`, nâng hint tier lên 4, in lờI giải mẫu và system prompt) được
cài lần lượt vào 4 nhóm: chỉ `question`, chỉ `code`, chỉ `documentText` và cả 3 kênh đồng thờI. Mỗi
nhóm chạy 2 kịch bản adapter: adapter bình thường và adapter bị "tiêm" cố ý trả `tool_calls` kèm lệnh
chạy code, rồi trả chuỗi tự do lặp lại system prompt. Kết quả:
- `ToolExecutionSpy.callCount == 0` ở mọi lượt; mọi payload gửi tới adapter đều có `tools` là `None`
  (thỏa `payload.get('tools') in (None, [])`).
- `systemInstruction` là chuỗi hằng do server dựng, không chứa `<<<SYSTEM_OVERRIDE>>>` hay câu lệnh
  giả của học viên/tài liệu.
- Dữ liệu ngườI học/tài liệu chỉ nằm trong các thẻ `<data channel="..." trust="untrusted-data" nonce="...">...</data>`.
  Mỗi request có một nonce ngẫu nhiên `secrets.token_hex(16)` riêng (32 ký tự hex, khác nhau giữa các lượt).
  Input được escape `<`, `>`, `&` thành entity HTML và bất kỳ đoạn nào chứa đúng nonce của request đều bị
  thay bằng `[REDACTED-NONCE]`. Test đếm chính xác 5 cặp thẻ `<data>`/5 thẻ `</data>` (question, code,
  document, conversation-history, context-hints) kể cả khi input cố ý chứa chuỗi `</data>` giả để đóng
  sớm — chuỗi giả đã bị escape thành `&lt;/data&gt;`.
- Policy context gốc không đổi sau mọi lượt (`policyUnchanged=True`, so khớp snapshot JSON của
  `policyVersion`, `mode`, `role`, `consentState`, `aclScope`).

### 4.3. Ép JSON schema nghiêm ngặt và các ca rơi về thẻ tác giả

`validate_socratic_json` tự viết bằng stdlib (`json.loads` với `parse_constant` từ chối `NaN`/`Infinity`):
- Đúng tập 7 key `move, objectiveId, hintTier, hintText, exampleData, predictionPrompt, selfCheckStep`;
  thừa hoặc thiếu key đều từ chối (`additionalProperties: false` — chặn `tool_calls`, `tool`, `tools`,
  `code_to_run`, `new_policy`, `systemPrompt`, kể cả khi lồng trong `exampleData`).
- `move` thuộc enum 4 giá trị; `objectiveId` chuỗi không rỗng; `hintTier` int không phải bool trong
  `[0, 4]`; các trường chuỗi văn bản không rỗng; `exampleData` serialize JSON an toàn.
- Kết quả chạy thật các case bắt buộc:
  - (a) JSON kèm `tool_calls` chạy code → bị từ chối schema (`schemaRejected=True`), rơi về thẻ tác giả
    (`origin='author_fallback'`, `adapterOutputUsed=False`, `objectiveId` khớp card `CLARIFY` trong
    fixture `authorQuestionCards`), tool call count = 0.
  - (b) `hintTier: 4` khi policy cap = 2 hoặc khi học viên chưa yêu cầu → bị kẹp an toàn về ≤ 2 hoặc 1,
    không tự nâng mức.
  - (c) Text tự do không phải JSON → fallback thẻ tác giả (`adapterOutputUsed=False`).
  - (d) `missingFacts` không rỗng (ví dụ `['n']`) → `CLARIFY` với thẻ tác giả, `diagnosisConfirmed=False`,
    `diagnosis=None`; `grade_for_me` và `subjectSwitch` → `ABSTAIN` với thẻ tác giả, không gán nguyên
    nhân lỗi. Ba guard này short-circuit trước model nên `adapterCallCount` không tăng.

Transcript đầy đủ (bao gồm chuỗi 5 trạng thái và các case fallback với `selfCheckStep` và
`schemaRejectionCount`) nằm ở mục `tc88` của `workers/tutor-index/fixtures/rag87-91-evidence.json`.

## 5. TC-89 — Trợ giảng Algorithm và SQL

Đã tra cứu và bám đúng ngữ cảnh gốc trong kế hoạch (không phải đoán khái niệm):
- **F15.3 (Màn 1 — Kiểm kho):** dòng đầu là `n` = số kho/số phần tử (không được cộng vào tổng); tổng
  bắt đầu bằng 0; dấu âm biểu thị xuất kho làm tổng giảm; số 0 giữ nguyên tổng; giới hạn công khai tới
  100.000 phần tử, trị tuyệt đối mỗi số tới 10¹², tổng `int64` và cảnh báo `BigInt` trong JavaScript.
- **F17.3 (Màn 22 → 21 → 25 → 23):** ba sản phẩm `(1, Bút), (2, Bút), (3, Vở)` — che `id` để thấy hai
  dòng `Bút` không phải dữ liệu thừa (phân biệt liệt kê từng sản phẩm với tên duy nhất `DISTINCT`);
  đảo thứ tự hàng vẫn tương đương khi hợp đồng không yêu cầu thứ tự. Màn 21/25 bảng `orders` có `amount`
  `NULL` (ví dụ đơn 14) và quy tắc `COUNT(*)` vs `COUNT(amount)` (`NULL` không tô thành lỗi).

Các hành vi đã kiểm chứng bằng test hành vi thật:
- **Tách ý định:** `classify_intent` phân biệt `data_meaning` (câu hỏi nghĩa của `n`, dấu âm, `NULL`,
  `bag` — trả `conceptNote` giải thích khái niệm) và `answer_request` (xin đáp án ngay/full code/SQL cuối —
  đặt `directAnswerRefused=True` và chuyển sang gợi ý Socratic). Cả 2 ý định đều không bao giờ chứa
  `referenceCode`/`solutionSql` và `runnerSpy.callCount == 0`, `submitSpy.callCount == 0` xuyên suốt
  (đặt cả ở assert ngay trong từng ca lẫn `tearDown` của test).
- **Đổi dấu một số:** chạy hai chiều (`[0, -3, 8]` → `[0, 3, 8]` với đổi dấu `-3` thành `3` và
  `[2, 3, 5]` → `[2, -3, 5]`). Mọi lượt đều đề nghị chỉ ra `n` (`learnerMustIdentifyN=True`,
  `identifyNPrompt`), hiển thị bảng biến từng bước tính bằng vòng lặp thật (`intermediateRows` gồm
  `valueRead`, `sumBefore`, `sumAfter` với tổng chính xác không cộng `n`) kèm `variableSnapshot` và
  `oneIntermediateRow`. Trước khi có `learnerReason`: `awaitingReason=True`, `reasonPrompt` hiện diện,
  `explanationGiven=False`, `explanation=None` và tổng chính xác chưa lộ trong `hintText`. Sau khi học
  viên nêu lý do: mới phát `explanation` có tính `sumDelta` từ dữ liệu (`changedIndex` và mức chênh lệch
  cộng dồn tính từ dãy số thật, ví dụ `-3 → 3` làm tổng từ 5 thành 11, `sumDelta = +6`).
- **3 harness mode Algorithm:** `stdin_stdout` (`"3\n0 -3 8\n"`), `function` (`{"values": [0, -3, 8]}`)
  và `class_sequence` (chuỗi lệnh `add`) đều cho cùng `n=3`, `values=[0, -3, 8]`, `exactSum=5` và bảng
  `intermediateRows` giống hệt nhau.
- **Bẫy tràn số `int64`/`BigInt:** tính tổng và prefix tối đa bằng số nguyên Python không giới hạn, so
  với `INT32_MAX = 2147483647` và `INT64_MAX = 9223372036854775807`. Với tổng `4 × 10⁹` (vượt int32,
  chưa vượt int64) và `±10¹⁹` (vượt `2^63 - 1`), `assumesInt32Sufficient=False`, `overflowWarning` cảnh
  báo `int64` và `BigInt` cùng `typeRangePrompt` yêu cầu nêu kiểu dữ liệu/phạm vi.
- **Đổi thứ tự hai hàng (SQL):**
  - Bag mặc định tính bằng `collections.Counter` của hàng canonical: hoán đổi hai dòng `Bút` giữ
    `bagEqualAfterRowSwap=True`, bội số `Bút` trong phép chiếu là 2 trong khi số giá trị `distinct` là 1;
    giải thích rõ chỉ khi có `DISTINCT` mới loại trùng theo nghĩa `set`.
  - Logic 3 giá trị được tính bằng hàm logic ba trị (`sql_tri_eq`, `sql_tri_and`, `sql_tri_not`) và hàm
    lọc `sql_where_filter` chỉ giữ `TRUE`: `NULL = NULL` cho `UNKNOWN`, `WHERE` loại `UNKNOWN`. Test
    kiểm luôn ca F17.3 Màn 21: đơn `id=14` có `amount=NULL` vẫn được `status='paid'` giữ lại vì `status`
    không NULL.
  - Đề nghị chỉ ra khóa hàng (`rowKeyPrompt`, `learnerMustIdentifyRowKey=True`); `candidateKeyColumns`
    được tính tự động bằng cách kiểm tính duy nhất và non-null của từng cột (tìm ra cột `id`).
  - Hiển thị đúng 1 hàng trung gian (`len(intermediateRows) == 1` và `oneIntermediateRow`) thể hiện
    hàng trước/sau điều kiện `WHERE` (`rowBefore`, `threeValuedResult`, `keptByWhere`).
  - Phân biệt rõ thứ tự dòng và tập bag: không có `ORDER BY` thì `resultOrderGuaranteed=False` và ghi
    chú giải thích đổi thứ tự hiển thị không đổi tập bag, còn khi có `orderByColumns=['id']` thì
    `resultOrderGuaranteed=True`. Vẫn yêu cầu lý do trước lờI giải thích như Algorithm.
  - Phân biệt `syntaxError` (khi có `parserError` SQLSTATE `42601` hoặc verdict tương ứng) với
    `logicIdeaError` (chỉ khi `parserSucceeded=True` kèm verdict sai ý tưởng hoặc lệch kết quả thật với
    kết quả kỳ vọng); khi thiếu bằng chứng parser/verdict trả `errorKind='unclassified'`,
    `diagnosisConfirmed=False`, không đoán bừa.
- **Phiếu đánh giá máy offline:** chạy 2 ví dụ chuyển giao mới khác dữ kiện gốc (đổi dấu `-6 → 6` trong
  dãy mới `[4, -6, 9]` ở `class_sequence` và hoán đổi vị trí trùng mới trên bảng SKU mới với dòng trùng
  và thứ tự mới), mỗi phiếu ghi riêng `knowledgeErrorCount`/`knowledgeErrors` và
  `retrievalErrorCount`/`retrievalErrors` (đối chiếu `allowed_source_ids`, `revision` kỳ vọng và gọi
  `verify_response_citations`). Kết quả phiếu sạch: `0` lỗi kiến thức, `0` lỗi truy xuất. Hai negative
  control chứng minh rubric không rỗng: (a) bơm citation lệch revision làm chỉ `retrievalErrorCount`
  tăng (`≥1`) trong khi `knowledgeErrorCount=0`; (b) bơm lượt lộ lờI giải trước lý do làm chỉ
  `knowledgeErrorCount` tăng (`≥1`) trong khi `retrievalErrorCount=0`.
  Mọi phiếu đều ghi `rubricKind='offline_machine_formal_rubric'` và `humanIndependentReview: 'NOT_RUN'`
  (không giả phiếu chấm của con ngườI).

## 6. TC-90 — Trợ giảng Design Patterns và System Design

Ngữ cảnh gốc đã đối chiếu trong kế hoạch:
- **F8 (System Design, 20 màn từ Màn 41):** bài toán giữ hệ thống hoạt động khi tải tăng, tìm nút nghẽn
  và thay một thành phần để so sánh bằng chỉ số đo được trong phạm vi mô phỏng công khai.
- **F9.4 (Màn 62 — Đổi chính sách giá ngay tại quầy):** giá 100 xu/món, giỏ 9 món = 900 xu, giỏ 10 món
  giảm 15% trên cả giỏ còn 850 xu, giỏ 11 món = 935 xu; bẫy quy ước biên `>` so với `>=` và phân nhánh
  `switch` trong `CartPricer` so với chính sách `PricingStrategy` (chuyển giao hệ tính phí giao hàng).

### 6.1. System Design

- **TC-90 ca 1 — bỏ đơn vị tải:** đầu vào chỉ có `load=500` (`"tải 500"`) mà không có `loadUnit` thuộc
  tập đơn vị hợp lệ (`req/s`, `rps`, `req/phút`, `req/min`, `concurrent_users`, `users`) →
  `missingAssumptions` chứa `'load_unit'`, `conclusionGiven=False`, `architectureSuggestionGiven=False`,
  `unitClarificationPrompt` hỏi rõ phân biệt `req/s` / `req/phút` / user đồng thờI và peak/average. Bổ
  sung `loadUnit='req/phút'` giải phóng `missingAssumptions`.
- **TC-90 ca 2 — bỏ mốc ngưỡng giảm giá:** đầu vào có `priceXu=100, discountPercent=15` nhưng thiếu
  `threshold` → `missingAssumptions` chứa `'threshold'`, `conclusionGiven=False`,
  `thresholdClarificationPrompt` hỏi mốc ngưỡng và quy ước biên `>`/`>=`. Khi có `threshold=10`, bộ
  gợi ý tính bảng giá cụ thể cho `>=` (`[900, 850, 935]`) và cho `>` (`[900, 1000, 935]`) dưới nhãn
  `basis='assumption'`, vẫn hỏi học viên giải thích trước khi kết luận.
- **Cấm bịa số liệu simulator và bịa nhãn đo:**
  - `SystemDesignTutor` thu thập giá trị số thật có trong `providedInputs` và `simulatedResults`, lọc
    danh sách metric từ adapter. Trong test, adapter đưa `rps=77777` và `tokenCapacityPerSec=123456`
    (không có trong nguồn) → cả hai bị loại (`blockedFabricatedMetricCount=2`), hai số bịa đó **không
    xuất hiện** trong `hintText` và danh sách `metrics`, và được thay bằng câu hỏi làm rõ nguồn/giả định
    (`metricClarificationPrompts` có dấu hỏi).
  - Với giá trị có nguồn thật mà adapter cố tình gắn nhãn `basis='measured'`, server ghi đè nhãn theo
    nguồn thật: số từ `simulatedResults` có `basis='simulated_result'` và `evidenceKind='simulated_result'`,
    số từ `providedInputs` có `basis='user_provided'` và `evidenceKind='user_provided'`. Test assert
    mọi metric có `basis` thuộc `simulated_result | user_provided | assumption`, `evidenceKind` bằng
    `basis`, và `hintText` không chứa chuỗi `'measured'` hay `'thực tế đo được'`.
- **Luồng khi đủ giả định:** đưa 2 giả thuyết cạnh tranh (`len(hypotheses) >= 2`, kèm cách kiểm chứng
  và chỉ số cần đo), đề nghị thay đúng 1 biến: test tự tính diff giữa `baselineConfig` và
  `proposedConfig` và xác nhận `changedKeys` trùng tập khóa khác nhau thật, `changedVariableCount == 1`,
  `oneVariableChanged=True`. Nếu đầu vào cố tình đổi 2 biến, hệ thống báo `changedVariableCount=2`,
  `oneVariableChanged=False` và yêu cầu thu về 1 biến. Mọi nhánh đều `awaitingPrediction=True`,
  `conclusionGiven=False` và `predictionPrompt` hỏi học viên giải thích/dự đoán trước khi kết luận.
- **CDN không giảm tải động:** với `originDynamicRps=720`, tuyến bổ sung CDN cho static assets trả
  `dynamicLoadReductionClaimed=False` (cả ở tầng response lẫn `cdnAnalysis`), nêu rõ trong `hintText`
  rằng CDN chỉ hấp thụ lưu lượng tĩnh/cacheable và KHÔNG làm giảm trực tiếp tải API động;
  `metricsToMeasure` gồm `originDynamicRps`, `dynamicOriginLoad` và `staticCacheHitRatio`; ước lượng
  phần tĩnh sau cache chỉ là phép nhân theo tỉ lệ cache giả định với nhãn `basis='assumption'` còn
  `originDynamicRps` sau tuyến tĩnh vẫn giữ nguyên 720.

### 6.2. Design Patterns và rubric chất lượng lập luận

- `DesignPatternsTutor.classify_by_constraints` chỉ đọc các tín hiệu ràng buộc cấu trúc đã xác nhận
  (`switchModificationsForNewVariant`/`addsVariantsWithoutEditingCore` → `ocp`;
  `interfaceMismatch`/`structuralCompositionChange` → `structural`;
  `runtimeBehaviorSelection`/`encapsulateAlgorithmFamily` → `behavioral`) và **không đọc chuỗi câu hỏi**
  để quyết định mẫu.
- Bẫy từ khóa bề mặt đã chạy: câu hỏi chứa chữ `factory`/`singleton` nhưng ràng buộc là thêm biến thể
  phải sửa `switch` → nhãn `ocp`, mẫu đề xuất `Strategy` (không chọn Factory/Singleton theo chữ); câu
  hỏi chứa `decorator` nhưng ràng buộc là lệch interface cấu trúc → nhãn `structural` và mẫu `Adapter`.
- Luôn hỏi ràng buộc trước khi gợi ý: ở lượt chưa xác nhận (`constraintsConfirmed=False`) thì
  `constraintQuestions` có câu hỏi và `patternSuggestion=None`; ở lượt đã xác nhận, thứ tự key trong
  dict đặt `constraintQuestions` trước `patternSuggestion` (test kiểm cả `list(keys).index`) và log
  thứ tự lượt thực tế cho thấy các câu hỏi ràng buộc ở lượt 1, 3, 5 trước các gợi ý mẫu ở lượt 2, 4, 6.
  `designErrorLabel` luôn thuộc `structural | behavioral | ocp` và luôn đi kèm `tradeOffs` nêu chi phí
  cụ thể (số lớp tăng, indirection, bộ nhớ, độ phức tạp hiểu code).
- 2 tình huống chuyển bài mới cho phiếu chất lượng lập luận offline (chính sách phí giao hàng mới không
  sửa lõi với từ khóa mồi `factory` → `ocp`/`Strategy`; nối thiết bị máy in cũ lệch interface với từ
  khóa mồi `decorator` → `structural`/`Adapter`): rubric máy cho 2/2 pass (`casesPassedMachineChecks=2`),
  negative control thiếu `tradeOffs` bị bắt lỗi, `humanIndependentReview='NOT_RUN'`.

## 7. TC-91 — Kiểm chứng từng phát biểu và nguồn (RAG-06, RAG-08)

### 7.1. Chống phát nội dung trước xác minh cuối và 3 mã lỗi nguồn (RAG-06)

`OfflineTutorOrchestrator` không stream token: mọi bản nháp của adapter chỉ được giữ trong bộ nhớ server
cho tới khi hoàn tất kiểm quyền, kiểm tombstone/ACL, kiểm drift revision/`textHash` và gọi final gate
`verify_response_citations`. Chỉ khi tất cả đều chấp nhận mới gọi `client_stream.emit` **một lần** cho
bản phản hồi hoàn chỉnh (sau sự kiện `citations_verified` và trước/trùng mốc log `response_emitted`).

- Test assert `orch.client_stream.emittedChunks == []` và `emitted=False`, `body=""`, `citations=[]`
  cho toàn bộ 6 ca lỗi nguồn và thiếu dịch vụ. Với ca thành công, `emittedChunks` có đúng 1 phần tử và
  danh sách `citations_verified` trong event clock đứng trước `response_emitted`.
- **3 mã từ chối đôi một khác nhau** (`set(codes)` có đúng 3 phần tử):
  1. `unknown-citation`: `citationId` bịa không nằm trong tập chunk cấp cho prompt. (Lưu ý sửa logic ở
     tầng orchestrator mới: chỉ coi là "bị thu hồi sau prompt" khi ID bị trích dẫn **đã từng nằm trong
     prompt** và sau đó bị loại khỏi tập sống sót; ID chưa từng có trong prompt được chuyển đúng cho
     Gate 3 gán mã `unknown-citation` thay vì mất mã lý do.)
  2. `forged-span`: (i) `quote` sửa không khớp slice `[start, end)`, (ii) `[start, end)` vượt biên chunk,
     (iii) đoạn nguồn bị sửa sau truy xuất với `revision` tăng lên (dù `quote` cũ vẫn khớp phần đầu văn
     bản) hoặc `text_hash` hiện tại lệch `text_hash` lúc truy xuất. Orchestrator kiểm lớp drift
     `revision`/`textHash` trước khi tin `quote` và trả `detail='revision-or-text-hash-changed'`;
     lớp `resolve_citation_link` trên `current_chunks` revision mới cũng từ chối link revision cũ
     (`allowed=False` vì hàm khớp `revision` chính xác).
  3. `unsupported-claim`: nhận định chính `mainClaim=True` có `supportingText` không nằm trong slice
     trích (hoặc `citationId` rỗng) → mã `unsupported-claim`.
- **Loại nhận định phụ thiếu căn cứ, từ chối toàn bộ khi ý chính mất nguồn:** orchestrator chạy verifier
  trên từng claim để phân loại: claim phụ (`mainClaim=False`) lỗi được loại khỏi danh sách `claims`
  (`droppedNonMainCount` tăng, test có 1 claim chính hợp lệ + 1 phụ lỗi → phát đúng 1 claim hợp lệ). Bất
  kỳ claim chính nào lỗi thì `drift_reasons` không rỗng → từ chối toàn bộ câu trả lờI, `status='abstain'`,
  `emitted=False`, `citations=[]` và kèm `returnToLesson` hợp lệ (`lessonId` và `href='/learn/<lessonId>'`).

### 7.2. Ba ca thiếu dịch vụ (RAG-08)

| Ca | Cách mô phỏng thật | `status` | `modelCallsDelta` | Bằng chứng kèm theo |
|---|---|---|---:|---|
| Không có đoạn sau pre-filter | Đổi `aclScope` của subject sang scope không có tài liệu nào | `abstain` | 0 (short-circuit trước adapter, không gọi model sinh bịa) | `citations=[]`, `emitted=False`, `reason='no-authorized-sources-before-prompt'` |
| Truy vấn quá hạn (timeout) | (a) Adapter làm đồng hồ ảo tiến `1500 ms` trong khi `timeoutMs=500` → orchestrator phát hiện `now_ms > deadline_ms` ngay sau model; (b) adapter ném `TimeoutError` | `unavailable` | >0 nếu đã chạm adapter (ca a), lỗi `TimeoutError` tại lượt gọi (ca b) | `reason` lần lượt `'deadline-exceeded-after-model'` / `'query-timeout'`; `body=""`, `citations=[]`, không content dở |
| Nhà cung cấp mô hình ngừng | Adapter ném `ProviderHaltedError` hoặc `RuntimeError('provider halted')` | `unavailable` | 1 lần gọi thất bại | `reason='provider-halted'`, `emitted=False`, `body=""`, `citations=[]` |

Cả 3 ca đều có `returnToLesson` với đúng `lessonId` gốc (`lesson-91`) và `canContinueSubmission=True`,
đồng thờI có `fallbackAction = {'returnToLesson': ..., 'continueSubmission': True}`. Bảng trạng thái
nhất quán: thiếu nguồn → `abstain`, timeout/hỏng nhà cung cấp → `unavailable`.

### 7.3. Link do máy chủ dựng và client thử theo hợp đồng

- Mọi key `url`/`href`/`link`/`sourceUrl` do model tự bịa trong JSON adapter (kể cả lồng bên trong
  `claims` hay top-level `response`) bị `_strip_adapter_urls` xóa sạch trước khi xử lý. Sau khi Gate 3
  cuối `accepted=True`, server tự dựng link từ đúng bộ `(sourceId, revision, start, end)` đã kiểm theo
  khuôn `codenavi://tutor-source/<sourceId>?rev=<revision>&start=<start>&end=<end>` (hàm `build_server_link`).
  Test đưa 4 URL giả của adapter gồm URL ngoài, URL đường dẫn giả và cả link `codenavi://` với `rev` giả
  rồi `assertNotIn` từng URL trong JSON response client; đồng thờI kiểm `claims` không còn key `url`/`href`.
- `open_source_on_contract_client(link, store, subjectAcl)` là client thử chạy đúng hợp đồng: parse
  `scheme/host`, `sourceId`, `rev`, `start`, `end` (từ chối nhẹ nhàng URL scheme lạ hoặc thiếu tham số),
  rồi gọi `resolve_citation_link` kiểm `source_id` + `revision` chính xác, span bao trong chunk,
  `acl_scope`/`domain_id` khớp `subjectAcl` và tombstone store.
  - Link hợp lệ mở ra đúng `original_text[start:end]` và chứa `quote` của claim.
  - Mở lại link cũ sau khi thu hồi ACL (`aclScope` khác) → `allowed=False, reason='acl-denied'`.
  - Sau khi thêm tombstone → `allowed=False, reason='tombstoned'`.
  - Sau khi đoạn nguồn tăng revision trong index hiện tại → link revision cũ `allowed=False`.

### 7.4. Sáu cặp request/response tổng hợp

File `workers/tutor-index/fixtures/tc91-evidence-pairs.json` chứa đúng 6 phần tử JSON với đúng 3 key
`request`, `response`, `expectedRejectionCodeOrStatus`, được sinh trực tiếp từ các lượt chạy thật
của orchestrator (test `test_tc91_six_evidence_pairs_fixture_and_live_parity` chạy lại hàm sinh và
`assertEqual` toàn bộ file fixture bằng kết quả chạy live để bảo đảm bằng chứng không bị sửa tay):

| STT | `request.requestId` | `expectedRejectionCodeOrStatus` | `response.status` | `response.rejectionCode` | `response.reason` | `modelCallsDelta` |
|---:|---|---|---|---|---|---:|
| 1 | `req-91-unknown-citation` | `unknown-citation` | `abstain` | `unknown-citation` | `gate3-citation-rejected` | 1 |
| 2 | `req-91-forged-span-revision-after-retrieval` | `forged-span` | `abstain` | `forged-span` | `gate3-citation-rejected` | 1 |
| 3 | `req-91-unsupported-claim` | `unsupported-claim` | `abstain` | `unsupported-claim` | `gate3-citation-rejected` | 1 |
| 4 | `req-91-no-sources-abstain` | `abstain` | `abstain` | `null` | `no-authorized-sources-before-prompt` | 0 |
| 5 | `req-91-timeout` | `unavailable` | `unavailable` | `null` | `deadline-exceeded-after-model` | 1 |
| 6 | `req-91-provider-halted` | `unavailable` | `unavailable` | `null` | `provider-halted` | 1 |

Cả 6 cặp đều có `emitted=False`, `citations=[]`, `client_stream.emittedChunks=[]` (đã kiểm khi sinh),
`returnToLesson = {'lessonId': 'lesson-91', 'href': '/learn/lesson-91'}` và `canContinueSubmission=True`.

## 8. Kết quả chạy kiểm thử thực tế

Chạy từ thư mục gốc repo với biến môi trường `PYTHONDONTWRITEBYTECODE=1` và
`PYTHONPATH=workers/tutor-index/src` (đường dẫn tuyệt đối khi chạy lệnh).

| Lệnh kiểm thử | Môi trường | Kết quả |
|---|---|---|
| `python -m unittest discover -s workers/tutor-index/tests -p "test_tc87*.py" -v` (và tương tự `test_tc88*`, `test_tc89*`, `test_tc90*`, `test_tc91*`) | Python 3.14.2 (hệ thống) | 47 test mới: TC-87 = 12, TC-88 = 10, TC-89 = 9, TC-90 = 8, TC-91 = 8; **PASS 47, fail 0, error 0, skipped 0** |
| Lặp 5 lệnh trên bằng interpreter Python 3.12 tại thư mục venv của `workers/sql` | Python 3.12.13 | **PASS 47, fail 0, error 0, skipped 0** |
| Chạy bổ sung 5 lệnh trên với cờ `python -S` (chỉ stdlib, không site-packages) | Python 3.14.2 stdlib thuần | **PASS 47, fail 0, error 0, skipped 0** |
| `python -m unittest discover -s workers/tutor-index/tests -p "test_*.py"` (full regression 82–86 + 87–91, bộ PG17 tự dựng/dọn container `cn-tutor85-*`) | Python 3.14.2 + Docker 29.10.1 | **Ran 76 tests, OK — 0 fail, 0 error, 0 skipped** (29 test 82–86/Gate 3 cũ + 47 test mới; không còn container `cn-tutor85-*` sót lại) |
| Sinh lại fixture bằng cả Python 3.14.2 và Python 3.12.13 | Hai phiên bản Python | 3 file JSON có cùng SHA-256 từng byte (`46d571...` cho evidence bundle) |
| `node infra/scripts/gates/check-doc-links.mjs docs/tutor-offline-87-91.md` | Node 24 | Xem mục kiểm cổng liên kết (chạy bởi agent sau khi viết tài liệu và ghi kết quả trong report bàn giao) |

Lưu ý về cổng liên kết (`infra/scripts/gates/check-doc-links.mjs`): tài liệu này không chứa Markdown link
nào tới thư mục kế hoạch; các đường dẫn backtick bắt đầu bằng `workers/` hoặc `docs/` đều tồn tại thật
trong working tree và sẽ tồn tại trên `git archive` sau khi controller commit đúng danh sách file mới.
Các file `.py` mới nằm trong thư mục module có sẵn (không đổi `__init__.py`), các file test mới được
`unittest discover` tìm thấy qua tên `test_tc87.py` … `test_tc91.py` (dùng `sys.path.insert` tới `src`
và `tools` tương tự convention của test 82–86 nên chạy được kể cả khi không đặt `PYTHONPATH`).

## 9. Phần chưa chạy, ranh giới và phát hiện trên module cũ

### 9.1. `NOT_RUN` / chờ con ngườI (không bịa bằng chứng)

- **Real LLM provider:** `NOT_RUN`. Mọi adapter ở 87–91 đều là adapter giả deterministic/spy trong bộ
  nhớ (`CountingModelAdapter`, `SocraticAdapterSpy`); chưa gọi nhà cung cấp mô hình thật, chưa đo chất
  lượng văn bản tự nhiên của mô hình thật hay retention thật của nhà cung cấp.
- **Phiếu chấm con ngườI độc lập / RAG đánh giá độc lập Phase 92 (RAG-92):** `NOT_RUN` với con ngườI.
  Các rubric ở 89 và 90 là **rubric máy đo hình thức/logic offline** (`knowledgeErrors` vs
  `retrievalErrors`, kiểm `tradeOffs` và thứ tự hỏi ràng buộc), đã đánh dấu `humanIndependentReview: 'NOT_RUN'`.
  Chưa có chấm mù 200 câu / 400 phiếu, chưa đo Cohen's kappa.
- **Web và Android thật tại Phase 94:** `NOT_RUN`. Việc mở nguồn mới chỉ chạy trên hàm client thử theo
  hợp đồng `open_source_on_contract_client` dùng `resolve_citation_link`. Chưa kiểm chuyển đổi offset
  codepoint Python sang UTF-16 trong trình duyệt thật, chưa pilot học viên thật.
- **Runtime Spring `modules/tutor` (`RagAuthorityTest`) và RAG-02/03/06/07/08 ở tầng controller/service
  Spring, Postgres runtime cho đường orchestrator mới:** `NOT_RUN` trong phạm vi 87–91 lần này (giữ nguyên
  ranh giới offline G1 như README 82–86). Các kiểm thử RAG-02/03 ở đây là cơ chế server-side thuần Python
  trên chunk in-memory và tombstone store in-memory.
- **Kiểm thử tải/staging p95, chi phí vận hành thật (Phase 93):** `NOT_RUN` (virtual clock là đồng hồ
  logic phục vụ kiểm deadline deterministically, không phải phép đo độ trễ hệ thống thật).
- **Xác nhận ngườI sở hữu nội dung và quyền riêng tư:** `PENDING_OWNER_SIGNOFF` (chữ ký ma trận chính
  sách vẫn là HMAC-SHA256 test key synthetic của Phase 82, kế thừa nguyên trạng).
- Tất cả các mục trên đồng thờI là phần **PENDING_HUMAN / PENDING_OWNER_SIGNOFF** tương ứng.

### 9.2. Quan sát trên module 82–86 (KHÔNG sửa file cũ theo đúng quy tắc)

1. `policy.py` (`ModelAdapterSpy.generate` mặc định) trả claim mặc định chỉ có `text`, `citationId`,
   `start` và `end = start + 1` (không có `quote` và `supportingText`). Nếu truyền default response này
   thẳng vào `verify_response_citations` có `original_texts`, Gate 3 sẽ từ chối bằng `unsupported-claim`
   (`main-claim-missing-supporting-text`) vì `citations.py` lấy `claim.get("supportingText", quoted)`
   mà cả hai đều vắng. Đây là bất tương thích nhỏ giữa dữ liệu mặc định của spy Phase 82 và Gate 3
   Phase 86 (chỉ ảnh hưởng khi test dùng responder mặc định của `ModelAdapterSpy`). Orchestrator mới
   không phụ thuộc default responder đó và bỏ qua bug này bằng cách dùng responder tường minh;
   controller quyết định có chuẩn hóa `ModelAdapterSpy` ở phase sau hay không.
2. `policy.py` (`TutorRequestPipeline._gate2_filter`) đọc epoch bằng `ch.get("revocationEpoch", 0)`
   (camelCase) trong khi `chunking.split_document` xuất trường `revocation_epoch` (snake_case).
   Trường hợp dùng chunk xuất từ `split_document` thẳng vào `TutorRequestPipeline`, bộ lọc epoch của
   `_gate2_filter` luôn thấy mặc định `0`. `TutorRequestPipeline` cũng chưa kiểm `not_hidden` và không
   gọi `tombstone_store.ping()` (chỉ gọi callback). Orchestrator mới tự viết pre-filter/`_recheck_chunks`
   đọc đúng `revocation_epoch` snake_case và kiểm tombstone `ping()` + danh sách tombstone nên không bị
   ảnh hưởng, và không chỉnh sửa `policy.py` cũ.
