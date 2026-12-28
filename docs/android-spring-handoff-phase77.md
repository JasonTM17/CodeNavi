# Phase 77 — Bàn giao Android với Spring thật: đăng nhập, bookmark và bảng 4 đích

Tài liệu này ghi bằng chứng cho mục còn mở của Phase 77: bảng xử lý 4 đích liên kết sâu trên server giả và việc kiểm lại đăng nhập + bookmark trên Spring thật tại Phase 12.

- **Nhãn phạm vi:** `LOCAL_SPRING_PG17_LIVE_HTTP_PLUS_ANDROID_JVM_OKHTTP_WIRECODEC_NO_DEVICE`.
- **Đã chạy thật:** audit `infra/release/android-spring-handoff-phase77-audit.mjs` dựng PostgreSQL 17 riêng (container tiền tố `codenavi-tc77-`, cổng loopback ngẫu nhiên khác `8888`) và jar Spring Boot dựng từ cây `HEAD` sạch, sau đó chạy test JVM Android `AndroidSpringLiveCompatibilityTest` với OkHttp/WireCodec/SessionManager thật trỏ vào Spring đó.
- **Bằng chứng chuẩn hóa:** `infra/release/android-spring-handoff-phase77-evidence-v1.json`. Test Node: `tests/infra/android-spring-handoff-phase77.test.mjs` (7 test, không gọi Docker/Spring/Gradle).
- **Không phải bằng chứng:** thiết bị Android thật, emulator, TalkBack, ảnh chụp UI, OIDC thật, GitHub Actions CI, hay luồng UI đăng nhập end-to-end của ứng dụng.

## 1. Trạng thái mục Phase 77 (đề xuất: giữ mở)

Mục: *Bàn giao bằng chứng — Bảng xử lý 4 đích trên server giả, kiểm lại đăng nhập và bookmark trên Spring ở 12.*

| Phần của mục | Trạng thái | Bằng chứng đo được |
| --- | --- | --- |
| Bảng 4 đích liên kết sâu trên server giả | Đạt | `DeepLinkAccessAndSingleFlightTest` có 4 kịch bản, marker `TC77_4_CASE_NAV_COUNTS=1,0,0,0`, 20 chuỗi link độc hại bị từ chối; `FakeApiClient` cài đủ 4/4 phương thức `ApiClient`, 0 socket. |
| Đăng nhập trên Spring thật (HTTP + Android JVM) | Đạt trong phạm vi JVM | Spring: register 201, login cookie 200, login native header/body 200 (Bearer `codenavi-api.<64 hex>`), session cookie 200 có `csrfToken`, session Bearer 200 không có `csrfToken`, sai mật khẩu 401 `INVALID_CREDENTIALS`. Android JVM: `WireCodec.decodeSession` giải mã thật response register/login Spring; `SessionManager` + `InMemoryTokenStore` lưu token Bearer thật. |
| Bookmark trên Spring thật (HTTP + Android JVM) | Đạt trong phạm vi JVM | Spring: cookie+CSRF bookmark 9002 = 200 `bookmarked=true`; thiếu CSRF = 403 `CSRF_INVALID`; bỏ đánh dấu = 200 `false` (0 dòng DB) rồi bật lại = 200 `true` (1 dòng); Bearer bookmark 9004 = 200 `true`; bài nháp 9003 = 404 `PROBLEM_NOT_FOUND`; khách = 401 `AUTH_REQUIRED`. Android JVM qua OkHttp thật: Bearer `200:true,200:false,200:true`; cookie+CSRF `200:true`; thiếu CSRF `403:CSRF_INVALID` giải mã bằng `WireCodec.decodeErrorEnvelope`. |
| Khớp hợp đồng production Android với Spring | **Chưa đạt** | `ApiClient` production chỉ có 4 phương thức (`getCatalog`, `getProblem`, `getSession`, `refreshTokens`), không có phương thức login/register/bookmark. `OkHttpApiClient` gọi Spring thật bị từ chối đúng mã hợp đồng: `getSession` (khách và Bearer) → `MISSING_REQUIRED_FIELD:csrfToken`; `getCatalog` → `MISSING_REQUIRED_FIELD:total`; `getProblem` → `MISSING_REQUIRED_FIELD:problemId`. |

Kết luận trung thực: bằng chứng Spring + Android JVM cho đăng nhập và bookmark đã có thật, nhưng client production Android chưa dùng được các response Spring hiện tại (khác DTO mobile-v1) và chưa có phương thức login/bookmark. Vì vậy mục Phase 77 **chưa thể tích** cho tới khi bổ sung lớp gọi login/bookmark và thống nhất DTO giữa Android với Spring, rồi chạy lại test live này.

## 2. Sai lệch hợp đồng Android ↔ Spring (tĩnh, suy ra từ nguồn)

| Bề mặt | Yêu cầu của `WireCodec`/`OkHttpApiClient` | Spring trả thật | Thiếu |
| --- | --- | --- | --- |
| Danh sách catalog | `items,total,page,pageSize`; item cần `problemId,title,mode,difficulty,revisionId,bestStars,bookmarked` | `items,nextDocId,nextSortKey`; item `difficulty,docId,mode,pillar,slug,sortKey,tags,title` | Trang: `page,pageSize,total`; item: `bestStars,bookmarked,problemId,revisionId` |
| Chi tiết bài | Như trên + `statement`/`published` | `activeRevisionId,difficulty,docId,mode,pillar,slug,tags,title` | `bestStars,bookmarked,problemId,revisionId` |
| Session khách | `domainId,csrfToken,user,permissions` | Bỏ `csrfToken` (null + `NON_NULL`) | `csrfToken` |
| Session Bearer | Như trên | Bỏ `csrfToken` khi xác thực Bearer | `csrfToken` |
| Session cookie | Như trên | Có đủ 4 khóa | Không thiếu |
| Response login/register | Như trên | Có đủ `domainId,csrfToken,user,permissions` | Không thiếu (`decodeSession` chạy thật trên response Spring) |

Ghi chú: `OkHttpApiClient` không có `CookieJar`, không gửi header `X-CodeNavi-CSRF`, không gửi Cookie phiên. Phía Spring, `SessionResponse` khai báo `csrfToken` với `@get:JsonInclude(JsonInclude.Include.NON_NULL)`; `AuthService.inspectSession` chỉ trả `csrfToken` khi có cookie phiên và không phải Bearer.

## 3. Kết quả chạy live (PostgreSQL 17 + Spring Boot + Android JVM)

- Spring: Flyway áp dụng **13** migration, `/readyz` = 200, `/healthz` = 200, `backend=spring-boot-kotlin-postgresql17`, `mongodb=false`, chỉ bind loopback, cổng khác `8888`.
- Probe HTTP thật (Node) trên user `tc77-node-learner` (uid 1): tất cả status/khóa/giá trị như bảng mục 1; hàng `catalog.bookmarks` sau probe: `default|9002|1`, `default|9004|1`.
- Test Android JVM thật `AndroidSpringLiveCompatibilityTest` chạy bằng Gradle `:app:testDebugUnitTest --tests dev.codenavi.app.core.network.AndroidSpringLiveCompatibilityTest` (offline, hạ heap Gradle và Kotlin biên dịch trong tiến trình):
  - XML JUnit: **1 bộ, 1 test, 0 failure, 0 error, 0 skipped**, test `liveSpringLoginBookmarkAndExistingClientCompatibility` = `PASS`.
  - User Android `tc77-android-learner` nhận uid 2; sau test, hàng bookmark cuối: `default|9002|1`, `default|9002|2`, `default|9004|1`, `default|9004|2`.
  - Marker đo được: register 201 + `WireCodec.decodeSession` OK; native login 200 + decode OK (user id 2); `SessionManager` lưu token = true; Bearer bookmark `200:true,200:false,200:true`; cookie+CSRF bookmark `200:true`; thiếu CSRF `403:CSRF_INVALID`; bốn probe `OkHttpApiClient` trả đúng `MISSING_REQUIRED_FIELD` như bảng mục 1; `ApiClient` không có phương thức login/bookmark.
- Dọn dẹp: container `codenavi-tc77-*` đã xóa, tiến trình Spring đã dừng, thư mục tạm đã xóa, **0** container sót tiền tố `codenavi-tc77-`. Log Spring chứa **0** lần mật khẩu/secret/session id/CSRF/Bearer của probe; bằng chứng không chứa đường dẫn máy, cổng, timestamp hay secret.

## 4. Ranh giới NOT_RUN

- `NOT_RUN_PHYSICAL_DEVICE`: không chạy trên thiết bị Android thật; không dùng `adb`/emulator.
- `NOT_RUN_TALKBACK`: không kiểm tra TalkBack/screen reader.
- `NOT_RUN`: không có OIDC/Custom Tabs thật, không có luồng UI đăng nhập end-to-end trên ứng dụng.
- `NOT_RUN_CI`: không chạy GitHub Actions; chỉ chạy cục bộ (Node test + Gradle JVM + Spring/PG17 local).
- `NOT_RUN_HUMAN_STUDY`: không có người dùng/đối chiếu đặc tả 34.
- `NOT_RUN_GRADLE_IN_NODE_TEST`: test Node xác minh XML Gradle đã ghi, không tự gọi Gradle (lượt live được chạy riêng bởi audit).

## 5. Đề xuất tiếp theo

1. Thêm phương thức login/register và bookmark vào `ApiClient`/`OkHttpApiClient` production (có Cookie phiên + `X-CodeNavi-CSRF` cho luồng cookie, Bearer cho luồng native).
2. Thống nhất DTO catalog/session giữa Android và Spring (hoặc thêm lớp adapter) để `getSession`, `getCatalog`, `getProblem` không còn ném `MISSING_REQUIRED_FIELD` với Spring thật.
3. Chạy lại `android-spring-handoff-phase77-audit.mjs --live --run-android`; khi 4 marker tương thích chuyển sang `true`/không còn lỗi hợp đồng thì mới đề xuất tích mục Phase 77.
