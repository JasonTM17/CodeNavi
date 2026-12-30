<!-- layout: historical -->

# Phase 77 — Bàn giao Android với Spring thật: đăng nhập, bookmark và bảng 4 đích

Tài liệu này ghi bằng chứng cho mục còn mở của Phase 77: bảng xử lý 4 đích liên kết sâu trên server giả và việc kiểm lại đăng nhập + bookmark trên Spring thật tại Phase 12, nay đã gồm cả client production Android.

- **Nhãn phạm vi:** `LOCAL_SPRING_PG17_LIVE_HTTP_PLUS_ANDROID_PRODUCTION_CLIENT_JVM_NO_DEVICE`.
- **Đã chạy thật:** audit `infra/release/android-spring-handoff-phase77-audit.mjs` dựng PostgreSQL 17 riêng (container tiền tố `codenavi-tc77-`, cổng loopback ngẫu nhiên khác `8888`) và jar Spring Boot dựng từ cây `HEAD` sạch, chạy probe HTTP Node rồi chạy Gradle JVM Android offline với `OkHttpApiClient`/`SessionManager`/`InMemoryTokenStore`/`SpringCompatCodec` thật trỏ vào Spring đó.
- **Bằng chứng chuẩn hóa:** `infra/release/android-spring-handoff-phase77-evidence-v1.json`. Test Node: `tests/infra/android-spring-handoff-phase77.test.mjs` (6 test, không gọi Docker/Spring/Gradle).
- **Không phải bằng chứng:** thiết bị Android thật, emulator, TalkBack, ảnh chụp UI, OIDC thật, GitHub Actions CI, luồng UI đăng nhập end-to-end của ứng dụng.

## 1. Trạng thái mục Phase 77 (đề xuất: tích)

Mục: *Bàn giao bằng chứng — Bảng xử lý 4 đích trên server giả, kiểm lại đăng nhập và bookmark trên Spring ở 12.*

| Phần của mục | Trạng thái | Bằng chứng đo được |
| --- | --- | --- |
| Bảng 4 đích liên kết sâu trên server giả | Đạt | `DeepLinkAccessAndSingleFlightTest` có 4 kịch bản (5 test lớp), marker `TC77_4_CASE_NAV_COUNTS=1,0,0,0`, 20 chuỗi link độc hại bị từ chối; `FakeApiClient` cung cấp đủ 8/8 phương thức `ApiClient` (4 override cũ + `AuthGatewayState` trong bộ nhớ), 0 socket. Lớp này chạy lại trong lượt JVM ghi nhận: 5 test PASS. |
| Client production Android gọi Spring thật | Đạt trong phạm vi JVM | `ApiClient`/`OkHttpApiClient` có 8 phương thức: `getCatalog`, `getProblem`, `getSession`, `refreshTokens`, `register`, `login`, `logout`, `setBookmark`. JUnit XML lượt trọng tâm: **3 bộ, 12 test, 0 failure, 0 error, 0 skipped** (lớp live 1 test PASS, lớp dual-contract offline 6 test PASS, lớp 4 đích 5 test PASS). |
| Đăng nhập/đăng ký/session trên Spring thật | Đạt trong phạm vi JVM | Client production: register 201 + Bearer `codenavi-api.<64 hex>` + cookie + `csrfToken`; login 200 + Bearer; sai mật khẩu 401 `INVALID_CREDENTIALS`; `SessionManager` + `InMemoryTokenStore` lưu token và tự gắn Bearer cho request sau; session khách OK (thiếu `csrfToken`, `domainId:null` → mặc định), session Bearer OK (không `csrfToken`), session cookie OK (có `csrfToken`). |
| Danh mục, chi tiết, bookmark trên Spring thật | Đạt trong phạm vi JVM | Client production: `getCatalog` nhận 2 bài 9002/9004 từ dạng Spring `docId` (map sang `problemId`, revision dự phòng `spring-doc-<id>`, `bestStars:null`, `bookmarked:false`); `getProblem(9002)` map `activeRevisionId` UUID, `statement` rỗng, `published:true`; bài nháp 9003 → 404 `PROBLEM_NOT_FOUND`; bookmark Bearer `200:true,200:false,200:true`; bookmark cookie+CSRF `200:true`; thiếu CSRF `403:CSRF_INVALID` (giải mã bằng `WireCodec.decodeErrorEnvelope`); logout Bearer/cookie `true`, session sau logout `401:TOKEN_INVALID`, khách sau logout cookie OK; hàng bookmark cuối: `default|9002|1`, `default|9002|2`, `default|9004|1`, `default|9004|2`. |
| Lớp tương thích DTO hai hợp đồng | Đạt trong phạm vi JVM offline | `WireCodec` giữ nguyên độ chặt mobile-v1 (vẫn từ chối thiếu `csrfToken`/`total`/`problemId` như fixture); `SpringCompatCodec` (6 hàm) là cầu nối cho dạng Spring và dạng Node, có test offline gọi `OkHttpApiClient` thật qua `HttpServer` cục bộ (Node cookie+CSRF, Spring Bearer tự gắn từ TokenStore). |
| Bộ unit test Android đầy đủ | Đạt trong phạm vi JVM offline | `:app:testDebugUnitTest` đầy đủ: **28 bộ, 93 test, 0 failure, 0 error, 1 skipped** (lớp live Spring bị skip đúng thiết kế vì lượt đầy đủ chạy không đặt biến môi trường Spring; 26 bộ/86 test cũ vẫn xanh + lớp dual-contract 6 test + lớp live 1 test skip). |

## 2. Thiết kế client production và tương thích hai hợp đồng

- **Phương thức mới:** `ApiClient` kế thừa `AuthApiClient` nên lộ đủ 8 phương thức (4 phương thức cũ khai báo trực tiếp + `register`, `login`, `logout`, `setBookmark`); `OkHttpApiClient` override đủ 8/8, còn `FakeApiClient` giữ 4 override cũ và nhận 4 phương thức mới qua `AuthGatewayState` trong bộ nhớ (đối chiếu tĩnh từ nguồn, 0 socket).
- **Chọn xác thực native:** `register`/`login` gửi header `X-CodeNavi-Client: native` (Spring cấp Bearer `codenavi-api.<sid>`); `SessionManager` đăng ký `SessionTokenBinding` để `OkHttpApiClient` tự lấy token từ `TokenStore` khi lời gọi truyền token rỗng. Request Bearer không cần CSRF.
- **Hỗ trợ cookie + CSRF:** `InMemoryCookieJar` giữ cookie phiên trong bộ nhớ (không ghi đĩa/Room), gửi `X-CodeNavi-CSRF` + `Origin` cho request ghi khi không có Bearer; cookie `Secure` được gửi trên loopback `127.0.0.1` phục vụ harness cục bộ, host khác vẫn bắt HTTPS. Đăng xuất xoá sạch cookie jar cục bộ và token CSRF.
- **Cầu nối DTO:** `SpringCompatCodec.decodeDualSession` chấp nhận thiếu `csrfToken` (mặc định rỗng) và `domainId:null` (mặc định `default`), nhưng vẫn bắt buộc `user`/`permissions` đúng kiểu. `decodeDualCatalogPage` nhận trang Node (`items,total,page,pageSize`) hoặc trang Spring (`items,nextDocId,nextSortKey`), mặc định `total=items.size` khi thiếu, map `docId` → `problemId`, revision dự phòng `spring-doc-<docId>`. `decodeDualProblemDetail` map `PublicProblemDetail` (`activeRevisionId` UUID hoặc dự phòng). `decodeAuthSession` nhận response Spring đầy đủ hoặc response Node tối giản `{ok,user,csrfToken}`. Mọi giá trị sai kiểu vẫn fail-closed bằng `ContractViolationException`.
- **Giữ độ chặt mobile-v1:** `WireCodec` không bị nới lỏng; các fixture `MobileV1*` và `CatalogDtoCompatibilityTest` vẫn pass; test offline khẳng định trực tiếp `WireCodec` vẫn từ chối payload Spring thô.

## 3. Kết quả chạy live (PostgreSQL 17 + Spring Boot + Android JVM)

- Spring: Flyway áp dụng **13** migration, `/readyz` = 200, `/healthz` = 200, `backend=spring-boot-kotlin-postgresql17`, `mongodb=false`, chỉ bind loopback, cổng khác `8888`.
- Probe HTTP thật (Node) trên user `tc77-node-learner` (uid 1): register 201; login cookie 200; login native header/body 200 kèm Bearer; session cookie 200 có `csrfToken`; session Bearer 200 không `csrfToken`; sai mật khẩu 401 `INVALID_CREDENTIALS`; bookmark cookie+CSRF 9002 = 200 `true`; thiếu CSRF = 403 `CSRF_INVALID`; bỏ đánh dấu 0 dòng DB rồi bật lại 1 dòng; Bearer bookmark 9004 = 200 `true`; bài nháp 9003 = 404 `PROBLEM_NOT_FOUND`; khách 401 `AUTH_REQUIRED`; hàng bookmark sau probe Node: `default|9002|1`, `default|9004|1`.
- Lượt Gradle trọng tâm (`:app:testDebugUnitTest` với 3 bộ lọc lớp, offline, hạ heap Gradle và Kotlin biên dịch trong tiến trình):
  - XML JUnit: **3 bộ, 12 test, 0 failure, 0 error, 0 skipped**. Lớp `AndroidSpringLiveCompatibilityTest`: 1 test `liveSpringLoginBookmarkAndExistingClientCompatibility` = PASS; lớp `SpringCompatDualContractTest`: 6 test PASS; lớp `DeepLinkAccessAndSingleFlightTest`: 5 test PASS.
  - User Android `tc77-android-learner` nhận uid 2; 28 marker `TC77_*` khớp hằng số audit; marker 4 đích `TC77_4_CASE_NAV_COUNTS=1,0,0,0`; hàng bookmark cuối: `default|9002|1`, `default|9002|2`, `default|9004|1`, `default|9004|2`.
- Lượt đầy đủ `:app:testDebugUnitTest` (không đặt biến môi trường Spring để tránh đăng ký trùng user): **28 bộ, 93 test, 0 failure, 0 error, 1 skipped**; lớp live skip 1 đúng thiết kế, lớp dual-contract 6/6 pass, các bộ cũ 86/86 pass.
- Dọn dẹp: container `codenavi-tc77-*` đã xóa, tiến trình Spring đã dừng, thư mục tạm đã xóa, **0** container sót tiền tố `codenavi-tc77-`. Log Spring chứa **0** lần mật khẩu/secret/session id/CSRF/Bearer của probe Node; bằng chứng không chứa đường dẫn máy, cổng, timestamp hay secret.
- Không có khoảng trống tương thích còn lại trong phạm vi đã nêu (`gaps: []`).

## 4. Ranh giới NOT_RUN

- `NOT_RUN_PHYSICAL_DEVICE`: không chạy trên thiết bị Android thật; không dùng `adb`/emulator.
- `NOT_RUN_TALKBACK`: không kiểm tra TalkBack/screen reader.
- `NOT_RUN`: không có OIDC/Custom Tabs thật, không có luồng UI đăng nhập end-to-end trên ứng dụng.
- `NOT_RUN_CI`: không chạy GitHub Actions; chỉ chạy cục bộ (Node test + Gradle JVM + Spring/PG17 local).
- `NOT_RUN_HUMAN_STUDY`: không có người dùng/đối chiếu đặc tả 34.
- `NOT_RUN_GRADLE_IN_NODE_TEST`: test Node xác minh XML Gradle đã ghi, không tự gọi Gradle (lượt live được chạy riêng bởi audit).

## 5. Đề xuất tiếp theo

1. Khi có thiết bị/emulator thật hoặc CI có Android SDK, chạy lại cùng test JVM live và bổ sung luồng UI đăng nhập dùng các phương thức `ApiClient` mới.
2. Khi Triển khai Spring staging thật, chạy lại audit với biến môi trường trỏ tới staging và ghi nhận thêm bằng chứng ngoài loopback cục bộ.
