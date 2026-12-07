# ADR 0008 Replay-safe ACM contest projection

> **Historical design record.** ADR này mô tả nền Hydro/adapter cũ và không còn là topology hiện hành. Source of truth hiện tại là ADR 0009, `docs/architecture-current.md` và source tại HEAD.


Trạng thái: chấp thuận.

## Bối cảnh

ADR 0002 giữ contest scoring ở trạng thái blocked vì native increment counters không an toàn khi process chết giữa ghi kết quả và cộng counter, hoặc khi callback bị replay. CodeNavi cần contest V1 nhưng không được hy sinh tính đúng đắn của submission lifecycle.

## Quyết định

Không xây bridge cộng counter vào `postJudge`. Contest scoreboard là một projection thuần đọc, tính lại từ authoritative records đã qua finalizer. Mỗi row chỉ xuất phát từ các record `purpose=submit`, `lifecycle=finished`, trong contest window và sau khi thí sinh đăng ký. Rejudge thay đổi verdict trong record nên projection lần đọc sau tự phản ánh; duplicate callback không tạo thêm record và không thể cộng trùng.

Contest document là immutable sau create. Registration là quan hệ unique `(domainId,contestId,uid)` và giữ `joinedAt` cùng display-name snapshot. Freeze chỉ là cutoff trong projection public; creator/staff có thể đọc full projection qua `?full=true` trong thời gian freeze. Sau `endAt`, public projection là full.

V1 chỉ hỗ trợ open contest trên problem public. Hidden problem bị từ chối khi tạo contest để metadata contest không trở thành đường rò rỉ đề ẩn.

## Hệ quả

- Không có migration/counter cần backfill; scoreboard luôn có thể recompute.
- Chi phí đọc tăng theo số record trong contest, nhưng bounded bởi tối đa 32 problems và được index theo `(domainId,purpose,pid,createdAt)`. Nếu scale vượt mức này, một materialized scoreboard snapshot chỉ được thêm sau khi chứng minh invalidation theo `(recordId,generation,updatedAt)`.
- Không hỗ trợ edit contest giữa chừng. Archive/recreate giữ audit rõ ràng và tránh thay đổi luật sau khi thí sinh đã submit.
- CE/SE không gây penalty cho thí sinh; các verdict sai của bài (`WA/RE/TLE/MLE/OLE`) mới tính penalty ACM.

## Kiểm chứng

`tests/backend/contest.test.ts` kiểm chứng scoring đúng ACM, freeze/full projection, submission trước đăng ký bị loại, run và non-finished bị loại, CE/SE non-scoring, idempotent registration, RBAC create/full/archive và lifecycle 404 sau archive. HTTP integration chạy trên standalone app thật với MemoryStore; Mongo live gate vẫn thuộc ma trận vận hành riêng.
