# Contest ACM và replay-safe projection

CodeNavi hỗ trợ contest ACM mở trên các bài đã public. Đây là projection đọc từ authoritative submission records; hệ thống **không** tăng counter trong finalizer và không gọi một side-effect kiểu `postJudge` có thể bị replay. Do đó duplicate callback, crash recovery hoặc rejudge không thể cộng trùng điểm: mỗi lần đọc scoreboard đều tính lại từ trạng thái hiện tại của records.

## Phạm vi V1

- Một contest gồm 1–32 problem ID public, đã có revision đang publish.
- Contest là immutable sau khi tạo: không đổi problem set, mốc thời gian hay penalty giữa cuộc thi. Nếu cấu hình sai, archive contest và tạo contest mới; audit log giữ `contest.create`/`contest.archive`.
- Người có quyền `publish` và `readProblemData` tạo contest. Người tạo hoặc staff có quyền `rejudge` archive.
- Contest mở cho mọi tài khoản có quyền submit. Người học phải đăng ký trước khi kết thúc. Submission chỉ được tính khi `joinedAt <= createdAt`.
- V1 không có private contest/team/invitation. Vì vậy service từ chối hidden problem ngay khi tạo, tránh rò rỉ đề ẩn qua contest metadata.

## Scoring ACM

Chỉ record thỏa đủ điều kiện sau mới vào projection:

1. `codenavi.purpose === 'submit'`; mọi Run/custom Run đều loại.
2. `codenavi.lifecycle === 'finished'`.
3. `pid` thuộc contest và `createdAt` nằm trong `[startAt, endAt)`.
4. Người nộp đã đăng ký và `joinedAt <= createdAt`.
5. Với public scoreboard trong thời gian freeze, `createdAt < freezeAt`.

Với từng user/problem:

- Submission sau AC đầu tiên không đổi cell.
- `WA`, `RE`, `TLE`, `MLE`, `OLE` là lượt sai tính penalty.
- `CE` và `SE` không tính penalty; chúng được giữ trong `nonScoring` để chẩn đoán mà không làm thay đổi thứ hạng.
- Khi AC: `attempts` gồm AC và các lượt sai tính penalty trước đó; `penaltyMinutes = floor((createdAt - startAt) / 1 phút) + (attempts - 1) * contest.penaltyMinutes`.

Ranking:

1. `solved` giảm dần.
2. Tổng `penaltyMinutes` của các problem đã AC tăng dần.
3. `lastAcceptedAt` sớm hơn xếp trước.
4. `uid` tăng dần làm tie-break xác định.

Cùng `solved` và penalty nhận cùng rank. Mọi người đã đăng ký đều xuất hiện, kể cả chưa submit.

## Freeze và quyền xem

`freezeAt` là tuỳ chọn và phải nằm trong `[startAt, endAt)`. Khi contest đang chạy và đã qua `freezeAt`, public scoreboard cố định cutoff tại `freezeAt`; submission sau đó không xuất hiện trong bảng public. Người tạo hoặc staff `rejudge` có thể đọc `?full=true` để xem projection đầy đủ trong thời gian freeze. Sau `endAt`, public scoreboard trở lại projection đầy đủ vì không còn khả năng thay đổi kết quả thi.

## API

Base: `/codenavi/api/v1`.

| Method | Path | Quyền/Behavior |
|---|---|---|
| GET | `/contests` | Danh sách tối đa 100 contest chưa archive, mới nhất trước |
| POST | `/contests` | Publisher tạo contest immutable; body chỉ gồm `title`, `description`, `problemIds`, `startAt`, `endAt`, `freezeAt?`, `penaltyMinutes` |
| GET | `/contests/:contestId` | Metadata, problem summaries theo ACL hiện tại, `registered`, `canManage` |
| POST | `/contests/:contestId/register` | Body rỗng; idempotent theo unique `(domainId,contestId,uid)` |
| GET | `/contests/:contestId/scoreboard` | Public ACM projection |
| GET | `/contests/:contestId/scoreboard?full=true` | Creator/staff xem qua freeze |
| GET | `/contests/:contestId/clarifications` | Danh sách question/announcement công khai, mới nhất trước |
| POST | `/contests/:contestId/clarifications` | Thí sinh đã đăng ký đặt question trong lúc contest chạy; staff/creator cũng có thể phát announcement |
| POST | `/contests/:contestId/clarifications/:clarificationId/answer` | Creator/staff trả lời công khai một question |
| POST | `/contests/:contestId/archive` | Creator hoặc staff `rejudge`; body rỗng |

Ngày giờ là ISO 8601 UTC canonical (`2026-01-01T10:00:00.000Z` hoặc không có phần milliseconds khi bằng 0). Duration hợp lệ từ 5 phút tới 30 ngày; `penaltyMinutes` là số nguyên 0–120, mặc định 20.

Response scoreboard gồm:

```text
contestId, scoring:"acm", generatedAt, frozen, cutoffAt, participantCount,
rows:[{rank,uid,displayName,solved,penaltyMinutes,attempts,lastAcceptedAt,
       problems:{"<pid>":{attempts,nonScoring,solved,penaltyMinutes,acceptedAt}}}],
projection:{authoritativeRecords,replaySafe:true,source:"finished-submit-records"}
```

Display name là snapshot tại thời điểm đăng ký. Projection không chứa source, testcase ẩn, diagnostic, lease hay metadata executor.

## Clarification và trải nghiệm live

Clarification là thông tin công khai của contest, theo mô hình DOMjudge/DMOJ nhưng chưa mở kênh private vì chưa có moderation queue. Body/answer tối đa 2000 ký tự, HTML không được render. Người học phải đăng ký và contest phải đang chạy để đặt question; non-staff gửi `kind=announcement` bị server từ chối fail-closed thay vì âm thầm đổi quyền. Creator/staff phát `announcement` hoặc trả lời question. Answer là first-write-wins: replay cùng nội dung là idempotent, còn cố ghi đè bằng nội dung khác trả `409 CLARIFICATION_ALREADY_ANSWERED`. UI contest có countdown client-side và refresh scoreboard định kỳ khi đang mở trang; đây chỉ là presentation freshness. Mọi window, freeze, registration và ACL vẫn được server xác thực lại ở từng API request.

## Leaderboard practice

`/leaderboard` là projection replay-safe riêng cho luyện tập, cũng tính lại từ finished `submit` records thay vì counter. Chỉ problem public và submission public-submit được xếp hạng; run/custom-run, validation và record chưa finished không tính. Sắp xếp theo số problem distinct đã AC giảm dần, tổng submission tăng dần, `lastActivityAt` sớm hơn xếp trước, rồi `uid`. Cùng `solved` và tổng submission nhận cùng rank. Display name đến từ hồ sơ người dùng được cập nhật theo session, với fallback `User <uid>` cho dữ liệu lịch sử.

## Tính đúng đắn sau fault/rejudge

Projection không lưu kết quả tích lũy. Nếu một submission bị rejudge và verdict thay đổi, lần đọc scoreboard sau phản ánh verdict authoritative mới. `createdAt` vẫn là thời điểm nộp ban đầu; rejudge không tạo lợi thế/thiệt hại về elapsed time. Nếu finalizer nhận duplicate callback và từ chối callback cũ, scoreboard không đổi vì record chỉ có một trạng thái cuối cùng.

Các index phục vụ projection:

- `records`: `{domainId:1,'codenavi.purpose':1,pid:1,'codenavi.createdAt':1}` cho contest và `{domainId:1,'codenavi.purpose':1,'codenavi.lifecycle':1,'codenavi.createdAt':1,_id:1}` cho practice leaderboard
- `contests`: `{domainId:1,status:1,startAt:-1}`
- `contest.registrations`: unique `{domainId:1,contestId:1,uid:1}` và `{domainId:1,contestId:1,joinedAt:1}`
- `contest.clarifications`: `{domainId:1,contestId:1,createdAt:-1}`
- `user.profiles`: unique `{domainId:1,uid:1}`

Mongo concurrency/fault-injection vẫn là gate vận hành riêng. Unit/HTTP tests hiện kiểm chứng validation, ACL, registration idempotency, freeze, CE/SE non-scoring, submission sau AC, submission trước khi đăng ký, run/chưa finished bị loại, clarification RBAC, leaderboard replay-safe và archive lifecycle.
