# Đồng bộ facade HTTP với ADR, cạnh import và truy cập dữ liệu gián tiếp (D8.D / D8.3)

Tài liệu ghi lại kết quả đo trên cây trích xuất sạch `HEAD` cho mục D8.D (nghiệm thu D8.3). Bằng chứng canonical nằm tại `infra/release/language-pilot-d8d-evidence-v1.json`, sinh bởi `infra/release/language-pilot-d8d-audit.mjs`; hồi quy tự động nằm tại `tests/infra/language-pilot-d8d.test.mjs`. Audit không đọc `.git` hay thư mục kế hoạch; mọi lệnh chạy trên cây sạch, không dùng cây làm việc có tệp sửa.

## Phạm vi đo

- Runtime được đo là API Node tham chiếu (Node 24), không chạy Spring hay server Spring sống.
- Quét tĩnh toàn bộ mã nguồn trong `apps/`, `packages/` và `workers/` (bỏ `.git`, thư mục kế hoạch, `node_modules`): 312 tệp nguồn; phần dữ liệu runtime quét 152 tệp trong `apps/api/src`.
- Không dùng Mongo sản xuất, Docker, cổng `8888`, mạng ngoài hay sandbox ngoài; không sửa cây làm việc khi audit chạy.

## Lệnh D8.3 và cổng boundaries

| Lệnh | Kết quả đo |
| --- | --- |
| `node --test tests/api/architecture-layers.test.ts tests/infra/service-boundaries.test.mjs tests/infra/folder-layout.test.mjs` | 39 test, 39 đạt, 0 lỗi, 0 hủy, 0 bỏ qua, 0 todo; mã thoát 0 |
| `node infra/scripts/gates/boundaries.mjs` | 746 cạnh import nội bộ trên 312 tệp nguồn; 0 chu trình; 152 module API; 0 module mồ côi; 24 collection mở bởi context, mỗi collection đúng 1 chủ (24 khai báo trong `DATA_OWNERSHIP`); 24 dòng tài liệu kiểm kê khớp; 21 dòng luật khớp 21 luật thực thi; 0 ngoại lệ; mã thoát 0 |

## Facade HTTP đối chiếu ADR, OpenAPI và route snapshot

| Hạng mục | Kết quả đo |
| --- | --- |
| `packages/contracts/fixtures/compat/route-snapshot.json` | 72 operation: 60 canonical + 12 legacy alias; 2 route chỉ bật ở dev (`devOnly`, `devLocalOnly`); 1 route biên ngoài hợp đồng (`* /`); 13 module handler phân biệt (11 controller thuộc context + 2 module transport) đều tồn tại |
| Khai báo route trong 10 tệp `*.routes.ts` | 10 nhóm; 60 mục canonical; 12 legacy alias; 56 đường canonical phân biệt; 12 đường alias phân biệt; tệp khai báo chỉ import kiểu và có 0 điểm truy cập dữ liệu |
| OpenAPI phân tích tĩnh từ 10 module đường dẫn | 68 path; 72 operation (41 GET, 31 POST) |
| Đối chiếu route | 0 thiếu, 0 thừa, 0 lệch vai trò giữa catalog và snapshot; 0 lệch giữa OpenAPI và snapshot; 0 lệch meta count; bộ dò route đăng ký trả 73 route (66 nhánh API + 7 route biên, trong đó 6 route biên method-any khớp operation GET và `* /` nằm ngoài hợp đồng); 72/72 operation khớp, 0 route đăng ký thừa |
| Khuôn 9 context | Mỗi context chỉ có `http.ts` ở gốc, đúng 1 dòng mã tái xuất controller cùng nhóm; 4 lớp controller/dto/service/repository đều hiện diện và thực chất; `app.ts` import cả 9 handler qua facade `http.ts` và gắn đủ 9 mục trong `API_ROUTES`; helper cookie của `apps/api/src/contexts/identity/controller/cookie.ts` được import riêng, không nằm trong `API_ROUTES` và không phải handler; 0 điểm mở collection và 0 lệnh truy vấn persistence trong controller; 0 điểm như vậy trong tệp route |

Đối chiếu ADR:

- ADR 0009: bảng luật có 21 dòng khớp đúng 21 luật thực thi; 24 collection khớp 24 dòng `docs/audit/database-inventory.md`; 0 ngoại lệ, 0 mồ côi; tuyên bố 9 handler HTTP được gắn khớp thực tế 9; audit chỉ có 2 operation GET (đọc), có controller và facade `http.ts`; 0 tệp gốc `*-service.ts`/`*-context.ts`. Lệch: ảnh chụp trong ADR ghi 147 module API so với 152 đo được.
- ADR 0012: mô tả khuôn 9 context khớp cấu trúc đo được; nhưng cả 9 tệp `http.ts` còn chú thích `@deprecated` hướng tới import controller trực tiếp, xung đột với lựa chọn `http.ts` làm facade đăng ký handler tại ADR 0012 mục 6.
- Tài liệu: `docs/api-contracts.md` dòng 11 còn ghi audit là context không HTTP, không có controller và facade gốc `*-service.ts`/`*-context.ts` còn tồn tại — thực tế audit có controller và facade `http.ts`, 0 tệp gốc cũ. `README.md` ghi 20 luật chiều import so với 21 luật thực thi và 115 module API so với 152 module đo được. `docs/architecture-current.md` đã đồng bộ mô tả controller audit. Khóa meta `catalogGroupsWithLegacyAlias` của route snapshot bằng 12 (số mục alias) trong khi số nhóm thực sự có alias là 7.

## Cạnh import và truy cập dữ liệu gián tiếp

Quét tĩnh 312 tệp nguồn cho 746 cạnh import nội bộ, 0 cạnh cấm và 0 chu trình. Phân bổ truy cập dữ liệu runtime:

| Hạng mục | Kết quả đo |
| --- | --- |
| Mở collection trực tiếp | 34 tổng: 24 trong repository của 9 context (mỗi collection đúng chủ, 0 lệch chủ), 8 trong `apps/api/src/platform/store`, 2 điểm hạ tầng rate-limit trong `apps/api/src/app.ts`; 0 điểm mở ngoài vùng cho phép |
| Lệnh truy vấn persistence | 115 tổng: 109 trong repository context, 2 trong `apps/api/src/platform/http/rate-limit.ts` (hạ tầng rate-limit), 4 vi phạm trong `apps/api/src/bootstrap/content/problem-seeder.ts` tại dòng 192, 248, 274, 289 (lệnh `updateOne` qua `revisions` hai lần, `publications` một lần, `problems` một lần) |
| Thuộc tính collection công khai | 17 thuộc tính `CollectionLike<any>` trên `apps/api/src/application/codenavi-service.ts`; 4 điểm truy cập runtime ngoài composition root, tất cả ở seeder |
| Truy cập gián tiếp hợp lệ | 53 lời gọi `ctx.service.*` trong controller/service, trong đó 0 lời gọi vào thuộc tính collection; 18 cạnh import service sang repository cùng nhóm; 0 cạnh controller sang repository, 0 cạnh DTO sang service, 0 cạnh chéo context |
| Kết luận | Truy cập collection trực tiếp ngoài vùng cho phép bằng 0; nhưng ràng buộc truy cập dữ liệu gián tiếp chưa đạt vì 4 lệnh ghi của seeder vòng qua repository |

### Đối chứng âm trong bộ nhớ

Hàm thuần `scanSourceGraph` trong `infra/release/language-pilot-d8d-audit.mjs` nhận bản đồ tệp nguồn trong bộ nhớ và áp đúng luật biên ADR 0009, bộ dò chu trình và luật truy cập dữ liệu. Bộ đối chứng có 14 ca (13 ca âm và 1 ca đối chứng hợp lệ), tất cả đều đạt:

| Mẫu vi phạm | Lý do phát hiện |
| --- | --- |
| Controller context import repository cùng nhóm | `context-controller-no-persistence` |
| DTO import service cùng nhóm | `context-dto-pure` |
| Service import controller cùng nhóm | `context-service-no-edge` |
| Repository import service cùng nhóm | `context-repository-no-use-case` |
| Service context này import service context khác | `context-no-siblings` |
| Service import transport contract | `transport-via-http` |
| Bootstrap import transport | `bootstrap-no-transport` |
| Platform import context | `platform-leaf` |
| Hai module service import vòng nhau | `[import-cycle]` (1 chu trình) |
| Service mở collection trực tiếp | `collection-open-outside-allowed-zone` |
| Repository catalog mở collection `records` của submission | `foreign-collection-open` (chủ mong đợi `submission`, context thực tế `catalog`) |
| Seeder gọi `service.revisions.updateOne` | `persistence-query-outside-allowed-zone` và `service-collection-handle-access` |
| Controller gọi `ctx.service.records.findOne` | `service-collection-handle-access` và `persistence-query-outside-allowed-zone` |
| Đối chứng hợp lệ: facade `http.ts` tái xuất controller, controller gọi `ctx.service` hợp lệ, service import repository, repository mở đúng collection `problems` của catalog | 0 vi phạm, 0 chu trình; 1 điểm mở collection hợp lệ; 1 lời gọi `ctx.service` hợp lệ |

## Kết luận D8.D

Các phần đã chứng minh offline trên cây sạch: lệnh D8.3 đạt 39/39 test; cổng boundaries sạch với 746 cạnh/312 tệp/0 chu trình/24 collection đúng chủ/21 luật; 9 context có cấu trúc thật và facade `http.ts` mỏng; route snapshot khớp catalog, OpenAPI và bộ dò route đăng ký với 0 lệch; đối chứng âm phát hiện đúng mọi mẫu vi phạm kèm lý do.

Mục D8.D vẫn giữ trạng thái mở vì hai nhóm điều kiện chưa đạt:

1. Facade HTTP, chú thích mã và tài liệu chưa đồng bộ với ADR: 9/9 tệp `http.ts` còn chú thích `@deprecated`; `docs/api-contracts.md` dòng 11 còn mô tả cũ (audit không có controller, facade gốc `*-service.ts`/`*-context.ts`); `README.md` và ảnh chụp ADR 0009 lệch số liệu; khóa meta `catalogGroupsWithLegacyAlias` của route snapshot đặt tên lệch nghĩa.
2. Ràng buộc truy cập dữ liệu gián tiếp chưa đạt: `apps/api/src/bootstrap/content/problem-seeder.ts` còn 4 lệnh `updateOne` qua 17 thuộc tính collection công khai của `apps/api/src/application/codenavi-service.ts`, vòng qua repository; phần chuyển ghi seeder và thu hẹp hợp đồng dịch vụ thuộc mục D8.C đang mở.

## Biên giới chưa kiểm chứng

- `NOT_RUN_SPRING_LIVE`: không chạy server Spring hay luồng live Spring; bằng chứng chỉ là API Node tham chiếu.
- `NOT_RUN_EXTERNAL_SANDBOX`: không chạy sandbox chấm mã ngoài.
- `NOT_RUN_CI`: không chạy GitHub Actions từ xa.
- `NOT_RUN_HUMAN_STUDY`: chưa có nghiên cứu người dùng cho các luồng này.
- `PENDING_HUMAN`: chưa có chủ sản phẩm ký xác nhận các lỗi lệch tài liệu/chú thích và phần D8.C còn mở.
- Không dùng Mongo sản xuất, Docker, cổng `8888` hay mạng ngoài; chỉ chạy Node tham chiếu trên cây trích xuất sạch `HEAD`.
