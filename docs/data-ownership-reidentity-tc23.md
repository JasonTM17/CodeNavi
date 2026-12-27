# Phase 23 — Kịch bản tái đăng ký/đổi tài khoản, xóa, replay, restore và phát hiện thật

Bổ sung ca kiểm còn thiếu nêu trong mục mở của Phase 23 (`Có kịch bản đổi tài khoản, yêu cầu xóa, replay và restore. Bản đã thu hồi không xuất hiện lại qua cache.`) và dòng mốc `Tách riêng tái đăng ký sau xóa và đối chứng khác domain. Ghi kết quả trước và sau restore, gồm cache và phiên.`

**Kết luận cốt lõi**: các kịch bản và bảo toàn xóa nguồn qua cache đã chạy thật, nhưng kiểm tra qua HTTP thật và kiểm phiên sau restore phát hiện **2 lỗi sản phẩm/hạ tầng thật**, nên **mục checklist này được giữ OPEN** cho tới khi 2 phát hiện được xử lý.

## Phạm vi và lệnh chạy

- Phạm vi bằng chứng: `synthetic-reference-tooling-mongomemoryserver` — chạy HTTP app thật (`createApp` với `MongoStore` trên `MongoMemoryServer 7.0.24`, cổng `port: 0` ephemeral tuyệt đối không phải `8888`), phiên cookie `codenavi_sid` + CSRF thật, `reader`/tombstone/replay dùng cùng prototype reference trong `tests/api/erasure-tombstone-tc23-helper.ts` của TC-23 (tầng reference prototype trên dữ liệu tổng hợp, **không** phải tầng erasure đã nối sẵn vào production write path — giữ nguyên ghi chú phạm vi từ TC-23). Executor là trusted function test không thực thi mã nguồn. Không đọc Mongo URL từ môi trường, không đọc `.env`, không chạm Mongo production.
- Audit: [`infra/release/data-ownership-reidentity-audit.mjs`](../infra/release/data-ownership-reidentity-audit.mjs) — `node infra/release/data-ownership-reidentity-audit.mjs` sinh [`infra/release/data-ownership-reidentity-tc23-v1.json`](../infra/release/data-ownership-reidentity-tc23-v1.json).
- Test: `node --test tests/infra/data-ownership-reidentity-tc23.test.mjs` — chạy lại kịch bản **trực tiếp** mỗi lần test (không chỉ đọc JSON tĩnh), đối chiếu `summary` deterministic khớp JSON đã commit và kiểm không rò canary hay session id vào evidence.

## Những gì đã chứng minh đạt trên MongoMemoryServer thật

1. **Đổi tài khoản & đối chứng khác domain**: học viên B gọi HTTP đọc bản ghi của A bị chặn (0 rò code/canary); `createSourceReader` tra Mongo theo `(domainId, _id)` nên đọc `recordId` của `default` qua namespace `school` trả `RECORD_NOT_FOUND` dù cache đang nóng bản `default` — khóa cache không cho rò chéo domain.
2. **Yêu cầu xóa (S5)**: 3 vị trí chứa mã nguồn còn **0** byte canary (`totalAcrossThree = 0`); cache nóng chứa code cũ bị dọn ngay (`cacheHas` false); lần đọc lại nạp cache bản đã xóa (`sourceErased: true`), không một giá trị cache nào chứa canary.
3. **Đăng ký lại / định danh sau xóa**:
   - Đăng ký trùng `username` cũ bị từ chối đúng `USERNAME_UNAVAILABLE` (409) — không chiếm lại được định danh username.
   - Thu hồi toàn bộ phiên của A (`revokeUserSessions`): session S1 cũ `resolveSession` trả `null` và gọi HTTP với cookie cũ trả **401**.
   - Xác thực lại bằng mật khẩu đúng tạo session S2 mới (khác `sid`) hợp lệ qua HTTP (`GET /session` = 200) và **0** byte canary trong phản hồi.
4. **Replay tombstone**: áp lại cùng tombstone 2 lần liên tiếp idempotent; bản ghi **mới nộp sau thời điểm xóa** sống sót nguyên vẹn trước tombstone cũ (không bị xóa nhầm dữ liệu mới).
5. **Restore ảnh cũ + replay tombstone**:
   - Bản sao trước xóa thực sự hồi sinh canary vật lý trong Mongo trước khi replay (`snapshotPhysicallyResurrectedCanaryBeforeReplay = true`).
   - Ngay trong barrier trước khi áp tombstone, dù ta **cố tình bơm lại cache nóng chứa canary** bằng `primeCacheForTest`, `reader.read` vẫn ném `READ_GATE_CLOSED` vì kiểm `readGate` nằm trước nhánh cache hit.
   - Sau `replayAfterRestore`: `markerOccurrences = 0`, `residualCodeFields = 0`, cache sau đó cũng 0 canary; bản ghi của **user B** và bản ghi cùng `uid` ở **domain `school`** vẫn giữ nguyên code (tombstone chỉ áp đúng `domainId` + `subjectHash` của A ở `default`); ledger tombstone độc lập còn đúng 1 bản (không bị rollback theo DB nghiệp vụ).

## Hai phát hiện thật (chưa sửa production — đưa owner xử lý)

### `FINDING-P23-ERASED-RECORD-HTTP-DTO-500` (mức medium)
- **Hiện tượng đo được**: `GET /codenavi/api/v1/submissions/{rid}` cho bản ghi đã xóa mã nguồn trả **HTTP 500 `INVALID_API_DTO`** — cả với session S2 mới hợp lệ lẫn với S1 hồi sinh sau restore.
- **Nguyên nhân**: TC-23 trước chỉ đọc qua helper `createSourceReader` trực tiếp trên Mongo nên chưa chạy qua DTO mapper HTTP. Khi xóa mã nguồn, tài liệu `records` không còn `code` (hoặc bị redact) khiến `recordDetailDto` / `publicRecord` dựng DTO không qua schema validator -> ném `INVALID_API_DTO` thành 500.
- **Điểm giảm thiểu đã đo**: phản hồi 500 chỉ là envelope lỗi (`error.code`, `requestId`), **0** byte canary/mã nguồn cũ rò ra. Tuy nhiên học viên/tài nguyên hợp lệ không thể xem trạng thái bản nộp đã xóa qua UI/API mà gặp lỗi server 500.
- **Owner đề xuất**: context `submission` + chủ hợp đồng DTO (`recordDetailDto`/`publicRecord`) — cho phép DTO hợp lệ ở trạng thái `sourceErased` không kèm mã nguồn thay vì fail schema.

### `FINDING-P23-SESSION-ROLLBACK-ON-RESTORE` (mức high)
- **Hiện tượng đo được**: sau khi thu hồi phiên S1 (bản ghi session bị xóa khỏi Mongo) và restore ảnh chụp toàn DB chụp trước lúc thu hồi, `resolveSession` cho S1 cũ trả **non-null** (phiên hồi sinh và vượt qua được xác thực HTTP — tới được handler và chỉ dừng ở lỗi DTO ở trên). Ngược lại session S2 tạo sau snapshot lại bị `deleteMany` của restore xóa sạch (`sessionS2CreatedAfterSnapshotWipedByRestore = true`, bị đăng xuất oan).
- **Nguyên nhân**: `revokeSession`/`revokeUserSessions` xóa tài liệu trong collection session nằm **trong chính DB nghiệp vụ** bị restore; ledger tombstone độc lập chỉ bảo vệ trạng thái xóa mã nguồn, không bảo vệ lịch sử thu hồi phiên.
- **Điểm giảm thiểu đã đo**: phiên S1 dù hồi sinh vẫn **không đọc được** mã nguồn đã xóa (`resurrectedSessionS1CanReadErasedCanarySource = false`) nhờ tombstone replay độc lập.
- **Owner đề xuất**: chủ kho phiên Identity + DR (liên quan trực tiếp Phase 98 DR drill) — cân nhắc đặt session store ngoài cụm restore nghiệp vụ, lưu `revokedAt` thay vì xóa vật lý + chốt watermark phiên qua ledger độc lập áp sau restore, hoặc chính sách bắt buộc đăng nhập lại toàn bộ sau PITR (`revoke all sessions` cùng nhịp mở lại read gate).

## Ranh giới `NOT_RUN`

- Không chạy pgBackRest PITR trên PostgreSQL 17 HA (vẫn `NOT_RUN` như ghi nhận TC-23); không chạm Mongo production; không sử dụng executor sandbox Linux (`NOT_RUN_EXTERNAL_SANDBOX` không liên quan vì test dùng trusted function fixture không thực thi code).
