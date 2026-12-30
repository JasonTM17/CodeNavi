# Architecture Decision Records (ADR)

Chỉ mục 20 ADR của CodeNavi. ADR 0001–0014 là hồ sơ hiện có (giữ nguyên nội dung, trạng thái gốc và banner bổ sung lịch sử của từng tệp); ADR 0015–0018 là bộ quyết định nền tảng mới cho mục tiêu Spring Boot Kotlin + PostgreSQL 17 HA thuần, worker Go/Python, Android Kotlin native và trợ giảng AI RAG tùy chọn, theo Phase 24 và plan.md; ADR 0019 mở rộng đọc polyglot (Redis 7 L2 + MongoDB 8.0 read projection không có thẩm quyền OLTP); ADR 0020 đóng băng `apps/api` thành oracle tham chiếu chỉ-đọc (sealed, không deploy) trong khi Spring Boot `apps/server` là backend sản xuất.

Liên hệ tài liệu liên quan: [docs/README.md](../README.md), [dependency-rules-spring-map.md](../dependency-rules-spring-map.md), [architecture-journey-flows.md](../architecture-journey-flows.md), [api-compatibility-policy.md](../api-compatibility-policy.md), [data-ownership-erasure.md](../data-ownership-erasure.md). Đặc tả PostgreSQL 17 chi tiết (ADR 0015 v2): postgresql-backend-architecture.md (báo cáo đó có runtime verification `NOT_RUN`; kiểm chứng chạy thật là gate riêng).

## Danh mục 20 ADR

| ADR | Tệp | Tiêu đề ngắn | Trạng thái ghi trong tệp | Quan hệ thay thế / mở rộng |
|---|---|---|---|---|
| 0001 | [0001-platform-foundation.md](0001-platform-foundation.md) | Mở rộng Hydro bằng addon | Chấp thuận thiết kế (từng gate kiểm chứng runtime riêng) | Phần layout đã bị ADR 0009 thay thế; lineage Hydro là provenance |
| 0002 | [0002-native-lifecycle-and-fencing.md](0002-native-lifecycle-and-fencing.md) | Native records và kết quả có thẩm quyền | Chấp thuận thiết kế; integration/recovery gates kiểm riêng | Nền lifecycle/generation cho ADR 0008 và ADR 0015 |
| 0003 | [0003-execution-and-capability-gates.md](0003-execution-and-capability-gates.md) | Cách ly thực thi và chứng nhận capability | Chấp thuận thiết kế; runtime verification theo dõi riêng | Được kế thừa và siết thêm ở ADR 0016 |
| 0004 | [0004-ungraded-custom-runs.md](0004-ungraded-custom-runs.md) | Custom Run trả đầu ra, không suy ra đúng/sai | Accepted cho thiết kế và implementation; native acceptance chưa đạt (2026-11-27) | Nguyên tắc Run (`purpose='run'`) ≠ Submit giữ trong ADR 0015/0016/0017 |
| 0005 | [0005-revision-cursor-pagination.md](0005-revision-cursor-pagination.md) | Phân trang metadata revision bằng cursor | Accepted cho thiết kế/implementation; Mongo/HTTP acceptance chưa đạt (2026-11-27) | Cursor ổn định kế thừa vào truy vấn trang PostgreSQL (ADR 0015) |
| 0006 | [0006-deterministic-sysdesign-simulation.md](0006-deterministic-sysdesign-simulation.md) | Deterministic System Design Simulation and Privacy Separation | Accepted cho engine, plugin, 12-level campaign, unit/catalog | Kế thừa trong ADR 0016 (simulator Go) và ADR 0018 (không lộ `hiddenWaves`) |
| 0007 | [0007-structural-and-ocp-pattern-judging.md](0007-structural-and-ocp-pattern-judging.md) | Chấm điểm cấu trúc và OCP cho Design Pattern Studio | Accepted cho thiết kế, implementation và chứng nhận corpus cục bộ 4 ngôn ngữ | Kế thừa ở ADR 0016 (`J6.4`, `JUDGE-003` không coi nonce là sandbox) |
| 0008 | [0008-replay-safe-contest-projection.md](0008-replay-safe-contest-projection.md) | Replay-safe ACM contest projection | Chấp thuận | Projection replay-safe được bảo toàn qua scoring server-side ở ADR 0015 |
| 0009 | [0009-modular-monolith-service-boundaries.md](0009-modular-monolith-service-boundaries.md) | Modular monolith with explicit service boundaries | `accepted` | Chuẩn 21 rule biên mà ADR 0015/0016/0017/0018 đều tham chiếu |
| 0010 | [0010-game-progression-and-star-semantics.md](0010-game-progression-and-star-semantics.md) | Game progression is a replay, and hint tiers cap stars | `accepted` (2026-12-09) | Android/AI không tự cộng sao hay tự mở khóa (ADR 0017/0018) |
| 0011 | [0011-sysdesign-engine-capability-envelope.md](0011-sysdesign-engine-capability-envelope.md) | System Design engine capability envelope and versioned scoring | `accepted` | Kế thừa trong ADR 0016 (máy chấm SysDesign) |
| 0012 | [0012-leetcode-inspired-infrastructure-and-folder-topology.md](0012-leetcode-inspired-infrastructure-and-folder-topology.md) | LeetCode-inspired infrastructure layers and folder topology | `accepted` | Topology 4 lớp / module Spring ánh xạ ở ADR 0015 |
| 0013 | [0013-all-pillar-game-campaign.md](0013-all-pillar-game-campaign.md) | All-pillar game campaign and code-level star policy | `accepted` | Campaign học chơi toàn trục cột; server giữ quyền quyết định sao |
| 0014 | [0014-typed-domain-facade-and-strict-types.md](0014-typed-domain-facade-and-strict-types.md) | Typed domain facade and strict TypeScript | `accepted` (2026-12-27) | Bridge `.d.cts` dùng lại trên Node; Spring đích dùng Kotlin type tại chỗ (ADR 0015) |
| 0015 | [0015-spring-pure-postgresql-modular-monolith.md](0015-spring-pure-postgresql-modular-monolith.md) | Spring Boot Kotlin modular monolith on pure PostgreSQL 17 HA (`ADR 0015 v2`, 0% MongoDB) | `accepted` | Nối tiếp ADR 0009, ADR 0012, ADR 0014 |
| 0016 | [0016-go-runner-isolation-profiles-and-judge-protocol.md](0016-go-runner-isolation-profiles-and-judge-protocol.md) | Go runner, isolation profiles and judge protocol boundary | `accepted` | Nối tiếp ADR 0003, 0006, 0007, 0009, 0011, 0015 |
| 0017 | [0017-android-native-auth-room-skin-scope.md](0017-android-native-auth-room-skin-scope.md) | Android native auth, offline-first Room and Soft/Sketch skin scope | `accepted` | Nối tiếp ADR 0009, 0010, 0014, 0015 |
| 0018 | [0018-ai-tutor-rag-three-gate-boundary.md](0018-ai-tutor-rag-three-gate-boundary.md) | AI Tutor RAG three-gate boundary and kill-switch on PostgreSQL 17 | `accepted` | Nối tiếp ADR 0009, 0003, 0006, 0015, 0016 |
| 0019 | [0019-polyglot-sql-nosql-read-scaling.md](0019-polyglot-sql-nosql-read-scaling.md) | Polyglot SQL + NoSQL read scaling (PG17 + Redis 7 L2 + MongoDB 8.0 projection) | `accepted` | Mở rộng ADR 0015 (giữ PostgreSQL 17 là nguồn OLTP duy nhất) |
| 0020 | [0020-legacy-api-sealed-reference.md](0020-legacy-api-sealed-reference.md) | `apps/api` is a sealed read-only reference oracle, not a deployed backend | `accepted` (2026-12-30) | Nối tiếp ADR 0009 (boundary gate) và ADR 0015 (Spring là backend sản xuất); thay bước xóa `apps/api` của v2 Phase 6 bằng seal + đường xóa 2 PR |

## ADR 0015–0018: chi tiết duyệt, chủ trì, giả định mở và khóa 09

- Ngày chốt thiết kế (`Date`) của cả 4 ADR: `2026-12-27`. Trạng thái định hướng trong master plan: `accepted` (`- Status: accepted` trong từng tệp — không khẳng định chủ dự án con ngưởi đã ký duyệt).
- **Chủ trì chỉ ghi vai trò (role)** — không gắn tên cá nhân để giả chữ ký.
- **`Approved-by (owner sign-off): pending product owner confirmation where public behavior changes`** trên mọi ADR 0015–0018: mọi thay đổi hành vi công khai (HTTP status/header/field, TTL/replay `operations`, scope `Soft`/`Sketch` trên Android, bật C17, mở cổng AI ra học viên thật) đều chưa có chữ ký chủ sản phẩm. **Mặc định an toàn tới khi chủ dự án ký: giữ hợp đồng hiện hành** (`CODENAVI_OPERATIONS_RETENTION_DAYS=0`, không TTL `codenavi.operations`, AI tắt, C17 tắt, `Soft`/`Sketch` chỉ Web trên Android, API public hiện hành không đổi).

| ADR | Ngày | Trạng thái | Chủ trì (role) | Giả định mở chính | Quyết định phải khóa trước 09 |
|---|---|---|---|---|---|
| [0015](0015-spring-pure-postgresql-modular-monolith.md) | 2026-12-27 | `accepted` | Kiến trúc + Backend lead | (1) `UUIDv7` (`UUID`) cho PK aggregate/công khai + `CHAR(64)` cho hash session + `BIGINT IDENTITY` chỉ cho khóa sequence nội bộ thay vì câu mơ hồ ở `plan.md:2393`; (2) `operations` theo P3 hybrid (sweeper 24h phần chưa materialize, giữ receipt 30 ngày, `expires_at` + sweeper/partition thay Mongo TTL, phát lại có `receiptToken`/`Idempotency-Retry`); (3) Managed PG HA vs self-hosted Patroni; (4) hòa giải module `learning`/`support` vs `tutor` và serializer `recordId` 24-hex ↔ UUIDv7; (5) C17 giữ/hoãn ảnh hưởng tổng công 420–673 vs 416–667 | **`operations` P3 hybrid** (mặc định giữ retention 0 ngày cho tới khi ký); **`UUIDv7` vs `BIGINT IDENTITY`** (khóa bảng quy tắc PK tại 09); dịch vụ PG HA trước 10 (`plan.md:4862`); OpenAPI prod projection 66 path/70 op (`ErrorEnvelope.required`); C17 giữ/hoãn (mục tiêu khóa dự toán ở 09, hạn chót trước J3) |
| [0016](0016-go-runner-isolation-profiles-and-judge-protocol.md) | 2026-12-27 | `accepted` | Judge + Infra lead | (1) Cung cấp host Linux riêng cho go-judge unprivileged và SQL tách cụm (chưa xác nhận ngân sách/host thật); (2) socket-proxy allowlist API vs rootless containerd cho SQL; (3) C17 keep/defer và thứ tự link `-lm`; (4) Rust giữ hoãn hoàn toàn tới khi có `pprof` >25% CPU ngoài sandbox | Chốt ngân sách/phương án cô lập và chủ rollback trước 16 (`plan.md:4863`), host Linux trước S4 ở 02 (`plan.md:4869`); theo dõi **C17 keep/defer** trong gói khóa 09 để chốt ngân sách `420–673` (có C17) vs `416–667` (không C17), hạn ký quyết định chậm nhất **trước J3** (`plan.md:4864`) |
| [0017](0017-android-native-auth-room-skin-scope.md) | 2026-12-27 | `accepted` | Android + UX lead | (1) Scope trục `Soft`/`Sketch`: đề xuất **Web-only v1**, Android chỉ `light`/`dark` (`pending sign-off`, mặc định bảo thủ Web-only); (2) `minSdk`/`targetSdk`/`compileSdk` số cụ thể chưa chốt (không bịa số API hay ngày hạn Play policy); (3) nhà cung cấp OAuth/OIDC phát token cho app và liên kết tài khoản cũ; (4) chính sách giữ/xóa nháp cục bộ khi logout và đồng bộ nháp từ xa (S5) | **`Soft`/`Sketch` scope** (mặc định Web-only trên Android tới khi chủ sản phẩm ký; hạn bắt buộc trước Phase 27/76, khóa cùng lô hợp đồng 09 tại `plan.md:2393`); **`targetSdk`/`minSdk`** khóa số cụ thể tại 09 vào version catalog sau dựng CI sạch và khảo sát thiết bị lớp học (`plan.md:2393,4860`) |
| [0018](0018-ai-tutor-rag-three-gate-boundary.md) | 2026-12-27 | `accepted` | AI + Học liệu + API lead | (1) Mở AI tutor ra học viên thật (thí điểm 94 và mở chính thức 100) chưa có chữ ký — mặc định tắt; (2) quyền xuất dữ liệu (`consentState`/dữ liệu nào gửi nhà cung cấp model/embedding ngoài) chưa duyệt — mặc định chế độ giả/static hint; (3) bật `pgvector` HNSW chỉ khi +0.05 Recall@5 ở Phase 86; (4) thêm cột `key_id` Expand-only cho `platform.erasure_tombstones` vì `CHAR(64)` không chứa `<keyId>:<64-hex>` | Không bật route AI công khai ngoài hợp đồng 09; bổ sung route AI (nếu mở) vào OpenAPI qua quy trình 09/22 trước khi code; giữ mặc định `pgvector` tắt và AI tắt tới sau 18 + 94 + ký riêng 100. Các quyết định 09 bắt buộc của lõi vẫn là `operations` P3, `UUIDv7`/`BIGINT`, `Soft`/`Sketch` và C17 (không phụ thuộc AI có mở hay không — TC-24 chứng minh bỏ AI lõi vẫn đủ chủ) |

### Năm quyết định cần khóa trước 09 (bảng tra nhanh)

| Quyết định | ADR giữ hồ sơ chính | Đề xuất của kiến trúc | Mặc định an toàn nếu chủ dự án chưa ký | Căn cứ |
|---|---|---|---|---|
| `operations` P3 hybrid (retention/phân vùng + hành vi replay khóa hết hạn) | [0015](0015-spring-pure-postgresql-modular-monolith.md) | Sweeper hủy reservation chưa materialize sau 24h (batch 500, chu kỳ 5 phút, đánh dấu `abandoned` trước khi xóa staging); receipt không chứa mã giữ 30 ngày (`expires_at`); trên PG dùng `WHERE expires_at > now()` + partition `DETACH`/`DROP` hoặc sweeper, trên Node thì `$unset` `pendingRecord` chứ không xóa cả tài liệu qua TTL; replay quá hạn có `receiptToken` HMAC đọc lại `records` (`200`) hoặc trả `410`/`409` minh bạch (`Idempotency-Retry: 1`), không bao giờ âm thầm tạo nộp mới | `CODENAVI_OPERATIONS_RETENTION_DAYS=0` (không TTL, không xóa receipt), mã lỗi/header mới chưa áp dụng | [data-ownership-erasure.md](../data-ownership-erasure.md) §3, §6.3; `plan.md:2393,4870` |
| `UUIDv7` vs `BIGINT GENERATED ALWAYS AS IDENTITY` cho PK | [0015](0015-spring-pure-postgresql-modular-monolith.md) | `UUID` lưu `UUIDv7` sinh ở ứng dụng cho aggregate/PK tham chiếu xuyên module (`records.id`, `tasks.id`, `users.id`…); `CHAR(64)` giữ cho PK hash HMAC (`sessions`, `oidc_states`); `BIGINT GENERATED ALWAYS AS IDENTITY` chỉ cho khóa thứ tự nội bộ append-only/partition (`record_histories.id`, `audit.events`/platform nội bộ — nếu lộ ra HTTP JSON thì serialize chuỗi thập phân int64); bảng trạng thái giữ PK composite tự nhiên theo DDL; quyết thêm mapping/serializer `recordId` 24-hex cũ ↔ UUIDv7 | Giữ định dạng ID và hợp đồng Node hiện tại tới khi ký; DDL `V0001..V0013` coi là bản nháp chưa chốt cuối | `plan.md:2393` mâu thuẫn với `plan.md:2778-2791` và DDL `postgresql-backend-architecture.md` (`record_histories` dòng 389) |
| `Soft`/`Sketch` scope trên Android | [0017](0017-android-native-auth-room-skin-scope.md) | Web-only ở v1: Web giữ ma trận 8 tổ hợp (`light/dark × soft/sketch × vi/en`), Compose chỉ nhận token tĩnh `light`/`dark` (`CompositionLocal`) và kiểm 4 tổ hợp `light/dark × vi/en`. Port `Soft`/`Sketch` lên Compose để sau MVP, nếu ký thì trừ đúng 1 item tùy chọn `4–7` ngày tại mốc `11` (đề xuất ước lượng Phase 24, `activeByDefault: false`, không tính vào ngân sách v1 và không ghi ở mốc 05) | **Web-only** trên Android (`pending sign-off`, bảo thủ giữ mặc định tới chữ ký chủ sản phẩm) | `plan.md:2393,3006,4208,4871` |
| `targetSdk` / `minSdk` (và `compileSdk`, bộ phiên bản Android) | [0017](0017-android-native-auth-room-skin-scope.md) | Áp dụng bản đề xuất từ [version-catalog.md](../version-catalog.md) (đã có trên đĩa ngày 2026-12-27 nhờ phiên chạy song song): `targetSdk` `36` (đã đối chiếu trang chính sách Play Console chính thức, trạng thái `VERIFIED_METADATA` + build APK), `compileSdk` `37`, `minSdk` `26` là ứng viên tạm kỹ thuật — việc chọn cuối `minSdk` theo máy lớp học vẫn `NOT_RUN` trong catalog đó; chốt chính thức sau CI sạch (`NOT_RUN_CI` hiện nay) + khảo sát máy lớp học và ký của chủ dự án | Dùng các giá trị ứng viên trong catalog 09 (chưa coi là đã ký chính sách phát hành); ADR 0017 không tự bịa số API hay ngày hạn Play riêng | `plan.md:2393,4860` và [version-catalog.md](../version-catalog.md) |

| C17 keep/defer (J3 thí điểm `c` trên bài 01–04) | [0016](0016-go-runner-isolation-profiles-and-judge-protocol.md) | Mặc định **hoãn C17** để giữ bộ lõi 7 runtime và 128 cặp thuật toán; nếu ký giữ thì bật đúng phạm vi 4 bài `stdin_stdout` `01`–`04` (thêm `c` vào `RUNTIMES`/`MODE_RUNTIMES`, enum `runtime` của `job-v1`, `JUDGE_RUNTIMES` ở `judge-metrics.ts`, 4 chỗ map ngôn ngữ web và manifest `01`–`04` để dossier đếm `132` cặp thuật toán thay `128`), trừ đúng **một** lần ngân sách `4–6` ngày (`program: "C17"`, mốc `"04"`, không nhân đôi sang 16) | Hoãn C17 (`C17_ENABLED=false` hoặc chưa có cờ), giữ `JUDGE_RUNTIMES` 7 giá trị và manifest hiện tại (`128` cặp thuật toán) | `plan.md:294-295,785-803,2352,4864` (mốc chót trước J3; đưa vào theo dõi dự toán 09) |

> Ghi chú trạng thái tệp catalog tại lần kiểm tra cuối 2026-12-27: docs/version-catalog.md đã tồn tại trên đĩa (đã liên kết ở trên bằng đường dẫn tương đối tới docs). Thư mục dự án Android mục tiêu (apps/android) và gradle/libs.versions.toml bên trong nó vẫn chưa tồn tại trên đĩa, nên chỉ được ghi dạng chữ thường không backtick hoặc trong blockquote/fence có nhãn evidence record để gate doc-links không báo deadpath.

`Approved-by (owner sign-off)` cho cả 5 quyết định trên: **pending product owner confirmation where public behavior changes**. Chưa ghi tên cá nhân duyệt cụ thể vì chưa có biên bản ký của chủ dự án.

## Single-owner mapping D8 / D9 / J6 / O6 và ngân sách ghi một lần

Nguyên tắc chống tính công hai lần: mỗi chương trình `D8`, `D9`, `J6`, `O6` xuất hiện với trường `program` trong `effortItems` **tại đúng 1 ADR, đúng 1 mốc (`milestone`) và đúng 1 nhóm chủ trì (`owner`)**. Tổng `sumMin`/`sumMax` trong từng JSON ledger của mỗi ADR bằng đúng tổng `minDays`/`maxDays` của mảng `effortItems` trong ADR đó. Mọi `rollupReferences` đều mang `rollupOnly: true` và **không bao giờ** được cộng vào tổng item rồi (chúng là khung bao trùng lắp của phase/toàn kế hoạch, hoặc rollup RAG độc lập).

| Program | ADR sở hữu duy nhất | Mốc tính công duy nhất | Chủ trì duy nhất | Tổng công item còn lại | Dùng lại ngay (0 trừ trùng) | Làm mới (ngân sách trong mốc) |
|---|---|---|---|---|---|---|
| **D8** | 0015 | `10` | Kiến trúc + Backend lead | `5–8` ngày (4 item `0.5–1 + 1.5–2.5 + 1.5–2.5 + 1.5–2`) | Layout 9 context × 4 lớp; `ContestCorePort` đã xóa (`85e35de`); `releaseRun` đã gỡ; `authorizeProblem` đã gắn trước hint (`game-controller.ts:106`); `SubmissionAdmissionReadPort`; index unique `record.histories`; TTL `oidcstates`; `dependency-rules-spring-map.md` | Ma trận biên + DB role trên Spring, port use-case cho quota/reservation, chốt seed chỉ qua use case (đóng pattern 4 `updateOne` trực tiếp ở target), gate ArchUnit/Konsist/Gradle cho 21+4 rule. Không tính lại ở mốc 03 hay 15 |
| **D9** | 0015 | `15` | Kiến trúc + Backend lead | `5–8` ngày (3 item `2–3 + 1–2 + 2–3` = D9.A/B/C trên target) | ADR 0014 bridge + 5 `.d.cts`; đặc tả `Pick` 3 port từ `SubmissionRecordReadPort` 7 method; logic thuần `projectionInputs`/`worldRows` | 3 interface `ContestRecordReadPort`/`GameRecordReadPort`/`LeaderboardRecordReadPort` trên Spring `submission.api`, nguồn quy tắc capability/game projection duy nhất, tách module lifecycle/contract trên Spring. Không tính lại ở 03/10/12 |
| **J6** | 0016 | `16` | Judge + Infra lead | `8–13` ngày (J6.1–J6.4 target: `1–2 + 2–3 + 2–3 + 3–5`); riêng J6.0 `1–2` đã xong (`9–15` = `1–2` + `8–13`) | J6.0 `evidence-identity.ts` đã land; golden fixture 04; comparator Python SQL giữ nguyên; codec/contract Go WIP (`workers/go-runner/internal/contract`) | Ranh giới module Go/Python đích và parity hợp đồng `job-v1` ở mốc 16 (`plan.md:2352` giao 16 sở hữu mã Go, dùng lại Python/test SQL). Việc chỉ đổi đường dẫn file Node vì thẩm mỹ không được đánh dấu là đã làm và không cấp ngân sách lặp (`plan.md:2351,2356`) |
| **O6** | 0015 | `07` | QA + Vận hành | `3–5` ngày (`O6.A 1–2`, `O6.B 1–2`, `O6.C 1`) | `data-reconciliation.md`, `tests/infra/reconcile-data.test.mjs`, `tests/infra/certification-scripts.test.mjs`, fixture quyền hiện có | `O6.A` runner argv dùng chung, `O6.B` tách 4 defect checker của reconcile giữ CLI/exit code, `O6.C` fixture factory + Playwright locator chung. 17/18 chỉ kiểm/đóng hồ sơ, không trừ ngân sách O6 lần hai |

Các khoản **không cộng vào `effortItems`** (được TC-24 kiểm tra riêng):

- **Delta kiến trúc thuần PostgreSQL 17 HA `+12–20d`** (`plan.md:254,2926`) của ADR 0015: đặt ở `rollupReferences` (`rollupOnly: true`) vì nó là delta so sánh phương án DB chồng lên các phase 10/15/16/17, không phải danh mục việc rồi. Cặp so sánh `+14–24d` của phương án lai Mongo+PG bị loại chỉ ghi trong văn để đối chiếu.
- **C17 `4–6` ngày**: nằm ở **đúng 1 item** `program: "C17"` (`J3-C17-pilot-optional-once`, `optional: true`, mốc `"04"`) trong ledger của ADR 0016. Tổng `sumMin/sumMax` của ledger 0016 (`12–19`) = J6 (`8–13`) + C17 (`4–6`); tổng công lõi active (`8–13`) chỉ gồm J6. Khi `withoutC17: true`, model bỏ đúng item đó và delta ngân sách giảm đúng `4` min / `6` max — bằng `420–673` trừ `416–667` (`plan.md:252,279–280`).
- **Trục `Soft`/`Sketch` trên Android (`4–7` ngày tùy chọn, đề xuất ước lượng Phase 24)**: nằm ở đúng 1 item `program: "ANDROID-SKIN-SOFT-SKETCH"` (`optional: true`, `activeByDefault: false`, mốc `"11"`, owner `"Android + UX lead"`) trong ADR 0017. `activeSumMin/activeSumMax` (`14–21`) là tổng 3 item active nằm gọn trong khung Phase 11 `16–24` (chênh `2–3` ngày min còn lại là buffer tích hợp chưa phân bổ trong chính khung `16–24`); mốc `05` và `13` nhận **0** ngày cho khoản này.
- **RAG độc lập `46–77` ngày**: nằm **đúng một lần** ở `rollupReferences` của ADR 0018 với `rollupOnly: true` và `budgetKind: "rag-total"` (`46–77` = `44–73` cho 13 phase 82–94 + `2–4` cho Phase 100). `effortItems` của ADR 0018 rỗng (`sumMin=0, sumMax=0`). Khi bỏ AI độc lập (`withoutStandaloneAi: true`), ngân sách RAG active giảm `46–77 → 0`, còn tổng `effortItems` lõi **không đổi một phần nhỏ nào** và `tutor-rag-optional` không có bất kỳ phụ thuộc bắt buộc nào trỏ tới.
- **Tổng công toàn kế hoạch** (`420–673` có C17 / `416–667` hoãn C17 tại `plan.md:252,279–280`) là rollup trước điều chỉnh giao nhau theo `plan.md:252,2356`; chỉ nằm ở `rollupReferences` để đối chiếu, không cộng vào ledger item. Phase 24 bản thân trong mốc 09 tốn **0 ngày công thêm**.

## Biểu đồ phụ thuộc năng lực lõi và kịch bản TC-24 (bỏ Rust, bỏ C17, bỏ AI riêng)

Khối JSON dưới đây là **bản kê khai chuẩn duy nhất (canonical manifest)** do `tests/infra/architecture-decisions-tc24.test.mjs` và `tests/infra/core-ownership-model.mjs` đọc trực tiếp. Quy ước:

- Mỗi năng lực có **đúng một** `ownerModule` thuộc tập cho phép `spring`, `go-runner`, `python-sql`, `web`, `android`. Không có module `rust` hay `mongo` trong năng lực lõi.
- Năng lực lõi (`optional: false`): `admission`, `queue-scheduling`, `judge-algorithm`, `judge-sql`, `judge-patterns`, `judge-sysdesign`, `scoreboard-stars`, `identity-session`, `android-client`, `web-client`.
- Năng lực tùy chọn duy nhất trong đồ thị: `tutor-rag-optional` (`optional: true`, `ownerModule: "spring"`, `dependsOn: ["identity-session"]` — chiều phụ thuộc đi **từ** năng lực phụ thuộc **đến** năng lực nền). Không có năng lực lõi nào `dependsOn` (trực tiếp hoặc bắc cầu) vào `tutor-rag-optional`.
- Kịch bản `evaluateCoreOwnership({ withoutRust, withoutC17, withoutStandaloneAi })` kiểm tra cả trạng thái gốc lẫn 3 phép bỏ từng thứ và bỏ đồng thi cả ba: số runtime Rust hoạt động `rustRuntimeCount === 0`, mọi năng lực lõi còn nguyên chủ, tập runtime chứng nhận so với `JUDGE_RUNTIMES` thật trong `apps/api/src/platform/observability/judge-metrics.ts` và `RUNTIMES` trong `packages/contracts/index.cjs` (đều 7 runtime, không `c`, không `rust`), số cặp nội dung tính từ `readContent` trong `infra/release/candidate-dossier.mjs` (live `99` bài, `128` cặp thuật toán, tổng 4 trụ cột `272` cặp; kịch bản giả định bật C17 cộng thêm 4 manifest `01`–`04` mới ra `132` cặp thuật toán — không sửa manifest thật trên đĩa), delta C17 `4–6` chỉ được tính tối đa một lần, và bao đóng bắc cầu `dependsOn` (tính qua đóng bao phụ thuộc ngược + sắp xếp topo) chứng minh 0 cạnh treo sau khi xóa `tutor-rag-optional`.

```json
{
  "manifestVersion": 1,
  "kind": "core-capability-ownership",
  "adrSet": ["0015", "0016", "0017", "0018"],
  "allowedOwnerModules": ["spring", "go-runner", "python-sql", "web", "android"],
  "capabilities": [
    {
      "id": "admission",
      "ownerModule": "spring",
      "optional": false,
      "dependsOn": [],
      "tags": ["core", "submission-admission"],
      "owningAdr": "0015"
    },
    {
      "id": "queue-scheduling",
      "ownerModule": "spring",
      "optional": false,
      "dependsOn": ["admission"],
      "tags": ["core", "queue", "lease-fencing"],
      "owningAdr": "0015"
    },
    {
      "id": "judge-algorithm",
      "ownerModule": "go-runner",
      "optional": false,
      "dependsOn": ["queue-scheduling"],
      "tags": ["core", "judge", "algorithm"],
      "owningAdr": "0016"
    },
    {
      "id": "judge-sql",
      "ownerModule": "python-sql",
      "optional": false,
      "dependsOn": ["queue-scheduling"],
      "tags": ["core", "judge", "sql"],
      "owningAdr": "0016"
    },
    {
      "id": "judge-patterns",
      "ownerModule": "go-runner",
      "optional": false,
      "dependsOn": ["queue-scheduling"],
      "tags": ["core", "judge", "patterns"],
      "owningAdr": "0016"
    },
    {
      "id": "judge-sysdesign",
      "ownerModule": "go-runner",
      "optional": false,
      "dependsOn": ["queue-scheduling"],
      "tags": ["core", "judge", "sysdesign"],
      "owningAdr": "0016"
    },
    {
      "id": "scoreboard-stars",
      "ownerModule": "spring",
      "optional": false,
      "dependsOn": ["judge-algorithm", "judge-sql", "judge-patterns", "judge-sysdesign"],
      "tags": ["core", "scoring", "leaderboard", "game-stars"],
      "owningAdr": "0015"
    },
    {
      "id": "identity-session",
      "ownerModule": "spring",
      "optional": false,
      "dependsOn": [],
      "tags": ["core", "identity", "session"],
      "owningAdr": "0015"
    },
    {
      "id": "android-client",
      "ownerModule": "android",
      "optional": false,
      "dependsOn": ["identity-session", "admission"],
      "tags": ["core", "client", "android"],
      "owningAdr": "0017"
    },
    {
      "id": "web-client",
      "ownerModule": "web",
      "optional": false,
      "dependsOn": ["identity-session", "admission"],
      "tags": ["core", "client", "web"],
      "owningAdr": "0015"
    },
    {
      "id": "tutor-rag-optional",
      "ownerModule": "spring",
      "optional": true,
      "dependsOn": ["identity-session"],
      "tags": ["optional", "ai-tutor", "rag"],
      "owningAdr": "0018"
    }
  ],
  "requiredCoreCapabilities": [
    "admission",
    "queue-scheduling",
    "judge-algorithm",
    "judge-sql",
    "judge-patterns",
    "judge-sysdesign",
    "scoreboard-stars",
    "identity-session",
    "android-client",
    "web-client"
  ],
  "optionalCapabilityIds": ["tutor-rag-optional"],
  "runtimeExtensionRegistry": [
    {
      "id": "rust-hotspot-codec-experiment",
      "language": "rust",
      "enabledByDefault": false,
      "optional": true,
      "sourcePlanRef": "plan.md:3555-3575"
    }
  ],
  "programOwnership": {
    "D8": {
      "adr": "0015",
      "milestone": "10",
      "owner": "Kiến trúc + Backend lead",
      "minDays": 5,
      "maxDays": 8
    },
    "D9": {
      "adr": "0015",
      "milestone": "15",
      "owner": "Kiến trúc + Backend lead",
      "minDays": 5,
      "maxDays": 8
    },
    "J6": {
      "adr": "0016",
      "milestone": "16",
      "owner": "Judge + Infra lead",
      "minDays": 8,
      "maxDays": 13
    },
    "O6": {
      "adr": "0015",
      "milestone": "07",
      "owner": "QA + Vận hành",
      "minDays": 3,
      "maxDays": 5
    }
  },
  "optionalPrograms": {
    "C17": {
      "adr": "0016",
      "milestone": "04",
      "owner": "Judge + Infra lead",
      "minDays": 4,
      "maxDays": 6,
      "activeByDefault": false
    },
    "ANDROID-SKIN-SOFT-SKETCH": {
      "adr": "0017",
      "milestone": "11",
      "owner": "Android + UX lead",
      "minDays": 4,
      "maxDays": 7,
      "activeByDefault": false
    }
  }
}
```

## Kết quả kiểm tra và giới hạn bằng chứng (tính trung thực)

- **Đã chạy tại Phase 24 (kết quả chi tiết trong log và báo cáo Phase 24):** kiểm chứng định dạng 4 ADR mới, tính đúng tổng ledger và sở hữu đơn nhất của D8/D9/J6/O6, 3 kịch bản gỡ bỏ Rust/C17/AI riêng và các ca tự kiểm âm tính bằng `node --test tests/infra/architecture-decisions-tc24.test.mjs`; gate hợp đồng miền hiện có (`tests/api/domain-contract.test.ts`, `tests/api/openapi-contract.test.ts`); gate liên kết tài liệu `node infra/scripts/gates/check-doc-links.mjs` trên `docs/adr/README.md` và 4 ADR mới.
- **Không chạy / chưa chứng minh tại Phase 24 (`NOT_RUN` / `BLOCKED_CAPABILITY`):** diễn tập cô lập sandbox Linux go-judge/seccomp/cgroups v2 trên host thật (`JUDGE-001`), thoát Docker socket cho SQL (`SQL-001`), failover Patroni `kill -9` `RPO=0`, `pgBackRest` PITR + Post-PITR Tombstone Replay (`OJ-DRILL-01..06`), `EXPLAIN` 9 truy vấn nóng trên 100k bản ghi trên cụm HA thật, cổng mô hình thật của AI RAG (`RAG-01..08` với nhà cung cấp thật) và màn hình thiết bị Android thật (apps/android chưa tồn tại). Trạng thái `accepted` ở đây là **chấp thuận định hướng kiến trúc trong tài liệu theo kế hoạch tổng**, không phải chứng nhận hệ thống đang chạy trên môi trường thật.
- **An toàn làm việc đồng loạt:** Phase 24 chỉ tạo tệp mới, không sửa ADR `0001`–`0014`, `docs/README.md` gốc, `plan.md`, `infra/scripts/gates/boundaries.mjs`, `package.json` hay mã apps/server/`apps/api` của các phiên chạy song song, và không thực hiện bất kỳ thao tác Git nào.
