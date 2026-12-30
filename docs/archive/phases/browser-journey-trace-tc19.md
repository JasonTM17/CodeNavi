<!-- layout: historical -->

# Phase 19 — Trace trình duyệt thật từ Run, Submit tới record và đọc lại sau reload

Bổ sung phần bằng chứng còn `NOT_RUN` ở mục mở của Phase 19 (`Theo một Run, một Submit và một lần đọc lại từ trình duyệt tới record. Gắn chủ vận hành và biên dữ liệu riêng ở mỗi bước.`) — trước đó mới có trace ở mức HTTP client trong Node (`tests/api/journey-baseline-19.test.ts`, 12/12 tuyến), chưa chạy từ trình duyệt thật.

## Cách chạy và artifact

- Audit: [`infra/release/browser-journey-trace-audit.mjs`](../../../infra/release/browser-journey-trace-audit.mjs) — chạy `node infra/release/browser-journey-trace-audit.mjs` (hoặc thêm `--out <thư_mục_tạm>`) sinh [`infra/release/browser-journey-trace-tc19-v1.json`](../../../infra/release/browser-journey-trace-tc19-v1.json).
- Test: `node --test tests/infra/browser-journey-trace-tc19.test.mjs` — chạy lại **toàn bộ luồng trực tiếp** mỗi lần test (không chỉ đọc file tĩnh), so `summary` deterministic khớp artifact đã commit và kiểm các mã băm `recordId` đúng định dạng/phân biệt nhau trong cùng lượt.
- Chạy hoàn toàn trên cây `git archive HEAD` sạch (không phụ thuộc file WIP của phiên khác trong `apps/api` hay `apps/web`), không đọc `plans/` hay `.git`, không đọc `.env`, không Docker/Mongo ngoài.

## Chuỗi thao tác và số đo thật

1. **Máy chủ và trình duyệt**: `createApp` thật ở `HEAD` chạy `devLocal: true`, `worker: false`, `MemoryStore`, lắng nghe `127.0.0.1` cổng `0` (ephemeral — cờ kiểm `port8888Used = false`), phục vụ cả SPA HTML tĩnh và API trên **cùng origin**. Chromium thật qua `playwright-core` mở `/codenavi/problems/103` (`document.title` không rỗng, `<html lang="vi">`, **0** `pageerror` uncaught).
2. **Phiên trong trình duyệt**: `fetch` `GET` phiên từ ngữ cảnh trang → server cấp cookie phiên nằm thật trong cookie jar của browser context (`context.cookies()` xác nhận có cookie phiên) và trả CSRF token cho script trang. Cookie và CSRF chỉ dùng trong request, **không ghi** vào JSON bằng chứng.
3. **Run từ trình duyệt**: `POST` Run với `X-Request-Id` do harness gửi → nhận `202`, header `X-Request-Id` phản hồi khớp đúng chuỗi gửi đi, và sự kiện `response` độc lập của Playwright quan sát được đúng cặp `(method, pathname, x-request-id)`. `recordId` trả về tồn tại trong collection `records`, task hàng đợi `tasks._id` bằng đúng `queueId(recordId, generation)` (tách biệt 3 định danh `recordId`/`attemptId`/queue `_id` qua hash), và `attemptId`/`recordId` không lộ qua DTO sau khi đọc. Thực thi qua executor System Design thật trong tiến trình (`sysdesign_sim`) → đọc từ trình duyệt trả `lifecycle = finished`, `verdict = AC`, **không có trường `stars`** (`runStarsAbsent = true`).
4. **Submit từ trình duyệt + đọc lại sau reload thật**: `POST` Submit → `202` với `recordId` mới khác `recordId` của Run. Sau khi chấm xong `AC` thật, gọi **`page.reload()` thật** trên route SPA (cookie jar của trình duyệt giữ phiên qua reload), rồi đọc lại bản ghi từ ngữ cảnh trình duyệt → `200`, cùng `recordId`, `verdict = AC`, `stars = 3`.
5. **Replay idempotent từ trình duyệt sau reload**: gửi lại POST Submit cùng `idempotencyKey` → `202` trả lại đúng `recordId` cũ và tổng số document trong collection `records` không đổi trước/sau (`recordRowCountUnchangedByReplay = true`). Các lượt đọc cũng là thao tác chỉ đọc.
6. **Bộ lọc DTO công khai ở biên trình duyệt**: mọi key trong JSON đọc được từ trình duyệt đều nằm trong allowlist `PUBLIC_RECORD_FIELDS` của chính kiểm thử mốc (`tests/api/journey-baseline-19.test.ts`); chuỗi `attemptId` UUID thật trong DB được assert **không xuất hiện** trong chuỗi JSON trả về trình duyệt.
7. **Bằng chứng sạch dữ liệu nhạy cảm**: trước khi ghi file JSON, audit assert chuỗi JSON không chứa giá trị cookie phiên thật, giá trị CSRF thật, đoạn mã nguồn gửi đi, hay chuỗi `attemptId` thật. Chỉ lưu `requestId` tổng hợp (`trace-p19-browser-*`) và hash ngắn của `recordId`/`attemptId`/task id.

## Gắn chủ vận hành và biên dữ liệu riêng ở từng bước

Mỗi luồng trong mảng `steps` của JSON bằng chứng gắn 5 chặng `hops`, mỗi chặng có đủ `edgeRef`, `operatorOwner`, `protocol`, `writePermission`, `dataClassCrossing` và `privacyBoundary`:

| Chặng | Chủ vận hành | Dữ liệu đi qua | Biên dữ liệu riêng và quyền ghi |
|---|---|---|---|
| `E1-browser-http-to-node-edge` | Web transport + Node HTTP edge (`resolveRequestId`, session middleware) | body nguồn (Run/Submit) hoặc `recordId` trên URL; cookie phiên trong trình duyệt | không ghi store; cookie không bao giờ đưa vào evidence |
| `E3-E6-router-controller-to-service` | Controller submission + use case `CodeNaviService` | DTO đầu vào đã validate (`requestId` dừng ở edge — đúng ghi chú E6 tài liệu mốc) | không ghi trực tiếp tại controller; trình duyệt không gửi testcase ẩn |
| `E7-E8-persist-record-and-queue` | Repository submission/judging (`MemoryStore`: `records`, `codenavi.operations`, `tasks`) | snapshot bản ghi kèm mã nguồn phía server + dòng task bền | ghi 3 collection; đã kiểm **payload task hàng đợi không sao chép chuỗi mã nguồn** |
| `E10-E14-in-process-sysdesign-executor` | Executor simulator System Design trong tiến trình | topology/spec → verdict + preview công khai | chạy trong tiến trình 0 mạng; preview qua hàm sanitize |
| `E17-browser-read-after-reload-to-public-record` | Phiên trình duyệt + handler đọc bản ghi (`domain.publicRecord`) | DTO công khai (chỉ các key trong allowlist) | chỉ đọc; lọc `attemptId`/lease; sao chỉ xuất hiện ở Submit AC |

## Ranh giới `NOT_RUN` (ghi rõ, không suy rộng)

- Chỉ môn **System Design** có verdict `AC` thật trong luồng trình duyệt này (executor simulator chạy trong tiến trình); các môn Algorithm/SQL/Design Pattern có sandbox ngoài là `NOT_RUN_EXTERNAL_SANDBOX` (trace 12 tuyến admission của 4 môn đã nằm ở TC-19 mức HTTP).
- Máy chủ Spring đích chưa có mã được track trong Git tại `HEAD` nên không chạy (`NOT_RUN`); trace chạy trên composition root Node hiện tại trên cây sạch.
- Cổng gateway Caddy trong compose `NOT_RUN` — Chromium nối thẳng vào HTTP server Node trên `127.0.0.1` cổng ephemeral. Lưu trữ thật PostgreSQL/Mongo và PITR không thuộc phạm vi test này (dùng `MemoryStore` trong tiến trình).
- Nhãn `X-Request-Id` trong trace này do harness gửi để tương quan chặt từng bước; hành vi client production `api.mjs` khi **không** gửi `X-Request-Id` (server tự sinh tại `http-pipeline`) là hợp đồng mô tả ở cạnh E1 của tài liệu mốc kiến trúc, không bị test này thay đổi.
