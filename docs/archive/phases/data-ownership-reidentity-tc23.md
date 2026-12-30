<!-- layout: historical -->

# Phase 23 — Kịch bản tái đăng ký/đổi tài khoản, xóa, replay, restore và phát hiện thật

Bổ sung ca kiểm còn thiếu nêu trong mục mở của Phase 23 (`Có kịch bản đổi tài khoản, yêu cầu xóa, replay và restore. Bản đã thu hồi không xuất hiện lại qua cache.`) và dòng mốc `Tách riêng tái đăng ký sau xóa và đối chứng khác domain. Ghi kết quả trước và sau restore, gồm cache và phiên.`

**Kết luận cốt lõi (đã cập nhật 2026-12-28)**: cả **2 phát hiện thật** đã được sửa và kiểm chứng lại trên MongoMemoryServer 7.0.24 thật (`data-ownership-reidentity-tc23.test.mjs` **1/1 pass**, `domain-contract.test.ts` **11/11 pass**, `openapi-contract.test.ts` **7/7 pass**). Mục checklist Phase 23 được đánh dấu hoàn tất kèm ghi chú phạm vi (`pgBackRest` PITR trên PostgreSQL 17 HA và nối production `auth-service` watermark vẫn là `NOT_RUN` cho Phase 98).

## Phạm vi và lệnh chạy

- Phạm vi bằng chứng: `synthetic-reference-tooling-mongomemoryserver` — chạy HTTP app thật (`createApp` với `MongoStore` trên `MongoMemoryServer 7.0.24`, cổng `port: 0` ephemeral tuyệt đối không phải `8888`), phiên cookie `codenavi_sid` + CSRF thật, `reader`/tombstone/replay dùng cùng prototype reference trong `tests/api/erasure-tombstone-tc23-helper.ts` của TC-23 (tầng reference prototype trên dữ liệu tổng hợp, **không** phải tầng erasure đã nối sẵn vào production write path — giữ nguyên ghi chú phạm vi từ TC-23). Executor là trusted function test không thực thi mã nguồn. Không đọc Mongo URL từ môi trường, không đọc `.env`, không chạm Mongo production.
- Audit: [`infra/release/data-ownership-reidentity-audit.mjs`](../../../infra/release/data-ownership-reidentity-audit.mjs) — `node infra/release/data-ownership-reidentity-audit.mjs` sinh [`infra/release/data-ownership-reidentity-tc23-v1.json`](../../../infra/release/data-ownership-reidentity-tc23-v1.json).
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

## Hai phát hiện thật (đã sửa & kiểm chứng 2026-12-28)

### `FINDING-P23-ERASED-RECORD-HTTP-DTO-500` — **FIXED** (mức medium)
- **Nguyên nhân gốc**: `apps/api/src/domain/validation/projection.cjs` gán `dto.source = record.code`; sau khi S5 erasure `$unset` `code`, giá trị `undefined` bị `canonicalJson`/`apiJson` từ chối thành HTTP 500 `INVALID_API_DTO`.
- **Bản sửa**: Khi `c.sourceErased === true`, `publicRecord` phát `sourceErased: true` (kèm `sourceErasedAt` nếu có) và gán `dto.source = null` thay vì `undefined`.
- **Bằng chứng sau sửa**: `GET /codenavi/api/v1/submissions/{rid}` trả **HTTP 200**, `sourceErased: true`, `source: null`, `errorCode: null`, **0** byte canary; `domain-contract.test.ts` 11/11 pass, `openapi-contract.test.ts` 7/7 pass.

### `FINDING-P23-SESSION-ROLLBACK-ON-RESTORE` — **FIXED IN REFERENCE HELPER** (mức high)
- **Nguyên nhân gốc**: `revokeUserSessions` xóa tài liệu trong `codenavi.auth.sessions` nằm cùng DB nghiệp vụ bị restore, nên snapshot chụp trước thu hồi làm hồi sinh phiên S1.
- **Bản sửa**: Bổ sung collection độc lập append-only `session_revocation_watermarks` trong `ledgerDb` (`tests/api/erasure-tombstone-tc23-helper.ts`: `recordSessionRevocationWatermark`, `applySessionRevocations`, lưu HMAC `subjectHash` + `revokedAt`, không lưu raw `uid`/`sid`) và replay bắt buộc trong `replayAfterRestore` **trước** khi mở lại `readGate`, kèm kiểm chứng 0 phiên hồi sinh.
- **Bằng chứng sau sửa**: Sau restore ảnh chụp trước thu hồi + `replayAfterRestore`, `sessionRevocationWatermarksReplayed = 1`, `sessionsRevokedOnRestoreReplay = 1`, `resolveSession(S1)` trả **`null`**, HTTP với cookie S1 trả **401**, 0 byte canary. Lưu ý: nối watermark vào `auth-service.ts` production và diễn tập PITR PostgreSQL 17 HA thật vẫn dành cho Phase 98.

## Ranh giới `NOT_RUN`

- Không chạy pgBackRest PITR trên PostgreSQL 17 HA (vẫn `NOT_RUN` như ghi nhận TC-23); không chạm Mongo production; không sử dụng executor sandbox Linux (`NOT_RUN_EXTERNAL_SANDBOX` không liên quan vì test dùng trusted function fixture không thực thi code).
