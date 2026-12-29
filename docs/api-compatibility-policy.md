# Chính sách tương thích API v1 và tiến hóa hợp đồng (Phase 22 · TC-22)

Tài liệu này chốt quy tắc wire serialization, ma trận tương thích hai thế hệ client (`web-legacy` và `client-next`/Android), điều kiện gỡ legacy alias dựa trên số client còn dùng, cách tách dev routes và ranh giới không đổi (non-goals) khi chuyển sang Spring ở v1. Đặc tả nguồn: Phase 22 và Phase 09 trong `plans/261226-1624-codenavi-judge-roadmap/plan.md` (plan cục bộ gitignored); ranh giới module tham chiếu [ADR 0009](./adr/0009-modular-monolith-service-boundaries.md) và phân trang keyset tham chiếu [ADR 0005](./adr/0005-revision-cursor-pagination.md).

Mọi con số và trạng thái bên dưới được **đo trực tiếp** từ builder OpenAPI, bộ kiểm kê route từ source controller và server HTTP thật chạy trên cổng ngẫu nhiên (`port: 0`) tại thờigian thực thi kiểm thử — không bê số liệu cũ và không bịa số traffic production.

## 1. Nguồn chân lý, bằng chứng và tái lập snapshot

| Thành phần | Vai trò | Đường dẫn |
| --- | --- | --- |
| OpenAPI builder | Tài liệu OpenAPI 3.1.0 trực tiếp (`buildOpenApiDocument()`) | `apps/api/src/transport/openapi/index.ts` (facade `apps/api/src/transport/openapi.ts`) |
| Route catalog | Catalog nhóm domain phục vụ tại `/codenavi/api/v1/system/routes` kèm `legacyAlias` | `apps/api/src/transport/routes/index.ts` |
| Route inventory | Quét nhánh `method === ... && path === ...` / bảng regex trong controller, router và edge | `tests/api/route-inventory.ts` |
| Auth/CSRF middleware | Quy tắc POST cần đăng nhập (`PUBLIC_POST_PATHS`) và mã lỗi quyền | `apps/api/src/transport/middleware/auth-guard.ts` |
| Snapshot route | Danh mục 72 operations kèm alias, quyền, DTO/status, null/absent, phân trang, cache, rate-limit, module Spring, test hiện có | `packages/contracts/fixtures/compat/route-snapshot.json` |
| Snapshot OpenAPI prod client | Hình chiếu OpenAPI v1 cho client production (đã lọc 2 dev routes), khóa ổn định thứ tự khóa | `packages/contracts/fixtures/compat/openapi-v1-prod-snapshot.json` |
| Bộ mẫu TC-22 | 4 case × 2 client giả cùng bảng alias và kết quả duyệt | `packages/contracts/fixtures/compat/tc22-cases.json` |
| Bộ mẫu codec | Biên int64, null vs absent, enum bảo mật, error envelope & `retryable` | `packages/contracts/fixtures/compat/wire-codecs.json` |
| Client giả độc lập | Hai bộ giải mã viết riêng, không import serializer/DTO phía server | `tests/contracts/compat-decoders.mjs` |
| Test TC-22 | Parity trực tiếp, probe prod/dev thật, 2×4, int64, null/absent, mutation | `tests/contracts/api-evolution-tc22.test.mjs` |
| Bộ sinh snapshot | Hàm thuần `buildCompatArtifacts()` + CLI ghi JSON sắp xếp khóa đệ quy, không chứa timestamp động | `tests/contracts/generate-compat-snapshot.mjs` |

Tái sinh bốn tệp fixture sau khi có một thay đổi route **được duyệt**:

```sh
node tests/contracts/generate-compat-snapshot.mjs
```

Đích hợp đồng OpenAPI YAML dự kiến của Phase 09 (đường dẫn chính xác nêu trong khối trích dẫn ngay dưới đây) **chưa tồn tại tại working tree hiện tại**, nên chưa được dùng làm oracle:

> Đích Phase 09 (chưa tạo tại thờigian kiểm kê): `packages/contracts/openapi/codenavi-v1.yaml` và `packages/contracts/judging/job-v1.schema.json`. Khi Phase 09 tạo các tệp này, phải sinh chúng từ cùng builder và đối chiếu ngược với `route-snapshot.json`, không duy trì một danh mục viết tay thứ hai.

## 2. Số đo trực tiếp và đối chiếu bộ đếm

### 2.1 Kết quả đo và giải thích con số

| Chỉ số | Đo trực tiếp | Mốc plan | Khớp? | Giải thích cấu trúc |
| --- | ---: | ---: | --- | --- |
| OpenAPI `paths` | 68 | 68 | Khớp | 56 canonical paths + 12 alias paths (các cặp path khác nhau sau chuẩn hóa `:param`/`{param}`) |
| OpenAPI operations | 72 | 72 | Khớp | 60 canonical operations + 12 `legacyAlias` operations |
| Canonical operations | 60 | 60 | Khớp | Khớp 60 phần tử `endpoints` trong 10 nhóm của `API_ROUTE_CATALOG`; **gồm 2 dev operations** |
| `legacyAlias` operations | 12 | 12 | Khớp | 12 khai báo `legacyAlias` trong catalog; 9 nằm dưới `/codenavi/api/v1` và 3 nằm ở edge root (`/healthz`, `/readyz`, `/metrics`) |
| API branches trong route inventory | 66 | 66 | Khớp | 64 nhánh trong context controllers + 2 nhánh middleware router (`GET /openapi.json`, `GET /system/routes`); bao gồm 2 nhánh `devLocalOnly` |
| Edge routes trong route inventory | 7 | 7 | Khớp | Method wildcard `*`; gồm `* /` redirect (`nonContract`, không có trong OpenAPI) + 6 đường dẫn probe hệ thống được khai báo `GET` |
| Non-dev production client OpenAPI | 66 paths / 70 ops | — | Hình chiếu v1 | 68 − 2 path dev = 66 path; 72 − 2 op dev = 70 op (58 canonical non-dev + 12 alias) |

Đối chiếu hai chiều (OpenAPI ↔ router): **72/72** operation được khai báo trong OpenAPI đều khớp một nhánh đang mount (hoặc edge wildcard `*`), và **mọi** nhánh mount ngoài `* /` đều được mô tả trong OpenAPI. `* /` trả `302` với `Location: /codenavi` và cố tình nằm ngoài hợp đồng API. Không có drift so với 60/12/72/68/66/7: điểm dễ nhầm duy nhất là **60 canonical operations đã bao gồm 2 dev operations**, còn 56 chứ không phải 60 là số *path canonical khác nhau* vì các cặp method chia sẻ chung path (chẳng hạn `GET`/`POST` trên `/contests` và `/authoring/.../revisions`).

### 2.2 Danh sách 12 legacy alias đang phục vụ

Lưu ý thuật ngữ: trong `API_ROUTE_CATALOG`, trường `path` là **đường dẫn canonical** và trường `legacyAlias` là **đường dẫn cũ giữ tương thích**. Một số chuỗi `summary` trong OpenAPI viết ngược nghĩa chữ "(canonical alias of ...)" (ví dụ `GET /codenavi/api/v1/auth/session` ghi "canonical alias of /session"); snapshot Phase 22 phân loại `legacyAlias: true` dựa trên quan hệ `legacyAlias` của catalog, không dựa vào cụm từ summary để tránh đảo chiều alias.

| Method | Legacy alias (đường cũ) | Canonical path (đường chuẩn) | Module Spring đích | `publicStatus` |
| --- | --- | --- | --- | --- |
| GET | `/codenavi/api/v1/admin/audit` | `/codenavi/api/v1/admin/audit/logs` | `audit` | `staff` |
| GET | `/codenavi/api/v1/admin/operations` | `/codenavi/api/v1/admin/judging/operations` | `judging` | `staff` |
| GET | `/codenavi/api/v1/capabilities` | `/codenavi/api/v1/judging/capabilities` | `judging` | `public` |
| GET | `/codenavi/api/v1/leaderboard` | `/codenavi/api/v1/leaderboard/practice` | `leaderboard` | `public` |
| GET | `/codenavi/api/v1/problems` | `/codenavi/api/v1/catalog/problems` | `catalog` | `public` |
| GET | `/codenavi/api/v1/problems/{pid}` | `/codenavi/api/v1/catalog/problems/{problemId}` | `catalog` | `public` |
| POST | `/codenavi/api/v1/problems/{pid}/bookmark` | `/codenavi/api/v1/catalog/problems/{problemId}/bookmark` | `catalog` | `authenticated` |
| POST | `/codenavi/api/v1/runs` | `/codenavi/api/v1/submissions/runs` | `submission` | `authenticated` |
| GET | `/codenavi/api/v1/session` | `/codenavi/api/v1/auth/session` | `identity` | `public` |
| GET | `/healthz` | `/system/health` | `platform` | `public` |
| GET | `/metrics` | `/system/metrics` | `platform` | `staff` (Bearer `metricsBearer`) |
| GET | `/readyz` | `/system/ready` | `platform` | `public` |

Kiểm thử live trên cùng session cookie xác nhận alias và canonical trả cùng status và cùng JSON body (trừ trường thờigian tạo phản hồi `generatedAt` tính theo từng request trên leaderboard, vẫn đúng định dạng ISO-8601 UTC); trên POST cần đăng nhập như `/runs`, guest gọi alias và canonical cùng nhận `401 AUTHENTICATION_REQUIRED`. Khi bind path param từ alias sang canonical (`{pid}` → `{problemId}`), giá trị segment được bind **theo vị trí** (vị trí segment động thứ `k` sang tham số động thứ `k`), không theo trùng tên biến.

### 2.3 Hai dev routes và trạng thái schema production thực tế

Hai dev routes chính xác là:

- `GET /codenavi/api/v1/dev/outbox` (`apps/api/src/contexts/identity/controller/admin-user-controller.ts`)
- `POST /codenavi/api/v1/dev/role` (`apps/api/src/contexts/identity/controller/admin-user-controller.ts`)

Trạng thái được kiểm chứng bằng cả source inventory lẫn HTTP sống:

1. **Đánh dấu dev-only:** `discoverRouteInventory()` đặt `devLocalOnly: true` cho đúng hai nhánh này (phát hiện guard `if (!ctx.devLocal) domain.fail('ROUTE_NOT_FOUND', 404)` trong cùng block nhánh). Snapshot ghi `publicStatus: "dev-only"`, `devOnly: true`, `excludedFromProdClientSchema: true`.
2. **Runtime production fail-closed:** trên app `devLocal: false`, `GET /dev/outbox` trả `404` với `error.code = "ROUTE_NOT_FOUND"`; `POST /dev/role` với cookie + `X-CodeNavi-CSRF` + `Origin` hợp lệ cũng trả `404 ROUTE_NOT_FOUND`. Nếu gửi `POST /dev/role` thiếu CSRF thì middleware CSRF chạy trước vòng route handler và trả `403 CSRF` — đây là thứ tự pipeline có chủ đích (`createViewPermissionMiddleware` → `openApiMiddleware` → `createPostAuthMiddleware` → `createCsrfGuardMiddleware` → controller routes).
3. **Sự thật về tài liệu OpenAPI tĩnh hiện tại (không tô hồng):** `buildOpenApiDocument()` là hàm **không nhận tham số `devLocal`**; vì vậy `paths` tĩnh và endpoint sống `GET /codenavi/api/v1/openapi.json` trên production **hiện vẫn có** 2 đường dẫn `/dev/*`, kèm `summary` ghi chú `(404 outside devLocal)` và khai báo response `404`. Vì Phase 22 ràng buộc không sửa file nguồn hiện hữu, bộ kiểm thử khóa rõ cả hai sự thật: (a) schema tĩnh hôm nay có 68 path/72 op gồm 2 mục dev được mô tả kèm 404; và (b) **hình chiếu OpenAPI cho client production** tại `openapi-v1-prod-snapshot.json` loại hoàn toàn 2 path dev, chỉ còn 66 path/70 op và test xác nhận hai path này vắng mặt khỏi hình chiếu đó đồng thờibị 404 trên prod runtime.

Đề xuất cho chủ sở hữu file OpenAPI ở bước kế tiếp (ngoài phạm vi ghi của Phase 22): tách `devPaths` ra khỏi `identityPaths` production mặc định hoặc cho `buildOpenApiDocument({ includeDev = false })`, rồi mới cập nhật pins `68/72` → `66/70` trong `tests/api/openapi-contract.test.ts` một cách có review. Trong mọi trường hợp client release (web production, Android) **không được** sinh endpoint dev từ hình chiếu production và không được gọi `/dev/*` trên production.

### 2.4 Các khoảng lệch tài liệu OpenAPI phụ phát hiện khi kiểm kê

Ghi nhận để Phase 09 xử lý tập trung, không sửa ngầm trong Phase 22:

- `GET /codenavi/api/v1/authoring/problems/{pid}/revisions` thực tế nhận query `cursor` và `pageSize` (`revisionQueryDto` → `parseRevisionPage`), nhưng mảng `parameters` trong OpenAPI mới chỉ có `pid` path param. Snapshot lưu cả hai lớp thông tin và đánh dấu `pagination.style = "keyset-cursor"`.
- Nhiều status lỗi do middleware thật phát sinh chưa nằm hết trong `responses` OpenAPI (ví dụ `401 AUTHENTICATION_REQUIRED` do `createPostAuthMiddleware`/`requireSignedIn` trên các route chưa khai báo `401`, `403 CSRF`/`ORIGIN_REQUIRED`/`ORIGIN_MISMATCH`, `413 PAYLOAD_TOO_LARGE`, `415 JSON_REQUIRED`). Snapshot ghi riêng `errorStatusCodes` (theo OpenAPI) và `enforcedUndocumentedErrorStatusCodes` (suy từ middleware/source branch) để client Spring/Kotlin không ngạc nhiên khi gặp status ngoài danh sách.
- `ErrorEnvelope` trong `apps/api/src/transport/openapi/components.ts` mới đặt `required: ["code"]` trong khi contract sống bắt buộc cả `requestId` bên trong `error` và header `X-Request-Id` khớp nhau (`openapi-contract.test.ts`). Hợp đồng Spring phải siết `required: ["code", "requestId"]`.

## 3. Quy tắc wire serialization bắt buộc cho v1

### 3.1 Additive-only và phân biệt thay đổi cộng thêm với đổi nghĩa

Trong phạm vi `/codenavi/api/v1` (và các đường dẫn edge đã khai báo):

- **Được phép (cộng thêm):** thêm trường **tùy chọn** mới trong response object; thêm giá trị enum **chỉ** cho các trường enum thuộc nhóm có fallback an toàn đã khai báo; thêm query parameter tùy chọn mới có mặc định giữ hành vi cũ; thêm response header mới (không thay đổi hành vi cache/security đã chốt); thêm error code mới cho trường hợp lỗi mới (client phải xử lý được mã lạ theo mục 3.5).
- **Bị cấm trên v1 (đổi nghĩa / phá tương thích):** xóa hoặc đổi tên bất kỳ trường bắt buộc nào; đổi kiểu (`integer` ↔ `string`, object ↔ scalar, boolean ↔ `0/1`); chuyển trường non-nullable sang nullable hoặc chuyển ngược lại; đổi nghĩa `null` ↔ `absent` trên một field đã tồn tại; thu hẹp `maxLength`, `maximum` hoặc pattern khiến request từng hợp lệ của client cũ bị từ chối; nới `minimum`/`maxLength` response làm vỡ invariant phía client; thay đổi mã HTTP thành công (ví dụ `200` → `201`, `202` → `200`); đổi `pagination.style` hoặc đổi thứ tự sort mặc định; thay format `recordId` mà phá regex giải mã của client cũ; gỡ alias khi chưa đạt mục 4.
- **Serializer cho bản cũ:** giữ serializer/projection phục vụ contract v1 đang mở tới khi bản đó hết thởi hạn hỗ trợ theo quy trình escalation (mục 6). Không sửa chung một DTO serializer dùng chung cho hai phiên bản hợp đồng nếu thay đổi làm đổi hình dạng bản cũ — tách projection hoặc mapper riêng cho phiên bản mới.

### 3.2 `int64` và số nguyên lớn (`> 2^53 − 1`)

**Quy tắc bắt buộc:** mọi giá trị `int64` (bao gồm khóa `BIGINT` của PostgreSQL khi lộ ra ngoài, sequence, counter hoặc timestamp đơn vị nhỏ vượt `2^53 − 1`) **không bao giờ** được truyền dưới dạng JS JSON float number trần. Trên HTTP JSON v1, biểu diễn chuẩn là **chuỗi thập phân** (decimal string):

- Pattern: `^-?(?:0|[1-9][0-9]*)$`, độ dài tối đa 20 ký tự chữ số (không tính dấu `-`).
- Miền giá trị: `[-9223372036854775808, 9223372036854775807]` (`[-2^63, 2^63 − 1]`).
- Cấm chuỗi `"-0"`, leading zero (`"01"`), dấu `+` (`"+42"`), khoảng trắng đầu/cuối, số thực (`"1.0"`) hay scientific notation (`"1e3"`). Số `0` chỉ có một mã hóa hợp lệ: `"0"`.
- Cả hai client giả từ chối **mọi** JSON number trần tại trường khai báo `int64` (kể cả số nhỏ như `42`) bằng mã lỗi client ổn định `INT64_STRING_REQUIRED` để ép hình thức wire nhất quán giữa Java/Kotlin, JS và Go/Python. Chuỗi sai pattern trả `INVALID_INT64_ENCODING`, chuỗi đúng pattern nhưng vượt miền `int64` trả `INT64_OUT_OF_RANGE` (mã lỗi phía client; khi server từ chối request body vi phạm, server trả HTTP `400` kèm mã lỗi domain ổn định như `INVALID_INT64` — không để rơi thành `500`).

Bằng chứng từ chính codebase hiện tại:

- `JSON.parse('{"value":9007199254740993}')` cho `9007199254740992` và `BigInt(parsed.value) !== 9007199254740993n` — mất chính xác xảy ra **ngay tại lúc `JSON.parse`**, trước cả khi giải mã DTO.
- Serializer `apiJson`/`canonicalJson` (`apps/api/src/domain/validation/primitives.cjs`, `packages/contracts/index.cjs`) **ném lỗi `INVALID_JSON` nếu gặp `BigInt` trực tiếp**, đồng thờigặp float đã làm tròn `9007199254740993` chỉ ghi ra `9007199254740992`. Vì vậy tầng mapper server bắt buộc đổi `Long`/`BigInt` → chuỗi thập phân trước khi truyền vào `sendJson`/`apiJson` (trên Spring Jackson: `ToStringSerializer` cho kiểu `Long` khai báo là int64 trên wire, hoặc value class chuỗi; tuyệt đối không để Jackson tự ghi `Long` thành JSON number).
- Codec tagged sẵn có `{ "$int64": "<decimal>" }` tại `packages/judge-algorithm/src/codec.ts` (kiểm tra `v.$int64 !== '-0'`, regex và miền `INT64_MIN..INT64_MAX`) là quy ước của **typed value codec trong máy chấm** (input/output kiểu `int64` giữa runner và judge), không phải JSON object HTTP thông thường. Trong HTTP API v1 ta chốt dùng **decimal string** cho mọi trường `int64` mới và không trộn lẫn hai hình thức trên cùng một field; codec tagged `$int64` vẫn được kiểm thử round-trip bằng `BigInt` trong bộ test để bảo đảm ranh giới judge không nhầm với HTTP.
- **`0`, `-0` và float `-0`:** với float64/canonical JSON, `-0` là giá trị phân biệt được (`canonicalJson({value: -0})` cho `-0.0`, khác `0`); `Object.is(-0, 0)` là `false`. Với `int64` (miền số nguyên không có dấu âm-không), `"-0"` bị từ chối và mọi giá trị không `BigInt` hợp lệ đều bị chặn, nên `0` chỉ round-trip qua `BigInt` mà không phát sinh `-0n` (bản thân `BigInt` không tồn tại `-0n`).

Các trường ID khác giữ kiểu hiện tại, không tự ép chuỗi ↔ số trên client: `problemId` là JSON integer (`Number.isSafeInteger`, `>= 1`); `revisionId` là chuỗi (UUID hex hiện tại, đích `UUIDv7` vẫn là chuỗi); `recordId` là chuỗi. Bộ giải mã TC-22 từ chối `problemId: "1"` bằng `INVALID_FIELD_TYPE` thay vì âm thầm `Number("1")`. **Bẫy định dạng ID chuỗi khi lên Spring:** đổi nội dung chuỗi `recordId` từ 24-hex (`ObjectId`) sang UUIDv7 là thay đổi tương thích nếu client cũ validate regex 24-hex; trước khi đổi format chuỗi ID phải kiểm chứng client giả sinh từ regex/DTO thực của web và Android, và nếu client cũ có ràng buộc 24-hex thì phải giữ alias serializer cũ hoặc mở version mới.

### 3.3 `null` (explicit null) khác `absent` (thiếu key)

`absent` và `null` là hai trạng thái khác nhau trên wire JSON. Kiểm tra sự hiện diện bằng `Object.hasOwn(obj, key)` (JavaScript) hoặc kiểm tra key trong object node / wrapper presence tường minh (Kotlin/Java); **không** dùng `obj.key !== undefined` hay kiểm tra truthiness vì chúng gộp giá trị falsy và làm mất ranh giới key-vắng với key-có-giá-trị-rỗng.

| Field / tình huống thật (hoặc fixture TC-22) | `absent` (thiếu key / tham số vắng) | `null` tường minh | Nguồn kiểm chứng |
| --- | --- | --- | --- |
| `user` trong session response (`GET /session`, `GET /auth/session`) | **Lỗi hợp đồng** — key bắt buộc phải có mặt | Hợp lệ: phiên đang là guest chưa đăng nhập; object `{id, name}` khi đã đăng nhập | `sessionPayloadDto` (`apps/api/src/contexts/identity/dto/identity-dto.ts`); probe guest live trả `user: null` |
| `role`, `devLocal` trong session response | Trạng thái chuẩn của response session production | Không áp dụng (không phải field nullable ở chế độ thường) | Chỉ thêm bởi `sessionPayloadDto(session, true)` ở nhánh dev-local; server thường omit hoàn toàn, client cũ bỏ qua khi có thêm |
| `bestStars` (fixture `ProblemSummary` TC-22, khớp field `bestStars` của catalog item thật) | **Lỗi hợp đồng**: từ chối `MISSING_REQUIRED_FIELD` field `bestStars` | Hợp lệ: chưa có sao / không áp dụng; client giữ `bestStars = null` | Item catalog sống có `"bestStars": null`; fixture `wire-codecs.json` |
| `nextCursor` trong trang revision keyset | Không được vắng — response luôn có key này | Hợp lệ và bắt buộc khi `hasMore === false`: không còn trang kế | `listRevisions` trong `apps/api/src/contexts/authoring/service/authoring-context.ts` |
| `cursor` trong query `GET .../revisions` | Trang đầu tiên (`before: null` phía server) | **Bị từ chối** `INVALID_REVISION_CURSOR` (chuỗi rỗng `""` cũng bị từ chối) | `parseRevisionPage` trong `apps/api/src/domain/validation/primitives.cjs` — test cross-check trực tiếp hàm server này |
| `publishedAt`, `archivedAt` trong metadata item revision | Vắng (`absent`) khi giá trị chưa tồn tại (`undefined` được omit) | Không gửi `null` thay cho vắng ở serializer này | `...(publishedAt !== undefined ? { publishedAt } : {})` trong `authoring-context.ts` |
| `reviewNote` (trường optional-non-nullable trong fixture TC-22) | Hợp lệ = client không gửi/không nhận ghi chú; **output giải mã cũng không có key `reviewNote`** | **Lỗi kiểu**: từ chối `INVALID_FIELD_TYPE` field `reviewNote` (non-nullable nên khi có mặt phải là string) | Bộ mẫu `wire-codecs.json`, kiểm thử `Object.hasOwn` đầu ra |

Ràng buộc serializer phía server: `canonicalJson` ném `INVALID_JSON` nếu object chứa thuộc tính `undefined`, vì vậy server phải **chủ động chọn** giữa hai nhánh — omit key (`{ ...(cond ? { field } : {}) }`) hoặc đặt `null` tường minh — và không bao giờ để `undefined` rơi vào `apiJson`. Ở phía client Android/Spring khi dùng kotlinx.serialization hoặc Jackson: mặc định `JsonNullable`/`Optional` thuần túy hoặc cấu hình `explicitNulls` mặc định của Kotlin dễ gộp thiếu key và `null` về cùng một giá trị `null` của `T?`; các field thuộc bảng trên phải dùng kiểu bao bọc phân biệt presence (ví dụ sealed `Absent` / `PresentNull` / `PresentValue` hoặc kiểm tra `JsonObject` trước khi decode typed) ở những field mà `absent` và `null` mang nghĩa khác nhau.

### 3.4 Enum lạ tại client và type mismatch

Áp dụng **một chính sách thống nhất** cho cả `web-legacy` lẫn `client-next` (để không sinh hai hành vi khác nhau trên cùng dữ liệu):

| Nhóm field | Ví dụ | Khi nhận chuỗi enum lạ (hợp lệ kiểu string, chưa biết giá trị) | Khi sai kiểu JSON (`null`, number, object thay vì string) |
| --- | --- | --- | --- |
| Enum hiển thị / trạng thái tiến trình (fallback-safe) | `mode` (`EXECUTION_MODES`), `difficulty`, nhãn trạng thái hiển thị | **Fallback an toàn:** giá trị chuẩn hóa đặt thành `'unknown'`, giữ nguyên chuỗi thô trong `<field>Raw` (ví dụ `modeRaw`) và bật cờ `enumDegraded: true`. Tuyệt đối không crash parser và không map bừa sang một enum cũ (không đoán `WA` hay `failed`). UI hiển thị nhãn trung tính "Trạng thái mới" kèm khả năng tra cứu lại sau. | Từ chối với mã lỗi client `INVALID_FIELD_TYPE` kèm `field` — không đưa vào fallback enum vì payload vi phạm kiểu |
| Enum bảo mật / thực thi / quyền hạn (fail-closed) | `runtimeId` (chọn compiler/sandbox), mã hành động quyền, enum quyết định cấp quyền | **Fail-closed:** từ chối với `UNKNOWN_ENUM_VALUE` kèm `field` (`runtimeId` lạ → `UNKNOWN_ENUM_VALUE` field `runtimeId`). Không bao giờ chọn một runtime mặc định thay thế vì có thể thay đổi cách thực thi mã. | Từ chối `INVALID_FIELD_TYPE` field tương ứng |

Lưu ý thực thi trên Android/Kotlin: không dùng `enumValueOf(raw)` hay `valueOf(raw)` trực tiếp trên chuỗi từ mạng cho các trường fallback-safe, vì chúng ném `IllegalArgumentException` làm crash coroutine/parser; phải parse từ `String` qua hàm `fromWireOrUnknown(raw)` hoặc custom serializer trả về hằng `UNKNOWN` kèm raw string. Enum input phía server (request body như `AdminUserStatusRequest.status` chỉ nhận `active|suspended`) vẫn bị server từ chối khi client gửi enum lạ (`400` mã lỗi validation ổn định); quy tắc fallback ở mục này là **client nhận response**, không nới lỏng validation đầu vào server.

### 3.5 Mã lỗi ổn định, `requestId` và phân loại `retryable`

**Envelope trên wire thật hôm nay** (đã kiểm chứng live và bởi `tests/api/openapi-contract.test.ts`):

```json
{
  "error": {
    "code": "ROUTE_NOT_FOUND",
    "requestId": "1f5b370b6e755ccf"
  }
}
```

- HTTP status giữ ngữ nghĩa hiện tại (`400`, `401`, `403`, `404`, `409`, `413`, `415`, `422`, `429`, `500`, `503` tùy route; danh sách status từng route nằm trong snapshot). `sendJson` trả `Content-Type: application/json; charset=utf-8`.
- `error.code` là mã dịch thuật ổn định khớp `^[A-Z0-9_]{1,64}$`, **không phải câu chữ tiếng Việt/Anh để client parse bằng chuỗi**. Response lỗi không chứa stack trace, tên class exception hay message nội bộ (`INTERNAL_ERROR` cho mọi lỗi 500 không lộ chi tiết).
- `error.requestId` luôn là chuỗi khớp `^[A-Za-z0-9._-]{8,64}$` và bằng giá trị header phản hồi `X-Request-Id`. Khi client gửi header `X-Request-Id` hợp lệ trong pattern trên, server echo nguyên giá trị (`resolveRequestId`); khi thiếu hoặc sai pattern, server tự sinh chuỗi 16 ký tự hex. Client Android/web nên ghi `requestId` vào log lỗi phía thiết bị (không ghi token/password trong cùng log) để đối chiếu sự cố.
- **Client nhận `error.code` lạ** nhưng đúng pattern: không crash và không bỏ qua lỗi; hiển thị thông báo lỗi chung của ứng dụng kèm mã `requestId` (tra cứu bản dịch nếu biết mã, fallback chuỗi chung nếu mã chưa có bản dịch), mặc định **không retry**.
- **`requestId` và `idempotencyKey` có hai nhiệm vụ khác nhau:** mỗi lần gửi HTTP (kể cả lần retry) nên mang một `requestId` mới để truy vết từng lần thử; trong khi `idempotencyKey` trong body của Run/Submit (`8..128` ký tự theo route) phải **giữ nguyên** giữa các lần retry cùng một ý định nộp bài để server khử trùng lặp.

**Trạng thái `retryable` hôm nay và quy tắc phân loại chuẩn:** hiện tại `apps/api/src` **không** phát trường `retryable` trong error envelope (OpenAPI `ErrorEnvelope` chỉ có `code` và `requestId`). Vì vậy chính sách v1 chốt `retryable` là **phân loại xác định phía client** theo cặp `(httpStatus, error.code)` và tính an toàn của request, giúp cả hai thế hệ client cho cùng một kết quả ngay hôm nay:

| `error.code` (với status tương ứng) | `GET` / `HEAD` / `OPTIONS` (safe method) | `POST` có `idempotencyKey` hợp lệ (≥ 8 ký tự) | `POST` không có `idempotencyKey` |
| --- | --- | --- | --- |
| `RATE_LIMITED` (429), `QUEUE_OVERLOADED` (429) | `retryable: true` | `retryable: true` | `retryable: false` (không tự retry mù quáng request POST không khử trùng lặp) |
| `STORE_NOT_READY` (503), `CAPABILITIES_EMPTY` (503), `QUEUE_OVERLOADED` (503) | `retryable: true` | `retryable: true` | `retryable: false` |
| `USER_QUEUE_QUOTA_EXCEEDED` (429), `GAME_DAILY_RUN_QUOTA` (429) | `retryable: false` (đã chạm hạn mức định kỳ, retry ngay không có tác dụng) | `retryable: false` | `retryable: false` |
| Mọi mã `4xx` validation/auth/CSRF/quyền còn lại (`AUTHENTICATION_REQUIRED`, `PERMISSION_DENIED`, `CSRF`, `INVALID_JSON`, `INVALID_PROBLEM_ID`, …) | `retryable: false` | `retryable: false` | `retryable: false` |
| `INTERNAL_ERROR` (500) và các lỗi `5xx` chưa liệt kê ở trên | `retryable: false` mặc định bảo thủ (chỉ retry sau hành động ngưới dùng xác nhận) | `retryable: false` mặc định bảo thủ | `retryable: false` |

Khi `retryable: true`, client dùng exponential backoff có jitter (ví dụ nền 500 ms nhân đôi tối đa 4 lần, trần 10 s, giới hạn tối đa 3 lần thử tự động) và tôn trọng header `Retry-After` nếu server gửi kèm. Gap hiện tại: `rate-limit.ts`/`response.ts` chưa ghi `Retry-After` trên phản hồi 429 — bổ sung header này sau là thay đổi cộng thêm an toàn vì client đã bắt buộc xử lý được trường hợp vắng header. Nếu sau này server bổ sung thêm `error.retryable` kiểu boolean vào envelope, đó là trường optional mới: client v1 cũ bỏ qua không lỗi và tiếp tục dùng bảng trên.

### 3.6 Phân trang (pagination) và thứ tự trang

Hệ thống đang tồn tại **ba** kiểu trả danh sách, được ghi chính xác từng route trong `pagination.style` của `route-snapshot.json`:

1. **`page-number` (offset/page 1-based):** `GET /catalog/problems` (và alias `/problems`) nhận `page` (≥ 1, mặc định 1) và `pageSize` (1..100), trả `{ items, page, pageSize, total }`. `GET /submissions` nhận `page` (và `problemId` lọc tùy chọn) với `pageSize` cố định phía server (`HISTORY_PAGE_SIZE`), nhưng response vẫn có đủ 4 key `{ items, page, pageSize, total }` (`submission-context.ts` hàm `history`). Client không được giả định `total` biến đổi giữa các lần đọc phải tuyến tính khi có ghi mới đồng thờigian; khi cần tập nhất quán tuyệt đối dùng keyset.
2. **`keyset-cursor`:** `GET /authoring/problems/{pid}/revisions` nhận `cursor` (token base64url chứa canonical JSON `{ v: 1, domainId, problemId, createdAt, revisionId }`) và `pageSize` (1..100, mặc định 20); server lấy `pageSize + 1` bản ghi để suy ra `hasMore` và trả `{ items, pageSize, hasMore, nextCursor }` với thứ tự `(createdAt DESC, revisionId DESC)` và collation `simple` khớp index `codenavi_revision_cursor_v1`.
3. **`limit-only`:** các endpoint chỉ có tham số `limit` (`/admin/users`, `/admin/audit/logs`, `/leaderboard/practice` và alias) — `limit` là nắp số dòng tối đa, không có `page`/`cursor` nối tiếp. Client không được tự bịa tham số `page=2` để lấy trang sau.

Quy tắc ổn định phân trang cho v1 → Spring:

- Không chuyển endpoint `page-number` sang `cursor` (hoặc ngược lại) trên cùng URL; việc đổi kiểu phân trang phải mở tham số/endpoint phiên bản mới.
- Mọi thứ tự phân trang bắt buộc có **khóa tie-breaker duy nhất, không đổi** (ví dụ cặp `(createdAt, revisionId)` thay vì chỉ `createdAt` dễ trùng mili-giây làm lặp/sót bản ghi giữa hai trang); khi chuyển sang PostgreSQL phải giữ đúng collation (không để ICU locale mặc định thay `C`/`simple` làm đảo thứ tự chuỗi tiếng Việt/ký tự đặc biệt) và điều kiện `WHERE` so sánh bộ từ `(created_at, id) < (?, ?)` tương đương ngữ nghĩa cũ.
- Không thay đổi giá trị mặc định `pageSize` hay `page` mà không khai báo; không thay đổi ý nghĩa `nextCursor: null` (luôn có mặt, chỉ null khi `hasMore = false`).
- Cursor là token vị trí, không phải token ủy quyền; server vẫn kiểm quyền sở hữu resource trên từng request kể cả khi `cursor` hợp lệ. Cursor sai chữ ký định dạng/base64/canonical JSON phải bị từ chối `INVALID_REVISION_CURSOR` chứ không âm thầm bỏ qua rồi trả trang 1 (trả trang 1 lặp lại gây vòng lặp vô hạn ở client).

### 3.7 Cache headers và ETag

Đo trên server production thật và kiểm `apps/api/src/platform/http/response.ts`:

- Mọi phản hồi JSON của API đi qua `sendJson` đều mang **`Cache-Control: no-store`**, `X-Content-Type-Options: nosniff` và **không sinh header `ETag`** (`etag` là `null` trên các probe sống `/session`, `/problems`, `/catalog/problems`). Response Prometheus `text/plain` tại `/metrics` cũng đặt `Cache-Control: no-store`; redirect gốc `/` có `Cache-Control: no-store`.
- Hệ quả hợp đồng: trình duyệt, OkHttp (Android), CDN hay reverse proxy **không được lưu cache chung** các response JSON dưới `/codenavi/api/v1` vì dữ liệu phụ thuộc session/quyền (bookmark, tiến độ, quyền staff). Client Android phải cấu hình OkHttp không dùng cache HTTP mặc định cho API có cookie session, hoặc tôn trọng tuyệt đối `no-store`.
- Client không gửi giả định revalidation `If-None-Match`/`304` cho các endpoint này. Nếu tương lai muốn bật ETag cho một tài nguyên public tĩnh, phải khai báo bổ sung additive vào OpenAPI cùng chính sách `Cache-Control` mới được review và không áp dụng lên response cá nhân.

### 3.8 Thờigian, múi giờ và độ dài

- Timestamp trên wire JSON là chuỗi ISO-8601 UTC dạng `YYYY-MM-DDTHH:mm:ss.sssZ` (đồng nhất với `apiJson` gọi `Date.prototype.toISOString()`). Các mốc chiến dịch game theo tuần ISO múi giờ Việt Nam (`Asia/Ho_Chi_Minh`) chỉ quyết định ranh giới tuần nghiệp vụ, không làm đổi format chuỗi thờigian trên wire.
- Giới hạn `maxLength` tính theo byte UTF-8 ở nhiều validator hiện tại (ví dụ `Buffer.byteLength` cho `source`); tài liệu OpenAPI/Kotlin phải ghi rõ đơn vị đo khi giới hạn byte khác độ dài ký tự code-point để client không cắt chuỗi thừa/mất ký tự đa byte. Mọi siết giới hạn khiến payload cũ bị từ chối đều là breaking change.

## 4. Ma trận tương thích TC-22 (2 thế hệ client × 4 trường hợp)

Tài nguyên mẫu là lát cắt `ProblemSummary` khớp field của problem payload thật (`problemId` integer ≥ 1, `title` string, `mode` thuộc `EXECUTION_MODES` gồm `stdin_stdout`, `function`, `class_sequence`, `sql_query`, `system_design`, `design_pattern`, `difficulty` string, `revisionId` string, `bestStars` required-nullable, `bookmarked` boolean). Hai bộ giải mã độc lập nằm trong `tests/contracts/compat-decoders.mjs` (`decodeProblemSummaryWebLegacy` dạng imperative và `decodeProblemSummaryNext` dạng schema-walk khai báo, không import serializer/DTO server).

**Quyết định chính sách (một chính sách duy nhất cho cả hai client):** để tránh ma trận phân nhánh mơ hồ giữa web và Android trên cùng một hợp đồng v1, `web-legacy` và `client-next` cùng áp dụng quy tắc wire v1 ở mục 3 — additive-tolerant, kiểm required trước khi chấp nhận, fallback `'unknown'` + giữ raw cho enum hiển thị, fail-closed cho enum bảo mật và resolve alias về canonical trước khi giải mã. Sự khác biệt nội bộ hai bản cài đặt là cách duyệt kiểu và khớp template alias; kết quả ngoài nhìn thấy là như nhau và kiểm chứng 8/8 lượt (2 × 4).

| # | Trường hợp TC-22 | Mô tả payload / thao tác trên wire | Kết quả `web-legacy` | Kết quả `client-next` (Android) | Mã lỗi / dữ liệu kết quả chính xác |
| --- | --- | --- | --- | --- | --- |
| 1 | Thêm trường tùy chọn (`optional-field-added`) | Server thêm `estimatedMinutes: 15` (trường optional mới chưa có trong schema hai client) | **Accept** (`outcome: "accept"`, `errorCode: null`) | **Accept** (`outcome: "accept"`, `errorCode: null`) | Giải mã đủ 7 trường bắt buộc thành `data` chuẩn; `Object.hasOwn(data, "estimatedMinutes") === false` (trường lạ được dung nạp nhưng không rò vào typed output); `resolvedCanonicalPath = /codenavi/api/v1/catalog/problems/1` |
| 2 | Thiếu trường bắt buộc (`required-field-missing`) | Bỏ key bắt buộc `title` khỏi response JSON (vẫn là JSON hợp lệ cú pháp) | **Reject** (`outcome: "reject"`) | **Reject** (`outcome: "reject"`) | `errorCode: "MISSING_REQUIRED_FIELD"`, `field: "title"` — phát hiện trước khi chấp nhận schema; không sinh object thiếu trường và không crash `TypeError` |
| 3 | Enum lạ (`unknown-enum`) | `mode` nhận giá trị mới `"distributed_batch"` chưa có trong `EXECUTION_MODES` | **Accept (fallback an toàn)** (`outcome: "accept"`, `errorCode: null`) | **Accept (fallback an toàn)** (`outcome: "accept"`, `errorCode: null`) | `data.mode = "unknown"`, `data.modeRaw = "distributed_batch"`, `data.enumDegraded = true`; parser không throw và không gán sai enum cũ |
| 4 | Alias cũ (`legacy-alias`) | Client gọi legacy alias `GET /codenavi/api/v1/problems/1` (`{pid}`) thay vì canonical `/catalog/problems/{problemId}` | **Accept** (`outcome: "accept"`, `errorCode: null`) | **Accept** (`outcome: "accept"`, `errorCode: null`) | Bind param vị trí `pid=1` qua bảng alias → `resolvedCanonicalPath = "/codenavi/api/v1/catalog/problems/1"`; `data` giải mã theo canonical schema và bằng đúng kết quả gọi canonical |

Bốn trường hợp bổ sung kiểm soát rủi ro (được chạy trong cùng suite, không tính thay 4 case chính):

| Kịch bản kiểm soát | Hành vi `web-legacy` và `client-next` |
| --- | --- |
| Đổi tên trường bắt buộc `problemId` → `id` (TC-09 mutation; JSON hợp lệ) | Cả hai reject `MISSING_REQUIRED_FIELD` với `field: "problemId"` |
| `problemId` bị đổi kiểu sang string `"1"` hoặc `mode` sang number `42` | Cả hai reject `INVALID_FIELD_TYPE` tại đúng field, không ép kiểu ngầm và không fallback enum cho sai kiểu |
| Enum bảo mật `runtimeId` nhận `"rust-unapproved"` | Cả hai fail-closed reject `UNKNOWN_ENUM_VALUE` với `field: "runtimeId"` |
| Phá alias table (đổi `canonicalTemplate` của alias `/problems/{pid}` thành `/auth/session`, sai arity tham số hoặc xóa hẳn entry alias) | Cả hai reject `ALIAS_TARGET_MISMATCH` (vì đích giải ra không khớp `expectedCanonicalTemplate` `/codenavi/api/v1/catalog/problems/{problemId}`) |

## 5. Điều kiện gỡ legacy alias dựa trên số client còn dùng

### 5.1 Tín hiệu đo hiện có và khoảng trống đo lường (nói thẳng)

Đã kiểm tra source `apps/api/src`:

- **Đã có — tách được lượng gọi từng đường alias so với canonical:** middleware `createTelemetryMiddleware` (`apps/api/src/transport/middleware/telemetry.ts`) tăng counter Prometheus `codenavi_http_requests_total` với nhãn `{method, route, status}` và ghi access log NDJSON sự kiện `http.request` gồm `requestId`, `method`, `route`, `status`, `durationMs`. Giá trị `route` đến từ `normalizeRouteTemplate(url.pathname)` trong `apps/api/src/platform/observability/routing.ts`, trong đó 12 đường alias đều có template riêng (`/codenavi/api/v1/session` ≠ `/codenavi/api/v1/auth/session`; `/codenavi/api/v1/problems/:pid` ≠ `/codenavi/api/v1/catalog/problems/:problemId`; `/healthz` ≠ `/system/health`). Vì vậy tỉ lệ tổng lượt gọi alias có thể tính ngay từ metric hiện hữu.
- **Chưa có — phân loại theo thế hệ/phiên bản client trong app:** tìm kiếm toàn bộ `apps/api/src` cho thấy server **không** đọc hay log `User-Agent`, không parse header phiên bản client (không có header `X-Client-Version`/`X-CodeNavi-Client` nào được xử lý trong code hiện tại), và log `http.request` không ghi `User-Agent`. Bộ analytics consent O5 trong `telemetry.ts` mặc định **OFF** (cổng `approved` không được bật) và `app.ts` chưa bật producer sự kiện. Do đó hôm nay chưa thể kết luận từ metric trong app rằng "phiên bản Android X còn Y máy gọi alias" nếu chỉ nhìn counter hiện tại.
- **Cấm sử dụng User-Agent thô làm Prometheus label:** User-Agent tự do tạo high-cardinality label gây quá tải TSDB. Nếu cần cohort client, phải map vào tập giá trị bounded trước.

Nguồn tín hiệu bắt buộc phải sẵn sàng trước khi mở đồng hồ 30 ngày (chọn một hoặc kết hợp cả hai):

1. **Log tại reverse proxy / ingress (khuyến nghị vì không cần đổi code app ngay):** phân tích access log gateway (vốn đã ghi `User-Agent` và path/URI) offline theo job hằng ngày, ánh xạ User-Agent vào bảng regex đã version hóa thành `clientCohort` thuộc tập bounded (tối đa ~20 cohort, mọi giá trị không khớp gom vào `unknown_client`), đếm số lượt gọi alias và số **phiên/bản cài active** theo ngày.
2. **Header nhận diện client tường minh (bổ sung additive khi app team sẵn sàng):** client gửi header `X-CodeNavi-Client: web/<semver>` hoặc `android/<versionCode>` (server validate pattern chặt, chỉ giữ chuỗi version bounded hoặc map sang bucket release nhánh, từ chối/ghi nhận `other` khi không hợp lệ) và ghi `clientCohort` vào field log có cấu trúc (không nhét chuỗi thô vào metric label). Kèm tỉ lệ phủ của client gửi header: nếu > 5% request không có header hợp lệ thì chưa được dùng số liệu header làm bằng chứng duy nhất.

Với Android, nguồn tham chiếu thứ hai cho "số client còn dùng" là **bảng phân bổ version của kênh phân phối** (số thiết bị active theo `versionCode` từ console phân phối nội bộ/Play Console) đối chiếu với log gọi alias theo ngày — không dùng `requestId` hay `uid` làm nhãn thống kê.

### 5.2 Năm điều kiện bắt buộc trước khi gỡ một nhóm alias API

Áp dụng cho **9 legacy alias dưới `/codenavi/api/v1`** ở mục 2.2. Ba đường edge probe `/healthz`, `/readyz`, `/metrics` là interface quen thuộc của load balancer, container orchestrator và scraper Prometheus — **không** đưa vào đợt gỡ tự động theo tiêu chí client học tập; chỉ đổi chúng cùng lúc với cập nhật manifest infra và dashboard scrape config được review riêng.

Gỡ một alias (hoặc nhóm alias) chỉ được phê duyệt khi **cả 5 điều kiện cùng đạt** trên số liệu thật đã kiểm toán nguồn (các con số ngưỡng dưới đây là **chính sách ngưỡng Phase 22 đề xuất chốt**, không phải số đo traffic hiện tại):

1. **Đủ cửa sổ quan sát sạch:** có telemetry phân loại cohort hoạt động liên tục và **≥ 30 ngày dương lịch liên tục** dữ liệu hợp lệ (bao phủ ít nhất 4 ngày cuối tuần và ít nhất một đợt cao điểm luyện tập/thi nếu lịch contest trong 30 ngày có). Mỗi khoảng gián đoạn thu thập log/metric > 60 phút phải loại bỏ và cộng bù cho đủ 30 ngày sạch. Ngày bắt đầu đếm cửa sổ chỉ tính từ ngày nguồn cohort (`User-Agent` log gateway hoặc `clientCohort`) bắt đầu ghi đầy đủ.
2. **Ngưỡng lưu lượng còn lại rất thấp trên từng cặp endpoint:**
   - Tỉ lệ `hits(alias) / (hits(alias) + hits(canonical))` trung bình của **7 ngày liên tục cuối** nhỏ hơn **0,1%** cho từng cặp method+path tương ứng (tính riêng từng alias, không gộp bình quân cả 9 alias làm mất một alias vẫn còn hot).
   - Không có cửa sổ **1 giờ** nào trong 7 ngày cuối có tỉ lệ trên vượt **1%** với tổng request cặp endpoint ≥ 100 request/giờ (loại trừ bệnh số mẫu nhỏ lúc nửa đêm nhưng vẫn bắt lưu lượng thật).
3. **Ngưỡng số client/cohort còn dùng:**
   - Không có **phiên bản Android nào còn nằm trong chính sách hỗ trợ** (mặc định hai nhánh phiên bản phát hành production mới nhất được phủ **≥ 99,5%** thiết bị active hằng ngày) phát sinh > 0 request thành công (`2xx`) tới alias trong 7 ngày cuối (tức các bản hỗ trợ đã chuyển 100% sang gọi canonical).
   - Tổng số phiên bản/thiết bị active còn gọi alias phải thuộc **danh sách phiên bản đã công bố hết hỗ trợ (EOL)** và chiếm **< 0,5% DAU** của ứng dụng trong 7 ngày cuối; nếu chưa công bố EOL cho phiên bản đó thì phải công bố EOL tối thiểu 14 ngày trước ngày gỡ.
4. **Sạch caller nội bộ và hạ tầng:** tìm kiếm tĩnh trong repo (`apps/web`, `workers`, `infra`, `tests`, runbook vận hành) không còn caller nào dùng alias ngoài danh mục lịch sử; script giám sát/ngưới vận hành on-call đã chuyển sang đường canonical; kiểm chứng bằng probe trên staging rằng các luồng đăng nhập, catalog, run, session của bản client hỗ trợ mới nhất không phát sinh request alias.
5. **Thông báo deprecation và kế hoạch hồi quy trước cutoff:**
   - Tối thiểu **14 ngày trước ngày gỡ**, mở cơ chế trả header deprecation trên response của alias (đề xuất `Deprecation: true` và `Sunset: <HTTP-date>` theo chuẩn header HTTP — lưu ý hiện `sendJson` chưa phát hai header này, đây là việc cần bổ sung có kiểm thử, không phải tính năng đang chạy sẵn) và ghi ngày Sunset vào release note kênh phân phối.
   - Có sẵn bản vá rollback (hoặc feature-flag cấu hình route alias ở gateway/router) được diễn tập trên staging, và hai bên chịu trách nhiệm (API owner + đại diện client Android/web) ký xác nhận ngày cutoff.

### 5.3 Ví dụ minh họa (SỐ LIỆU GIẢ LẬP SYNTHETIC — KHÔNG phải traffic production)

> **Cảnh báo dữ liệu giả lập:** tất cả con số trong ví dụ này do tác giả chính sách tạo ra chỉ để minh họa cách áp dụng ngưỡng; repo hiện không có cơ sở dữ liệu traffic production nào được truy cập để lấy số liệu thật.

> Giả lập cặp `GET /codenavi/api/v1/problems` (alias) và `GET /codenavi/api/v1/catalog/problems` (canonical) trong 7 ngày cuối có tổng 840.000 request: alias nhận 260 request cộng dồn, trung bình khoảng 0,031% (< 0,1%), khung giờ đông nhất có 18/12.000 request = 0,15% (< 1%) → **Điều kiện 2 đạt** về lưu lượng. Tuy nhiên bảng phân bổ phiên bản Android cho thấy `1.3.0` (vẫn nằm trong nhóm hỗ trợ, chiếm 4,2% DAU) còn ghi nhận 14 phiên active gọi alias trong 7 ngày → **Điều kiện 3 KHÔNG đạt**, dù lưu lượng đã nhỏ. Kết luận: tiếp tục giữ alias và serializer cũ, chỉ chuyển `1.3.0` sang canonical rồi mở lại chu kỳ quan sát 7 ngày trong cửa sổ 30 ngày hợp lệ; tuyệt đối không gỡ chỉ vì "số request alias nhìn có vẻ ít".

### 5.4 Quy trình gỡ, điều kiện rollback và phục hồi tại version cutoff

Quy trình từng bước:

1. **Bước đếm và Deprecation:** bật nguồn cohort + (sau khi merge code được duyệt) header `Deprecation`/`Sunset`, chạy 14 ngày thông báo trước rồi kiểm đủ 5 điều kiện ở mục 5.2.
2. **Bước gỡ cô lập:** thực hiện gỡ alias trong một PR thay đổi hợp đồng riêng — **không** trộn chung với thay đổi schema DTO, migration DB hay thay đổi quyền — để bản vá lỗi sau gỡ có thể rollback độc lập. Trước khi gỡ, giữ mapping template cũ trong bộ chuẩn hóa route metric (`routing.ts`) thêm ít nhất **30 ngày hậu kiểm** dưới nhãn trạng thái 404 để lượng hit alias sau gỡ vẫn nhìn thấy được trên label `route` riêng thay vì bị gộp hết vào `/__unmatched__`. Cập nhật đồng bộ `API_ROUTE_CATALOG`, `buildOpenApiDocument()`, pins trong `openapi-contract.test.ts` và chạy lại generator `tests/contracts/generate-compat-snapshot.mjs` rồi chạy bộ test TC-22.
3. **Theo dõi sau gỡ (ít nhất 72 giờ đầu, tăng cường 15 phút đầu):** giám sát số request tới template route alias cũ trả `404 ROUTE_NOT_FOUND` (từ metric `route` còn giữ và access log), tỉ lệ `5xx`, tỉ lệ crash-free session của Android/web theo cohort phiên bản và số lượt báo lỗi hỗ trợ.

**Điều kiện kích hoạt rollback bắt buộc (một trong các điều kiện sau là đủ):**

- Bất kỳ client nào thuộc **2 phiên bản Android production mới nhất đang được hỗ trợ** (hoặc bản web hiện tại đang phục vụ) gọi endpoint cũ bị `404 ROUTE_NOT_FOUND` và làm hỏng luồng chính (đăng nhập/session, catalog, run/submit) — xác nhận từ log `requestId` + cohort hoặc báo cáo QA có tái hiện. Với nhóm này, **ngưỡng số client chịu lỗi để rollback là > 0 (bất kỳ lỗi có thật nào được xác nhận), không chờ đạt tỉ lệ phần trăm**.
- Lượng hit trả `404 ROUTE_NOT_FOUND` tới template alias đã gỡ vượt **2%** lượng trung bình trước gỡ trong 15 phút liên tục (dấu hiệu còn một caller quy mô lớn chưa được thống kê trong cửa sổ), hoặc tổng tỉ lệ `404` trên cặp endpoint tăng đột biến so với baseline 7 ngày trước gỡ và kèm giảm tỉ lệ thành công luồng nghiệp vụ.
- Tỉ lệ crash-free session hoặc tỉ lệ request thành công của một phiên bản client hỗ trợ tụt **> 0,5 điểm phần trăm** trong 15 phút so với baseline cùng khung giờ và có tương quan với nhóm endpoint vừa gỡ alias.

**Cách rollback trước hoặc tại version cutoff:**

- **Trước version cutoff (gỡ bằng cờ cấu hình/gateway):** bật lại cờ alias/gateway route map ngay lập tức, không chờ deploy lại binary; mục tiêu thờigian phục hồi **< 5 phút** kể từ khi quyết định rollback.
- **Tại hoặc sau version cutoff (gỡ đã nằm trong bản release, không còn cờ bật runtime):** xuất bản bản vá hotfix khôi phục đăng ký route alias vào cùng handler/service và serializer cũ (trên Spring: thêm lại mapping legacy dạng delegate gọi method/service canonical tương ứng, giữ nguyên DTO response cũ, giữ CSRF/auth guard như trước khi gỡ — không được "nới quyền" để chữa lỗi alias). Mục tiêu phục hồi **< 30 phút** từ lúc phát hiện, thực hiện được trên môi trường staging trước. Vì alias chỉ là ánh xạ route không chứa state riêng, việc khôi phục route **không** cần rollback migration dữ liệu và không gây mất dữ liệu bài nộp/phiên đăng nhập (session cookie giữ nguyên).
- Sau mỗi lần rollback alias, trạng thái hợp đồng quay về trước cutoff; đồng hồ cửa sổ 30 ngày của mục 5.2 được **reset về 0** và chỉ mở lại sau khi root cause của caller sót lại được xác định bằng `requestId`/log và khắc phục tận gốc.

## 6. Tách dev routes, ánh xạ module Spring v1 và non-goals / leo thang breaking change

### 6.1 Tách dev routes và các tuyến ngoài gốc API

- Hai dev routes `/codenavi/api/v1/dev/outbox` và `/codenavi/api/v1/dev/role` chỉ tồn tại để phát triển cục bộ (`ctx.devLocal === true`). Mọi cấu hình khởi động production của Spring phải tắt hẳn controller này (không đăng ký bean mapping, hoặc guard fail-closed trả `404 ROUTE_NOT_FOUND` — tốt nhất là không mount bean khi profile không phải dev-local), và hợp đồng OpenAPI phục vụ sinh client production (hình chiếu `openapi-v1-prod-snapshot.json`, sau này là bản YAML chính thức của Phase 09) **không chứa** hai path này.
- Đường dẫn ngoài gốc `/codenavi/api/v1` gồm nhóm edge probe (`/healthz`, `/system/health`, `/readyz`, `/system/ready`, `/metrics`, `/system/metrics`) và redirect trình duyệt `GET /` → `302 /codenavi` (`nonContract`). Khi chuyển Spring, các probe phải giữ tách biệt liveness (`/healthz`, `/system/health` chỉ kiểm tra process sống, không gọi DB hay registry capability — tránh vòng restart khi DB chớp) với readiness (`/readyz`, `/system/ready` kiểm tra store ping, cờ draining và cờ `strict=1` khi cần số capability > 0). `/metrics` tiếp tục bắt buộc xác thực Bearer `CODENAVI_METRICS_TOKEN` ngoài `devLocal` (fail-closed trả `401`/`404` tùy cấu hình `metricsToken`, không mở công khai). `GET /` redirect giữ `302` tới `/codenavi` và không đưa vào OpenAPI operation.

### 6.2 Ánh xạ module Spring đích và phân loại `publicStatus`

Trong 12 module mục tiêu được liệt kê (`identity`, `catalog`, `authoring`, `submission`, `judging`, `game`, `contest`, `leaderboard`, `audit`, `platform`, `learning`, `support`), 10 module đang nhận trực tiếp 72 OpenAPI operations (cộng dồn theo trường `targetModule` trong snapshot):

| Module Spring đích | Số OpenAPI ops hiện tại | Nguồn tag/nhóm OpenAPI hiện tại | Ghi chú |
| --- | ---: | --- | --- |
| `identity` | 19 | `Identity` | Session, auth, OIDC, admin users, và 2 dev routes (chỉ mount dev) |
| `catalog` | 6 | `Catalog` | Problems, detail, bookmark (canonical + alias) |
| `authoring` | 10 | `Authoring` | Draft, revision, validate/publish/archive/import/export (keyset cursor) |
| `submission` | 7 | `Submissions` | History, Run/Submit `202`, detail, cancel, rejudge |
| `judging` | 4 | `Judging` | Capabilities và operations overview (canonical + alias) |
| `game` | 5 | `Game` | Profile, map, weekly, runs, hints |
| `contest` | 9 | `Contests` | Contest lifecycle, registration, scoreboard, clarifications, archive |
| `leaderboard` | 2 | `Leaderboard` | Practice leaderboard (canonical + alias) |
| `audit` | 2 | `Audit` | Staff audit list (canonical + alias) |
| `platform` | 8 | `System` | Probes edge (6), `openapi.json`, `system/routes` |
| `learning` | 0 | — (chưa có tag v1 tương ứng) | Module đích cho các năng lực học tập mở rộng ở giai đoạn sau; v1 hiện không ép endpoint nào vào đây |
| `support` | 0 | — (chưa có tag v1 tương ứng) | Module đích cho hỗ trợ học viên/ticket ở giai đoạn sau; v1 hiện không có endpoint tương ứng |

`publicStatus` trong snapshot phản ánh hành vi guard thật của controller và middleware, không chỉ chép mảng `security` OpenAPI (vì `mutationSecurity` trong OpenAPI gắn `cookieAuth` lên cả các route như `POST /auth/login` vốn cần CSRF cookie nhưng cho phép guest gọi):

- `dev-only` (2 ops): chỉ mount hoạt động khi `devLocal`.
- `staff` (14 ops): path dưới `/admin/...`, hoặc `requirePerm` đòi quyền `publish`/`author` cho nghiệp vụ biên soạn/quản lý, hoặc xác thực bằng Bearer `metricsBearer`. Lỗi quyền chuẩn: guest `401 AUTHENTICATION_REQUIRED`, thiếu quyền `403 PERMISSION_DENIED` (`requirePerm` tại `apps/api/src/transport/middleware/auth-guard.ts`).
- `authenticated` (26 ops): bắt buộc đăng nhập qua `requireSignedIn()` trong nhánh, `createPostAuthMiddleware` trên method POST ngoài `PUBLIC_POST_PATHS`, hoặc `cookieAuth` trên GET.
- `public` (30 ops): guest gọi được (chỉ qua `view` permission của session guest). Các route như `GET /game/map`, `GET /game/weekly` thực tế controller không gọi `requireSignedIn()` nên được ghi là `public`, trung thực với code đang chạy.

### 6.3 Non-goals của Spring v1 (không được đổi khi chuyển backend)

1. **Giữ gốc URL và hai lớp đường dẫn:** giữ `/codenavi/api/v1` và các legacy alias còn trong thởi hạn hỗ trợ. Không tự đổi canonical path theo phong cách REST mới (ví dụ bỏ `/v1` hay đổi `/runs` thành `/executions`) trong v1.
2. **Giữ mô hình phiên và bảo vệ CSRF web:** cookie `codenavi_sid` (HttpOnly, SameSite=Lax, Secure ở production), header `X-CodeNavi-CSRF` khớp token phiên và kiểm `Origin`/same-origin trên mutation; luồng đăng nhập/xác thực riêng cho app (token/Bearer cho Android) ở Phase 10 nếu làm phải là cơ chế bổ sung song song, không phá cookie session của web v1. Giữ nguyên thứ tự guard (view permission → openapi short-circuit → post-auth sign-in check → CSRF guard → route branch) vì nó quyết định mã lỗi khách hàng nhận được (`401` vs `403 CSRF` vs `404`).
3. **Giữ hợp đồng admission chấm bài:** Run và Submit trả `202` khi nhận việc (`202` chưa phải AC), `idempotencyKey` nằm trong body, kiểm quyền problem trước khi tạo record, quota hai tầng và các mã lỗi `429` (`RATE_LIMITED`, `USER_QUEUE_QUOTA_EXCEEDED`, `QUEUE_OVERLOADED`) không được đổi thành `200` hay `500`.
4. **Giữ envelope lỗi và mã lỗi:** giữ `{ "error": { "code", "requestId" } }`. Không chuyển mặc định sang RFC 7807 `application/problem+json` (`title`, `detail`, `type`) trong v1 vì decoder lỗi cũ của web đọc `body.error.code`. Nếu muốn chuẩn Problem Details thì phải thuộc phiên bản hợp đồng mới hoặc content-type thương lượng có kiểm chứng client giả cũ không bị ảnh hưởng.
5. **Giữ kiểu ID và định dạng thờigian trên wire:** không đổi `problemId` từ integer sang string, không đổi `revisionId`/`recordId` từ string sang số, không đổi `ObjectId` 24-hex sang UUIDv7 trên `recordId` nếu chưa kiểm chứng regex của cả hai client giả (và nếu client giả từ chối thì phải giữ serializer ánh xạ hoặc mở version mới). Không truyền raw `BigInt` hay `Long` JSON number cho `int64`.
6. **Giữ bảo mật dữ liệu chấm:** allowlist `safePublicResult` (`packages/contracts/index.cjs`) tiếp tục lọc `expected`, `testdata`, `leaseToken`, marker test ẩn; không vì map DTO tự động bằng Jackson (`ObjectMapper.convertValue` toàn bộ entity) mà rò trường nội bộ hoặc test ẩn ra response HTTP. Cấm dùng entity JPA trực tiếp làm response body: Spring controller phải map sang DTO/response record tường minh.
7. **Giữ hình dạng response cũ và serializer tương thích:** không dùng `NON_NULL` toàn cục trong Jackson để tự động bỏ mọi trường `null` — việc đó sẽ biến `user: null`, `bestStars: null` hay `nextCursor: null` từ `null` thành `absent` và phá đúng quy tắc mục 3.3! Trên Spring phải cấu hình serialization ở mức field/DTO hoặc mapper rõ ràng để các key required-nullable luôn được ghi `null`, chỉ omit các key optional thuộc diện `absent`.

### 6.4 Đường leo thang breaking change và xử lý khi không đạt

Bất kỳ đề xuất nào thuộc danh sách "Bị cấm trên v1" (mục 3.1), gỡ alias trước khi đủ 5 điều kiện (mục 5.2), hoặc làm bộ kiểm thử TC-22/snapshot parity đỏ đều **không được xử lý bằng cách sửa bộ test cho chiều code mới**. Quy trình bắt buộc:

1. **Dừng thay đổi trên v1:** giữ nguyên v1 và serializer cũ (`Khi không đạt — Giữ v1, chuyển thay đổi phá tương thích sang phiên bản được duyệt` theo đúng plan).
2. **Mở hợp đồng phiên bản mới:** đề xuất `/codenavi/api/v2` (khuyến nghị mặc định rõ ràng, dễ route và cache-safe; mọi phương án thay thế phải qua ADR riêng trong `docs/adr/`) cùng snapshot OpenAPI và bộ client giả độc lập riêng cho v2; bổ sung ADR nêu lý do không thể giải quyết bằng thay đổi cộng thêm, chi phí cho ngưới dùng và module Spring chịu trách nhiệm.
3. **Thởi hạn hỗ trợ song song và chống phân mảnh:** duy trì v1 serializer/handler cũ tối thiểu **90 ngày song song** sau ngày v2 được phát hành production và bao phủ tới khi **≥ 99,5%** thiết bị Android active đã chạy phiên bản dùng hợp đồng mới (hoặc phiên bản v1 đã được tuyên bố EOL rõ ràng với thởi hạn thông báo tối thiểu 90 ngày). Song song thởi gian thì áp dụng ngưỡng lưu lượng và số client tương tự mục 5 trước khi tắt hẳn v1.
4. **Cổng kiểm trước merge phiên bản mới:** chạy bộ client giả của **cả hai thế hệ v1** trên response của v1 để chứng minh v1 không bị nhiễm thay đổi (regression guard), và chạy bộ client giả v2 trên fixtures v2. Nếu snapshot `route-snapshot.json` lệch so với live mà thay đổi chưa được ADR/review phê duyệt thì gate đỏ, giữ nguyên snapshot cũ và từ chối merge.

## 7. Lệnh kiểm tra và bằng chứng chạy

Các lệnh dưới đây chạy bằng Node 24 (type stripping sẵn cho file `.ts`), không cần cổng cố định và không đụng biến môi trường `.env`:

```sh
# Bộ kiểm thử TC-22 và protocol contracts hiện có
node --test tests/contracts/api-evolution-tc22.test.mjs tests/contracts/protocol.test.cjs

# Đối chiếu chéo hợp đồng route OpenAPI và domain bridge hiện hữu
node --test tests/api/openapi-contract.test.ts tests/api/domain-contract.test.ts

# Cổng topology thư mục ADR 0012
node --test tests/infra/folder-layout.test.mjs

# Cổng kiểm liên kết tài liệu trên chính tài liệu chính sách này
node infra/scripts/gates/check-doc-links.mjs docs/api-compatibility-policy.md
```

Các bằng chứng đầu ra chi tiết và tóm tắt kết quả chạy được lưu tại `plans/261226-1624-codenavi-judge-roadmap/reports/logs/phase22.log` và báo cáo `phase-22-report.md` trong thư mục báo cáo của plan (các đường dẫn `plans/` thuộc artifact làm việc không commit theo quy ước repo).
