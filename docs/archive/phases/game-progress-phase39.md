<!-- layout: historical -->

# Phase 39 · Hạn mức Game và phép chiếu tiến độ

Tài liệu ghi lại phạm vi, số đo thực và ranh giới của gói bằng chứng Phase 39 trên cây sạch `git archive HEAD`:

- `tests/spec-models/domain/game-progress-projection.mjs` — mô hình thuần (ESM, 0 import, 0 DOM, 0 đọc đồng hồ) dựng lại sao, mở khóa, hạn mức ngày và thay thế đóng góp cũ từ nhật ký sự kiện nguồn.
- `infra/release/game-progress-phase39-audit.mjs` — audit HTTP `createApp` + `MemoryStore` trên `127.0.0.1` cổng 0 (không bao giờ dùng cổng 8888), đăng ký executor giả lập nội bộ qua `registerExecutor` cho kịch bản rejudge AC → WA và lỗi hạ tầng SE; luôn đóng server và xóa tệp chiến dịch tạm trong `finally`.
- `infra/release/game-progress-phase39-evidence-v1.json` — bằng chứng JSON chuẩn hóa (LF, khóa sắp xếp, không cổng ngẫu nhiên, không UUID, không timestamp, không đường dẫn máy).
- `tests/infra/game-progress-phase39.test.mjs` — kiểm thử mô hình thuần (dương/âm, chống sửa giả, replay, thay thế đóng góp) và chạy lại `runAudit()` rồi `deepStrictEqual` với bằng chứng đã ghi.
- `docs/archive/phases/game-progress-phase39.md` — tài liệu này.

Phạm vi trung thực: mọi kết quả chạy cục bộ, ngoại tuyến trên cây sạch. Executor dùng trong audit:

- `system_design`: mô phỏng `sysdesign_sim` trong tiến trình (7 lần chạy thật cho 41, 42, 43, 92, 44, 45 cùng các kịch bản hạn mức).
- `design_pattern`: executor dev-local Node của `createApp` (`CODENAVI_DEV_LOCAL=1`, tiến trình con Node cục bộ) cho cấp 53.
- `algorithm` (`stdin_stdout`): executor dev-local Node cho cấp 1; với kịch bản TC-39 dùng executor kiểm thử nội bộ đăng ký qua `registerExecutor` với phiên bản `tc39-fixture-v1`.
- `sql`: `NOT_RUN`; không có executor SQL nào được đăng ký trong gói này.

## 1. Quyền trước giữ lượt, tham chiếu thao tác, ngày Việt Nam và tách xem khỏi nộp

Chạy HTTP sạch trên `createApp` dev-local (`MemoryStore`, `127.0.0.1` cổng 0, tài khoản dev uid 1, CSRF + Origin). Trạng thái và số hàng được đo trước/sau từng bước:

| Bước | HTTP | Mã lỗi / kết quả | Hàng `codenavi.game.runs` sau bước | `runsUsed` |
| --- | --- | --- | --- | --- |
| Đọc map, profile, weekly, chi tiết đề 41 | 200 | hợp lệ | 0 | 0 |
| Mở hint `nudge` cấp 41 lần đầu / lần hai | 200 / 200 | `opened = true` / `opened = false`, `tiers = ["nudge"]` | 0 (1 hàng hintunlock) | 0 |
| Nộp cấp 9999 với revision hợp lệ | 404 | `PROBLEM_NOT_FOUND` | 0 | 0 |
| `levelId = 0` | 400 | `INVALID_PROBLEM_ID` | 0 | 0 |
| Thiếu `topology` | 400 | `INVALID_TOPOLOGY` | 0 | 0 |
| Trường lạ `extra` | 400 | `UNEXPECTED_FIELD` | 0 | 0 |
| Revision cũ sau khi giữ lượt | 409 | `REVISION_CHANGED` | 0 (đã nhả giữ: 0 records, 0 tasks, 0 operations) | 0 |
| Runtime không thuộc đề | 400 | `RUNTIME_NOT_ALLOWED` | 0 | 0 |
| Nộp hợp lệ cấp 41 (sysdesign tham chiếu) | 202 | `AC`, `counted = true`, `runsUsed = 1`, `limit = 100` | 1 | 1 |
| Hủy bản đang chờ sau khi nhận | hủy 200 | `lifecycle = canceled`, `verdict = null`, tác vụ đã gỡ khỏi hàng đợi | 1 (đã chốt) | 2 |

Kiểm tra quyền trên ứng dụng `devLocal = false` với tài khoản học viên thật đăng ký qua HTTP và xác minh email thật:

| Chủ thể / tình huống | HTTP | Mã lỗi | Hàng hạn mức |
| --- | --- | --- | --- |
| Khách: đọc map | 200 | — | 0 |
| Khách: đọc profile / nộp game | 401 / 401 | `AUTHENTICATION_REQUIRED` | 0 |
| Người dùng đã đăng nhập nhưng thiếu quyền `submit` (thân rỗng hoặc thân hợp lệ) | 403 | `PERMISSION_DENIED` | 0 |
| Tài khoản thật chưa xác minh email (đăng ký 201) | 403 | `EMAIL_VERIFICATION_REQUIRED` | 0 |
| Tài khoản thật đã xác minh email, cấp 9999 | 404 | `PROBLEM_NOT_FOUND` | 0 (profile `runsUsed = 0`) |

Cấu trúc lưu bền quan sát được trên HTTP và trên `GameContext` sạch với đồng hồ cố định:

| Trường / bất biến | Giá trị đo |
| --- | --- |
| Hàng giữ sau chốt (`codenavi.game.runs`) | `settled = true`, `refs = 0`, `recordId` trỏ đúng record vừa nhận |
| Khóa đơn vị `_id` | `default:1:<dayKey>:41:<designDigest>`; `designDigest` bằng SHA-256 của topology chuẩn hóa |
| `dayKey` trên hàng giữ | Bằng `progression.dayKeyOf(createdAt)` (lịch `Asia/Ho_Chi_Minh`), không phải ngày UTC của tiến trình |
| Tham chiếu thao tác | Hàng `codenavi.operations`: `keyHash = digest([domainId, uid, "submit", idempotencyKey])`, `quotaUnitRef = _id` hàng giữ, `recordId` khớp hai phía |
| Hàng giữ đang bay (đồng hồ cố định) | `refs = 1`, `settled = false`, `holdKeys` có 1 khóa chứa đúng `keyHash` thao tác |
| Sau khi chốt | `holdKeys = {}` (khóa tạm đã gỡ), hàng vẫn còn và đã chốt |
| Phiên bản luật trên hàng giữ | KHÔNG có trường `ruleVersion` lẫn `contractVersion` |
| Phiên bản luật trên record | Có `codenavi.contractVersion = 1` (hợp đồng nộp), KHÔNG có `ruleVersion` |
| Chiến dịch | `contractVersion = 1` ở gốc; `rules` chỉ có `dailyRunQuota`, `solutionHintStarCap`, `timezone`, `worldUnlockStarRatio` (không có phiên bản luật) |

Kết luận mục 0: quyền được xác nhận trước khi giữ lượt và lượt bị từ chối không bị tiêu; tham chiếu thao tác, ngày theo timezone Việt Nam và tách xem ví dụ khỏi nộp đều đo được. Tuy nhiên **phiên bản luật chưa được lưu trên hàng giữ hay record** tại HEAD sạch (`gameRuleVersionPersistedAtHead = false`), nên mục 0 giữ mở thay vì tuyên bố đủ cả ba thành phần.

## 2. Hai tab tranh suất cuối, giao ngày, hủy do lỗi hạ tầng và hai màn cùng nội dung

### Hai tab tranh suất cuối (hạn mức ngày = 1)

Tạo tệp chiến dịch tạm ngoài repo (`dailyRunQuota = 1`), gửi đồng thời hai yêu cầu HTTP khác nội dung tới cấp 41 bằng `Promise.all`:

| Đại lượng | Kết quả đo |
| --- | --- |
| Cặp trạng thái sau khi sắp xếp | `[202, 429]` |
| Số yêu cầu được nhận / bị từ chối | 1 / 1 |
| Mã lỗi bên bị từ chối | `GAME_DAILY_RUN_QUOTA` |
| `quota` bên được nhận | `counted = true`, `runsUsed = 1`, `limit = 1` |
| Hàng `codenavi.game.runs` sau cuộc đua | 1 hàng, `settled = true`, `refs = 0` |
| Profile sau cuộc đua | `runsUsed = 1`, `runLimit = 1` |
| Yêu cầu thứ ba tuần tự | 429 `GAME_DAILY_RUN_QUOTA`, vẫn 1 hàng |

Số đơn vị tăng tối đa 1; không có giữ kép.

### Giao ngày theo `Asia/Ho_Chi_Minh`

| Kiểm chứng | Trước mốc | Sau mốc |
| --- | --- | --- |
| Mốc UTC | `2026-03-03T16:59:59.999Z` | `2026-03-03T17:00:00.000Z` |
| `dayKeyOf` mô hình thuần | `2026-03-03` | `2026-03-04` |
| `progression.dayKeyOf` cam kết | `2026-03-03` | `2026-03-04` |
| `GameContext.reserveRun` đồng hồ cố định | `counted = true`, `dayKey = 2026-03-03`, `runsUsed = 1` | cùng thiết kế sang ngày mới: `counted = true`, `dayKey = 2026-03-04`, `runsUsed = 1` |
| Cùng ngày phát lại cùng thiết kế | `counted = false`, `runsUsed = 1` | — |
| Hàng giữ qua hai ngày Việt Nam | 2 hàng trước khi nhả | nhả giữ ngày mới còn 1 hàng, `runsUsed` ngày mới về 0 |
| Sổ hạn mức mô hình thuần | ngày `2026-03-03` dùng 1 | ngày `2026-03-04` dùng 1; sửa `dayKey` sai báo `DAY_KEY_MISMATCH` |

Controller HTTP hiện truyền `new Date()` và không nhận đồng hồ tiêm từ ngoài; vì vậy biên giao ngày được chứng minh trên mô hình thuần, `progression.cjs` sạch và `GameContext` sạch với đồng hồ cố định, còn HTTP chỉ đo bất biến `dayKey = ngày Việt Nam của createdAt` (không ghi chuỗi ngày thay đổi theo ngày chạy vào bằng chứng).

### Hủy do lỗi hạ tầng / nhả giữ

| Tình huống | Cơ chế đo được | Hạn mức sau đó |
| --- | --- | --- |
| Lỗi sau khi đã giữ lượt nhưng trước khi nhận (revision cũ 409 `REVISION_CHANGED`) | `gameReleaseReservation` xóa hàng giữ chưa chốt | 0 hàng, 0 records, 0 tasks, 0 operations, `runsUsed = 0` |
| Hủy bản đang chờ qua HTTP (200 `canceled`) | Hàng giữ đã chốt lúc nhận 202 (`settled = true`, `refs = 0`), tác vụ bị hủy khỏi hàng đợi | KHÔNG hoàn: `runsUsed` vẫn 2, sao vẫn 3 |
| Executor ném lỗi hạ tầng trong `executeTask` | Record kết thúc `SE` / `WORKER_FAILURE`, không có sao; hàng giữ vẫn `settled = true`, `refs = 0` | KHÔNG hoàn: `runsUsed = 1`, `totalStars = 0` |

Cơ chế thực tế: hạn mức được chốt ngay tại bước nhận 202; lỗi chấm sau nhận và hủy sau nhận không gọi API hoàn lượt. Audit ghi nhãn rõ `quotaRestored = false` cho hai ca sau, và chỉ hoàn khi lỗi xảy ra trước khi chốt.

### Hai màn có cùng nội dung

Gửi cùng một topology tham chiếu cấp 41 vào hai màn 41 và 42 (đơn vị khóa theo `levelId`):

| Quan sát | Cấp 41 | Cấp 42 |
| --- | --- | --- |
| HTTP nhận | 202, `counted = true`, `runsUsed = 1` | 202, `counted = true`, `runsUsed = 2` |
| Kết quả | `AC`, 3 sao | `WA`, 0 sao |
| Map sau chạy | `stars = 3` | `stars = 0` |

Hai màn dùng chung `designDigest` nhưng có hai đơn vị hạn mức riêng; sao của màn 41 không lan sang màn 42. Mô hình thuần cũng cho `quotaUnits = 2`, `sourceIdsDistinct = true`, `totalStars = 6` khi hai màn cùng `contentDigest` đều AC.

### Phát lại sự kiện sau rejudge

Phần 4 dưới đây đo trực tiếp: sau rejudge AC → WA, đọc lại profile/map 3 lần cho cùng kết quả, gọi lại rejudge lần hai cho cùng WA, dựng lại từ nguồn hai lần cho cùng projection, không nhân đôi thưởng hay lượt.

## 3. Số lượt, sao, quyền mở khóa khớp lịch sử; lỗi một game không đổi ba game khác

Chạy thật 7 lần AC (3 sao mỗi lần) trên 3 trụ và 4 thế giới: cấp 41, 42, 43, 92 (`world-1-surge`), cấp 44 (`world-2-bottleneck`), cấp 53 (`patterns-creational`), cấp 1 (`algo-1-foundations`). Sau đó chạy thêm cấp 45 với topology khởi đầu (WA, 0 sao).

Bảng tổng hợp trước khi mở hint:

| Đại lượng | Giá trị đo | Kỳ vọng từ lịch sử + `content/game/campaign.json` | Lệch |
| --- | --- | --- | --- |
| Tổng sao | 21 | 21 | 0 |
| Hạng | `silver` | ngưỡng 20 sao | — |
| `runsUsed` / `runLimit` | 8 / 100 | 8 hàng `codenavi.game.runs` hôm nay (7 AC + 1 WA), tất cả `settled = true`, `refs = 0`, `recordId` tồn tại | 0 |
| Số cấp / số thế giới trên map | 99 / 12 | 99 / 12 | — |
| Hàng record submit đã xong | 7 | 7 nguồn có sao | — |
| Lệch tổng sao, sao từng cấp, tổng thế giới, mở khóa, liên kết record, `dayKey` | — | — | tất cả 0 |

Bảng mở khóa (luật 70% `ceil` trên tổng sao tối đa các thế giới trước cùng trụ):

| Thế giới / điều kiện | Đo được | Kết luận |
| --- | --- | --- |
| `world-1-surge` (12 / 15 sao) | mở | Thế giới đầu trụ luôn mở |
| `world-2-bottleneck` | ngưỡng `ceil(15 × 0.7) = 11`; 12 ≥ 11 → mở | Mở đúng ngưỡng |
| `world-3-chaos` | ngưỡng `ceil(30 × 0.7) = 21`; 15 < 21 → khóa | Đúng luật |
| `patterns-creational` | 3 sao nhưng thế giới trước cùng trụ 0 < 11 → khóa | Sao khác trụ không mở hộ |
| `algo-2-advanced`, `sql-2-advanced` | khóa | Trụ khác không mở hộ |
| `patterns-behavioral`, `algo-1-foundations`, `sql-1-analytics` | mở | Thế giới đầu mỗi trụ mở |
| Danh sách mở khóa thực tế so với `progression.unlockedWorldIds` | khớp 5 / 5 | 0 lệch |

Một game lỗi không đổi ba game khác:

| Kiểm tra sau khi cấp 45 WA | Giá trị |
| --- | --- |
| Sao 7 cấp đã có sao (1, 41, 42, 43, 44, 53, 92) trước → sau | 3 → 3 cho cả 7 cấp |
| Sao cấp 45 | 0 |
| Tổng sao | 21 → 21 |
| Tổng thế giới và tập mở khóa | Không đổi |
| `runsUsed` | 7 → 8 (lượt lỗi vẫn được tính vào hạn mức) |

Phát lại nhiều lần cùng kết quả:

| Kiểm tra | Kết quả |
| --- | --- |
| Gửi lại HTTP cùng thân + khóa idempotency cấp 41 | 202, cùng `recordId`, `quota.counted = false`, `runsUsed = 8`, 1 record cho cấp 41, map không đổi |
| Đọc `/game/profile` 3 lần và `/game/map` 3 lần | Ổn định tuyệt đối (`profileStable = true`, `mapStable = true`) |

## 4. ID nguồn, thứ tự dựng lại xác định và TC-39 (AC → WA)

### Mô hình thuần

- Mỗi sự kiện kết quả mang `sourceId` (record nguồn), `revision`, `ruleVersion`; mỗi sự kiện lượt mang `operationRef`; mỗi lần mở hint mang `sourceId` riêng. Mọi thay đổi sao trong `starChanges` đều có `sourceId` và `ruleVersion` (`allHaveSourceId = true`, `allHaveRuleVersion = true`).
- Thứ tự dựng lại xác định theo `(occurredAt, loại sự kiện, khóa nguồn, revision, eventId)`: ba hoán vị đầu vào cho cùng chuỗi chuẩn (`allPermutationsEqual = true`), dựng lại hai lần giống hệt.
- Cùng `sourceId` với `revision` cao hơn thay thế đóng góp cũ: nguồn `src-1` AC 3 sao rồi WA 0 sao, nguồn `src-2` AC 2 sao cho tổng 2 sao (không cộng dồn 3 + 2); `replacedSources = ["src-1"]`.
- Sự kiện trùng `eventId` bị bỏ qua (`duplicate = true`) và không đổi projection; sửa giả bị từ chối với mã rõ: `NON_AC_STARS_FORBIDDEN`, `UNKNOWN_LEVEL`, `RULE_VERSION_MISMATCH`, `SOURCE_REVISION_CONFLICT`, `SOURCE_LEVEL_MISMATCH`, `EVENT_ID_CONFLICT`, `DAY_KEY_MISMATCH`, `OPERATION_REF_CONFLICT`, `INVALID_VERDICT`, `INVALID_ENGINE_STARS`, `INVALID_HINT_TIER`.
- Sổ hạn mức mô hình: hai tham chiếu chung một đơn vị chỉ tính 1; nhả một còn 1; nhả cả hai về 0; sự kiện `reject` không tính; đơn vị đã chốt sống sót sau nhả; hai màn cùng `designDigest` trong ngày là 2 đơn vị; cờ vượt hạn mức bật khi dùng 2 > giới hạn 1.
- Hint `solution` hạ sao hiệu lực 3 → 1 nhưng giữ `engineStars = 3`; thế giới đã mở không khóa lại (`world2StillUnlockedAfterStarDrop = true`), tổng sau khi hạ là 13 trên bộ dữ liệu mô hình.

### Diễn tập TC-39 trên HTTP sạch

Thiết lập: ứng dụng `devLocal = false`, `seedProblems = false`, `judgeRoster = false`, học viên thật đăng ký + xác minh email qua HTTP; tác giả/quản trị qua lớp `authenticate` theo header; đăng ký executor nội bộ `tc39-fixture-v1`; tạo 2 đề qua HTTP biên soạn (draft 201 → validate 200 → publish 200); chiến dịch tạm có `dailyRunQuota = 5`.

| Bước | Kết quả đo |
| --- | --- |
| Chạy lỗi hạ tầng trên đề 2 (executor ném lỗi) | Nhận 202 `counted = true`, `runsUsed = 1`; chạy xong `SE`, `finished`, `WORKER_FAILURE`, không có `stars`; hàng giữ `settled = true`, `refs = 0`; profile 0 sao, `runsUsed = 1` |
| Chạy AC trên đề 1, revision 1 | Nhận 202 `counted = true`, `runsUsed = 2`, `limit = 5`; `AC`, `finished`, generation 1, `TC39_FIXTURE_AC`; record gốc `stars = 3`; profile 3 sao, `runsUsed = 2`; map cấp 1: `stars = 3`, `engineStars = 3`; 0 snapshot lịch sử; 2 hàng game runs |
| Dựng lại từ nguồn trước rejudge | 2 sự kiện kết quả nguồn, 1 thay đổi sao ròng, mọi thay đổi có `sourceId`, dựng lại hai lần giống hệt; tổng 3 sao, cấp 1 = 3 sao, 2 đơn vị hạn mức; khớp live |
| Tạo revision 2 + validate + publish (bản cũ vẫn AC) | Draft 201, validate 200, publish 200; record cũ vẫn revision 1, `AC`, `stars = 3` |
| Quản trị gọi rejudge revision 2 | 200, trả `lifecycle = queued`, đúng revision 2, generation 2; 1 snapshot lịch sử; vẫn 2 hàng game runs; trong lúc chờ profile tạm 0 sao, `runsUsed = 2` |
| Chạy task generation 2 | `WA`, `finished`, generation 2, `TC39_FIXTURE_WA`, không có trường `stars`; record gốc `stars = null`; profile 0 sao, `runsUsed = 2`; map cấp 1 = 0 sao, `engineStars = 0`, thế giới `earned = 0`; 1 snapshot lịch sử; 2 hàng game runs; 1 record cho đề |
| Dựng lại từ nguồn sau rejudge | 3 sự kiện kết quả, 2 thay đổi sao ròng (3 → 0 cùng `sourceId`), `replacedSourceCount = 1`, đóng góp cũ bị thay thế không nhân đôi; tổng 0 sao, 2 đơn vị hạn mức; dựng lại hai lần giống hệt; khớp live |
| Gọi lại rejudge lần nữa (replay) | 200, generation 3; chạy xong vẫn `WA`, không có `stars`; profile 0 sao, `runsUsed = 2`; 2 snapshot lịch sử; vẫn 2 hàng game runs; dựng lại nguồn vẫn 0 sao, 2 đơn vị; không nhân đôi thưởng |
| Đọc lại profile/map 3 lần | Ổn định tuyệt đối |

Bảng trước → sau của TC-39:

| Đại lượng | Trước rejudge (AC) | Sau rejudge (WA) |
| --- | --- | --- |
| Tổng sao | 3 | 0 |
| Sao cấp đề 1 (map) | 3 | 0 |
| `runsUsed` | 2 | 2 |
| Hàng `codenavi.game.runs` | 2 | 2 |
| Snapshot `record.histories` | 0 | 1 |
| Nguồn bị thay thế | 0 | 1 |
| Đơn vị hạn mức dựng lại | 2 | 2 |

Kết luận: TC-39 đạt trong phạm vi ngoại tuyến trên cây sạch với executor kiểm thử nội bộ. Rejudge AC → WA thay thế sao cũ bằng 0, giữ nguyên số lượt và số hàng sổ, dựng lại từ nguồn khớp từng ID nguồn và số lượt, không nhân đôi thưởng.

## 5. Lệnh đối soát và khả năng dựng lại chỉ mục đọc

Chạy từ gốc cây sạch:

```sh
node infra/release/game-progress-phase39-audit.mjs
node --test --test-concurrency=1 tests/infra/game-progress-phase39.test.mjs
```

- Lệnh thứ nhất chạy lại toàn bộ audit HTTP + mô hình thuần và ghi lại `infra/release/game-progress-phase39-evidence-v1.json` (chuẩn hóa, LF, khóa sắp xếp).
- Lệnh thứ hai chạy các ca mô hình thuần (dương/âm), gọi lại `runAudit()` và đối chiếu `deepStrictEqual` với JSON bằng chứng đã ghi; đồng thời khẳng định các bất biến ngữ nghĩa.
- Khả năng dựng lại chỉ mục đọc được giữ nguyên: `tests/spec-models/domain/game-progress-projection.mjs` xuất `createGameProgressLedger` và `rebuildGameProjection({ campaign, rules, events })`. Nguồn sự kiện lấy từ record đã xong (`sourceId = recordId`, `revision = generation`), hint đã mở (`sourceId` riêng) và sổ lượt (`operationRef`); không cần bộ đếm lưu sẵn. Audit dựng lại projection từ nguồn thật của lượt AC, lượt SE và sau rejudge rồi so khớp `/game/profile` + `/game/map` với 0 lệch.
- Ghi chú phạm vi: lệnh trên chạy ngoại tuyến với `MemoryStore`; không đọc tệp cấu hình môi trường, không chạm MongoDB sản xuất hay Docker.

## 6. Ranh giới chưa chạy

| Hạng mục | Nhãn |
| --- | --- |
| Spring chạy sống, parity hạn mức/sao phía JVM | `NOT_RUN_SPRING_LIVE` |
| Sandbox Linux ngoài (GoJudge/container cách ly thật) | `NOT_RUN_EXTERNAL_SANDBOX` |
| GitHub Actions CI chạy thật | `NOT_RUN_CI` |
| Nghiên cứu người học / khả dụng người thật | `NOT_RUN_HUMAN_STUDY` |
| Chủ sản phẩm ký duyệt | `PENDING_HUMAN` |
| Chứng nhận G6 | `NOT_RUN_G6_CERTIFICATION` |
| Trình đọc màn hình | `NOT_RUN_SCREEN_READER` |
| Executor SQL sống (PostgreSQL/MySQL) | `NOT_RUN` |
| MongoDB sản xuất / Docker / cổng 8888 | Không dùng (`false`) |
| Phiên bản luật lưu trên hàng giữ | Chưa có tại HEAD sạch (`false`) |

Mọi số đo trên đến từ cây `git archive HEAD` sạch, `MemoryStore`, `127.0.0.1` cổng 0; không có tệp nào trong cây làm việc bị sửa bởi gói này.
