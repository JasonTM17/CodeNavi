# Biên bản vòng đời soạn đề, xuất bản và audit — Phase 41

Phạm vi bằng chứng: `SCOPE_CLEAN_HEAD_HTTP_MEMORY_STORE_AUTHORING_PHASE41` — HTTP thật từ `createApp` trên cây `git archive HEAD` sạch, `MemoryStore` trong bộ nhớ, cổng `127.0.0.1:0` (không dùng `8888`). Executor kiểm định là fixture đồng bộ trong tiến trình đăng ký qua `app.service.capabilities` (không chạy subprocess sandbox, không Docker, không MongoDB ngoài, không Python). Bằng chứng canonical nằm tại `infra/release/authoring-audit-phase41-evidence-v1.json`; mô hình thuần tại `apps/web/src/domain/authoring-revision-policy.mjs`; harness tại `infra/release/authoring-audit-phase41-audit.mjs`; kiểm thử tại `tests/infra/authoring-audit-phase41.test.mjs`.

## 1. Vòng đời đề đo trên HTTP

| Bước | Endpoint đo | Kết quả đo | Ghi chú |
| --- | --- | --- | --- |
| Tạo đề + nháp | `POST /codenavi/api/v1/authoring/problems` | 201, khóa `digest, problemId, revisionId, status`, `status=draft` | `author` sở hữu và `admin` đều tạo được (201) |
| Kiểm định | `POST .../revisions/{rid}/validate` | 200, khóa `revisionId, runtimes, status`, `status=validated`, `runtimes=["javascript"]` | Nhánh nháp/không hợp lệ bị chặn bằng trạng thái revision |
| Xem trước | `GET .../revisions/{rid}/preview` | 200, 23 trường công khai; 0 sentinel riêng tư | Cùng tập khóa với catalog công khai |
| Xuất bản | `POST .../revisions/{rid}/publish` | 200, khóa `revisionId, status`, `status=published` | Body `expectedVersion` bị bỏ qua (xem mục 3) |
| Cập nhật nội dung | `POST .../revisions` (revision bất biến mới) | 201, khóa `digest, revisionId, status`, `status=draft` | Không có PUT/PATCH sửa revision cũ |
| Nhập | `POST .../import` | 201, khóa `digest, revisionId, status`, `status=draft` | Nhập manifest thành revision nháp mới |
| Xuất công khai / đầy đủ | `GET .../export`, `GET .../export?full=true` | 200 / 200; public có 23 khóa công khai; full có khóa `manifest` | `Content-Disposition` public/judge đúng mẫu; full ghi audit `revision.full-export` |
| Lưu trữ | `POST .../archive` | 200, khóa `revisionId, status`, `status=archived` | Problem bị ẩn (`hidden=true`), con trỏ công bố bị xóa |
| Khôi phục sau lưu trữ (cùng revision id) | `POST .../revisions/{rid}/restore` và publish lại revision đã archive | Khôi phục: 404 `ROUTE_NOT_FOUND`; publish lại: 409 `VALIDATED_REVISION_REQUIRED` | Không có endpoint khôi phục revision đã archive; không thể hồi sinh cùng id |
| Khôi phục nội dung đã archive | Tạo nháp mới từ manifest đã archive → validate → publish | 201 → 200 → 200, `status=published`; digest bằng digest đã archive, revision id mới khác id cũ | Là revision mới, không phải khôi phục cùng revision id |
| Khôi phục bằng con trỏ revision đã duyệt | Publish lại revision đã `published` (chưa archive) | 200; con trỏ công bố chuyển về revision cũ; catalog trả đúng revision đó; mô hình đơn-con-trỏ `ok=true` | Đo được rev1 → rev2 → rev1 → rev2; chỉ áp dụng cho revision chưa archive |

## 2. Vai trò, DTO và ma trận quyền đo trên HTTP

Mô hình vai trò ở clean HEAD chỉ có `guest`, `learner`, `author`, `admin`. Không có vai trò `reviewer` riêng: `POST /codenavi/api/v1/dev/role` với `role="reviewer"` trả 400 `INVALID_ROLE`. Vai trò tương đương người duyệt là `admin` (quyền staff gồm `author`, `publish`, `rejudge`, `readProblemData`). Tác giả chỉ thao tác trên đề do mình sở hữu (`problem.owner === uid`) hoặc staff `admin` được cấp quyền xuyên chủ sở hữu.

| Thao tác / tài nguyên | guest | learner | author (chủ sở hữu) | author (khác chủ sở hữu) | admin (staff) |
| --- | --- | --- | --- | --- | --- |
| `POST /codenavi/api/v1/authoring/problems` | 401 `AUTHENTICATION_REQUIRED` | 403 `PERMISSION_DENIED` | 201 | — | 201 |
| Đọc revision riêng tư khi đề còn ẩn (nháp) | 401 `AUTHENTICATION_REQUIRED` | 404 `PROBLEM_NOT_FOUND` | 200 | 403 `PERMISSION_DENIED` | 200 |
| Đọc revision riêng tư sau khi công bố | 401 `AUTHENTICATION_REQUIRED` | 403 `PERMISSION_DENIED` | 200 | 403 `PERMISSION_DENIED` | 200 |
| Đọc đề công khai khi còn ẩn/nháp | 404 `PROBLEM_NOT_FOUND` | 404 `PROBLEM_NOT_FOUND` | 404 `PROBLEM_NOT_PUBLISHED` | 404 `PROBLEM_NOT_PUBLISHED` | 404 `PROBLEM_NOT_PUBLISHED` |
| Đọc đề công khai sau khi công bố | 200 | 200 | 200 | 200 | 200 |
| `GET /codenavi/api/v1/admin/audit/logs` | 403 `PERMISSION_DENIED` | 403 `PERMISSION_DENIED` | 403 `PERMISSION_DENIED` | 403 `PERMISSION_DENIED` | 200 |
| Tạo nháp / publish trên đề người khác (author khác) | — | — | — | 403 `PERMISSION_DENIED` | 200 (publish đề của tác giả khác) |

Tập trường DTO đo được:

- Revision chi tiết tác giả: khóa `digest, manifest, revisionId, status`; có testcase ẩn (`hasHiddenTestcase=true`); có sentinel riêng tư. Admin nhận cùng tập khóa này (`keysEqualAuthorDetailKeys=true`), không có DTO người duyệt tách biệt.
- Xuất đầy đủ (`?full=true`): khóa `manifest`; có sentinel riêng tư.
- Preview, export công khai, catalog công khai guest và learner: cùng tập 23 khóa `algorithm, bestStars, bookmarked, constraints, designPattern, difficulty, editorial, limits, mode, patternFamily, problemId, progress, provenance, revisionId, runtimes, samples, sqlSchema, starterCode, statement, systemDesign, tags, title, world`; không chứa `testcases`, `manifest`, `referenceSolutions`; 0 sentinel riêng tư; tập khóa guest = learner = preview; khác tập khóa revision chi tiết tác giả.
- Danh sách revision: khóa mục `createdAt, createdBy, digest, revisionId, status`; không có `manifest`; 0 sentinel riêng tư.

Tổng số lần xuất hiện sentinel riêng tư trong mọi phản hồi công khai đã đo: 0.

## 3. Khóa revision kỳ vọng (`expectedVersion`) và xung đột publish

Clean HEAD không có trường `expectedVersion` trong DTO/controller/service authoring (đọc `apps/api/src/contexts/authoring/controller/authoring-controller.ts`, `apps/api/src/contexts/authoring/dto/authoring-dto.ts`, `apps/api/src/contexts/authoring/service/authoring-context.ts`). Hành vi HTTP đo được:

| Phép thử | Kết quả đo |
| --- | --- |
| Tạo nháp kèm `expectedVersion` | 400 `UNEXPECTED_FIELD` |
| Publish revision đã validate kèm body `{ "expectedVersion": 999 }` | 200 `status="published"` — body bị bỏ qua hoàn toàn |
| Publish revision nháp (chưa validate) | 409 `VALIDATED_REVISION_REQUIRED`; con trỏ công bố không đổi |
| Hai publish đồng thời cùng revision bằng hai phiên tác giả | Đúng 1 thành công 200 và 1 bị từ chối 409 `PUBLICATION_BUSY`; khóa thuê publication (epoch/lock) chặn bên thua |
| Mô hình thuần với `currentVersion=0, expectedVersion=999` | `decision=conflict_stale` (mô hình có sẵn, server chưa nối) |

Kết luận: khóa `expectedVersion` lạc quan chưa được hiện thực ở clean HEAD; cơ chế hiện có là khóa thuê publication và hàng rào trạng thái revision.

## 4. Audit tối thiểu và rò rỉ đề riêng

- Mục audit trả qua HTTP có đúng khóa `action, createdAt, subject, uid`; bản lưu trong store có thêm `_id, domainId`. Không có `reason`, không có `requestId`.
- Sự kiện quyết định gắn với revision id (`subject` = revision id) và actor `uid`; đếm được: `revision.publish` = 9, `revision.validate` = 6, `revision.archive` = 1, `revision.full-export` = 2, `revision.private-read` = 10.
- `requestId` được phản hồi trên header lỗi (`x-request-id` khớp `error.requestId`) nhưng không nằm trong bản ghi audit: số mục audit chứa `requestId` = 0; serialized audit không chứa giá trị header `X-Request-Id` đã gửi khi publish.
- Số mục audit chứa `reason` = 0. Vì vậy mới có actor (`uid`), thiếu `reason` và `requestId`.
- Kiểm tra 36 sentinel riêng tư: số lần xuất hiện trong phản hồi audit HTTP = 0; trong toàn bộ bản ghi audit store = 0.

## 5. TC-41, publish đồng thời và nộp xen giữa

- **Hai phiên tác giả cùng chủ sở hữu (cùng `uid`)**: publish đồng thời cùng revision cho kết quả `[200, 409]`, đúng 1 thành công, 1 xung đột `PUBLICATION_BUSY`; đúng 1 con trỏ công bố; 1 revision trạng thái `published` (khi chưa có lịch sử); catalog công khai trỏ đúng revision vừa thắng.
- **Hai tác giả khác chủ sở hữu**: author khác `uid` bị 403 `PERMISSION_DENIED` khi publish hoặc tạo nháp trên đề không sở hữu. Hai chủ thể khác `uid` cùng được phép publish (tác giả chủ sở hữu + admin staff) cũng cho `[200, 409]`, 1 thành công, 1 `PUBLICATION_BUSY`, 1 con trỏ công bố, catalog trỏ revision thắng.
- **Một bên đổi nội dung, giữ nháp xung đột**: nháp xung đột khác nội dung được tạo trên cùng đề; sau khi bên kia thắng publish, nháp vẫn đọc được bởi cả hai phiên tác giả (200), trạng thái vẫn `draft`, manifest khớp bản gốc, mô hình giữ nháp `retained=true`; sau lần publish đồng thời thứ hai nháp vẫn nguyên vẹn. Danh sách revision có trạng thái `draft, published` và đúng 1 revision hiện hành.
- **Học viên nộp xen giữa**: trên đề còn ẩn/nháp, learner nộp trước và sau validate đều bị 404 `PROBLEM_NOT_FOUND` (chưa công bố, không lộ nháp). Trên đề đã công bố, nộp vào revision nháp hoặc revision đã validate nhưng chưa active bị 409 `REVISION_CHANGED` và không tạo record. Sau khi publish, nộp được nhận 202, chạy xong verdict `AC`, `lifecycle=finished`, `revisionId` đúng revision đã công bố.
- **Một bản công bố có hiệu lực, record cũ đọc đúng bản cũ**: sau khi công bố rev2, chỉ có 1 con trỏ công bố và catalog trả rev2; 2 revision mang trạng thái lịch sử `published` (rev1 bị thay thế vẫn giữ trạng thái cho lịch sử). Record nộp trước chuyển vẫn đọc được (200), `revisionId` vẫn là rev1, `revisionId` khác rev2, `verdict=AC`, digest/mã/lifecycle/generation không đổi, vẫn nằm trong lịch sử learner.
- **Tách xuất bản khỏi cập nhật chỉ mục tìm kiếm**: clean HEAD không có sự kiện outbox/chỉ mục tìm kiếm khi publish. Phản hồi publish chỉ có khóa `revisionId, status`, không có job id chỉ mục; `GET /codenavi/api/v1/dev/outbox` có khóa `emailVerifications, passwordResets`, 0 mục, không chứa sự kiện publish/tìm kiếm. Kết luận: chưa quan sát được tách biệt này (chưa hiện thực trong mã nguồn sạch).

## 6. Kết luận theo 6 mục Phase 41

| Mục | Kết luận | Lý do đo được |
| --- | --- | --- |
| 1. Tách DTO tác giả/người duyệt/học viên, khóa revision kỳ vọng, actor + lý do + requestId | Mở | Tách DTO công khai/riêng tư và actor `uid` đo được; không có vai trò `reviewer` riêng, không có `expectedVersion`, audit thiếu `reason` và `requestId` |
| 2. Hai tác giả cùng xuất bản, học viên nộp xen giữa, nhập/preview/xuất/lưu trữ rồi khôi phục revision | Mở | Xuất bản đồng thời, nộp xen giữa, nhập/preview/xuất/lưu trữ đều đo được; khôi phục revision đã archive cùng id không có endpoint (404) và republish bị 409; chỉ khôi phục được bằng revision mới từ manifest cũ hoặc con trỏ revision chưa archive |
| 3. Một bản công bố có hiệu lực, record trước chuyển đọc đúng bản cũ, audit không chứa đề riêng | Đạt | 1 con trỏ công bố/catalog trỏ rev2; record cũ giữ rev1 nguyên vẹn; 0 sentinel riêng tư trong audit HTTP/store |
| 4. So `expectedVersion`, audit tối thiểu cùng quyết định, tách xuất bản khỏi chỉ mục tìm kiếm | Mở | `expectedVersion` chưa hiện thực; audit tối thiểu có actor/quyết định nhưng thiếu lý do/requestId; không có sự kiện tách chỉ mục tìm kiếm |
| 5. TC-41 hai tác giả duyệt cùng phiên bản, một bên đổi nội dung, 1 revision hiện hành, bên xung đột lấy lại được nháp | Đạt | Hội tụ `[200,409] PUBLICATION_BUSY`, 1 con trỏ hiện hành, nháp xung đột còn nguyên và đọc lại được; lưu ý clean HEAD giới hạn author theo chủ sở hữu nên đo cả hai phiên cùng `uid` và cặp khác `uid` tác giả + admin staff |
| 6. Bàn giao bằng chứng: biên bản vòng đời, vai trò được phép, khôi phục bằng con trỏ revision đã duyệt | Đạt | Tài liệu này có bảng vòng đời, ma trận quyền HTTP và khôi phục con trỏ revision đã publish đo được (rev1 → rev2 → rev1 → rev2); giới hạn: không khôi phục được revision đã archive cùng id |

## 7. Phạm vi và ranh giới NOT_RUN

- `NOT_RUN_SPRING_LIVE`: không chạm ứng dụng Spring hay dịch vụ ngoài; mọi thứ chạy trên Node `createApp` sạch.
- `NOT_RUN_EXTERNAL_SANDBOX`: không chạy sandbox thật (Docker/go-judge/Postgres); kiểm định dùng fixture đồng bộ trong tiến trình, không chứng minh cô lập thực thi.
- `NOT_RUN_CI`: không chạy GitHub Actions; chỉ chạy kiểm thử cục bộ trên cây `git archive HEAD`.
- `NOT_RUN_HUMAN_STUDY` và `PENDING_HUMAN`: chưa có nghiên cứu người dùng hay phê duyệt của chủ sở hữu.
- Không dùng MongoDB ngoài (`MemoryStore` trong bộ nhớ), không dùng cổng `8888`, không chạm `adb`, không chạm mã Spring chưa theo dõi.
