# Đồng bộ facade HTTP với ADR, cạnh import và truy cập dữ liệu gián tiếp (D8.D / D8.3)

Tài liệu ghi lại kết quả đo lại trên cây trích xuất sạch `HEAD` cho mục D8.D (nghiệm thu D8.3), sau commit `2ea83af` và các commit tích hợp kế tiếp. Bằng chứng canonical nằm tại `infra/release/language-pilot-d8d-evidence-v1.json`, sinh bởi `infra/release/language-pilot-d8d-audit.mjs`; hồi quy tự động nằm tại `tests/infra/language-pilot-d8d.test.mjs`. Audit không đọc `.git` hay thư mục kế hoạch; mọi lệnh chạy trên cây sạch, không dùng cây làm việc có tệp sửa.

## Phạm vi đo

- Runtime được đo là API Node tham chiếu (Node 24), không chạy Spring hay server Spring sống.
- Quét tĩnh toàn bộ mã nguồn trong `apps/`, `packages/` và `workers/` (bỏ `.git`, thư mục kế hoạch, `node_modules`): 313 tệp nguồn; phần dữ liệu runtime quét 152 tệp trong `apps/api/src`.
- Không dùng Mongo sản xuất, Docker, cổng `8888`, mạng ngoài hay sandbox ngoài; không sửa cây làm việc khi audit chạy.

## Lệnh D8.3 và cổng boundaries

| Lệnh | Kết quả đo |
| --- | --- |
| `node --test tests/api/architecture-layers.test.ts tests/infra/service-boundaries.test.mjs tests/infra/folder-layout.test.mjs` | 39 test, 39 đạt, 0 lỗi, 0 hủy, 0 bỏ qua, 0 todo; mã thoát 0 |
| `node infra/scripts/gates/boundaries.mjs` | 753 cạnh import nội bộ trên 313 tệp nguồn; 0 chu trình; 152 module API; 0 module mồ côi; 24 collection mở bởi context, mỗi collection đúng 1 chủ (24 khai báo trong `DATA_OWNERSHIP`); 24 dòng tài liệu kiểm kê khớp; 21 dòng luật khớp 21 luật thực thi; 0 ngoại lệ; mã thoát 0 |

## Facade HTTP đối chiếu ADR, OpenAPI và route snapshot

| Hạng mục | Kết quả đo |
| --- | --- |
| `packages/contracts/fixtures/compat/route-snapshot.json` | 74 operation: 62 canonical + 12 legacy alias; 2 route chỉ bật ở dev (`devOnly`, `devLocalOnly`); 1 route biên ngoài hợp đồng (`* /`); 13 module handler phân biệt (11 controller thuộc context + 2 module transport) đều tồn tại |
| Khai báo route trong 10 tệp `*.routes.ts` | 10 nhóm; 62 mục canonical; 12 legacy alias; 58 đường canonical phân biệt; 12 đường alias phân biệt; tệp khai báo chỉ import kiểu và có 0 điểm truy cập dữ liệu |
| OpenAPI phân tích tĩnh từ 10 module đường dẫn trong 13 tệp | 70 path; 74 operation (42 GET, 32 POST) |
| Đối chiếu route | 0 thiếu, 0 thừa, 0 lệch vai trò giữa catalog và snapshot; 0 lệch giữa OpenAPI và snapshot; 0 lệch meta count; bộ dò route đăng ký trả 75 route (68 nhánh API + 7 route biên, trong đó 6 route biên method-any khớp operation GET và `* /` nằm ngoài hợp đồng); 74/74 operation khớp, 0 route đăng ký thừa |
| Khuôn 9 context | Mỗi context chỉ có `http.ts` ở gốc, đúng 1 dòng mã tái xuất controller cùng nhóm; 4 lớp controller/dto/service/repository đều hiện diện và thực chất; `app.ts` import cả 9 handler qua facade `http.ts` và gắn đủ 9 mục trong `API_ROUTES`; helper cookie của `apps/api/src/contexts/identity/controller/cookie.ts` được import riêng, không nằm trong `API_ROUTES` và không phải handler; 0 điểm mở collection và 0 lệnh truy vấn persistence trong controller; 0 điểm như vậy trong tệp route |

Đối chiếu ADR:

- ADR 0009: bảng luật có 21 dòng khớp đúng 21 luật thực thi; 24 collection khớp 24 dòng `docs/audit/database-inventory.md`; 0 ngoại lệ, 0 mồ côi; tuyên bố 9 handler HTTP được gắn khớp thực tế 9; audit chỉ có 2 operation GET (đọc), có controller và facade `http.ts`; 0 tệp gốc `*-service.ts`/`*-context.ts`. Ảnh chụp trong ADR ghi 152 module API, khớp 152 đo được.
- ADR 0012: mô tả khuôn 9 context khớp cấu trúc đo được; 0 tệp `http.ts` còn chú thích `@deprecated`, không còn xung đột với lựa chọn `http.ts` làm facade đăng ký handler tại ADR 0012 mục 6.
- Tài liệu: `docs/api-contracts.md` đã đồng bộ (không còn câu audit là non-HTTP/không controller và facade gốc `*-service.ts`/`*-context.ts`; thực tế audit có controller và facade `http.ts`, 0 tệp gốc cũ). `docs/architecture-current.md` đã đồng bộ mô tả controller audit. `README.md` đã ghi đúng 152 module API (khớp 152 đo được) nhưng vẫn ghi 20 quy tắc chiều import so với 21 luật thực thi. Khóa meta `catalogGroupsWithLegacyAlias` của route snapshot bằng 12 (số mục alias) trong khi số nhóm thực sự có alias là 7. Còn đúng 2 lệch tài liệu/meta.

## Cạnh import và truy cập dữ liệu gián tiếp

Quét tĩnh 313 tệp nguồn cho 753 cạnh import nội bộ, 0 cạnh cấm và 0 chu trình. Phân bổ truy cập dữ liệu runtime:

| Hạng mục | Kết quả đo |
| --- | --- |
| Mở collection trực tiếp | 34 tổng: 24 trong repository của 9 context (mỗi collection đúng chủ, 0 lệch chủ), 8 trong `apps/api/src/platform/store`, 2 điểm hạ tầng rate-limit trong `apps/api/src/app.ts`; 0 điểm mở ngoài vùng cho phép |
| Lệnh truy vấn persistence | 120 tổng: 118 trong repository context, 2 trong `apps/api/src/platform/http/rate-limit.ts` (hạ tầng rate-limit), 0 vi phạm ngoài vùng cho phép; `apps/api/src/bootstrap/content/problem-seeder.ts` không còn lệnh `updateOne` trực tiếp nào (4 lệnh cũ đã chuyển sang helper dịch vụ gọi repository) |
| Thuộc tính collection công khai | 17 thuộc tính `CollectionLike<any>` trên `apps/api/src/application/codenavi-service.ts`; 0 điểm truy cập runtime ngoài composition root (0 vi phạm) |
| Truy cập gián tiếp hợp lệ | 44 lời gọi `ctx.service.*` trong controller/service, trong đó 0 lời gọi vào thuộc tính collection; 0 cạnh import bị cấm, 0 chu trình; 0 điểm mở collection ngoài vùng cho phép |
| Kết luận | Truy cập collection trực tiếp và gián tiếp đều đạt: 0 vi phạm mở collection, 0 vi phạm truy vấn persistence, 0 vi phạm service collection handle; `dataAccessViolationCount = 0`, `indirectDataAccessConstraintHolds = true` |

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

Các phần đã chứng minh offline trên cây sạch: lệnh D8.3 đạt 39/39 test; cổng boundaries sạch với 753 cạnh/313 tệp/0 chu trình/24 collection đúng chủ/21 luật; 9 context có cấu trúc thật và facade `http.ts` mỏng không còn chú thích `@deprecated`; route snapshot khớp catalog, OpenAPI và bộ dò route đăng ký với 0 lệch; ADR 0009, ADR 0012, `docs/api-contracts.md` và `docs/architecture-current.md` đã đồng bộ; truy cập dữ liệu trực tiếp và gián tiếp đạt 0 vi phạm; đối chứng âm phát hiện đúng mọi mẫu vi phạm kèm lý do.

Mục D8.D vẫn giữ trạng thái mở vì còn đúng hai lệch chưa xử lý, theo tiêu chí `facadeCommentsAndDocsSyncedWithAdr`:

1. `README.md` dòng 86 còn ghi 20 quy tắc chiều import so với 21 luật thực thi trong cổng boundaries (phần số module API 152 đã khớp).
2. Khóa meta `catalogGroupsWithLegacyAlias` trong `packages/contracts/fixtures/compat/route-snapshot.json` bằng 12 (số mục alias) trong khi số nhóm thực sự có alias là 7.

Hai tệp trên không thuộc phạm vi sửa của audit này; audit chỉ đo và ghi bằng chứng trung thực. Quyết định trong evidence: `allProven = false`, `decision = "open"`, `openGaps` gồm 2 mục `facade-adr-sync:readme-import-rule-count-20-vs-21` và `facade-adr-sync:route-snapshot-meta-catalogGroupsWithLegacyAlias-12-is-alias-entries-not-7-groups`.

## Biên giới chưa kiểm chứng

- `NOT_RUN_SPRING_LIVE`: không chạy server Spring hay luồng live Spring; bằng chứng chỉ là API Node tham chiếu.
- `NOT_RUN_EXTERNAL_SANDBOX`: không chạy sandbox chấm mã ngoài.
- `NOT_RUN_CI`: không chạy GitHub Actions từ xa.
- `NOT_RUN_HUMAN_STUDY`: chưa có nghiên cứu người dùng cho các luồng này.
- `PENDING_HUMAN`: chưa có chủ sản phẩm ký xác nhận hai lệch tài liệu/meta còn mở.
- Không dùng Mongo sản xuất, Docker, cổng `8888` hay mạng ngoài; chỉ chạy Node tham chiếu trên cây trích xuất sạch `HEAD`.
