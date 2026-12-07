# ADR 0005 — Phân trang metadata revision bằng cursor

> **Historical design record.** ADR này mô tả nền Hydro/adapter cũ và không còn là topology hiện hành. Source of truth hiện tại là ADR 0009, `docs/architecture-current.md` và source tại HEAD.


Trạng thái: accepted cho thiết kế và implementation; Mongo/HTTP acceptance chưa đạt. Ngày: 27/11/2026.

## Bối cảnh

Danh sách 100 revision mới nhất không cho tác giả duyệt lịch sử dài hơn. Offset pagination dễ lặp hoặc bỏ qua bản ghi khi có revision mới chèn ở đầu. Nhiều revision có thể cùng timestamp, nên chỉ sắp xếp `createdAt` không tạo thứ tự duy nhất.

## Quyết định

API trả `{items,pageSize,hasMore,nextCursor}`; mặc định 20, tối đa 100 rows. Thứ tự là `(createdAt DESC, _id DESC)` với simple collation và compound index theo domain/problem/thứ tự này. Server lấy thêm một row để xác định `hasMore`; không trả total hoặc pageCount chưa tính.

Cursor là canonical base64url của version, domain, problem, timestamp ISO và revision UUID, tối đa 1.024 byte. Server validate toàn bộ cấu trúc rồi tự xây range query; cursor không nhận Mongo operators và không cấp quyền. Native visibility/author permission được kiểm lại trên mọi request, kể cả trang sau khi quyền bị thu hồi. Response dùng metadata allowlist riêng, không mang manifest, certificate hay validation-owner state.

UI giữ cursor của những trang đã duyệt để quay lại. Chỉ đổi page/cursor khi response thành công; lỗi giữ rows/vị trí cũ. Refresh thành công trở về đầu. Liên kết revision mở tab mới để giữ form chưa lưu; account invalidation ngăn response đến muộn đưa dữ liệu tác giả trở lại DOM.

## Giới hạn và nghiệm thu còn lại

Traversal không phải snapshot giao dịch. Chèn revision mới phía trước không làm lặp các row đã duyệt; xóa cursor anchor đã thấy không làm hỏng range query. Row chưa thấy bị xóa sẽ không xuất hiện; backdated insertion có thể xuất hiện hoặc nằm ngoài phần đã duyệt. Refresh là cách lấy đầu danh sách mới nhất. Revision timestamps/IDs phải là immutable metadata hợp lệ.

Collection-double tests duyệt 237 revisions với timestamp ties, nhiều page sizes, head inserts, deleted anchor, cursor scope/shape và metadata privacy. Browser fixtures kiểm trước/sau/refresh/error/account switch và form preservation. Cần Mongo compound-index/query evidence, authenticated HTTP permission revocation và hành trình author trên Hydro thật để đóng gate.

Nguồn: [API contracts](../api-contracts.md), [pagination tests](../../tests/backend/revision-pagination.test.ts).
