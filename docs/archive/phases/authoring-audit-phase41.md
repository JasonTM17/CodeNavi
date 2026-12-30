<!-- layout: historical -->

# Biên bản vòng đời soạn đề, xuất bản và audit — Phase 41

Phạm vi bằng chứng: `SCOPE_CLEAN_HEAD_HTTP_MEMORY_STORE_AUTHORING_PHASE41` — HTTP thật từ `createApp` trên cây `git archive HEAD` sạch (đã gồm commit `6654dcf`), `MemoryStore` trong bộ nhớ, ràng buộc `127.0.0.1` cổng tạm 0 (không dùng `8888`). Executor kiểm định là fixture đồng bộ trong tiến trình đăng ký qua `app.service.capabilities` (không chạy subprocess sandbox, không Docker, không MongoDB ngoài, không Python). Bằng chứng canonical tại `infra/release/authoring-audit-phase41-evidence-v1.json`; mô hình thuần tại `tests/spec-models/domain/authoring-revision-policy.mjs`; harness tại `infra/release/authoring-audit-phase41-audit.mjs`; kiểm thử tại `tests/infra/authoring-audit-phase41.test.mjs`. Bằng chứng chỉ gồm mã trạng thái, mã lỗi, tập khóa, bộ đếm và quan hệ bằng nhau; không chứa mốc thời gian, cổng hay UUID.

## 1. Vòng đời đề đo trên HTTP

| Bước | Endpoint đo | Kết quả đo | Ghi chú |
| --- | --- | --- | --- |
| Tạo đề + nháp | `POST /codenavi/api/v1/authoring/problems` | 201, khóa `digest, problemId, revisionId, status`, `status=draft` | `author` sở hữu và `admin` đều tạo được (201) |
| Kiểm định | `POST .../revisions/{rid}/validate` | 200, khóa `revisionId, runtimes, status`, `status=validated`, `runtimes=["javascript"]` | Nhánh nháp/không hợp lệ bị chặn bằng trạng thái revision |
| Xem trước | `GET .../revisions/{rid}/preview` | 200, 23 trường công khai; 0 sentinel riêng tư | Cùng tập khóa với catalog công khai |
| Xuất bản có khóa phiên bản | `POST .../revisions/{rid}/publish` với `expectedVersion` | 200, khóa `publicationVersion, revisionId, status`, `status=published`, `publicationVersion` tăng 0 → 1 → 2 | Gửi thiếu `expectedVersion` vẫn tương thích; gửi sai bị 409 `VERSION_CONFLICT` (xem mục 3) |
| Cập nhật nội dung | `POST .../revisions` (revision bất biến mới) | 201, khóa `digest, revisionId, status`, `status=draft` | Không có PUT/PATCH sửa revision cũ |
| Nhập | `POST .../import` | 201, khóa `digest, revisionId, status`, `status=draft` | Nhập manifest thành revision nháp mới |
| Xuất công khai / đầy đủ | `GET .../export`, `GET .../export?full=true` | 200 / 200; public có 23 khóa công khai; full có khóa `manifest` | `Content-Disposition` public/judge đúng mẫu; full ghi audit `revision.full-export` |
| Lưu trữ | `POST .../archive` với `expectedVersion` | 200, khóa `publicationVersion, revisionId, status`, `status=archived`, `publicationVersion=2` | Problem bị ẩn (`hidden=true`), con trỏ công bố bị xóa nhưng giữ `publicationVersion=2` |
| Khôi phục revision đã archive cùng id | `POST .../revisions/{rid}/restore` với `expectedVersion` | 200, khóa `publicationVersion, revisionId, status`, `status=validated`, `revisionId` giữ nguyên, `publicationVersion=3` | Digest và manifest bất biến giữ nguyên; revision xuất hiện lại trong danh sách với `status=validated`, digest và `createdBy` cũ; problem vẫn `hidden=true`, catalog guest vẫn 404 `PROBLEM_NOT_FOUND` |
| Khôi phục khi chưa archive | `POST .../restore` trên revision `validated` | 409 `INVALID_REVISION_STATE` | Chỉ revision `archived` mới khôi phục được |
| Khôi phục nội dung đã archive | Tạo nháp mới từ manifest đã archive → validate → publish | 201 → 200 → 200, `status=published`; digest bằng digest đã archive, revision id mới khác id cũ | Vẫn hoạt động song song với restore cùng id |
| Khôi phục bằng con trỏ revision đã duyệt | Publish lại revision đã `published` (chưa archive) | 200; con trỏ công bố chuyển về revision cũ; catalog trả đúng revision đó; mô hình đơn-con-trỏ `ok=true` | Đo được rev1 → rev2 → rev1 → rev2; chỉ áp dụng cho revision chưa archive |

## 2. Vai trò, DTO và ma trận quyền đo trên HTTP

Dev role switch chỉ chấp nhận `guest`, `learner`, `author`, `admin`; gửi `role="reviewer"` hoặc `role="staff"` đều trả 400 `INVALID_ROLE`. Quyền đo từ phản hồi dev role switch: `admin` có `{author:true, publish:true, rejudge:true}`; `author` có `{author:true, publish:true, rejudge:false}`; `learner` có `{author:false, publish:false, rejudge:false}`. Không có vai trò `reviewer` riêng; vai trò tương đương người duyệt là `admin` (staff). Tác giả chỉ thao tác trên đề do mình sở hữu (`problem.owner === uid`) hoặc staff `admin` (có `rejudge`) được cấp quyền xuyên chủ sở hữu.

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

- Revision chi tiết tác giả: 5 khóa `digest, manifest, publicationVersion, revisionId, status`; có testcase ẩn (`hasHiddenTestcase=true`); có sentinel riêng tư. Admin nhận cùng đúng tập khóa này (`keysEqualAuthorDetailKeys=true`), tức **không có DTO người duyệt tách biệt** (`distinctReviewerDtoExists=false`).
- Xuất đầy đủ (`?full=true`): khóa `manifest`; có sentinel riêng tư.
- Preview, export công khai, catalog công khai guest và learner: cùng tập 23 khóa `algorithm, bestStars, bookmarked, constraints, designPattern, difficulty, editorial, limits, mode, patternFamily, problemId, progress, provenance, revisionId, runtimes, samples, sqlSchema, starterCode, statement, systemDesign, tags, title, world`; không chứa `testcases`, `manifest`, `referenceSolutions`; 0 sentinel riêng tư; tập khóa guest = learner = preview; khác tập khóa revision chi tiết tác giả.
- Danh sách revision: response 5 khóa `hasMore, items, nextCursor, pageSize, publicationVersion`; mỗi mục 5 khóa `createdAt, createdBy, digest, revisionId, status`; không có `manifest`; 0 sentinel riêng tư.

Tổng số lần xuất hiện sentinel riêng tư trong mọi phản hồi công khai đã đo: 0.

## 3. Khóa revision kỳ vọng (`expectedVersion`) và xung đột publish

Clean HEAD đã hiện thực khóa lạc quan `expectedVersion` trong controller/DTO/service authoring và tăng `publicationVersion` nguyên tử trên con trỏ công bố. Hành vi HTTP đo được:

| Phép thử | Kết quả đo |
| --- | --- |
| Tạo nháp kèm `expectedVersion` | 400 `UNEXPECTED_FIELD` |
| Publish revision đã validate kèm `expectedVersion="0"` (sai kiểu) | 400 `INVALID_EXPECTED_VERSION`; envelope `error` có khóa `code, requestId`; con trỏ không tạo/move, revision vẫn `validated` |
| Publish revision rev1 (version hiện tại 0) kèm `{"expectedVersion": 999}` | 409 `VERSION_CONFLICT`; envelope `error` có khóa `code, requestId`; không có con trỏ công bố, revision vẫn `validated` |
| Publish rev1 kèm `{"expectedVersion": 0}` | 200 `status="published"`, `publicationVersion=1`; con trỏ trỏ rev1 và mang `publicationVersion=1` |
| Publish rev2 (revision đã validate, version hiện tại 1) kèm `{"expectedVersion": 0}` | 409 `VERSION_CONFLICT`; con trỏ vẫn rev1 với `publicationVersion=1`; rev2 vẫn `validated`; catalog công khai vẫn rev1 |
| Publish rev2 kèm `{"expectedVersion": 1}` | 200 `status="published"`, `revisionId=rev2`, `publicationVersion=2`; con trỏ mang `publicationVersion=2` |
| Publish revision nháp (chưa validate) | 409 `VALIDATED_REVISION_REQUIRED`; con trỏ công bố không đổi (rev1) |
| Archive rev đã publish kèm `expectedVersion=1` | 200 `publicationVersion=2`; con trỏ bị xóa nhưng giữ `publicationVersion=2` |
| Restore revision đã archive kèm `expectedVersion=1` (stale, hiện tại 2) | 409 `VERSION_CONFLICT`; con trỏ vẫn trống với `publicationVersion=2`; revision vẫn `archived`; catalog guest vẫn 404 `PROBLEM_NOT_FOUND` |
| Restore revision đã archive kèm `expectedVersion=2` | 200 `status="validated"`, `publicationVersion=3`; con trỏ vẫn trống với `publicationVersion=3` |
| Hai publish đồng thời cùng revision bằng hai phiên tác giả (không gửi `expectedVersion`) | Đúng 1 thành công 200 và 1 bị từ chối 409 `PUBLICATION_BUSY`; khóa thuê publication (epoch/lock) chặn bên thua |
| Mô hình thuần với `currentVersion=0, expectedVersion=999` | `decision=conflict_stale` |

Kết luận: khóa `expectedVersion` đã được hiện thực đầy đủ cho publish/archive/restore, trả đúng mã lỗi và không thay đổi con trỏ, `publicationVersion` hay trạng thái revision khi xung đột.

## 4. Audit tối thiểu và rò rỉ đề riêng

- Mục audit trả qua HTTP có tối đa 6 khóa `action, createdAt, reason, requestId, subject, uid`; `reason` là trường tùy chọn nên có 2 dạng khóa: có `reason` và không có `reason`; 0 mục có khóa ngoài tập cho phép, 0 mục thiếu khóa tối thiểu `action, createdAt, subject, uid`. Bản lưu trong store có thêm `_id, domainId`; tổng số bản ghi store = 39 = tổng số mục HTTP.
- Sự kiện quyết định gắn với revision id (`subject` = revision id) và actor `uid`; đếm được trong 39 mục HTTP: `revision.publish` = 9, `revision.validate` = 6, `revision.archive` = 1, `revision.restore` = 1, `revision.full-export` = 2, `revision.private-read` = 11 (còn lại 9 mục `revision.create`).
- `requestId`: cả 39 mục HTTP và 39 bản store đều có `requestId` dạng chuỗi 8–64 ký tự; 39/39 mục HTTP khớp `x-request-id`/envelope lỗi; header `X-Request-Id: tc41-req-publish-p1` khi publish được ghi đúng trong HTTP audit, store và envelope thành công.
- `reason`: 2 mục HTTP và 2 bản store chứa `reason`. Publish rev1 với `reason` chứa ký tự điều khiển `"  phase41\n release\tcandidate  "` được làm sạch thành `"phase41 release candidate"`; restore ghi `"restore archived revision"` với actor `uid=1` (admin) và `requestId` hợp lệ. Store của publish rev1 khớp HTTP về `uid`, `reason`, `requestId`.
- Publish rev2 (không gửi `reason`) có `uid=101`, không có khóa `reason`, có `requestId` hợp lệ.
- Kiểm tra 36 sentinel riêng tư: số lần xuất hiện trong phản hồi audit HTTP = 0; trong toàn bộ 39 bản ghi audit store = 0.

## 5. TC-41, publish đồng thời, nộp xen giữa và khôi phục

- **Hai phiên tác giả cùng chủ sở hữu (cùng `uid`)**: publish đồng thời cùng revision cho kết quả `[200, 409]`, đúng 1 thành công, 1 xung đột `PUBLICATION_BUSY`; đúng 1 con trỏ công bố; 1 revision trạng thái `published` (khi chưa có lịch sử); catalog công khai trỏ đúng revision vừa thắng.
- **Hai tác giả khác chủ sở hữu**: author khác `uid` bị 403 `PERMISSION_DENIED` khi publish hoặc tạo nháp trên đề không sở hữu. Hai chủ thể khác `uid` cùng được phép publish (tác giả chủ sở hữu + admin staff) cũng cho `[200, 409]`, 1 thành công, 1 `PUBLICATION_BUSY`, 1 con trỏ công bố, catalog trỏ revision thắng.
- **Một bên đổi nội dung, giữ nháp xung đột**: nháp xung đột khác nội dung được tạo trên cùng đề; sau khi bên kia thắng publish, nháp vẫn đọc được bởi cả hai phiên tác giả (200), trạng thái vẫn `draft`, manifest khớp bản gốc, mô hình giữ nháp `retained=true`; sau lần publish đồng thời thứ hai nháp vẫn nguyên vẹn. Danh sách revision có trạng thái `draft, published` và đúng 1 revision hiện hành.
- **Học viên nộp xen giữa**: trên đề còn ẩn/nháp, learner nộp trước và sau validate đều bị 404 `PROBLEM_NOT_FOUND` (chưa công bố, không lộ nháp). Trên đề đã công bố, nộp vào revision nháp hoặc revision đã validate nhưng chưa active bị 409 `REVISION_CHANGED` và không tạo record. Sau khi publish, nộp được nhận 202, chạy xong verdict `AC`, `lifecycle=finished`, `revisionId` đúng revision đã công bố.
- **Một bản công bố có hiệu lực, record cũ đọc đúng bản cũ**: sau khi công bố rev2, chỉ có 1 con trỏ công bố và catalog trả rev2; 2 revision mang trạng thái lịch sử `published` (rev1 bị thay thế vẫn giữ trạng thái cho lịch sử). Record nộp trước chuyển vẫn đọc được (200), `revisionId` vẫn là rev1, `revisionId` khác rev2, `verdict=AC`, digest/mã/lifecycle/generation không đổi, vẫn nằm trong lịch sử learner.
- **Lưu trữ rồi khôi phục revision cùng id**: sau archive, problem `hidden=true`, con trỏ công bố bị xóa nhưng `publicationVersion=2`, catalog guest/owner đều 404, nộp mới bị 404 `PROBLEM_NOT_FOUND`, record cũ vẫn nằm trong lịch sử learner, publish lại revision archived bị 409 `VALIDATED_REVISION_REQUIRED`. Restore stale `expectedVersion=1` bị 409 `VERSION_CONFLICT` và không đổi trạng thái; restore đúng `expectedVersion=2` trả 200 `status=validated`, `publicationVersion=3`, giữ nguyên `revisionId`, digest, manifest và `createdBy`; danh sách revision hiển thị lại `validated`; bản ghi record cũ trong store không đổi từng trường, lịch sử learner sau restore vẫn trả 200 và chứa record với `revisionId` đúng, `verdict=AC`; problem vẫn ẩn và catalog guest vẫn 404.
- **Tách xuất bản khỏi cập nhật chỉ mục tìm kiếm**: clean HEAD có seam hook hậu commit `onPublicationChanged` (kiểm chứng ở kiểm thử API), nhưng qua HTTP không quan sát được sự kiện outbox/chỉ mục tìm kiếm khi publish. Phản hồi publish chỉ có khóa `publicationVersion, revisionId, status`, không có job id chỉ mục; `GET /codenavi/api/v1/dev/outbox` có khóa `emailVerifications, passwordResets`, 0 mục, không chứa sự kiện publish/tìm kiếm. Kết luận HTTP: `publishDecoupledFromSearchIndexObservable=false`.

## 6. Kết luận theo 6 mục Phase 41

| Mục | Kết luận | Lý do đo được |
| --- | --- | --- |
| 1. Tách DTO tác giả/người duyệt/học viên, khóa revision kỳ vọng, actor + lý do + requestId | Mở | Đã đo được tách DTO công khai (23 khóa) khỏi DTO revision tác giả (5 khóa), `expectedVersion` hoạt động đúng cho publish/archive/restore, audit có actor + `reason` làm sạch + `requestId` với 0 sentinel rò rỉ. Còn thiếu đúng phần "người duyệt": không có vai trò `reviewer`/`staff` (cả hai 400 `INVALID_ROLE`) và không có DTO người duyệt tách biệt — admin dùng chung đúng 5 khóa `revisionDetailDto` với tác giả (`distinctReviewerDtoExists=false`) |
| 2. Hai tác giả cùng xuất bản, học viên nộp xen giữa, nhập/preview/xuất/lưu trữ rồi khôi phục revision | Đạt | Xuất bản đồng thời `[200,409] PUBLICATION_BUSY`, nộp xen giữa đúng bước, import/preview/export/archive đều đo được; restore revision đã archive cùng id trả 200 `validated`, giữ nguyên revisionId/digest/manifest/createdBy, record cũ và lịch sử learner nguyên vẹn (lưu ý object-scope: hai phiên cùng uid chủ sở hữu và cặp khác uid tác giả + admin staff) |
| 3. Một bản công bố có hiệu lực, record trước chuyển đọc đúng bản cũ, audit không chứa đề riêng | Đạt | 1 con trỏ công bố/catalog trỏ rev2; record cũ giữ rev1 nguyên vẹn; 0 sentinel riêng tư trong audit HTTP/store (36 sentinel kiểm tra) |
| 4. So `expectedVersion`, audit tối thiểu cùng quyết định, tách xuất bản khỏi chỉ mục tìm kiếm | Mở (phần chỉ mục) | `expectedVersion` và audit actor/reason/requestId đã đạt; tách xuất bản khỏi chỉ mục tìm kiếm không quan sát được qua HTTP/dev outbox (`publishDecoupledFromSearchIndexObservable=false`) |
| 5. TC-41 hai tác giả duyệt cùng phiên bản, một bên đổi nội dung, 1 revision hiện hành, bên xung đột lấy lại được nháp | Đạt | Hội tụ `[200,409] PUBLICATION_BUSY`, 1 con trỏ hiện hành, nháp xung đột còn nguyên và đọc lại được; lưu ý clean HEAD giới hạn author theo chủ sở hữu nên đo cả hai phiên cùng `uid` và cặp khác `uid` tác giả + admin staff |
| 6. Bàn giao bằng chứng: biên bản vòng đời, vai trò được phép, khôi phục bằng con trỏ revision đã duyệt | Đạt | Tài liệu này có bảng vòng đời, ma trận quyền HTTP, khôi phục con trỏ revision đã publish (rev1 → rev2 → rev1 → rev2) và khôi phục revision đã archive cùng id đo được |

## 7. Phạm vi và ranh giới NOT_RUN

- `NOT_RUN_SPRING_LIVE`: không chạm ứng dụng Spring hay dịch vụ ngoài; mọi thứ chạy trên Node `createApp` sạch.
- `NOT_RUN_EXTERNAL_SANDBOX`: không chạy sandbox thật (Docker/go-judge/Postgres); kiểm định dùng fixture đồng bộ trong tiến trình, không chứng minh cô lập thực thi.
- `NOT_RUN_CI`: không chạy GitHub Actions; chỉ chạy kiểm thử cục bộ trên cây `git archive HEAD`.
- `NOT_RUN_HUMAN_STUDY` và `PENDING_HUMAN`: chưa có nghiên cứu người dùng hay phê duyệt của chủ sở hữu.
- Không dùng MongoDB ngoài (`MemoryStore` trong bộ nhớ), không dùng cổng `8888`, không chạm `adb`, không chạm mã Spring chưa theo dõi.
