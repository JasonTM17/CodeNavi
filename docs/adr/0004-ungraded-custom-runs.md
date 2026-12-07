# ADR 0004 — Custom Run trả đầu ra, không suy ra đúng/sai

> **Historical design record.** ADR này mô tả nền Hydro/adapter cũ và không còn là topology hiện hành. Source of truth hiện tại là ADR 0009, `docs/architecture-current.md` và source tại HEAD.


Trạng thái: accepted cho thiết kế và implementation; native acceptance chưa đạt. Ngày: 27/11/2026.

## Bối cảnh

Người học cần thử dữ liệu ngoài public samples. Với input tùy chọn, hệ thống không có expected đáng tin cậy. Việc chương trình chạy xong không đủ để trả AC, cộng điểm hoặc đánh dấu bài đã giải. Generic verdict contract đang phục vụ Submit, SQL và author validation nên không thể nới thành công nullable cho mọi consumer.

## Quyết định

- Giữ cùng native Hydro record/task, identity, idempotency, generation/attempt/lease fencing và cancel/rejudge. Server tự chọn `runKind`; input đã chuẩn hóa cùng digest đi qua durable reservation, dispatch, recovery và rejudge.
- Custom chỉ được nhận ở algorithm Run. Input toàn phần sau JSON encoding tối đa 64 KiB, đồng thời tuân thủ typed codec của đề. Tagged int64, signed zero, null, list/tree và class sequence giữ đúng wire semantics.
- Job custom chỉ có contract, limits và custom input. Nó compile một lần, chạy một input trong sandbox và dispose artifact; không có expected, testcase hoặc oracle để chấm đúng/sai. Decoder chỉ kiểm protocol và kiểu kết quả.
- Hoàn tất hợp lệ trả `verdict:null`, `executionStatus:completed`, reason `CUSTOM_RUN_COMPLETED`, native `STATUS_IGNORED`, điểm 0. CE/RE/TLE/MLE/OLE/SE là execution failures. Không trả AC/WA hoặc số test đúng/tổng. Mọi Run, kể cả sample Run, có điểm 0; solved vẫn chỉ dựa vào Submit.
- Chỉ context custom đã lưu bền vững mới dùng nullable-result sanitizer. Generic verdict enum, SQL, Submit và author validation giữ hợp đồng chấm điểm cũ.
- Preview stdout tối đa 16 KiB, structured result tối đa 32 KiB, toàn JSON-escaped envelope tối đa 64 KiB. Truncation giữ biên UTF-8, full byte count và cờ trung thực; vượt hard output budget vẫn là OLE. Output chỉ tới owner/staff detail có quyền đọc source hoặc POST của owner, không tới history/catalog/native broadcasts. DOM dùng text nodes.
- Custom capability phải được chứng nhận riêng bằng report `codenavi-custom-run/1` trên đủ 12 language/mode cells. Report cũ mặc định không bật custom. Mất cancel/cleanup assurance tiếp tục quarantine capability.

## Hệ quả và nghiệm thu còn lại

UI ghi rõ “Đã chạy — chưa kiểm tra đúng/sai”, cho phép sample Run và Submit độc lập khi custom chưa được chứng nhận. Source/input drafts cùng scope tài khoản/domain/revision/runtime; account switch và delayed cancel/poll không được ghi đè dữ liệu phiên mới.

Unit/contract và browser fixture tests không thay bằng chứng native. Cần chạy 12-cell custom matrix, resource/cancellation/cleanup probes, Mongo/HTTP fidelity/privacy/replay/rejudge và hành trình Hydro đầy đủ trước khi mở capability production. Không dùng execution trên host làm phương án dự phòng.

Nguồn: [algorithm contracts](../algorithm-contracts.md), [API contracts](../api-contracts.md), [runtime matrix](../runtime-matrix.md).
