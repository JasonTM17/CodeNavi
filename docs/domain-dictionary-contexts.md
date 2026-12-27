# Từ điển nghiệp vụ, ranh giới ngữ cảnh và sở hữu trường (Phase 20 · TC-20)

Tài liệu này là bằng chứng của Phase 20 (TC-20): định nghĩa thống nhất cho `domain`, `level`, `problem`, `revision`, `publication`, `submission`, `attempt`, `job` (worker task), `hint` và `profile`; ánh xạ 9 bounded context của Node sang 11 module Spring đích cùng nhóm `system` (và vị trí của `tutor`/`platform`); bảng chủ ghi duy nhất và danh sách bên đọc cho từng collection/field group; danh mục sự kiện cho từng cặp bên phát–bên nhận theo Event Envelope v1; đóng dấu loại bỏ 3 vùng mơ hồ.

Tài liệu đọc kết nối với bằng chứng 12 tuyến của Phase 19 tại [architecture-journey-flows.md](./architecture-journey-flows.md). Các quy tắc liên quan nằm ở [ADR 0004](./adr/0004-ungraded-custom-runs.md), [ADR 0008](./adr/0008-replay-safe-contest-projection.md), [ADR 0009](./adr/0009-modular-monolith-service-boundaries.md), [ADR 0010](./adr/0010-game-progression-and-star-semantics.md) và bảng 24 collection tại [database-inventory.md](./audit/database-inventory.md).

## 1. Mốc chụp và quy ước chứng cứ

| Mục | Giá trị tại thời điểm chụp |
|---|---|
| Ngày chụp | 2026-12-27 |
| HEAD (`git rev-parse HEAD`) | `85e35dea08872a7721912301b8db553411f60987` |
| Nhánh | `main` |
| Trạng thái cây | Có thay đổi cục bộ chưa commit của các phiên song song (gồm cả `apps/api/src/bootstrap/content/problem-seeder.ts` và `apps/api/src/platform/contracts/ports.ts`). Mọi con số trong tài liệu này đo trực tiếp trên nội dung **live** đọc lúc chạy kiểm tra, không chép từ báo cáo cũ. |
| Danh sách 9 context Node thật (`apps/api/src/contexts`) | `identity`, `audit`, `catalog`, `authoring`, `submission`, `judging`, `game`, `contest`, `leaderboard` (đủ 9 thư mục, khớp tập 9 route handler được mount) |
| Kho dữ liệu sở hữu | 24 collection trong `DATA_OWNERSHIP` của `infra/scripts/gates/boundaries.mjs`, khớp 24 dòng bảng Authoritative collections trong `docs/audit/database-inventory.md` (gate so từng dòng, một collection đúng một context chủ mở collection) |
| Bản mẫu đích | Spring Boot Kotlin (apps/server, 11 module nghiệp vụ trong `settings.gradle.kts` của đặc tả tại Phase 10/15) + schema PostgreSQL 17 thuần (13 schema: 11 schema nghiệp vụ tương ứng module, schema `tutor` và schema `platform`) + worker ngoài tiến trình |

Quy ước ghi nhãn sự kiện và tên trường:

- **[Nguồn hiện có]** là chuỗi literal hoặc hành vi đọc thấy trực tiếp trong mã Node hiện tại.
- **[ĐỀ XUẤT ĐÍCH]** là `eventType` hoặc cột PostgreSQL đề xuất cho hợp đồng Spring/worker tương lai theo Event Envelope v1 — chưa tồn tại như một bus sự kiện chạy thật trong Node. Hiện tại Node **không có message broker** (ADR 0009 mục 6): liên context đi qua port gọi đồng bộ trong cùng tiến trình và ghi audit rồi mới trả phản hồi.
- Trong các bảng sở hữu, cột **Chủ ghi (`writerContext`)** là context duy nhất được quyền ghi field group đó. Các context khác muốn thay đổi phải gọi use case/port của chủ ghi (hoặc phát lệnh/sự kiện tới chủ ghi ở đích), không tự mở collection và ghi.

## 2. Bốn khái niệm dễ trộn: `levelId`, `problemId`, `pillar`, `mode`

Đây là điểm bẫy lớn nhất khi chuyển dữ liệu từ Mongo sang PostgreSQL:

| Thuộc tính | Kiểu thật trong nguồn | Giá trị / số lượng chính xác | Nơi khai báo và đo bằng |
|---|---|---|---|
| `levelId` | **`string`** khi nằm trong `campaign.json` (`"1"`..`"99"`); **integer** khi đi qua body HTTP `/game/runs` và `/game/hints` | 99 level trong 12 world (`totals` = `{"worlds":12,"chapters":14,"levels":99}`); `campaign.json` `level.status` đều là literal `'published'` (100/100 là `'published'`, 99 level) | `CampaignLevel.levelId: string` trong `apps/api/src/platform/contracts/ports.ts`; file `content/game/campaign.json`. Ở HTTP, `game-dto.ts` `assertLevelId` đòi `Number.isSafeInteger(body.levelId) && body.levelId >= 1`, rồi gán `problemId: input.levelId` khi dựng `gameSubmissionBody`. |
| `problemId` | **`number` (integer)** trong catalog và record (`records.pid`); `problems` collection dùng tên cột **`docId`** cho cùng số này | 99 `problemId` được ghim trong 4 file `catalog.json` của track, chạy từ 1 đến 99 | `CatalogEntry.problemId: number` và `entry.manifest` tại `problem-seeder.ts`; `parseSubmissionRequest` trong `packages/contracts/index.cjs` kiểm `integer(value.problemId, 'problemId', 1)`; khóa `{domainId, docId}` của `problems` tại `catalog-repository.ts`. |
| `pillar` | **`string`** nhóm trụ cột campaign | **4 giá trị**: `system_design` (20 level), `design_pattern` (15 level), `algorithm` (32 level), `sql` (32 level) — tổng 99 | `campaign.json` `levels[].pillar` và `worlds[].pillar`; interface `CampaignLevel.pillar: string` trong `ports.ts`. Đừng nhầm với `track` (`'system-design'`, `'design-patterns'`, `'algorithms'`, `'sql'` — tên thư mục trong `campaign.json` `levels[].track` và `CatalogEntry.track`). |
| `mode` | **`string`** chế độ chấm (execution mode) trên manifest và record | **6 giá trị**: `['stdin_stdout', 'function', 'class_sequence', 'sql_query', 'system_design', 'design_pattern']` | `EXECUTION_MODES` export từ `packages/contracts/index.cjs` (đọc trực tiếp từ schema contract); `records.codenavi.mode` gán `revision.manifest.mode` tại `submission-context.ts`. |

Quan hệ và bất biến giữa bốn thứ trên (đã chạy script đối chiếu toàn bộ 99 level):

1. **Đồng nhất số nhưng khác kiểu**: với cả 99 level trong `content/game/campaign.json`, `Number(level.levelId)` bằng đúng `problemId` được ghim trong `catalog.json` của `slug` tương ứng (kết quả đo: `99/99` khớp, 0 lệch, min=1, max=99). Dù vậy không được dùng phép so sánh lỏng `==` tùy tiện: `GameContext.reserveRun` chuẩn hóa bằng `String(levelId)` để so khớp `campaign.levels[].levelId` (string), còn `GameContext.bestFromInputs` chuẩn hóa bằng `String(record.pid)` để gộp sao theo level. Hai chỗ chuẩn hóa này đang bù cho nhau một cách ngầm — khi chuyển sang Spring phải chọn **một kiểu cột rõ ràng** (`level_id` trong `game` là mã string hoặc cột số có ràng buộc FK/logic sang `problem_id` rõ nghĩa, cấm trộn hai kiểu trong cùng một khóa JSONB/index).
2. **`pillar` là tập 4 nhóm sở hữu, `mode` là tập 6 cách chấm** — không phải cùng một enum:
   - `pillar = 'system_design'` tương ứng duy nhất `mode = 'system_design'`.
   - `pillar = 'design_pattern'` tương ứng duy nhất `mode = 'design_pattern'`.
   - `pillar = 'algorithm'` bao phủ **3** `mode` thuộc `ALGORITHM_MODES` (`stdin_stdout`, `function`, `class_sequence` trong `packages/contracts/index.cjs`).
   - `pillar = 'sql'` tương ứng `mode = 'sql_query'`.
   - Vì vậy `records.codenavi.mode` lưu 1 trong 6 giá trị `mode`, còn `GameRepository` dùng hằng `CAMPAIGN_MODES` gồm **cả 6 chuỗi `mode`** (không phải 4 chuỗi `pillar`) để lọc record đưa vào replay tiến độ (`game-repository.ts:11,54-55`). Tên tham số `pillars` của `finishedCampaignRecords` ở tầng dưới thực chất là danh sách `mode` (`submission-repository.ts:107-115` đặt nó vào `'codenavi.mode': { $in: pillars }`) — một tên gọi gây nhầm cần sửa thành `modes` khi port sang Spring, giữ nguyên semantics lọc `mode`.
3. **`purpose` cũng là một trục riêng, không lẫn `mode`**: `PURPOSES` trong `packages/contracts/index.cjs` có **3** giá trị `['run', 'submit', 'validate']`, nhưng trên collection `records` do học viên tạo, `codenavi.purpose` chỉ nhận `'run'` hoặc `'submit'`. `'validate'` chỉ xuất hiện trong job tạm thời của `authoring.validateDraft` (chạy reference/mutant đồng bộ tại `authoring-context.ts:131-165`) và không tạo bản ghi `records`.

## 3. Từ điển nghiệp vụ tổng hợp (chủ tạo ID, vòng đởi, bất biến, chủ ghi, bên đọc)

Bảng tóm tắt chủ ghi (`writerContext` là context duy nhất được ghi bản ghi gốc/collection nền):

| Thuật ngữ | Định danh / khóa chính trong Node | Chủ tạo ID | Trạng thái vòng đởi (chuỗi literal từ code) | Chủ ghi duy nhất (`writerContext`) | Danh sách bên đọc chính |
|---|---|---|---|---|---|
| `domain` (tenant/phạm vi dữ liệu) | `domainId` (string; mặc định `'default'`) trên hầu hết document, hoặc `domain_id` ở PG | Cấu hình triển khai (`createApp` options `domainId`, mặc định `'default'` tại `app.ts:104`), không có bảng `domains` trong Mongo | Không có state machine riêng; là phạm vi cô lập bất biến trong khóa duy nhất của từng collection | Không có collection riêng — mọi writer ghi `domainId` theo context sở hữu collection đó; ở đích `domain_id` do `identity`/tenant context đặt vào envelope, module nào ghi bảng của module đó | Tất cả 9 context (mọi truy vấn và khóa unique đều kèm `domainId`/`domain_id`) |
| `level` (màn chơi campaign) | `levelId` string (`"41"`) trong `campaign.json`, map 1–1 tới `problemId` integer | Generator content `infra/scripts/content/content-campaign.mjs` sinh `content/game/campaign.json` từ catalog Git (không phải runtime sinh) | Trên manifest: `status: 'published'`. Với người chơi (bản chiếu suy ra, không lưu cột trạng thái): world `locked`/`unlocked` — world 1 luôn mở, ngưỡng `0.7` sao các world trước (`worldUnlockRatio`), **đã mở thì không khóa lại** | Không ghi runtime vào `campaign.json` (file Git). Bản chiếu tiến độ thuộc đọc của `game` (suy ra từ `records` + `hintunlocks`); fact lưu kèm level là của `game` | `game` (map/profile/weekly/openHint/reserveRun); học viên qua HTTP `/game/map`, `/game/profile`; không context nào ghi đè file manifest lúc chạy |
| `problem` (bài trong kho bài) | `docId` integer trong `problems` = `problemId` integer (`records.pid`, `bookmarks.pid`) | `CatalogRepository.nextProblemId` (`max(docId)+1` trong cùng `domainId`) khi `POST /authoring/problems`, hoặc `problemId` ghim từ `catalog.json` khi seed; không dùng `ObjectId` làm public id | `hidden: boolean` trên `problems` (`true` khi tạo nháp / archive bản active; `false` khi publish). DTO lọc bằng `canViewProblem`; không có chuỗi status riêng trên `problems` | `catalog` (`problems` và `bookmarks`) — kể cả khi `authoring.publish`/`archive` muốn đổi `hidden`, phải gọi `CatalogPort.setVisibility` do `catalog` thực thi | `catalog` (list/detail), `submission` và `game` và `contest` (kiểm quyền qua `authorizeProblem`/`getProblemDoc`), `authoring` (sở hữu/scope tác giả), `leaderboard` (đọc `publicProblemIds` để lọc bảng luyện tập) |
| `revision` (bản đề bất biến) | `_id` string (`revisionId`): UUID v4 `randomUUID()` tại `AuthoringContext.createDraft`, khớp `REVISION_ID_PATTERN`; seeder dùng dạng tất định `00000000-0000-4000-8000-...` khi đi đường upsert cũ | `AuthoringContext.createDraft` (`authoring` context) | `status` ∈ `'draft'` → `'validated'` → `'published'` → `'archived'` (riêng `'published'` có thể publish lại để khôi phục; `'draft'` publish trực tiếp bị từ chối `409 VALIDATED_REVISION_REQUIRED`; `'archived'` không được publish lại) | `authoring` (`codenavi.revisions`) | `authoring` (validate/publish/archive/list/detail/preview), `submission` (`AuthoringPort.revision` lúc submit/rejudge), `judging` (`authoring` port đọc manifest/phục vụ chấm và kiểm chứng), `contest` (`activeRevision` lúc tạo contest qua facade), `catalog` (đọc bản active để dựng `publicProblem` DTO) |
| `publication` (con trỏ bản công khai active) | Khóa tự nhiên `(domainId, problemId)` unique trên `codenavi.publications` (`_id` ObjectId ngầm) | `AuthoringRepository.ensurePublication` (`$setOnInsert: { epoch: 0 }`); chỉ một row cho mỗi `(domainId, problemId)` | Row tồn tại mãi sau lần chạm đầu; `revisionId`/`digest` **có mặt** khi đang active, hoặc bị `$unset` (giá trị `undefined`) khi archive bản đang active. Không lưu chuỗi `status` riêng trên row publication | `authoring` (`codenavi.publications`, chỉ ghi khi giữ `lockToken`+`lockUntil` hợp lệ và đúng `epoch`) | `authoring` (`activeRevision`), `submission` (kiểm `active._id === revision._id` trong `submit` tại `submission-context.ts:261-265`), `contest` (kiểm bài active khi tạo contest), `catalog` qua `activeRevision` facade khi đọc trang bài |
| `submission` (bản ghi chạy/nộp) | `_id` ObjectId (`records._id`); DTO công khai phát `recordId` là chuỗi hex 24 ký tự (`String(record._id)`) | `SubmissionContext.submit` (`new ObjectId()` tại `submission-context.ts:307`) | `codenavi.lifecycle` ∈ `ACTIVE = ['queued', 'preparing', 'compiling', 'running', 'checking']` và `TERMINAL = ['finished', 'canceled']` (tổng 7 literal trong `domain/validation/primitives.cjs`). Cột native `status` là integer `STATUS` (`0` WAITING, `1` ACCEPTED, `20` JUDGING, `30` IGNORED…), khác hẳn chuỗi `status` của revision/contest/user | `submission` (`records`, `record.histories`, `codenavi.operations`, `codenavi.admission.locks`). Mọi ghi lease/verdict từ vòng chấm của `judging` đều đi qua `JudgingRecordStore` do `submission` cài đặt (`SubmissionRecordStore`), không ai mở `records` thô từ context khác | `submission` (`getRecord`, lịch sử `/submissions`); `judging` (đọc/claim qua `JudgingRecordStore`); `leaderboard` (`finishedSubmitRecords`, `hasSolvedSubmission`, `hasSubmission`, `acceptedStarRows` qua `SubmissionRecordReadPort`); `contest` (`scoreboardRecords`); `game` (`finishedCampaignRecords`, `weeklyCampaignRecords`); `support` ở đích chỉ giữ tham chiếu `record_id` kiểm quyền |
| `attempt` (một thế hệ/lần chấm của record) | Không phải collection riêng trong Node: là cụm trường `codenavi.attemptId` (UUID), `codenavi.generation` (int ≥ 1), `codenavi.sequence` trên `records`. Ở PG đích mới có bảng `judging.task_attempts` | `attemptId` đầu tiên do `SubmissionContext.submit` sinh bằng `randomUUID()` (`submission-context.ts:341`); tái sinh khi mất lease/requeue (`submission-record-store.ts:212`) hoặc khi rejudge (`submission-repository.ts` rejudge path) | Không lưu `attemptStatus` riêng trong Node; trạng thái thử nghiệm suy ra từ `codenavi.lifecycle` + so khớp fence `(attemptId, generation, leaseHash, leaseUntil, sequence)`. Ở đích `judging.task_attempts.outcome` ∈ `('completed', 'cancelled', 'lease_expired', 'infra_error', 'stale_rejected')` | Trên Node: `submission` (cột `records.codenavi.*` do `SubmissionRecordStore` ghi theo lệnh từ `judging`). Trên Spring đích: `judging` là chủ ghi duy nhất của `judging.task_attempts` (append-only) và lease trên `judging.tasks` | `submission` (fence finalize/cancel/requeue/rejudge), `judging` (claim, renew lease, đối chiếu kết quả worker); không đọc công khai `attemptId`/`leaseToken` trong DTO |
| `job` (đơn vị giao worker / queue task) | Node: `tasks._id` = `queueId(rid, generation)` (ObjectId tất định). Spring đích: `jobId` ↔ `judging.tasks.id` (`UUID` PK chuẩn UUIDv7), `UNIQUE (record_id, generation)` | `JudgingRepository.enqueueTask` (`tasks._id` sinh từ hàm `queueId` tại `platform/execution/grading-ids.ts`) — caller là `submission` gọi qua `PipelinePort.enqueue`, chủ thực thi ghi là `judging` | Node `tasks.status` ∈ `'pending'` (mới enqueue hoặc route đổi bị requeue) → `'claimed'` (đã `findOneAndUpdate` claim); hoàn tất chạy xong thì row bị `deleteOne` (không giữ `'completed'` trên Mongo). Spring đích `judging.tasks.status` ∈ `('pending', 'leased', 'completed', 'cancelled', 'dead_letter')` | `judging` (`tasks` và `codenavi.executor.capabilities`) | Chỉ `judging` đọc/ghi `tasks` thô (`submission` đưa việc vào hàng qua `PipelinePort.enqueue` và huỷ qua `PipelinePort.dequeueAttempts`/`abortAttempt`); worker ngoài ở đích lấy job qua API nội bộ của `judging` |
| `hint` (lượt mở gợi ý) | Khóa tự nhiên `(domainId, uid, levelId, tier)` unique trên `codenavi.game.hintunlocks` (`_id` ObjectId ngầm) | `GameContext.openHint` qua `GameRepository.upsertHint` (`$setOnInsert`, nuốt E11000 thành `{ inserted: false }`) | `tier` ∈ `['nudge', 'diagram', 'solution']` (`HINT_TIERS`). Một bộ `(uid, levelId, tier)` chỉ mở 1 lần vĩnh viễn, không đảo, không hết hạn. Trả về DTO `opened` (`true` chỉ lần insert đầu), `capped` (`tiers.includes('solution')`) | `game` (`codenavi.game.hintunlocks`) | `game` (tính `hintTiers`, `stars` hiệu dụng, `perWorldTotals`, `unlockedWorldIds`, `badgesOf`); `audit` chỉ nhận bản ghi audit `'game.hint.open'` (không đọc lại collection hint) |
| `profile` (hồ sơ hiển thị và tiến độ học viên) | `codenavi.user.profiles` khóa `(domainId, uid)` unique; tiến độ/sao/hạng không nằm trong row này | `LeaderboardService.touchUser` gọi `LeaderboardRepository.upsertProfile` (tự tạo khi `session` middleware chạm user đăng nhập) | `codenavi.user.profiles` không có `status`; chỉ có `firstSeenAt`, `lastSeenAt`, `displayName` (throttle touch tối đa 1 lần/5 phút/người trong RAM `profileTouchCache`, tối đa 5000 key). Tiến độ `progress` trên catalog là `'unattempted' \| 'attempted' \| 'solved'` (suy ra khi đọc); rank danh hiệu campaign là `'bronze'`, `'silver'`, `'gold'`, `'platinum'`, `'diamond'`, `'master'`, `'grandmaster'` (`TITLE_RANKS` trong `progression.cjs`) | Dữ liệu cache touch: `leaderboard` (`codenavi.user.profiles`). Bản ghi gốc tiến độ/sao/điểm: **không có counter lưu bền** — là bản chiếu replay thuộc `submission` (nguồn `records`) và `game` (sao hiệu dụng/world) | `leaderboard` (lấy `displayName` cho bảng xếp hạng), `game` (đọc `displayName` qua callback `profiles` cho bảng tuần); học viên đọc `/game/profile`, `/game/map`, `/leaderboard` |

Lưu ý quan trọng về **một revision `published` vs con trỏ active**: `revisions.status === 'published'` không có nghĩa là bản đang được học viên nhìn thấy. Khi publish v2, `markRevisionPublished` đặt v2 thành `'published'`, và **v1 giữ nguyên `status: 'published'` cho lịch sử** (`authoring-conflict.test.ts` đã kiểm chứng `rev1.status === 'published'` sau khi v2 active). Tính duy nhất của bản đang công khai nằm ở **một row `codenavi.publications` cho mỗi `(domainId, problemId)`** (`revisionId` chỉ trỏ về 1 revision, có unique index `{domainId:1, problemId:1}`). Vì vậy submit kiểm cả hai điều kiện `revision.status === 'published'` **và** `active?._id === revision._id`.

### Chi tiết từng khái niệm: bất biến, sửa/hủy và sự kiện

#### 3.1 `domain` (`domainId` / `domain_id`)

- **Chủ tạo ID**: chuỗi cấu hình tenant/phạm vi triển khai (`options.domainId || 'default'` tại `app.ts:104`). Trong Mongo hiện tại không có collection `domains` nào trong `DATA_OWNERSHIP`. `uid` là số nguyên chỉ duy nhất **trong một `domainId`** (`codenavi.auth.counters` có `_id = "${domainId}:user"` và tăng nguyên tử `value`), nên mọi khóa người dùng/bài/record đều phải mang `domainId`.
- **Vòng đởi & bất biến**: `domainId` bất biến suốt vòng đởi một document — không có use case đổi `domainId` của revision hay record. Mọi truy vấn cross-context qua port đều truyền `domainId` làm tham số đầu tiên (`SubmissionRecordReadPort`, `AuthoringPort`, `CatalogPort`).
- **Sửa/hủy**: không cho phép sửa `domainId` trên document đã ghi; kết thúc vòng đởi là xóa dữ liệu theo tenant/tombstone ở đích (`platform.erasure_tombstones` phục vụ xóa PITR an toàn khi replay sự kiện cũ).
- **Sự kiện**: không phát sự kiện tạo `domain` trong Node; ở đích `domainId` là trường bắt buộc của mọi Event Envelope v1 và mọi consumer phải lọc/cô lập theo `domainId` trước khi áp dụng payload (test cấm đọc chéo domain là điều kiện bắt buộc ở module Spring `identity`/`audit`/`support`).

#### 3.2 `level` và `problem` — quan hệ và bất biến

- **`level`**: ID `levelId` do generator Git (`content-campaign.mjs`) tạo và kiểm bằng `npm run content:campaign` (`--check`). `level` tham chiếu bài qua `slug`/`track` và giá trị số tương đương `Number(levelId) === problemId` (đã đo 99/99). `level.budget` (`hard`, `silver`, `gold`) là ngưỡng chi phí cho bài system design. Không context runtime nào sửa `levelId` hay xóa level khỏi file manifest đang phục vụ; thay đổi campaign là một thay đổi nội dung Git, chạy lại seed theo `content_seed_runs.seed_key` (`sha256(git_sha || '|' || problem_id || '|' || content_digest)`) ở đích.
- **Bất biến unlock level/world**: world đầu tiên luôn mở; world sau mở khi sao hiệu dụng tích lũy của các world cùng `pillar` phía trước đạt `ceil(possible * worldUnlockRatio)` (`0.7`); một world **đã mở không bao giờ khóa lại** kể cả sau khi người chơi mở hint tier `solution` làm sao hiệu dụng giảm (`progression.cjs:170-186,231-254` — tính lại tại mọi mốc `openedAt` và `openedAt - 1` để tìm tập never-relock). Các world `design_pattern` không làm cửa mở của world `system_design` (`worldUnlocked` bỏ qua world khác `pillar`).
- **`problem`**: `problems.docId` bất biến một khi tạo; `bookmarks` khóa `(domainId, pid, uid)` chỉ lưu `star: boolean` và `updatedAt` (bỏ bookmark chỉ đặt `star: false`, không xóa hàng). `problems.content` (rút gọn từ `statement.vi` lúc tạo) chỉ là cột phục vụ tìm kiếm hiển thị; **đề gốc có thẩm quyền** là `revision.manifest.statement` của bản `revisionId` đang active trong `codenavi.publications` — DTO `publicProblem` dựng từ `revision.manifest`, không dựng từ `problems.content`.
- **Sự kiện `problem`**:
  - Audit hiện có: **không** có audit action cho `bookmark` hay `createProblemDoc`; chỉ có `'revision.publish'`/`'revision.archive'` gắn với thay đổi visibility tương ứng.
  - Sự kiện đích [ĐỀ XUẤT ĐÍCH]: `codenavi.authoring.revision.published.v1` và `codenavi.authoring.revision.archived.v1` (do `authoring` phát, `catalog` và `leaderboard` tiêu thụ — xem mục 7).

#### 3.3 `revision` và `publication`

- **Bất biến**:
  1. `manifest` và `digest` của một revision đã insert là **bất biến** — sửa nội dung là tạo revision mới (`createDraft` luôn `insertOne` với `_id = randomUUID()` mới; hai tác giả cùng sửa nháp không bao giờ đè bản của nhau). `submit` và `validateDraft` đều kiểm `domain.digest(revision.manifest) === revision.digest` (`REVISION_DIGEST_MISMATCH`).
  2. Chuyển `'draft' → 'validated'` chỉ thành công khi giữ lease validate (`validationActive: true` và đúng `validationAttemptId`) và cùng `digest`: reference chạy AC hai lần ổn định (`REFERENCE_NOT_STABLE` nếu lần hai không AC) và mọi mutant bị WA (`MUTANT_NOT_REJECTED`). Chứng thư `certificate` gắn `manifestDigest`, `contractVersion` và từng runtime `executorVersion`/`runtimeDigest`/`evidenceRef`.
  3. Publish phải giữ publication lock (`publications.lockToken` + `lockUntil > now`); mỗi lần acquire tăng `epoch` bằng `$inc: { epoch: 1 }`, và mọi thay đổi `revisions.controlEpoch`/`publications.revisionId`/`problems['codenavi.epoch']` đều fence theo `epoch` (`controlEpoch <= epoch` mới ghi được, tức là bản publish mới nhất thắng; bản cũ đến muộn bị chặn `PUBLICATION_LEASE_EXPIRED` hoặc `REVISION_CONFLICT`).
  4. Archive bản đang active thì `clearActiveRevision` unset `revisionId`/`digest` trên `publications`, gọi `catalog.setVisibility(..., true)` và đặt `revisions.status = 'archived'`. Revision đã archive vẫn đọc được cho tác giả qua lịch sử và vẫn được record cũ tham chiếu; chỉ mất khả năng nhận submit mới (`PROBLEM_NOT_FOUND` 404 cho học viên và `PROBLEM_NOT_PUBLISHED` cho tác giả đọc public — đã chứng minh trong `authoring-conflict.test.ts`).
- **Sửa/hủy được phép**: sửa `status` và các trường lease/certificate chỉ qua `AuthoringRepository`; `publication` chỉ đổi con trỏ bằng `setActiveRevision`/`clearActiveRevision` trong khóa `publicationLock`. Không cho phép update đè `manifest`/`digest` của revision cũ.
- **Audit thật trong Node** (ghi vào `codenavi.audit` qua `AuditPort.log`, chủ ghi bảng audit là `audit`): `'revision.create'` (subject = `revisionId`), `'revision.validate'` (chỉ ghi khi validate thành công, conflict thì không ghi success), `'revision.publish'`, `'revision.archive'`.
- **Sự kiện đích [ĐỀ XUẤT ĐÍCH]**: `codenavi.authoring.revision.created.v1`, `codenavi.authoring.revision.validated.v1`, `codenavi.authoring.revision.published.v1`, `codenavi.authoring.revision.archived.v1`.

#### 3.4 `submission`, `attempt` và `job` (worker task)

- **Chủ tạo ID và mối liên hệ**: `SubmissionContext.submit` sinh đồng thời `recordId` (`ObjectId`), `attemptId` (`randomUUID()`), `generation: 1`, `sequence: 0`, `codenavi.revisionId` và `codenavi.revisionDigest` chụp từ bản active tại thời điểm admission. Đơn vị hàng đợi (`tasks._id`) được sinh **từ** `(recordId, generation)` bởi `queueId` chứ không sinh `randomUUID` độc lập: re-enqueue cùng `(record, generation)` luôn đụng cùng `_id` nên idempotent theo tự nhiên (`enqueueTask` dùng `updateOne` upsert với `ignoringDuplicateKey` + `$set` routing fields).
- **Idempotency của submit**: `keyHash = domain.digest([domainId, uid, purpose, request.idempotencyKey])` (`submission-context.ts:247`). Cùng client gửi lại cùng `idempotencyKey` và cùng `purpose` với fingerprint khác nhau bị `409 IDEMPOTENCY_CONFLICT`; fingerprint trùng thì trả lại đúng `recordId` cũ (`replaySubmitOperation`), không tạo `records` hay `tasks` mới. Vì `purpose` nằm **trong** `keyHash` và nằm trong unique index `{domainId:1, uid:1, purpose:1, keyHash:1}` của `codenavi.operations`, **cùng một chuỗi `idempotencyKey` dùng cho một lần Run và một lần Submit là hai ý định hợp lệ độc lập** — tạo ra 2 `recordId` khác nhau, 2 row operations với 2 `purpose` khác nhau (đã kiểm chứng bằng test thực thi). Admission trả `202` và xếp hàng; khóa 2 tầng `codenavi.admission.locks` (Tier-1 user trước, Tier-2 global sau) kèm TTL `expiresAt`.
- **Fencing của `attempt`**:
  - Khi `judging` claim một task, nó sinh `leaseToken` ngẫu nhiên (`domain.newLease()` = 32 byte hex ngẫu nhiên tại `judging-context.ts:377`). Trên `records` chỉ lưu **`codenavi.leaseHash = tokenHash(leaseToken)`** (SHA-256 hex) và **`codenavi.leaseUntil` (Date)** — không lưu plaintext `leaseToken` vào DB. `git grep leaseExpiresAt` trên `apps` và `packages` cho **0 kết quả**: tên trường hết hạn lease thật trong Node là `codenavi.leaseUntil` (và `publications.lockUntil` cho khóa publish; `expiresAt` cho admission lock và capability heartbeat).
  - Mọi ghi tiếp theo của worker đều kèm bộ fence `fenceFilter(identity, now, sequence)` (`lifecycle.cjs`): `_id` (= `identity.recordId`), `domainId`, `codenavi.attemptId`, `codenavi.generation`, `codenavi.leaseHash`, `codenavi.leaseUntil > now`, `codenavi.lifecycle` trong `ACTIVE` (trừ `'queued'`), `codenavi.sequence < sequence`. Worker báo kết quả trễ sau khi hết lease hoặc sau khi record đã requeue/rejudge lên `generation` mới sẽ trượt fence (`matchedCount = 0`) và bị bỏ qua (`finalizeFencedRecord` trả falsy, không ghi verdict và không bắn callback `onVerdict` thành công).
  - Khi lease hết hạn mà chưa finalize: `requeueExpiredRecord` đặt lại `lifecycle` thành `'queued'` (hoặc `'finished'` với `verdict: 'SE'`, `reasonCode: 'WORKER_LOST'` nếu retry đã cạn `retryCount` đạt giới hạn), **sinh `attemptId` mới**, **`generation` tăng 1** và **`sequence` tăng 1**, xóa `leaseHash`/`leaseUntil` (`submission-record-store.ts:204-222`). Nhờ `_id` task phụ thuộc `generation`, task của `generation` cũ không thể trộn với task của `generation` mới.
  - Khi rejudge từ trạng thái `TERMINAL` và không `cleanupPending`: snapshot toàn bộ bản ghi cũ vào `record.histories` với `_id = queueId(old._id, old.codenavi.generation)` (`$setOnInsert`, upsert idempotent theo `{rid, codenavi.generation}` unique index), sau đó tăng `generation` và tăng `sequence`. Rejudge không truyền `revisionId` thì dùng **chính `old.codenavi.revisionId` của record** (`submission-context.ts:466`) — không nhảy sang bản đang active mới; rejudge có `revisionId` mới thì phải tồn tại, cùng problem và published (`REVISION_UNAVAILABLE` nếu sai).
- **Trạng thái `lifecycle` và điểm/sao trên `records`**:
  - Chỉ khi finalize fenced thành công mới ghi `codenavi.lifecycle: 'finished'`, `codenavi.verdict` (`AC`, `WA`, `CE`, `RE`, `TLE`, `MLE`, `OLE` hoặc `SE`) và `status` native tương ứng. Custom Run (chỉ algorithm `purpose === 'run'` + `runKind === 'custom'`) có `verdict: null`, `executionStatus: 'completed'`, `reasonCode: 'CUSTOM_RUN_COMPLETED'` và native `status: 30` (`STATUS_IGNORED`), theo đúng [ADR 0004](./adr/0004-ungraded-custom-runs.md).
  - Cancel: chỉ hủy khi `!domain.TERMINAL.includes(c.lifecycle)`; đặt `'codenavi.lifecycle': 'canceled'` (`submission-repository.ts:409`), abort controller qua `PipelinePort.abortAttempt`, xóa task chờ qua `PipelinePort.dequeueAttempts`, audit `'submission.cancel'`.
  - Audit thật trên submission chỉ có **hai** action: `'submission.cancel'` và `'submission.rejudge'` (`submission-context.ts:455,506`). **Không** tồn tại audit action `'submission.create'` hay `'submission.finalize'` — admission và kết quả chấm phát tín hiệu telemetry nội bộ (`onAdmission`, `onVerdict`) và ghi bản thân trên `records`/`operations`. Đây là lý do ở mục 7 chúng ta tách bạch audit action hiện có với `eventType` đích.
- **Ánh xạ khái niệm `"jobId"` vào hợp đồng Spring/worker đích** (kết nối trực tiếp với kết quả Phase 19):

| Lớp | Tên trường thật / đích | Kiểu và cách sinh | Quan hệ bất biến |
|---|---|---|---|
| Node hiện tại — runtime source không có field `jobId` | `tasks._id` | `ObjectId` tất định = `new ObjectId(digest(`${rid}:${generation}`) bỏ tiền tố sha256 rồi lấy 24 hex đầu)` trong `queueId` (`grading-ids.ts`). Quét mọi file runtime `apps/api/src` (`Select-String` đệ quy, gồm cả file untracked) cho chuỗi `jobId` → **0 kết quả**; quét code `.ts`/`.cjs`/`.mjs` trong `packages` cũng **0 kết quả**. `jobId` trong `tests/` chỉ là khóa rút gọn tại `tests/api/journey-baseline-19.test.ts` và bridge fixture của test hợp đồng `tests/contracts/job-v1-contract.test.mjs:722` (`jobId: String(taskDoc._id)`). Trên bản thân `records` không lưu `jobId`; job payload thô gửi xuống `executor.execute` mang `identity` `{ recordId, domainId, attemptId, generation, leaseToken, sequence }` (không có `jobId`). |
| Wire contract `job-v1` mới xuất hiện trên cây live (Phase 09, file chưa commit tại thời điểm chụp) | `jobId` trong `JobEnvelopeV1` / `ResultEnvelopeV1` (`packages/contracts/judging/job-v1.schema.json`) | Schema định nghĩa `$defs.jobId` là `string`, `minLength: 24`, `maxLength: 36`, pattern `^([a-f0-9]{24}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$` (nhận 24-hex ObjectId hoặc UUID/UUIDv7); discriminator `schemaVersion` là const chuỗi `'job-v1'` (khác `contractVersion: 1` của Node — bridge kiểm `contractVersion === 1` rồi đổi sang `'job-v1'`). Ghi chú `$comment`/`description` của chính schema quy định ánh xạ: Node bridge `jobId` ← `String(tasks._id)`; target Spring `jobId` ← UUID/UUIDv7 `judging.tasks.id`. | Bridge policy priority bắt buộc: legacy Node `-20` (run) → `10` (run target), `0` (submit) → `5` (practice/game) hoặc `1` (live contest); schema `job-v1` từ chối `-20`/`0`. `source` và thân `execution` (chứa hidden oracle) **không nằm trên envelope lịch trình** mà truyền tách riêng (Phase 46 tách worker-private payload khỏi scheduling envelope). Khi Spring triển khai consumer/producer worker wire phải bám đúng `job-v1` này thay vì tự chế trường `jobId` thứ hai. |
| Spring/PostgreSQL đích — bảng bền hàng đợi | `judging.tasks.id` (cột DB) ↔ wire `jobId` trong `JobEnvelopeV1` | `UUID` (chuẩn UUIDv7) PK trên `judging.tasks`, ràng buộc `UNIQUE (record_id, generation)`. Chuỗi UUID này đi qua wire `jobId` của `JobEnvelopeV1` gửi tới Go runner / Python SQL worker (pattern `jobId` 36 ký tự của schema nhận đúng UUID này). | `jobId` ≠ `recordId` (`submission.records.id`, UUIDv7 — cùng nhận cả 24-hex hay UUID trong `job-v1` nên tuyệt đối không nhầm bằng độ dài) và ≠ `attemptId` (một lần thử chấm cụ thể, `randomUUID()` 36 ký tự). Với mỗi `(record_id, generation)` chỉ có **đúng một `jobId` bền**; worker nộp kết quả phải kèm `jobId` + `attemptId` + `generation` + `leaseToken`, và lease chỉ kiểm tra trên `judging.tasks` (`lease_hash`/`lease_until`/`lease_owner`), không nhân bản lease hash sang `submission.records` (plan mục 15 bước 5–6). |

#### 3.5 `hint`, `progress` và `profile` — sao máy (`engineStars`) vs sao hiệu dụng (`effectiveStars`)

- **`hint` bất biến**:
  - Chỉ mở cho level có `pillar` thuộc `HINT_PILLARS = ['system_design', 'design_pattern']` (`game-context.ts:9,481-483`); level `algorithm`/`sql` mở hint nhận lỗi 400 `HINT_UNSUPPORTED` (đúng quyết định Q8 và khớp comment tại `judging-context.ts:619-621`).
  - `tier` phải thuộc `HINT_TIERS = ['nudge', 'diagram', 'solution']` — chuỗi lạ nhận 400 `INVALID_HINT_TIER`.
  - Insert dùng unique index `{domainId:1, uid:1, levelId:1, tier:1}` và `$setOnInsert`. Gọi lại lần hai với cùng `(domainId, uid, levelId, tier)` trả `opened: false`, giữ nguyên `openedAt` ban đầu (`openedAt` quyết định lịch sử sao `bestStarsAsOf` và mốc `unlockedWorldIds`, nên không được phép ghi đè `openedAt`).
  - Audit thật: chỉ khi `inserted === true` mới ghi `'game.hint.open'` với `subject = "${levelId}:${tier}"` (`game-repository.ts:249-256` — lỗi gửi audit được nuốt để không làm rollback một hint unlock đã commit; ở đích phải chuyển sang transactional outbox để khỏi lệch audit so với unlock).
- **Sao máy (`engineStars`) vs sao hiệu dụng (`effectiveStars`)** — theo [ADR 0010](./adr/0010-game-progression-and-star-semantics.md):
  - `engineStars` là sao thuần của engine chấm, lưu tại `records.codenavi.stars` và chỉ ghi khi `purpose === 'submit'` và `verdict === 'AC'` (`judging-context.ts:589-629`): `system_design` lấy sao từ simulator (1..3), `design_pattern` mặc định 3 nếu worker không gửi (kiểm `1..3`), `stdin_stdout`/`function`/`class_sequence`/`sql_query` (`ALGORITHM_SQL_MODES`) được gán `3` khi submit AC. Mở hint **không bao giờ ghi đè** `records.codenavi.stars`.
  - `effectiveStarsFor(campaign, engineStars, hintTiers)` (`progression.cjs:127-131`) kẹp `engineStars` vào `[0,3]`, và nếu `hintTiers` chứa `'solution'` thì trả `min(stars, solutionHintStarCap)`; `solutionHintStarCap` đọc từ `campaign.rules.solutionHintStarCap` (giá trị thật trong `campaign.json` là **`1`**, fallback mặc định `SOLUTION_TIER_STAR_CAP = 1`). Các tier `'nudge'` và `'diagram'` **không** cắt sao.
  - Trong DTO map (`GameContext.map`), mỗi level trả cả `engineStars` lẫn `stars` (= sao hiệu dụng sau cap) và `hintTiers`; trong `profile`, `totalStars` là tổng sao hiệu dụng sau cap của mọi world (`perWorldTotals`), từ đó quyết định `rank` (`TITLE_RANKS`), `badges` và tiến trình mở world. `progression.cjs` là hàm thuần, không đọc đồng hồ hệ thống ngầm (nhận `now` qua tham số), nên replay cùng input cho cùng kết quả.
- **`profile` — phân biệt cache touch và tiến độ thật**:
  - `codenavi.user.profiles` là **cache hồ sơ hiển thị** (trong `database-inventory.md` gọi là "User profile/progress touch cache backing store"): chỉ chứa `uid`, `displayName`, `firstSeenAt`, `lastSeenAt`. `touchUser` có cache thời gian trong RAM (`profileTouchCache`, ngưỡng 5 phút, tối đa 5000 phần tử, xóa key cũ nhất khi đầy) để tránh mỗi request ghi Mongo một lần.
  - Row profile **không chứa** `solved`, `stars`, `accepted`, `score` hay `rank` — kiểm tra thực nghiệm trong test của Phase 20 khẳng định các khóa này vắng mặt trên document profile sau khi submit AC.
  - Tiến độ thật là **bản chiếu tính khi đọc, không có bảng/counter lưu bền**: `progress` của bài (`'unattempted'` → `'attempted'` → `'solved'`) đến từ `LeaderboardService.progress` gọi `hasSolvedSubmission` / `hasSubmission` (đều lọc `purpose: 'submit'` — tức là một Run AC không đưa bài lên `'attempted'` cũng không lên `'solved'`!); `bestStars` đến từ `acceptedStarRows` (lọc `purpose: 'submit'`, `lifecycle: 'finished'`, `verdict: 'AC'` và lấy max). Ở Spring đích, bảng `leaderboard.user_profiles` và `leaderboard.contest_standings` là **bản chiếu vật lý hóa** dựng lại từ `submission.records` (cột `public_frozen`/`staff_live` chịu F5 đóng băng contest), còn tên hiển thị lấy từ `identity`.

### Ranh giới Run vs Submit — trái tim của TC-20 ("chỉ có Submit đủ điều kiện đi vào điểm")

Một lần **Run** (`purpose: 'run'`) và một lần **Submit** (`purpose: 'submit'`) trên **cùng một nháp/source, cùng `revisionId`, cùng `runtimeId`, thậm chí cùng chuỗi `idempotencyKey`** cho ra hai bản ghi chấm độc lập; bản Run vẫn có thể được engine chấm ra `verdict: 'AC'` (sample Run chạy đúng test mẫu/tham chiếu thì AC là chuyện bình thường), nhưng **không bao giờ** được tính vào điểm, số bài giải (solved), số lần AC, sao, bảng xếp hạng luyện tập, bảng điểm thi contest hay tiến độ campaign. Các lớp chốt trong source live:

| Lớp bảo vệ | File:line và điều kiện literal thật | Chặn điều gì |
|---|---|---|
| 1. Hằng số `score` lúc finalize | `apps/api/src/contexts/submission/repository/submission-record-store.ts:124`: `score: purpose === 'submit' && result.verdict === 'AC' ? 100 : 0` | Mọi Run (kể cả sample Run AC) có native `score = 0`; Submit AC mới có `score = 100`. |
| 2. Chỉ ghi `codenavi.stars` cho Submit AC | `apps/api/src/contexts/judging/service/judging-context.ts:589` (`purpose === 'submit' && mode === 'system_design' && result.verdict === 'AC'`), `:611` (`design_pattern`), `:622-628` (`purpose === 'submit'` với `ALGORITHM_SQL_MODES`). `Finalizer` không gán `stars` cho Run; trên custom Run `result.verdict` còn bị ép `null` | Row `records` của Run AC có `codenavi.verdict = 'AC'` nhưng **`codenavi.stars === undefined`** (chỉ có `codenavi.systemDesignPreview.stars` bên trong preview kỹ thuật — không phải trường sao tính điểm). |
| 3. DTO công khai `publicRecord` | `apps/api/src/domain/validation/projection.cjs` (`function publicRecord`): chỉ thêm `dto.stars` và `dto.monthlyCostUsd` khi `(mode === 'system_design' || mode === 'design_pattern') && purpose === 'submit' && lifecycle === 'finished' && verdict === 'AC'`; `verdict` chỉ phát khi `lifecycle === 'finished'` | Client nhận Run AC vẫn thấy `verdict: 'AC'`, `purpose: 'run'`, `runKind: 'samples'`/`'custom'`, nhưng **không có khóa `stars`** trên DTO. |
| 4. Query repository `SubmissionRecordReadPort` — **chốt quan trọng nhất cho bảng điểm** | `apps/api/src/contexts/submission/repository/submission-repository.ts:41-130`: `finishedSubmitRecords` lọc `{ domainId, 'codenavi.purpose': 'submit', 'codenavi.lifecycle': 'finished' }`; `acceptedStarRows` lọc thêm `uid`, `pid`, `'codenavi.verdict': 'AC'`; `hasSolvedSubmission` lọc `purpose: 'submit'`, `lifecycle: 'finished'`, `verdict: 'AC'`; `hasSubmission` lọc `purpose: 'submit'`; `scoreboardRecords` lọc `purpose: 'submit'`, `lifecycle: 'finished'` và cửa sổ `createdAt >= startAt, < endAt`; `finishedCampaignRecords` và `weeklyCampaignRecords` lọc `purpose: 'submit'`, `lifecycle: 'finished'` (`weeklyCampaignRecords` lọc thêm `verdict: 'AC'`) | `leaderboard`, `contest`, `game` không tự ghép query trên `records` — họ nhận dữ liệu đã lọc `purpose: 'submit'` qua port. Run bị loại ngay từ truy vấn nguồn, nên không vào `submissions` count, `accepted` count, `solved` set hay `stars` của bất kỳ bản chiếu nào. |
| 4b. Aggregation list catalog `catalogQuery` | `apps/api/src/platform/store/mongo-store.ts:74` (`'codenavi.purpose': 'submit'`) và mirror `apps/api/src/platform/store/memory-store.ts:307` (`r.codenavi?.purpose === 'submit'`) | Danh sách `GET /problems` tính `progress`/`bestStars` qua aggregation trên store cũng chỉ lấy `purpose === 'submit'` — khớp với endpoint chi tiết `GET /problems/:id` (đi qua `service.progress`/`bestStars` ở `catalog-controller.ts:31-36`). Test Phase 20 kiểm cả hai endpoint trước và sau Submit. |
| 5. Reducer `computeLeaderboard` | `apps/api/src/domain/leaderboard.cjs:3-7` (comment hợp đồng): *"Runs, validation jobs and unfinished/attempt-fenced records are excluded by the caller's query; this reducer never mutates or increments stored counters."* Thân hàm chỉ kiểm `verdict === 'AC'` (`:33`) | `computeLeaderboard` **không tự lọc `purpose`** — nó tin caller đã truyền đúng tập submit qua `finishedSubmitRecords`. Vì vậy test của chúng ta kiểm **cả hai**: (a) output của `finishedSubmitRecords` không chứa Run và cho bảng đúng, và (b) gọi thẳng `computeLeaderboard` trên một mảng chứa Run AC sẽ đếm Run đó — chứng minh đây là hàm thuần phụ thuộc đầu vào, chốt thật nằm ở tầng repository/port sở hữu bởi `submission`, không phải lỗ hổng khi qua đúng cổng. |
| 6. Domain contest `computeScoreboard` (phòng thủ chiều sâu) | `apps/api/src/domain/contest.cjs:165`: `if (context.purpose !== 'submit' || context.lifecycle !== 'finished') continue;` và `PENALTY_VERDICTS` (`WA`, `RE`, `TLE`, `MLE`, `OLE`) chỉ cộng penalty cho bản submit hợp lệ | Kể cả nếu ai đó lỡ truyền mảng có lẫn Run AC vào `computeScoreboard`, domain contest vẫn loại Run và không cộng điểm/penalty cho Run. |
| 7. Projection game/progression | `progression.cjs:20-21` (ADR 0010 mục 1: "All campaign state is a pure function of finished `purpose=submit` records"), nhận đầu vào từ `GameRepository.finishedCampaignRecords`/`weeklyCampaignRecords` (`game-repository.ts:54-60`) đã lọc `purpose: 'submit'` | Run không làm tăng `bestStarsByLevel`, `engineStars`, `totalStars`, `weeklyPoints`, `clearedLevels`, `bossClears`, `rank` hay unlock world. |
| 8. Mirror web `engagement.mjs` (đã vá bug Wave 5) | `apps/web/src/domain/engagement.mjs:130-150`: comment *"Only a graded Submit is a solve candidate... (plan F2 excludes Run, cancel, system error and duplicate attempts)"*, bộ lọc **`r && r.purpose === 'submit' && r.verdict === 'AC'`** tại dòng **133**; `totalStars` chỉ cộng từ mảng `ac` đã lọc đó (`:143-150`), `xp = solved * 100 + totalStars * 50` (`:189`) | Run AC (dù DTO có `verdict: 'AC'`) không tăng `acceptedCount`, không thêm `acPids`, không tạo badge `first-ac`, không tăng `totalStars`, `xp`, `weeklySolves`, không làm `easyTrackDone`. (Test của Phase 20 gọi trực tiếp `computeEngagement` từ `apps/web/src/domain/engagement.mjs` trên DTO Run AC và Submit AC thật.) |
| 9. Chốt ngoại lệ cố ý: **streak/heatmap hoạt động** | `engagement.mjs:43-54` (`computeStreak` comment: *"any purpose counts as activity"*) và `buildActivityHeatmap` (`:247-259` đếm mọi record làm hoạt động trong ngày) | Chỉ **streak ngày hoạt động và số ô heatmap** mới tính cả Run — vì đó là chỉ số "có thực hành hôm nay hay không", không phải thành tích/điểm. Chỉ số `accepted` trong heatmap (`:257` `record?.verdict === 'AC'`) là thống kê ô ngày trên danh sách `/submissions` của UI, không nuôi `solved`/`stars`/`acceptedCount` của engagement. Khi chốt hợp đồng Spring cho dashboard cần giữ rõ nhãn hai loại chỉ số này để không nhầm chúng là một. |

Kết luận bất biến xuyên Node lẫn đích Spring: **verdict của một lần thực thi (có thể AC) tách biệt với tư cách "được tính thành tích" của bản ghi (`purpose === 'submit'` + `lifecycle` kết thúc `'finished'` + chưa bị fence loại)**. Mọi module tiêu thụ kết quả (`leaderboard`, `contest`, `game`, `learning`, client `engagement`) phải bảo toàn bộ lọc `purpose === 'submit'` này — kể cả khi họ tự đọc bảng `submission.records`/`record_results` trong PostgreSQL đích.

## 4. Ánh xạ 9 context Node → 11 module Spring + nhóm `system` (và vị trí `tutor`/`platform`)

### 4.1 Bối cảnh thư mục Spring thật trên đĩa lúc chụp

apps/server/settings.gradle.kts hiện `include` các subproject: `platform`, `app`, `architecture-tests`, `contract-tests` và các module con trong `modules`: `audit`, `identity`, `catalog`, `authoring`, `submission`, `judging`, `game`, `contest`, `leaderboard`, **`tutor`** (tức 10 thư mục nghiệp vụ đã scaffold, thiếu `learning` và `support` so với bảng 11 module của Phase 10/15). Vì vậy bảng dưới phân biệt rõ tên module **đích theo đặc tả plan** với trạng thái thư mục hiện hữu. Nhóm `system` nằm dưới `app/.../system/` (`SystemController`, `SystemStatusService`), không có repository/schema nghiệp vụ riêng; các bảng hạ tầng liên module nằm ở **schema `platform`** (`rate_limits`, `erasure_tombstones`, `processed_events`, `content_seed_runs`).

### 4.2 Bảng ánh xạ context, use case, sở hữu dữ liệu và cổng liên module

| Node context (1 trong 9) | Collection sở hữu (`DATA_OWNERSHIP`) | Module Spring đích | Schema.bảng PostgreSQL đích (13 schema plan) | Cách chuyển đổi trách nhiệm và port/ranh giới quan trọng |
|---|---|---|---|---|
| `identity` | `codenavi.auth.users`, `codenavi.auth.sessions`, `codenavi.auth.counters`, `codenavi.auth.resets`, `codenavi.auth.emailtokens`, `codenavi.auth.externals`, `codenavi.auth.oidcstates` (7) | `identity` (đã scaffold) | `identity.users`, `uid_counters`, `sessions`, `password_resets`, `email_tokens`, `external_identities`, `oidc_states` (7 bảng) | Giữ `uid` số nguyên cũ cho tương thích lịch sử hoặc cột `uid` unique cùng PK `UUIDv7` mới (plan giữ `uid` và `domain_id` trong schema `identity`); token/sid lưu HMAC `CHAR(64)`; sweeper xóa `oidc_states`/`sessions` hết hạn chủ động (vá lỗi `OidcService.init()` ở Node). Các context khác chỉ gọi port phiên/quyền, không đọc thẳng bảng `identity`. |
| `catalog` | `problems`, `bookmarks` (2) | `catalog` (đã scaffold) | `catalog.problems`, `bookmarks` (2 bảng) | Ở Node `catalog` ghi metadata và `hidden` qua `CatalogRepository` (và `authoring` gọi `CatalogPort.setVisibility`). Ở đích theo plan mục 15 dòng Catalog: `catalog.problems` là **`CatalogProjectionRepository`** được ghi từ sự kiện xuất bản của `authoring` theo `epoch`/`version`, partial index `WHERE visibility = 'published'` — `authoring` không ghi đè `catalog.problems` bằng SQL chung. Bookmark vẫn là fact gốc của `catalog`. |
| `authoring` | `codenavi.revisions`, `codenavi.publications` (2) | `authoring` (đã scaffold) | `authoring.revisions`, `authoring.publications` (2 bảng) | Giữ bất biến manifest+`digest`, chuỗi trạng thái `draft/validated/published/archived`, khóa publish `FOR UPDATE NOWAIT` + `control_epoch`. Validation gọi executor qua cổng `judging` (không nhúng code chấm vào `authoring`). Seeder content chuyển thành lời gọi use case publish của `authoring` + idempotency `platform.content_seed_runs` (xem §5.1). |
| `submission` | `records`, `record.histories`, `codenavi.operations`, `codenavi.admission.locks` (4) | `submission` (đã scaffold) | `submission.records`, `record_payloads`, `record_results`, `record_private_results`, `record_histories`, `rejudge_batches`, `operations`, `outbox_events` (8 bảng) | Vertical split 4 bảng record (tách source BLOB và hidden feedback khỏi hot row `records` `fillfactor=80`; `record_private_results` bị `REVOKE` khỏi role đọc public). Giữ `codenavi` ledger idempotency vào `operations` (`ON CONFLICT DO NOTHING` + kiểm `fingerprint`). **Thay đổi lớn về lease ở đích**: `lease_hash`/`lease_until` tách khỏi `submission.records` và chuyển hoàn toàn sang `judging.tasks` (xem dòng `judging`). Quyền ghi verdict lên `record_results`/`records` vẫn thuộc `submission.FinalizeService` (finalize coordinator 1 TX). |
| `judging` | `tasks`, `codenavi.executor.capabilities` (2) | `judging` (đã scaffold) | `judging.tasks`, `task_attempts`, `executor_capabilities` (3 bảng) | `judging` trở thành **chủ duy nhất của lease**: `judging.tasks` giữ `lease_owner`, `lease_hash`, `lease_until`, status `'pending'/'leased'/'completed'/'cancelled'/'dead_letter'`, claim `FOR UPDATE SKIP LOCKED`, `task_attempts` append-only. Priority đổi từ 2 mức Node (`-20` Run, `0` Submit tại `judging-repository.ts:90`) sang **4 mức OJ `1=live contest, 5=practice/game, 10=run (sample/custom), 50=rejudge`** (cap 30% slot worker cho rejudge khi contest live). `judging` chỉ validate kết quả và lease rồi điều phối finalize qua `submission`, không tự ghi `record_results`. |
| `game` | `codenavi.game.runs`, `codenavi.game.hintunlocks` (2) | `game` (đã scaffold) | `game.runs`, `game.hint_unlocks` (2 bảng) | Giữ nguyên atomic `reserveRun` → `commitRun` / `releaseReservation` (đã bỏ `releaseRun` legacy, xem §5.3). `game.runs` dùng PK/logical key 5 thành phần, partial index `WHERE settled = FALSE` và `record_id` bền; `hint_unlocks` `ON CONFLICT DO NOTHING` + `authorizeProblem` trước khi mở. Campaign progression tiếp tục là replay từ `submission.records` + `hint_unlocks`, không thêm counter sao. |
| `contest` | `codenavi.contests`, `codenavi.contest.registrations`, `codenavi.contest.clarifications` (3) | `contest` (đã scaffold) | `contest.contests`, `registrations`, `clarifications` (3 bảng) | Scoreboard không lưu counter ở `contest` mà là bản chiếu từ `submission.records` (lọc `purpose='submit'`, cửa sổ thời gian, freeze cutoff từ `freezeAt`). `contest` giữ **chính sách** tính điểm/khóa freeze (`ContestWindowService`), còn bảng vật lý hóa standings nằm ở `leaderboard.contest_standings` (xem dòng `leaderboard` để tránh hai chủ cùng ghi một bảng). `CHECK` `freeze_at` nằm trong `[start_at, end_at]`; không FK chéo schema (tham chiếu bài qua ID + port). |
| `leaderboard` | `codenavi.user.profiles` (1) | `leaderboard` (đã scaffold) | `leaderboard.user_profiles`, `leaderboard.contest_standings` (2 bảng) | `leaderboard.user_profiles` ở đích gánh phần projection profile/ranking, `leaderboard.contest_standings` giữ hai tách `public_frozen` / `staff_live` chịu F5. Cả hai đều **dựng lại từ `submission.records` (qua `RebuildRankingService`/covering partial index)** theo chính sách `contest`/`leaderboard` — `contest` chỉ cung cấp policy freeze/filter qua API hoặc dữ liệu đầu vào, **không** ghi trực tiếp vào `leaderboard.contest_standings`. Cách này giải quyết triệt để một điểm mơ hồ giữa plan mục 15 (URL scoreboard của contest) và bảng schema 13 (`contest_standings` nằm schema `leaderboard`): **bảng thuộc `leaderboard`, chính sách contest thuộc `contest`**. |
| `audit` | `codenavi.audit` (1) | `audit` (đã scaffold) | `audit.events` (1 bảng, partition tháng) | Append-only tuyệt đối: `REVOKE UPDATE, DELETE, TRUNCATE`, hash-chain `prev_hash`/`entry_hash`. Ngưởi đọc duy nhất qua HTTP là staff quản trị qua `AuditController`; các module khác chỉ phát sự kiện/audit qua outbox hoặc gọi `AppendAuditService` (ghi bởi `audit`). |
| _(Không có context tương ứng trong 9 của Node)_ | Không có collection Mongo nào trong `DATA_OWNERSHIP` (nháp code/topology hiện chỉ nằm ở client web local state/storage — xem `apps/web` lưu nháp cục bộ) | **`learning`** (mới; chưa có thư mục trong apps/server/modules) | `learning.drafts`, `learning.preferences` (2 bảng) | Module mới cho nháp đồng bộ/ôn tập/tùy chọn (Phase 42/S5), **opt-in mới bật ghi xa**, optimistic lock `version` (`ETag`/`If-Match` → `409` kèm snapshot server, không last-write-wins), soft-delete tombstone (`deleted_at`, `deleted_version`) để thiết bị offline không hồi sinh nháp đã xóa. **Không cấp điểm/sao** và không được làm thay đổi `records`. |
| _(Không có context tương ứng trong 9 của Node)_ | Không có collection Mongo tương ứng | **`support`** (mới; chưa có thư mục trong apps/server/modules) | `support.tickets` (1 bảng) | Phiếu báo lỗi/khiếu nại: `UNIQUE (domain_id, uid, idempotency_key)`, chỉ lưu tham chiếu `(problem_id, revision_id, record_id)` có kiểm quyền khi mở xem, **không sao chép code nguồn** vào ticket/log. Khi cần chấm lại, `support` gọi use case/port `submission` (không tự ghi `records`/`tasks`). |
| Các handler ngoài 9 context: `system-controller.ts` (và legacy alias `/healthz`, `/readyz`, `/metrics` — xem Phase 19 §9.1) | Không sở hữu collection nào (các route hệ thống ở Node chỉ probe store/capability) | **Nhóm `system`** dưới `app/.../system/` (không phải bounded context nghiệp vụ thứ 12) | Không bảng nghiệp vụ riêng; hạ tầng dùng chung ở schema **`platform`** (`rate_limits`, `erasure_tombstones`, `processed_events`, `content_seed_runs`) | `SystemController` phục vụ liveness/readiness/metrics đã phân quyền/OpenAPI/danh sách route; `SystemStatusService` chỉ lấy probe từ từng dependency, **không tạo repository mới cho dữ liệu không sở hữu**. `platform.processed_events` PK `(consumer_name, event_id)` là cơ chế dedup chung cho mọi consumer sự kiện của cả 11 module. |
| _(Ngoài 9 context Node; module mới nằm trong mục tiêu 13 schema và đã có trong `settings.gradle.kts`)_ | Không có collection Mongo tương ứng (mới ở đích) | **`tutor`** (module bổ sung ngoài 11 module nghiệp vụ cốt lõi; **đã scaffold** trong apps/server/modules/tutor) | `tutor.index_snapshots`, `chunks`, `tombstones`, `daily_budgets`, `usage_ledger` (5 bảng — schema thứ 12 theo nghiệp vụ, tổng 13 khi tính cả `platform`) | Tutor AI/RAG có **ngân sách và ledger chi phí nguyên tử** riêng (`Atomic Cost Ledger`) và tombstone fail-closed khi tài liệu bị xóa. Nó không nằm trong 9 context Node và cũng không thuộc 11 module liệt kê ở Phase 10 dòng `modules/` (danh sách 11 đó chưa gồm `tutor`, trong khi group-19 A liệt kê 13 schema có `tutor` và `platform`). Ghi nhận rõ sự chênh lệch này để khi chốt `settings.gradle.kts` phải quyết định đủ `learning` + `support` (11 nghiệp vụ) và vị trí `tutor` (module thứ 12 nghiệp vụ) thay vì lặng lẽ bỏ một trong hai. |

Tổng kết quyền ghi schema đích (quy tắc cứng để gate `architecture-tests` kiểm tra): mỗi module Spring **chỉ được phép viết SQL (`INSERT/UPDATE/DELETE`) vào bảng trong schema của chính nó**. Hai ngoại lệ thiết kế có chủ ý trong plan cần ghi thành văn bản rõ ràng để không thành cổng mở cho cross-write tùy ý:
1. **Giao dịch admission một TX viết cả `judging.tasks`**: plan mục 15 bước 4 (`plan.md:2620`) cho phép ghi `submission.records` + `submission.record_payloads` + `submission.operations` + `judging.tasks` + `submission.outbox_events` nguyên tử trong **một ACID transaction ngắn** để có "0 độ trễ dispatch". Tuy nhiên về mặt **chủ nghiệp vụ (logical owner)** của hàng đợi và lease, `judging` là chủ sở hữu duy nhất của `tasks`/`task_attempts` (plan mục 15 bước 5 khẳng định `judging.tasks` là chủ sở hữu duy nhất của lease). Cách hòa giải an toàn: **chủ transaction orchestration là use case của `submission` (`AdmitSubmissionService`)**, còn câu lệnh INSERT vào `judging.tasks` phải do **repository/adapter của `judging`** (`JobRepository`/`DispatchPort` của `judging`) thực thi bên trong transaction context được truyền vào — controller/service của `submission` không tự viết câu `UPDATE judging.tasks SET lease...` lúc claim.
2. **Finalize coordinator 1 TX chốt cả `judging.tasks` lẫn `submission.records`/`record_results`**: plan mục 15 bước 6 (`plan.md:2622`) giao finalize coordinator đóng trạng thái `judging.tasks` (`leased → completed`) và cập nhật `submission.records`/`record_results` trong cùng 1 TX. Để giữ đúng 1 chủ ghi trên từng bảng: đặt **`FinalizeService` tại `submission`** (đúng tree mẫu `modules/submission/.../service/FinalizeService.kt` của plan dòng 2438) làm chủ coordinator transaction; việc chốt lease/task gọi vào `LeaseService`/`JobRepository` **thuộc `judging`** (không viết lại hằng số bảng `judging.tasks` trong repository của `submission`), còn phần ghi `records`/`record_results` do `SubmissionRepository` của `submission` thực hiện với fence `(record_id, generation)` + kiểm `attemptId`/`lease` do `judging` trả về. Nếu sau này tách worker tier ra khỏi tiến trình, hợp đồng này chuyển thành lệnh `FinalizeAttemptCommand` từ `judging` gửi sang `submission` qua outbox, mỗi bên ghi schema của mình.

### 4.3 Phân loại dữ liệu gốc (source of truth) / bản chiếu (read projection) / cache cho 24 collection và bộ nhớ trong tiến trình

Định nghĩa dùng nhất quán:

- **Dữ liệu gốc (Source)** — fact không thể suy ra từ collection khác nếu mất; mất nó là mất sự thật nghiệp vụ hoặc mất lịch sử audit/idempotency. Gồm cả **dữ liệu gốc tạm thời dạng điều phối** (phiên/token TTL, hàng đợi/lock đang giữ) — chúng là nguồn quyết định trạng thái đang hoạt động, không phải projection.
- **Bản chiếu (Projection)** — kết quả hàm thuần (hoặc tập hợp/reducer tất định) từ dữ liệu gốc; xóa và dựng lại từ nguồn phải cho cùng kết quả logic. Ở Node hiện tại, bảng xếp hạng luyện tập, scoreboard contest, campaign map/profile/weekly **không có collection Mongo riêng để lưu** — chúng là **bản chiếu tính ngay khi đọc** (replay-on-read). Ở PostgreSQL đích mới vật lý hóa vào `leaderboard.contest_standings` và phần bảng trong `leaderboard.user_profiles`.
- **Cache (bộ nhớ đệm)** — bản sao giúp giảm chi phí đọc/lặp tính; nguồn chuẩn nằm ở chỗ khác và cache có thể bỏ đi rồi nạp lại (có thể mất một chút timestamp touch không nghiệp vụ, không mất điểm/sao/quyền).

| # | Collection / vùng nhớ | Chủ ghi duy nhất (`writerContext` Node) | Loại | Tái dựng được từ đâu? (chi tiết kiểm chứng trong source) | Bảng đích Spring / ghi chú di trú |
|---|---|---|---|---|---|
| 1 | `problems` | `catalog` | Dữ liệu gốc metadata catalog & cờ `hidden` ở Node (có phần sao lưu `title`/`content` rút gọn từ manifest); ở đích là **bản chiếu** của publish | `title`/`content`/`tag` ban đầu lấy từ `manifest` của revision đang active (`authoring`); `hidden` hiện được `publish`/`archive` đặt qua `setVisibility` (`hidden: false` khi publish, `true` khi archive bản active). Ở Node nếu xóa sạch `problems` thì phải chạy lại seeder/upsert từ `revisions`+`publications`; `owner` (uid người tạo bài) không nằm trên `revisions.manifest` nên giữ `createdBy` của revision tạo đầu. | `catalog.problems` (đích: `CatalogProjectionRepository` ghi từ event publish/archive của `authoring`, lọc `visibility = 'published'`); chủ ghi SQL vẫn là `catalog`. |
| 2 | `bookmarks` | `catalog` | **Dữ liệu gốc** (lựa chọn cá nhân của người học) | Không tái dựng được từ `records` hay `revisions` — xóa là mất bookmark | `catalog.bookmarks` (`catalog` ghi) |
| 3 | `codenavi.revisions` | `authoring` | **Dữ liệu gốc** (ảnh chụp `manifest` bất biến + `digest` + `certificate` + trạng thái) | Không tái dựng được từ `records` (record chỉ giữ `revisionId` và `revisionDigest`, không chứa `manifest`). Đây là lý do historical record phải resolve `revisionId` vào bảng revision chứ không đọc active manifest | `authoring.revisions` (`authoring` ghi) |
| 4 | `codenavi.publications` | `authoring` | **Dữ liệu gốc** về con trỏ active + `epoch`/`lockToken` điều phối (con trỏ `revisionId` bền, lock lease tạm thời gian) | `revisionId` active không suy ra tất định từ `revisions.status` vì có thể nhiều row `status='published'` cùng lúc (xem §3). Lock (`lockToken`, `lockUntil`) là trạng thái điều phối ngắn hạn | `authoring.publications` (`authoring` ghi, khóa `FOR UPDATE NOWAIT` + `control_epoch`) |
| 5 | `records` | `submission` | **Dữ liệu gốc** (nguồn chấm duy nhất cho mọi replay bảng điểm/tiến độ) | Là **nguồn** để tái dựng mọi bản chiếu khác; bản thân không tái dựng được từ `user.profiles` hay `game.runs`. Một phần trường hiển thị (previews) được suy lại khi re-judge nhưng verdict/score lịch sử là fact | Vertical split ở đích: `submission.records` (lõi) + `submission.record_payloads` (write-once) + `submission.record_results` (public) + `submission.record_private_results` (restricted, `REVOKE`) — tất cả ghi bởi `submission` |
| 6 | `record.histories` | `submission` | **Dữ liệu gốc lịch sử** (ảnh chụp bản ghi cũ khi rejudge; append-only qua `$setOnInsert`) | **Không** tái dựng được từ `records` hiện tại vì row `records` đã bị reset ghi đè lên `generation` mới. Lưu ý chính xác về source: hàm `archiveRecordSnapshot` (`submission-repository.ts:424`) chỉ được gọi trên đường **rejudge**; requeue do mất lease (`requeueExpiredRecord`) ghi đè `records` mà không lưu snapshot vào `record.histories` | `submission.record_histories` (`UNIQUE (record_id, generation)`; ở đích finalize coordinator ghi theo từng thế hệ trong 1 TX theo plan mục 15 bước 6 — tức phạm vi lưu lịch sử **rộng hơn** hành vi rejudge-only của Node) |
| 7 | `codenavi.operations` | `submission` | **Dữ liệu gốc** sổ idempotency & reservation recovery (ledger bền) | Không tái dựng được từ `records` một cách đầy đủ: giữ `keyHash`, `fingerprint`, `recordId` và bản `pendingRecord` chờ materialize (`pendingRecord` được `$unset` khi `markOperationReady`). `game` đọc bằng chứng `quotaUnitRef` qua `SubmissionAdmissionReadPort` mà không mở collection | `submission.operations` + phần thông báo tích hợp đi kèm `submission.outbox_events` (`submission` ghi cả hai trong cùng TX admission) |
| 8 | `codenavi.admission.locks` | `submission` | **Gốc tạm thời cỡ điều phối** (distributed mutex lease, TTL index `expiresAt`) | Tự hết hạn theo `expiresAt`; xóa khi boot đủ an toàn sau khi chờ hết TTL vì không mang thông tin nghiệp vụ | Dùng `pg_advisory_xact_lock` (Tier-1 per-user + kiểm global cap theo plan mục 15 bước 4) thay bảng lock vật lý — không còn bảng `admission_locks` trong 13 schema; `platform.rate_limits` phục vụ rate limit chứ không thay mutex admission |
| 9 | `tasks` | `judging` | **Gốc tạm thời cỡ hàng đợi** (work item đang chờ/đang claim cho một `(rid, generation)`) | Với task còn `'pending'` thì xóa là mất lượt chấm hiện hành (không tự mọc lại từ `records` vì `records` đã `'queued'` chờ task tương ứng, nên reconciler phải quét `findQueuedRecords` để re-enqueue). Sau khi task bị xóa thành công thì sự thật kết quả đã nằm trên `records` | `judging.tasks` (`judging` là chủ bảng và lease; row giữ lại với trạng thái `completed`/`cancelled` thay vì xóa vật lý như Node) + `judging.task_attempts` (append-only, gốc lịch sử thử) |
| 10 | `codenavi.executor.capabilities` | `judging` | **Dữ liệu gốc bảng đăng ký sống + TTL heartbeat** của executor instance | Do chính các executor instance tự heartbeat ghi lại (`upsertCapabilityRegistration`/`heartbeatCapabilityRegistration`), hết hạn tự đào thải theo `expiresAt` — có tính chất tự phục hồi khi các instance sống vẫn chạy, nhưng là nguồn sự thật của roster liên tiến trình | `judging.executor_capabilities` (`judging` ghi) |
| 11 | `codenavi.game.runs` | `game` | **Dữ liệu gốc** (sổ hạn mức ngày VN và định danh thiết kế chạy lại miễn phí — ADR 0010 mục 3 nói rõ phải lưu) | **Không** tái dựng được từ `records`: một thiết kế giống nhau chạy lại trong ngày bị tính `counted: false` nhưng bản thân nó chỉ là một row `records` với `purpose: 'submit'` — phân biệt được "design digest nào đã chạy trong ngày" nhờ `designDigest` và `dayKey` trên `game.runs` (`refs`/`settled` quản lý hold) | `game.runs` (`game` ghi; partial index `WHERE settled = FALSE` + `record_id` bền) |
| 12 | `codenavi.game.hintunlocks` | `game` | **Dữ liệu gốc** — ADR 0010 gọi đây là *"the one progression fact no record replay can reconstruct"* | Hoàn toàn không suy ra được từ `records` (record không biết học viên đã mở tier nào). Phải backup cùng `records` | `game.hint_unlocks` (`game` ghi, `ON CONFLICT DO NOTHING`) |
| 13 | `codenavi.contests` | `contest` | **Dữ liệu gốc** | Không suy ra được từ nguồn nào khác | `contest.contests` (`contest` ghi, có `CHECK` `freeze_at`) |
| 14 | `codenavi.contest.registrations` | `contest` | **Dữ liệu gốc** (quyền tham gia) | Không suy ra được từ `records` (học viên có thể đăng ký nhưng chưa nộp bài). Đừng nhầm với tên collection lỗi thời cũ `codenavi.contest_registrations` (dấu gạch dưới) — tên đó đã bị xóa khỏi code và có ghi chú cảnh báo trong `database-inventory.md` | `contest.registrations` (`contest` ghi) |
| 15 | `codenavi.contest.clarifications` | `contest` | **Dữ liệu gốc** (câu hỏi/trả lời/thông báo) | Không tái dựng được | `contest.clarifications` (`contest` ghi) |
| 16 | `codenavi.user.profiles` | `leaderboard` | **Cache** hồ sơ hiển thị (`displayName`) + timestamp touch (`firstSeenAt`/`lastSeenAt`) — **không** chứa điểm/sao/solved | `displayName` lấy từ `AuthUser.name` (nguồn tài khoản ở `identity`) và được nạp lại ngay khi user thực hiện request tiếp theo (`touchUser` upsert lại); `firstSeenAt`/`lastSeenAt` là dấu vết chạm phụ trợ, mất cũ tạo lại tại lần chạm mới, không ảnh hưởng bảng điểm. Vì vậy có thể xóa cache này mà bảng luyện tập, contest scoreboard, game stars vẫn giữ nguyên 100% | Ở đích tách hai khái niệm trong `leaderboard.user_profiles` (được dựng lại như projection từ `submission.records` cho phần điểm/rank và làm mới tên qua sự kiện `identity`); bảng này vẫn do `leaderboard` làm chủ ghi duy nhất |
| 17 | `codenavi.audit` | `audit` | **Dữ liệu gốc append-only** (sổ kiểm toán) | Không tái dựng được từ state hiện tại (ghi nhận hành động đã xảy ra kèm thời điểm). Ở đích bắt buộc hash-chain và `REVOKE UPDATE/DELETE/TRUNCATE` | `audit.events` (`audit` ghi) |
| 18 | `codenavi.auth.users` | `identity` | **Dữ liệu gốc** tài khoản, hash mật khẩu, role, trạng thái (`'active'`/`'suspended'`) | Nguồn gốc cho `displayName` và quyền; không tái dựng được từ nơi khác | `identity.users` (`identity` ghi) |
| 19 | `codenavi.auth.sessions` | `identity` | **Gốc tạm thời cỡ phiên đăng nhập** (`_id` = HMAC của `sid`, `csrfToken`, `expiresAt` TTL) | Ngưởi dùng đăng nhập lại để tạo phiên mới; là nguồn quyết định request hiện tại có được xác thực không | `identity.sessions` (`identity` ghi, `CHAR(64)` + lọc `expires_at > :now` + sweeper) |
| 20 | `codenavi.auth.counters` | `identity` | **Dữ liệu gốc** cấp phát `uid` tăng dần theo domain (`_id = "${domainId}:user"`) | Chỉ có thể suy ra xấp xỉ `max(uid)` từ `users` nếu chưa từng cấp số cho tài khoản bị xóa — thực tế phải backup như dữ liệu gốc để tránh cấp trùng `uid` | `identity.uid_counters` (`identity` ghi) |
| 21 | `codenavi.auth.resets` | `identity` | **Gốc tạm thời cỡ token bảo mật dùng một lần** (HMAC `tokenHash`, `usedAt`, `expiresAt`) | Token mất thì yêu cầu cấp lại; phải giữ bản gốc `usedAt` để chặn replay token cũ | `identity.password_resets` (`identity` ghi) |
| 22 | `codenavi.auth.emailtokens` | `identity` | **Gốc tạm thời cỡ token bảo mật dùng một lần** (HMAC `tokenHash`) | Như reset token — cấp lại khi mất nhưng lưu trạng thái đã dùng | `identity.email_tokens` (`identity` ghi) |
| 23 | `codenavi.auth.externals` | `identity` | **Dữ liệu gốc** liên kết danh tính ngoài `(issuer, sub)` ↔ `uid` | Không tái dựng được (người dùng đăng nhập lại OIDC mới tạo lại được nếu chưa xác minh email — nguồn sự thật của việc link phải lưu bền) | `identity.external_identities` (`identity` ghi) |
| 24 | `codenavi.auth.oidcstates` | `identity` | **Gốc tạm thời cỡ state/nonce authorization-code** | Yêu cầu đăng nhập mới để cấp `state` mới; bản ghi chỉ dùng để chống replay callback một lần (`findOneAndUpdate` claim) | `identity.oidc_states` (`identity` ghi, TTL + sweeper) |

Các cấu trúc **trong RAM tiến trình** (không phải Mongo, không bền, không được coi là nguồn sự thật khi scale nhiều tiến trình):

| Vùng nhớ trên `CodeNaviService` / service | Chủ sở hữu | Loại | Cách tái tạo / hệ quả khi tắt tiến trình |
|---|---|---|---|
| `capabilities` (`Map<string, Executor>`, đại diện bởi `CodeNaviService.capabilities` tại `codenavi-service.ts:191`) | `judging` (roster trong tiến trình) | **Cache roster trong tiến trình** cho executor cục bộ | Nạp lại lúc boot từ judge runtime (`judgeRoster`) và bổ sung đọc từ `codenavi.executor.capabilities` qua `sharedCapabilityMap` khi kiểm capability certificate. Tắt tiến trình thì mất; `capabilities` không được dùng một mình để quyết định admission của web-only tier (đã có bài học ở ADR 0009 amendment). |
| `controllers` (`Map<string, AbortController>` tại `judging-context.ts`, `CodeNaviService.controllers`) | `judging` | **Trạng thái điều khiển tạm thời cỡ tiến trình** (handle abort của job đang chạy cục bộ, key `controllerKey(rid, attemptId)`) | Không tái tạo được sau crash — đó là lý do hệ thống phải dựa vào **lease hết hạn trên `records` + reconciler** (`reconcile`) và fence `generation`/`attemptId` để phục hồi an toàn thay vì tin `Map` này. |
| `profileTouchCache` (`Map<string, number>` trong `LeaderboardService`) | `leaderboard` | **Cache throttle** trong tiến trình | Tự xây lại sau 5 phút; tắt tiến trình chỉ làm các request đầu sau boot touch profile sớm hơn, không sai số liệu. |

## 5. Đóng dấu loại bỏ 3 vùng mơ hồ (kiểm chứng trên source LIVE)

Lệnh grep bằng chứng được chạy trực tiếp trên cây làm việc ngày 2026-12-27; test `tests/api/bounded-contexts-tc20.test.ts` cũng đọc lại chính các file source này để khẳng định điều kiện đóng không hồi quy.

### 5.1 (a) Bốn lời gọi `updateOne` trực tiếp trong `bootstrap/content/problem-seeder.ts`

- **Số lượng LIVE hiện tại: vẫn đúng 4 lời gọi `updateOne`** (chưa bị xóa). Lệnh đo: `Select-String -Path "apps/api/src/bootstrap/content/problem-seeder.ts" -Pattern "\.updateOne\("` (hoặc `git grep -c "\.updateOne(" -- apps/api/src/bootstrap/content/problem-seeder.ts` trả `4`). Vị trí và nội dung từng lời gọi trên file live đã đọc:
  1. Dòng **193** — `service.revisions.updateOne` (1): khi active revision đã trùng `digest` và do seeder quản lý (`certificateManagedBySeeder`), `$set` lại `certificate.runtimes` (certificate version/digest của executor mới) cùng `refreshedAt`/`refreshedBy`. Đây là ghi đè certificate của một revision đã `'published'` **không đi qua** `validateDraft` hay publication lock.
  2. Dòng **257** — `service.revisions.updateOne` (2): upsert `$setOnInsert` một revision mới với `_id` tất định (`deterministicRevisionId`) và `status: 'published'` **ngay từ lần insert đầu** (bỏ qua vòng đởi `draft → validated` và certificate validation thật, chỉ điền `certificate.runtimes` lấy từ roster `certified`). Ngoài ra trước đó còn đọc thô `service.revisions.findOne({ _id: detId })` (dòng 253) và `service.publications.findOne(...)` (dòng 255).
  3. Dòng **283** — `service.publications.updateOne` (1): upsert `$set` trực tiếp `revisionId`, `digest`, `epoch = nextEpoch` (tự cộng `Number(existingPub?.epoch || 0) + 1` đọc từ bên ngoài, không dùng `acquirePublicationLock` / `lockToken` / `lockUntil`). Điều này tạo hai con đường ghi `publications` song song: đường use case `publish` có khóa và đường seeder upsert thẳng.
  4. Dòng **298** — `service.problems.updateOne` (1): `$set` `{ hidden: false, 'codenavi.managed': true, 'codenavi.epoch': nextEpoch }` lên collection `problems` — collection thuộc quyền sở hữu của **`catalog`** theo `DATA_OWNERSHIP`, được ghi thẳng từ tầng `bootstrap/` qua thuộc tính collection thô trên `CodeNaviService` (vòng qua `CatalogPort.setVisibility` và vòng qua gate đếm `store.collection(...)` vì gate chỉ quét lời mở collection, không bắt được truyền `CollectionLike` qua facade).
- **Quyết định xử lý (chủ use case rõ ràng, một chủ ghi mỗi collection)**:
  - **Mục tiêu bắt buộc của `authoring` (`revisions`, `publications`)**: toàn bộ ghi trên `codenavi.revisions` và `codenavi.publications` tại 3 điểm (193, 257, 283) phải thuộc use case `authoring` — cụ thể bổ sung một use case tường minh, ví dụ `AuthoringSeedService.seedOrRefreshSeededPublication(...)` (ở Node nằm trong context `authoring`, tại đích là method của `AuthoringSeedService` / `PublishRevisionService` gọi từ bootstrap runner):
    - Thay điểm 257+283 bằng **cùng một use case transaction/khóa của `authoring`** gọi lại `ensurePublication` → `acquirePublicationLock` → kiểm bản đang active có cùng `digest` không → `markRevisionPublished` (hoặc chuyển `draft → validated → published` chuẩn nếu cần validate) → `setActiveRevision` với đúng `epoch` và `lockToken`. Không tự tính `nextEpoch` bằng `read-then-write` ngoài khóa. Điều kiện dừng nếu hai module cùng nhận quyền ghi: nếu `publications` không thể giữ một chủ ghi `authoring` qua use case này thì **dừng chuyển collection `codenavi.publications`** (đúng điều khoản "Khi không đạt" của Phase 20).
    - Thay điểm 193 bằng một repository method có tên và có fence của `AuthoringRepository` (`refreshSeededCertificate(revisionId, expectedDigest, ownerUid, runtimesCert)`) gọi từ use case `authoring`, **chỉ** cập nhật sub-field `certificate.runtimes` khi `digest` và chủ sở hữu seeder khớp; tuyệt đối không cho bootstrap cầm `CollectionLike` của `revisions` để tự `$set`.
  - **Phần thuộc `catalog` (metadata và visibility trên `problems`)**: điểm 298 và lời gọi `createProblemDoc` phải đi qua use case của `catalog` (hiện đã có `CatalogRepository.createProblemDoc` và `CatalogRepository.setVisibility` gọi qua `CatalogPort`). Ở Spring đích, bootstrap/seeder **không viết SQL vào `catalog.problems` hay `authoring.publications` trực tiếp từ tầng runner**: runner chỉ gọi `authoring` `PublishRevisionService` để publish revision hợp lệ (kèm chứng thư thật) và để `catalog` nhận sự kiện `codenavi.authoring.revision.published.v1` tự cập nhật projection `catalog.problems` theo `epoch`. Chống seed lặp ở đích bằng bảng `platform.content_seed_runs` (`seed_key` tất định theo `git_sha` + `problem_id` + `content_digest` — schema `platform` do runner/infra dùng để ghi checkpoint, không phải bảng bài học).
  - **Điều kiện nghiệm thu đóng vùng mơ hồ này**: (1) trong `problem-seeder.ts` còn **0** lời gọi `.updateOne(` trực tiếp lên thuộc tính `CollectionLike` của `service` (kể cả `insertOne`/`findOne` thô — mọi thao tác đọc/ghi đi qua phương thức use case/repository có tên); (2) `CodeNaviService` rút dần 17 collection thô khi các caller test/bootstrap chuyển hết sang port/use case (Phase 19 §6 đã chỉ ra `problem-seeder.ts` là caller production duy nhất còn chạm collection thô); (3) chạy lại seeder hai lần trên cùng nội dung Git không tăng `epoch` thêm và không tạo revision thừa (idempotency bằng `seed_key` + kiểm `digest`), và một tác giả publish tay sau đó không bị seeder chạy lại ghi đè (`certificateManagedBySeeder` và fence `digest`/`controlEpoch` giữ nguyên).

### 5.2 (b) `ContestCorePort` trong `platform/contracts/ports.ts`

- **Trạng thái LIVE hiện tại: KHAI BÁO NÀY ĐÃ BỊ GỠ KHỎI `ports.ts` bởi phiên làm việc song song trước khi Phase 20 chốt báo cáo.**
  - Bằng chứng `git diff -- apps/api/src/platform/contracts/ports.ts` so với HEAD: phần cuối file bị xóa nguyên block `export interface ContestCorePort { store: Store; records: CollectionLike<any>; ... }` cùng import `CollectionLike, Store`; đồng thời file cũng thêm `SubmissionAdmissionReadPort` cho `game`. Số dòng hiện tại của `ports.ts` là 199 (kết thúc ở `ExecutorRegistryPort`).
  - Đếm LIVE toàn repo bằng công cụ grep: chuỗi `ContestCorePort` trong source sản phẩm và hạ tầng (`apps/`, `packages/`, `infra/` — gồm cả file untracked, không tính chuỗi literal assert trong chính test Phase 20) có **0 kết quả**. Toàn bộ kho, ngoài chính file test Phase 20, chỉ còn đúng 1 lần nhắc lịch sử tại `docs/architecture-journey-flows.md:189` (tài liệu chỉ đọc của Phase 19 — Phase 20 không sửa) và các lần nhắc trong chính tài liệu Phase 20 này.
  - So với lúc lập plan (khi `ports.ts:194` còn khai báo chết và còn 0 consumer sống): giờ đã **không còn cả khai báo lẫn consumer**.
- **Kiểm chứng điều kiện gỡ an toàn (safe removal condition) và kết quả hiện tại**:
  1. *Không còn runtime consumer và không còn compile consumer*: grep chính xác symbol `ContestCorePort` trong `apps`, `packages`, `infra` → 0 kết quả (`tests/` chỉ có chuỗi literal trong assertion của chính file test Phase 20). `contexts/contest` dùng interface riêng `ContestDeps` (`contest-context.ts:15-21`, `getProblemDoc`, `canViewProblem`, `activeRevision`, `records: SubmissionRecordReadPort`, `log`) được wire tại `codenavi-service.ts:165-171` — không tham chiếu `ContestCorePort`.
  2. *Kiểm tra export công khai*: `ContestCorePort` không nằm trong barrel công khai của package nào (`git grep ContestCorePort -- packages` → 0 kết quả), nên không có API package ngoài bị phá. Nó từng là export type-only của một module internal (`ports.ts`), không tạo ký hiệu runtime.
  3. *Không còn file orphan phụ thuộc*: `ORPHANS = []` trong `infra/scripts/gates/boundaries.mjs` (không còn quartet contest draft cũ nào trong cây) và reachability gate quét từ `app.ts`/`main.ts`/`worker.ts` không tìm thấy module nào import interface đã xóa.
  4. *Compiler & boundary gate xanh trên live tree*: `npx --no-install tsc -b apps/api` → exit `0`; `node infra/scripts/gates/boundaries.mjs` → exit `0` (kết quả ghi trong báo cáo Phase 20 và log `phase20-tc20.log`).
- **Chốt điều kiện bảo toàn sau khi gỡ**: giữ nguyên trạng thái đã xóa; không tạo lại bất kỳ port "facade-shaped" nào lộ thuộc tính `store` hoặc `records: CollectionLike` thô ra ngoài `platform`. Mọi nhu cầu của `contest` đối với dữ liệu bên ngoài tiếp tục đi qua các port hẹp (`CatalogPort`/`getProblemDoc` + `canViewProblem`, `AuthoringPort.activeRevision`, `SubmissionRecordReadPort`, `AuditPort`/`log`). Vùng mơ hồ (b) được đánh dấu **ĐÃ ĐÓNG — verified PASS trên cây live**.

### 5.3 (c) `GameContext.releaseRun()` legacy bỏ qua `refs`/`settled`

- **Trạng thái LIVE hiện tại: ĐÃ BỊ XÓA khỏi source; chỉ còn đường giải phóng giữ refcount có kiểm soát.**
  - Lệnh grep: `git grep -nE "\breleaseRun\s*\(" -- apps tests` → **0 kết quả** (0 định nghĩa, 0 lời gọi hàm tên đúng `releaseRun`). Kết quả grep chuỗi `releaseRun` chung toàn repo chỉ khớp `releaseRunHold` (5 lần trong mã nguồn `game-repository.ts`/`game-context.ts`) và nhắc lại tên cũ trong tài liệu Phase 19 / inventory.
  - Các hàm thật đang hoạt động:
    - `GameContext.releaseReservation(domainId, uid, reservation, now)` tại `game-context.ts:449-473`:
      1. Trả `{ released: false }` ngay nếu `!reservation?.holdsRef || reservation.closed || !reservation.usageId` (không phải holder hoặc đã đóng thì không thể release lần hai).
      2. Nếu có `reservation.keyHash` và đã wire `admission` port, tra `submitAdmissionByKeyHash(domainId, uid, reservation.keyHash)`. Nếu đã có admission submit tương ứng và `evidence.quotaUnitRef === reservation.usageId`, hệ thống **không trả lại budget** mà gọi `commitRunHold` (hoặc `restoreSettledRun` nếu row bị sweep) để settle đơn vị quota đã tiêu thụ bằng `recordId` — chống lỗi "đã nộp thành công nhưng bước sau throw làm hoàn lượt cho người chơi" (`:451-468`).
      3. Chỉ khi không có bằng chứng đã admit khớp mới gọi `repository.releaseRunHold(usageId, now, holdToken)` và đặt `reservation.closed = true`.
    - `GameRepository.releaseRunHold` tại `game-repository.ts:100-114`: giảm `refs` đúng 1 bằng `$inc: { refs: -1 }` với điều kiện lọc **`refs: { $gte: 1 }`** (không bao giờ giảm xuống âm một row đã giải phóng); sau đó mới `deleteOne` khi thỏa đồng thời cả hai predicate **`settled: { $ne: true }` và `refs: { $lte: 0 }`**. Như vậy nếu row đã `settled: true` (đã `commitRunHold` hoặc `restoreSettledRun`) thì nó **không bao giờ bị xóa** bởi release; nếu còn holder khác (`refs > 0`) thì cũng không bị xóa.
    - `commitRun` (`game-context.ts:405-447`) cũng dùng `releaseRunHold` cho trường hợp phát hiện trùng budget unit khác (`duplicate: true`) để nhả đúng hold dư thừa của chính nó trước khi đặt `closed = true`.
- **Quyết định chốt hợp đồng đích**: vùng mơ hồ (c) **ĐÃ ĐÓNG — verified PASS trên source**. Module `game` Spring (theo plan mục 15 bảng module `game`) chỉ cung cấp ba use case nguyên tử `ReserveRunService` (`reserveRun`), `commitRun` và `releaseReservation`, không tồn tại tên method `releaseRun` trên API công khai của module. Quyền ghi `game.runs` thuộc riêng `game`; mọi chuyển trạng thái `settled`/`refs` và hoàn quota đều phải đi qua ba use case đó và đối chiếu admission evidence từ `submission` khi chạy reconcile (`reconcileStaleRuns` đọc `SubmissionAdmissionReadPort` trước khi quét row stale — hai lần đọc trước khi xóa để đóng cửa sổ race với admission commit muộn, `game-context.ts:249-269`).

## 6. Event Envelope v1 và quy tắc phát lại 2 lần cho cùng trạng thái

Theo đặc tả group-19 mục B của plan (`plan.md:2792`), mọi sự kiện liên module ở đích dùng chung khung phong bì sau (giá trị dưới là ví dụ minh họa hợp lệ):

```json
{
  "eventId": "019b5c20-7a10-7c3e-9f2a-3d4e5f607182",
  "eventType": "codenavi.submission.record.finalized.v1",
  "schemaVersion": 1,
  "domainId": "default",
  "aggregateId": "019b5c1f-88b0-7f21-b111-9aabbccdde01",
  "generation": 1,
  "occurredAt": "2026-12-27T15:04:05.123Z",
  "correlationId": "req-20261227-8f31c2a09d44e1",
  "payload": {
    "recordId": "019b5c1f-88b0-7f21-b111-9aabbccdde01",
    "problemId": 41,
    "uid": 701,
    "purpose": "submit",
    "mode": "system_design",
    "lifecycle": "finished",
    "verdict": "AC",
    "stars": 3
  }
}
```

Quy tắc bắt buộc của hợp đồng Envelope v1:

1. **Kiểu và nguồn của từng trường**:
   - `eventId`: UUIDv7 (chuẩn RFC 9562, 48 bit timestamp phía đầu), do **producer sở hữu transaction** sinh ra và ghi cùng bản ghi outbox (`submission.outbox_events` hoặc bảng outbox tương ứng của module phát — mỗi module có bảng outbox riêng nếu chọn pattern outbox độc lập, không dùng chung một bảng outbox mà hai module cùng ghi). Bất biến cho một ý định sự kiện; retry gửi lại outbox phải giữ nguyên `eventId`, không sinh `eventId` mới mỗi lần publish lại.
   - `eventType`: chuỗi ASCII dạng `<domain>.<module>.<aggregate>.<verb>.v1` viết thường bằng chữ cái và dấu chấm, có hậu tố phiên bản hợp đồng `.v1` trùng `schemaVersion = 1` (ví dụ `codenavi.authoring.revision.published.v1` — tên namespace miền `codenavi` chỉ là prefix hợp đồng wire, không phải tên collection Mongo). Đây là các giá trị **[ĐỀ XUẤT ĐÍCH]**; không trùng với chuỗi `action` của `codenavi.audit` (ví dụ audit action hiện có là `'revision.publish'`, còn `eventType` đích là `'codenavi.authoring.revision.published.v1'`).
   - `schemaVersion`: integer `1`. Khi đổi breaking shape payload thì nâng `schemaVersion` và suffix `.v2`, consumer cũ bỏ qua hoặc từ chối rõ ràng thay vì parse sai.
   - `domainId`: string cùng `domainId` của bản ghi gốc (mặc định `'default'`). Consumer bắt buộc kiểm `envelope.domainId === row.domain_id` trước khi ghi projection — chống cross-tenant replay.
   - `aggregateId`: string ID của aggregate gốc (với `record`: UUIDv7 của `submission.records.id` ở đích; với `publication`/`revision`: `problemId` hoặc `revisionId` — mỗi hàng dưới ghi rõ quy ước). Trên Node hiện tại `recordId` là ObjectId 24 hex; khi ETL/nạp ban đầu sang PG `UUIDv7` phải có bảng ánh xạ ID ổn định một lần (xem report kiến trúc PostgreSQL mục 1 lưu ý khóa chính, không dùng hash đụng chữ ký độc lập).
   - `generation`: integer nguyên ≥ 1. Với sự kiện của `submission`/`attempt`/`job`, `generation` là **`records.codenavi.generation`**; với sự kiện của `publication`/`revision`/`catalog`, `generation` là **`publications.epoch`** (epoch công bố tăng dần mỗi lần acquire lock). Đây là trục chính để loại event cũ đến sau event mới (out-of-order).
   - `occurredAt`: chuỗi ISO-8601 UTC kết thúc bằng `Z` (`...SSS...Z`), lấy từ `Clock` inject vào service ở Spring đích (không dùng đồng hồ máy lẻ trong domain). Dùng để audit/sắp xếp gần đúng, **không** dùng thay điều kiện fence `generation`/`epoch` vì hai event cùng millisecond vẫn phân biệt được nhờ `generation` + `eventId`.
   - `correlationId`: chuỗi tương quan xuyên request (`1..128` ký tự). Ở Spring đích, filter tạo `RequestContext` lấy `X-Request-Id` từ client nếu hợp lệ hoặc sinh mới (tương đương `requestId` hiện có ở Node, sinh bởi `resolveRequestId` tại `routing.ts:95` và lưu header phản hồi `X-Request-Id`) và gắn `correlationId = requestId` khi service phát outbox trong cùng request. Với sự kiện phát sinh nội bộ từ timer/reconciler không có HTTP request, `correlationId` là UUIDv7 của chu kỳ reconcile. Nhắc lại sự thật Phase 19: trên Node hiện tại `requestId` chỉ sống ở edge/log và **không truyền xuống service** (`architecture-journey-flows.md` E6) — Spring phải truyền qua `RequestContext` của use case, không lấy từ `HttpServletRequest` bên trong domain service.
   - `payload`: object JSON tối thiểu đúng hợp đồng từng `eventType`. **Cấm** đưa vào `payload` các thông tin: `code` nguồn của học viên, `customInput` tùy ý kích thước lớn, testcase ẩn/expected ẩn, reference/mutant solution, plaintext `leaseToken` hay plaintext `sid`/`tokenHash`. `payload` chỉ mang định danh (`recordId`, `problemId`, `revisionId`, `uid`), nhãn phân loại (`purpose`, `mode`, `verdict`), số học an toàn (`stars`, `generation`, `epoch`, `score`) và tham chiếu cần thiết. Consumer cần chi tiết đầy đủ phải gọi port đọc của chủ sở hữu có kiểm quyền.

2. **Mô hình tiêu thụ chống lặp và đảo thứ tự**:
   - Bảng dedup chung của đích là **`platform.processed_events`** với khóa chính tổ hợp **`PRIMARY KEY (consumer_name, event_id)`** (đã đối chiếu DDL trong report kiến trúc PostgreSQL). Tên `consumer_name` phải là hằng số cố định cho từng handler consumer logic (ví dụ `'leaderboard.record-finalized'`, `'audit.append'`), không dùng tên instance container ngẫu nhiên (vì hai replica thay nhau xử lý cùng một hàng đợi phải chia sẻ cùng `consumer_name` để không xử lý hai lần).
   - Thuật toán mẫu mỗi lần consumer nhận một envelope (chạy trong **cùng một transaction PostgreSQL** với thay đổi projection của nó):

```sql
-- 1. Claim event id cho consumer logic này (idempotent gate)
INSERT INTO platform.processed_events (consumer_name, event_id, processed_at)
VALUES (:consumerName, :eventId, :now)
ON CONFLICT (consumer_name, event_id) DO NOTHING;
-- Nếu affected rows = 0: đã xử lý rồi → ROLLBACK/COMMIT không làm gì thêm, ACK outbox luôn.

-- 2. Chỉ khi affected rows = 1 mới áp dụng thay đổi, kèm kiểm fence monotonic cho aggregate:
-- Ví dụ projection của publication/catalog hoặc cache active revision:
UPDATE catalog.problems
   SET revision_id = :revisionId, visibility = :visibility, epoch = :generation, updated_at = :now
 WHERE domain_id = :domainId AND problem_id = :problemId
   AND (epoch IS NULL OR epoch <= :generation);
-- Ví dụ finalize record theo thế hệ chấm (chủ ghi bảng vẫn là submission.FinalizeService):
UPDATE submission.records
   SET lifecycle = 'finished', verdict = :verdict, finished_at = :now
 WHERE id = :recordId AND domain_id = :domainId
   AND generation = :expectedGeneration
   AND lifecycle IN ('queued', 'preparing', 'compiling', 'running', 'checking');
```

   - **Kết luận phát lại 2 lần (replay 2×)**: lần gọi thứ hai của cùng `eventId` luôn thất bại ở bước 1 (`ON CONFLICT DO NOTHING` trả 0 dòng) nên bước 2 không chạy lại. Kể cả nếu bỏ qua bảng `processed_events` (ví dụ dùng cơ chế replay toàn bộ từ `outbox_events` để dựng lại projection từ đầu vào một bảng tạm mới rồi swap), tất cả các cặp bên dưới đều được thiết kế bằng toán tử idempotent (`max`, set-union trên khóa duy nhất, `upsert` theo khóa tự nhiên, so sánh `generation`/`epoch` đơn điệu) — không dùng `counter = counter + 1` cho số sao hay số bài giải. Do đó phát lại N lần hoặc đảo thứ tự theo `generation` vẫn cho cùng trạng thái cuối.
   - Phân biệt với Node hiện tại: Node chưa có `platform.processed_events` và chưa có bảng `outbox_events`; tính chống lặp hiện tại của Node đến từ (i) unique index (`_id = queueId(rid, generation)` trên `tasks` và `record.histories`, unique `(domainId, problemId)` trên `publications`, unique `{domainId, uid, purpose, keyHash}` trên `operations`, unique `{domainId, uid, levelId, tier}` trên `hintunlocks`), (ii) fence CAS trên `records` (`generation` + `attemptId` + `leaseHash` + `leaseUntil` + `sequence`), và (iii) các bản chiếu là hàm thuần tính lại từ `records` chứ không lưu counter cộng dồn.

## 7. Danh mục sự kiện và tương tác cho từng cặp bên phát, bên nhận

Quy ước đọc bảng:
- Cột **Hiện tại trên Node [Nguồn hiện có]** ghi rõ đường thật đang chạy: gọi port trong tiến trình (không qua event bus) và/hoặc chuỗi audit action literal thật ghi vào `codenavi.audit`.
- Cột **`eventType` đích [ĐỀ XUẤT ĐÍCH]** là sự kiện bất đồng bộ qua outbox + Event Envelope v1 đề xuất cho Spring. Với các cạnh mà thiết kế plan yêu cầu nhất quán đồng bộ trong cùng giao dịch (admission ghi hàng đợi, reserve/release budget game, kiểm quyền/revision khi nộp), ta ghi rõ **giữ đồng bộ / ghi cùng TX** và chỉ dùng `eventType` để thông báo sau commit hoặc đối soát bù — tránh biến mọi lời gọi RPC thành message rồi phá mất tính nhất quán ngay khi nhận lệnh.
- Tất cả các `eventType` ở cột đích đều đặt `schemaVersion: 1`, `domainId` của tenant và `occurredAt` ISO UTC theo quy tắc mục 6.

| # | Cặp (Bên phát → Bên nhận) | Hiện tại trên Node [Nguồn hiện có] (port / audit action thật) | `eventType` đích [ĐỀ XUẤT ĐÍCH] & kênh | `aggregateId` / `generation` | `payload` chính | Quy tắc chống lặp & replay 2× cùng trạng thái |
|---|---|---|---|---|---|---|
| E-01 | `authoring` → `catalog` | Đồng bộ `catalog.setVisibility(domainId, problemId, epoch, false)` trong `authoring.publish` (`authoring-context.ts:266`), `AuthoringRepository` vào `codenavi.publications`; audit thật `'revision.publish'`. Cùng lúc ghi `problems` bởi `catalog` repo | `codenavi.authoring.revision.published.v1` qua outbox của `authoring` (bảng outbox module `authoring`/`publications` tại đích — xem ghi chú dưới bảng về vị trí outbox của từng module) | `aggregateId` = `problemId` (string); `generation` = `publications.epoch` | `{ problemId, revisionId, revisionDigest, epoch }` | Ghi `processedEventId` vào `platform.processed_events` với `consumer_name = 'catalog.revision-published'` trong cùng TX update projection `catalog.problems`; đồng thời fence `WHERE epoch <= :generation`. Replay 2×: lần 2 trượt `processedEventId` (hoặc trượt `epoch` nhỏ hơn hiện tại nếu đã có v3) nên projection không đổi. |
| E-02 | `authoring` → `catalog` | Đồng bộ `catalog.setVisibility(domainId, problemId, epoch, true)` trong `authoring.archive` khi archive bản active (`authoring-context.ts:287`) + `clearActiveRevision`; audit thật `'revision.archive'` | `codenavi.authoring.revision.archived.v1` | `aggregateId` = `problemId`; `generation` = `publications.epoch` | `{ problemId, revisionId, previousRevisionId, epoch, activePointerCleared: true }` | `processedEventId` (`'catalog.revision-archived'`) + `epoch <= :generation`. Nếu sau đó đã publish bản mới (`epoch` lớn hơn), event archive cũ tới muộn bị fence `epoch` chặn lại — bài không bị ẩn nhầm. |
| E-03 | `authoring` → `submission` | Đọc đồng bộ qua `AuthoringPort.revision` và `AuthoringPort.activeRevision` trong `submit` (`submission-context.ts:261-265`) và `rejudge` (`:466`). Không có audit riêng cho lần đọc; audit của submit cancel/rejudge nằm ở E-15 | **Giữ đọc đồng bộ** cho quyết định admission (hoặc đọc bản `revision` bằng shared read port trong monolith). Sự kiện tùy chọn chỉ để invalidate cache đọc nếu có cache: dùng chung `codenavi.authoring.revision.published.v1` và `codenavi.authoring.revision.archived.v1` | `aggregateId` = `problemId`; `generation` = `publications.epoch` | `{ problemId, revisionId, digest, epoch }` | `submission` không bao giờ tự đổi `revisionId` của record đã tạo khi nhận event này (record đã pin bất biến). Nếu cache `activeRevision` nội bộ: cập nhật `WHERE cachedEpoch < :generation` (`epoch` đơn điệu) + `processedEventId`. Khi submit mới, quyết định cuối luôn kiểm lại bản active đồng bộ nên không thể chấp nhận revision lỗi thời chỉ vì cache chưa kịp xóa. |
| E-04 | `authoring` → `contest` | Đọc đồng bộ `deps.activeRevision(domainId, problemId)` khi `contest.createContest` kiểm bài còn bản published (`contest-context.ts:48-50`). Không có audit cho lần đọc | **Giữ đọc đồng bộ qua `AuthoringPort`**, không cần sự kiện để tạo contest đúng; nếu `contest` cache trạng thái bài cho UI thì tiêu thụ chung `codenavi.authoring.revision.published.v1` / `archived.v1` | `aggregateId` = `problemId`; `generation` = `publications.epoch` | `{ problemId, revisionId, epoch }` | Không ghi `records`/`contests` từ event này (contest giữ `problemIds` snapshot tại lúc tạo). Nếu cache thì cập nhật theo `epoch` lớn hơn và `processedEventId`. |
| E-05 | `authoring` → `judging` (và chiều về kết quả validate) | Gọi đồng bộ `JudgePort.localCapability(manifest.mode, runtimeId)` rồi `capability.execute(...)` cho reference (2 lần) và từng mutant ngay trong `authoring.validateDraft` (`authoring-context.ts:119-165`); job validate mang `purpose: 'validate'` và `recordId` tạm chỉ dùng trong bộ nhớ, không insert `records`/`tasks`. Kết quả ghi vào `revisions` bởi `authoring` repo (`markValidated`, `finishValidation`); audit thật chỉ khi thành công: `'revision.validate'` | **Đồng bộ API nội bộ của `judging`** cho validation nếu chạy trong monolith; nếu đưa validation xuống worker tier riêng ở đích thì dùng lệnh qua hàng `judging` với kind `validate` và kết quả trả qua callback/command `codenavi.judging.validation.completed.v1` [ĐỀ XUẤT ĐÍCH] | Với `validation.completed.v1`: `aggregateId` = `revisionId`; `generation` = `1` (validate job luôn `generation: 1`, fence bằng `validationAttemptId`) | `{ revisionId, validationAttemptId, runtimes, referencePassed, mutantsRejected, executorVersion, runtimeDigest }` | Chủ ghi kết quả lên `revisions` vẫn là `authoring`. `authoring` áp dụng `markValidated` chỉ khi fence khớp `{ _id: revisionId, validationActive: true, validationAttemptId: payload.validationAttemptId, digest, status: 'draft' }` (`authoring-repository.ts:156-172`). Phát lại 2 lần kết quả validate: lần 1 ghi `'validated'` và `finishValidation` nhả `validationActive = false`; lần 2 predicate `validationActive: true` không còn khớp nên `modifiedCount = 0`, **không ghi audit `revision.validate` lần hai**. |
| E-06 | `authoring` → `audit` | Gọi trực tiếp `AuditPort.log` → `AuditService.log` → `AuditRepository.insert` vào `codenavi.audit`. 4 action thật: `'revision.create'`, `'revision.validate'`, `'revision.publish'`, `'revision.archive'` (subject = `revisionId`, kèm `uid` tác giả và `domainId`) | Bốn `eventType` riêng từ outbox sau commit: `codenavi.authoring.revision.created.v1`, `codenavi.authoring.revision.validated.v1`, `codenavi.authoring.revision.published.v1`, `codenavi.authoring.revision.archived.v1` | `aggregateId` = `revisionId`; `generation` = `1` cho create/validate, `publications.epoch` cho publish/archive | `{ revisionId, problemId, actorUid, status, digest, epoch }` (không chứa `manifest` hay hidden testcase) | `audit` consumer insert `platform.processed_events` (`consumer_name = 'audit.authoring-stream'`) và insert `audit.events` trong **cùng một transaction**. Phát lại 2×: lần 2 conflict `(consumer_name, event_id)` nên không chèn row `audit.events` thứ hai. Bổ sung `prev_hash`/`entry_hash` tính trên chuỗi đã chèn trong TX (`FOR UPDATE` trên đỉnh chain của partition) để hash-chain không đứt khi concurrent consumer. |
| E-07 | `submission` → `judging` (xếp hàng đơn vị chấm) | Gọi `PipelinePort.enqueue(record)` từ `SubmissionContext` sau materialize/replay (`submission-context.ts:422`) → `JudgingRepository.enqueueTask` upsert `tasks` `_id = queueId(record._id, generation)` với `priority = purpose === 'run' ? -20 : 0`, `status = 'pending'`, `capabilityKey = "${mode}:${runtimeId}"`. Không có audit action cho enqueue | **Đích theo plan mục 15 bước 4**: ghi `judging.tasks` trong **cùng một ACID TX admission** qua adapter `JobRepository`/`DispatchPort` của `judging` (0 độ trễ dispatch) kèm `submission.outbox_events` phát `codenavi.submission.task.enqueued.v1` sau commit để giám sát/đối soát hàng đợi. Nếu chọn dispatch hoàn toàn qua outbox relay thay ghi TX, cùng `eventType` này chính là lệnh dispatch — hai phương án không chạy song song cho cùng một task | `aggregateId` = `recordId`; `generation` = `record.codenavi.generation` | `{ recordId, generation, purpose, capabilityKey, executorVersion, runtimeDigest, priority, availableAt }` (không chứa `source` trực tiếp trong event bus — worker đọc payload qua job record/lease API được cấp quyền) | Ràng buộc vật lý `UNIQUE (record_id, generation)` trên `judging.tasks` + `INSERT ... ON CONFLICT DO NOTHING` (giống `queueId` idempotent ở Node). Nếu đi qua consumer có `processed_events`, thêm `consumer_name = 'judging.task-dispatch'`. Phát lại 2× hoặc sau crash relay: vẫn chỉ đúng 1 row task cho `(record_id, generation)`, `priority` được set theo giá trị chuẩn chứ không cộng dồn. |
| E-08 | `submission` → `judging` (hủy bản ghi đang chấm/chờ) | Đồng bộ `PipelinePort.abortAttempt(recordId, attemptId)` và `PipelinePort.dequeueAttempts(recordId, generation)` trong `cancel` (`submission-context.ts:445-456`), sau khi `SubmissionRepository` đặt `lifecycle = 'canceled'`; audit thật `'submission.cancel'` | Lệnh gọi đồng bộ `judging.LeaseService.cancel(recordId, generation, attemptId)` khi cùng monolith; sự kiện thông báo sau commit `codenavi.submission.record.canceled.v1` [ĐỀ XUẤT ĐÍCH] để worker tier ngoài hủy tiến trình sandbox | `aggregateId` = `recordId`; `generation` = `generation` của bản bị hủy | `{ recordId, generation, attemptId, reasonCode }` | Trên `judging.tasks` và `task_attempts`, hủy là CAS một chiều: `UPDATE ... SET status = 'cancelled' WHERE record_id = :recordId AND generation = :generation AND status IN ('pending','leased')` (thêm `attempt_no` khớp để không hủy nhầm lần thử mới của generation sau). Chạy lệnh hủy 2 lần: lần 2 không khớp trạng thái active nên là no-op. Worker ngoài nhận cancel signal trễ thì khi nộp kết quả vẫn bị lease fence chặn ở `judging`. |
| E-09 | `judging` (và worker qua `judging`) → `submission` (nộp kết quả chấm để finalize) | Vòng worker `JudgingContext` tính `FinalizeOutcome` (chỉ gán `stars` cho submit AC) rồi gọi port hẹp `JudgingRecordStore.finalizeFencedRecord(identity, sequence, outcome)` — do `SubmissionRecordStore` của **`submission`** thực thi fenced `findOneAndUpdate` lên `records`. Audit: không có action audit verdict (chỉ `onVerdict` telemetry khi `accepted` truthy) | Worker ngoài gửi kết quả vào **Internal Result API của `judging`** (`ResultValidationService` kiểm lease trên `judging.tasks`); sau đó gọi `submission.FinalizeService` coordinator trong **1 TX** chốt `judging.tasks` + `submission.records` + `record_results`/`record_private_results` + `record_histories` và ghi `outbox_events`. Nếu triển khai bằng message nội bộ bất đồng bộ thì dùng `codenavi.judging.attempt.result_submitted.v1` [ĐỀ XUẤT ĐÍCH] | `aggregateId` = `recordId`; `generation` = `generation` của attempt vừa chạy | `{ jobId (task UUID), recordId, generation, attemptId, attemptNo, leaseToken (chỉ truyền trên kênh nội bộ TLS authenticated worker→API, KHÔNG ghi vào audit/payload event lưu log), verdict, reasonCode, stars, monthlyCostUsd, previewsRef, sequence }`. Lưu ý bảo mật: nếu `leaseToken` plaintext phải đi trên wire nội bộ thì **không lưu nguyên văn envelope có `leaseToken` vào log/bảng audit** — outbox event công khai trong `submission` chỉ giữ các trường không nhạy cảm | Hai lớp fence: (1) `judging` kiểm lease còn hạn và `attempt_no` hiện hành trên `judging.tasks` (không đổi lease thuộc generation khác); (2) `submission.FinalizeService` cập nhật `WHERE record_id = :recordId AND generation = :expectedGeneration AND lifecycle IN (...ACTIVE)` + unique `record_histories (record_id, generation)` + ghi `processedEventId` nếu qua consumer. Phát lại 2× kết quả cùng attempt: lần 1 chuyển `lifecycle` sang `'finished'`, lần 2 predicate `lifecycle IN ACTIVE` trả 0 dòng nên không ghi đè kết quả và không chèn thêm `record_histories`. |
| E-10 | `judging` → `submission` (thu hồi lease hết hạn / requeue do mất worker) | Reconciler 5 giây của `JudgingContext.reconcile` gọi `JudgingRecordStore.findExpiredLeaseRecords` và `recordStore.requeueExpiredRecord(old, exhausted)` — việc ghi `records` (tăng `generation`, đổi `attemptId`, set `queued` hoặc `finished`/`SE` khi cạn retry) do repository của **`submission`** làm | Trên Spring đích lease thuộc `judging.tasks` nên bộ quét hết hạn lease thuộc **`judging`** (`judging.LeaseService`), đánh dấu task lease-expired rồi gửi lệnh/cụm sự kiện `codenavi.judging.lease.expired.v1` [ĐỀ XUẤT ĐÍCH] sang `submission` khi cần mở lại lifecycle của record | `aggregateId` = `recordId`; `generation` = `generation` **cũ** vừa hết hạn (event mong đợi bản ghi vẫn ở thế hệ này) | `{ recordId, generation, attemptId (củ), attemptNo, exhausted (boolean) }` | Fence đơn điệu theo `generation` làm chốt chính: `submission` chỉ thực hiện requeue (`generation = generation + 1`, `attemptId` mới) khi `record.generation == envelope.generation` và record chưa `finished`/`cancelled`. Phát lại 2×: lần 1 nâng `generation` từ `g` lên `g+1`; lần 2 điều kiện `record.generation == g` sai nên tự bỏ qua — **không tăng `generation` lần hai**. Kèm `processedEventId` để chống race song song trước khi vào TX. |
| E-11 | `submission` → `leaderboard` (cập nhật bảng xếp hạng luyện tập và projection `user_profiles`) | Không gọi đồng bộ và không bắn event khi finalize. Khi có HTTP `GET /leaderboard` hoặc `progress`/`bestStars`, `LeaderboardService` tự gọi ngược lại `SubmissionRecordReadPort` (`finishedSubmitRecords`, `hasSolvedSubmission`, `acceptedStarRows`) và tính replay thuần bằng `computeLeaderboard`. `user_profiles` được ghi độc lập bởi `touchUser` từ middleware session | `codenavi.submission.record.finalized.v1` (phát sau TX finalize, qua `submission.outbox_events`) → consumer của `leaderboard` | `aggregateId` = `recordId`; `generation` = `generation` của bản chấm | `{ recordId, problemId, uid, purpose, mode, lifecycle, verdict, stars, finishedAt }` — chỉ gửi khi `lifecycle = 'finished'`, và consumer vẫn kiểm lại | (1) Bắt buộc bỏ qua khi `payload.purpose !== 'submit'` hoặc `payload.lifecycle !== 'finished'`. (2) Ghi `processedEventId` (`consumer_name = 'leaderboard.record-finalized'`) trong cùng TX cập nhật bản chiếu. (3) Vì reducer xếp hạng là **set-based replay** trên các record `(recordId, pid)` finished submit (solved = kích thước tập `pid` distinct, không phải `accepted++` mù quáng) nên dựng lại hoặc gộp theo tập hợp từ `submission.records` luôn idempotent dù lặp hay đảo thứ tự. (4) Đọc `catalog.problems` (`visibility = 'published'`) để scope public giống `LeaderboardService.leaderboard:46-49`. |
| E-12 | `submission` → `contest` (và liên quan `contest_standings` của `leaderboard`) | Khi có HTTP scoreboard, `contest` gọi đồng bộ `this.repository.scoreboardRecords(domainId, contest)` (đi qua `SubmissionRecordReadPort`, lọc `purpose: 'submit'`, `lifecycle: 'finished'`, `createdAt ∈ [startAt, endAt)`) rồi chạy `contestDomain.computeScoreboard(contest, registrations, records, now, ...)` (`contest-context.ts:162-163`). `computeScoreboard` còn tự lọc lại `purpose !== 'submit'` (`contest.cjs:165`). Không lưu counter contest | **Giữ đường đọc replay** từ `submission` theo `SubmissionRecordReadPort`/read API của `submission` khi tính scoreboard (đảm bảo đóng băng F5 và cutoff `freezeAt` chính xác). Sự kiện `codenavi.submission.record.finalized.v1` chỉ dùng để `leaderboard` làm mới bảng vật lý hóa `leaderboard.contest_standings` (tách `public_frozen` / `staff_live`) nếu chọn materialize — `contest` không ghi bảng của `leaderboard` | `aggregateId` = `recordId`; `generation` = `generation` của bản chấm | `{ recordId, problemId, uid, purpose, verdict, lifecycle, createdAt, finishedAt, generation }` | Chính sách cutoff do `contest` quyết định (`projectionCutoff`: khi `now >= freezeAt` và không phải staff thì `cutoffAt = freezeAt`, `frozen = true`), nhưng mọi bản chiếu `contest_standings` ghi bởi `leaderboard` phải: (a) lọc `purpose === 'submit'`, (b) lọc `createdAt < cutoffAt` đối với bản `public_frozen` và không cutoff đối với `staff_live`, (c) tính lại từ tập record distinct theo `recordId` và `generation` mới nhất của mỗi record — khi có rejudge sau `generation` mới, chỉ chấp nhận bản có `generation` lớn hơn bản đang nắm giữ, bỏ qua event của `generation` cũ. Phát lại 2× hoặc đảo thứ tự event cũ không làm đổi standings. |
| E-13 | `submission` → `game` (sao campaign, bản đồ, huy hiệu, bảng tuần) | Không gọi khi finalize. `GameContext` replay đồng bộ khi đọc `profile`/`map`/`weekly`/`openHint` bằng `finishedCampaignRecords` (lọc `purpose: 'submit'`, `lifecycle: 'finished'`, `mode ∈ CAMPAIGN_MODES`) và `weeklyCampaignRecords` (lọc thêm `verdict: 'AC'`), kết hợp `gameHintUnlocks` qua các hàm thuần của `progression.cjs` | `codenavi.submission.record.finalized.v1` và `codenavi.submission.record.rejudged.v1` [ĐỀ XUẤT ĐÍCH] từ `submission.outbox_events` tới consumer của `game` (plan mục 15 bước 6: "Game và leaderboard nhận `outbox_events` có ID, version và thứ tự, chống lặp qua `platform.processed_events`, dựng lại được từ lịch sử") | `aggregateId` = `recordId`; `generation` = `generation` của bản chấm | `{ recordId, problemId, uid, purpose, mode, lifecycle, verdict, stars, generation, createdAt }` | (1) `game` bỏ qua mọi bản có `purpose !== 'submit'`; (2) kiểm soát `generation` đơn điệu trên bản chiếu `game` theo `(uid, levelId)`: chỉ áp dụng trạng thái mới của bản record có `generation >= lastAppliedGeneration` (tránh event generation cũ đến muộn ghi đè sao của generation mới); (3) `processedEventId` (`consumer_name = 'game.progression'`) trong cùng TX. Sao theo level là `max(stars)` và weekly mỗi level chỉ tính 1 lần theo tuần VN (`progression.cjs:314-335`), `unlockedWorldIds` giữ never-relock — nên cả rebuild từ `records` lẫn xử lý lặp đều cho cùng kết quả. **Không** sự kiện finalize nào được sửa `refs`/`settled` trên `game.runs` (quota đã settle ở admission). |
| E-14 | `game` ↔ `submission` (đối chiếu budget game và bằng chứng admission) | Đồng bộ hai chiều qua port do composition root wire: `game` gọi `SubmissionAdmissionReadPort.submitAdmissionByKeyHash` để tìm `{ recordId, quotaUnitRef }` trước khi reserve, khi commit và khi reconcile stale hold; chiều ngược lại controller game gọi `ctx.service.submit(..., 'submit', body, { quotaUnitRef: reservation.usageId })` và `gameCommitRun` sau khi có `recordId` (`game-controller.ts:52-75`). Không audit riêng cho reserve/commit | **Giữ đồng bộ trong cùng TX / port nội bộ** (`—` cho sự kiện async trên đường quyết định trả lại lượt). Lý do: hoàn hạn mức hay ghi nhận chốt hold cần quyết định nhất quán ngay trong lượt gọi; đưa qua event bất đồng bộ sẽ mở cửa sổ trả lượt hai lần khi lỗi mạng | — (nếu cần audit/hiển thị thống kê ngoài đường nóng có thể phát `codenavi.game.run-quota.settled.v1` thông tin, không phải lệnh điều khiển) | `{ usageId, recordId, dayKey }` (chỉ thông tin) | Không để consumer sự kiện async nào thay `releaseReservation` thật. Trên đường đồng bộ hiện có: `game.runs._id` tất định (`domain:uid:dayKey:levelId:designDigest`) + unique PK chống double-insert, `refs` chỉ `$inc` và `$gte: 1`, `settled` một chiều `false → true` qua `commitRunHold`, kiểm `quotaUnitRef === row._id` trước khi settle stale row (`evidenceMatchesUsage`). Replay cùng `idempotencyKey` submit tra `submitAdmissionByKeyHash` thấy đã admit nên không trừ quota thêm lần nữa, kể cả qua nửa đêm VN. |
| E-15 | `submission` → `audit` | Gọi `AuditPort.log` sau khi cancel thành công và sau khi rejudge ghi CAS thành công (`submission-context.ts:455,506`). Chỉ 2 action thật: `'submission.cancel'` và `'submission.rejudge'` (subject = `rid` chuỗi ObjectId hex, `uid` = actor) | `codenavi.submission.record.canceled.v1` và `codenavi.submission.record.rejudged.v1` [ĐỀ XUẤT ĐÍCH] từ outbox của `submission` tới consumer `audit` | `aggregateId` = `recordId`; `generation` = `generation` mới sau rejudge (hoặc `generation` hiện tại khi cancel) | `{ recordId, problemId, actorUid, generation, previousGeneration, revisionId, reason }` (không chứa `code` hay source mới trong payload audit) | Insert `platform.processed_events` (`consumer_name = 'audit.submission-stream'`) và insert `audit.events` trong cùng 1 TX (pattern như E-06). Replay 2× không thêm dòng audit thứ hai. Ngoài ra `submission.record.rejudged.v1` còn được phát ra từ chính TX finalize/requeue với `generation` mới nên `generation` đóng vai trò version bất biến của lần rejudge. |
| E-16 | `contest` → `audit` | `deps.log(...)` trong `contest-context.ts` ghi 5 dạng action thật: `'contest.create'` (`:65`), `'contest.archive'` (`:150`), template `` `contest.clarification.${kind}` `` (`:221`) với `kind ∈ {'question', 'announcement'}` (tức `'contest.clarification.question'`, `'contest.clarification.announcement'`), và `'contest.clarification.answer'` (`:245`). Subject đều là `contest._id` | `codenavi.contest.created.v1`, `codenavi.contest.archived.v1`, `codenavi.contest.clarification.question.created.v1`, `codenavi.contest.clarification.announcement.created.v1`, `codenavi.contest.clarification.answered.v1` [ĐỀ XUẤT ĐÍCH] | `aggregateId` = `contestId` (`UUIDv7` ở đích, UUID string hiện tại); `generation` = `1` cho contest create, hoặc version số nguyên đơn điệu của clarification khi answer (đề xuất cột `version` trên `clarifications` hoặc dùng `processedEventId` là chính) | `{ contestId, actorUid, clarificationId?, kind, actionAt }` (thân `body`/`answer` nếu đưa vào audit thì phải là dữ liệu đã kiểm, không chứa bí mật chấm) | `processedEventId` trong `platform.processed_events` (`consumer_name = 'audit.contest-stream'`) cùng TX với `audit.events`. Không dựa vào `generation` đơn điệu cho dòng audit append-only vì nhiều audit hợp lệ có thể cùng generation (ví dụ nhiều clarification của một contest); chốt chống lặp của audit là `event_id`. |
| E-17 | `game` → `audit` | Gọi `sources.log(domainId, uid, 'game.hint.open', `${levelId}:${tier}`)` từ `logHintOpen` chỉ khi `upsertHint` insert mới (`game-repository.ts:249-256`, `game-context.ts:491`); lỗi audit bị catch nuốt | `codenavi.game.hint.opened.v1` [ĐỀ XUẤT ĐÍCH] — phát từ outbox ghi **trong cùng TX insert `game.hint_unlocks`** (sửa đúng điểm yếu nuốt lỗi audit của Node hiện tại) | `aggregateId` = `hintUnlockId` hoặc chuỗi tự nhiên `${uid}:${levelId}:${tier}` (chọn 1 chuẩn thống nhất: khuyến nghị `aggregateId` = ID bản ghi `hint_unlocks` UUIDv7); `generation` = `1` | `{ hintUnlockId, uid, levelId, tier, openedAt }` | Phía `game` ghi unlock + outbox nguyên tử 1 TX, `UNIQUE (domain_id, uid, level_id, tier)` trên `game.hint_unlocks` bảo đảm mở lại cùng tier không phát ra sự kiện "mở mới" thứ hai. Phía `audit` dùng `processedEventId` (`consumer_name = 'audit.game-hint'`) + `audit.events` cùng TX. Replay 2×: unlock vẫn đúng 1 row và audit vẫn đúng 1 row. |
| E-18 | `identity` → `submission` (thu hồi phiên / khóa tài khoản ảnh hưởng tới admission) | Đồng bộ qua callback `assertSessionActive` và `IdentityPort` trong `recheckSession` (`submission-context.ts:204-210`) chạy **3 lần** trên đường admission: trước khi đọc revision, sau khi lấy khóa user, và ngay trước `insertPendingOperation` (`:260`, `:289` trong lock chain, `:354`); replay operation chưa materialize cũng gọi `recheckPendingReplay` (`:254,389`). `auth-service.setUserStatus` `'suspended'` revoke sessions ngay (`auth-service.ts:270`). Không phát event bất đồng bộ | Sự kiện `codenavi.identity.user.suspended.v1` và `codenavi.identity.session.revoked.v1` [ĐỀ XUẤT ĐÍCH] từ outbox của `identity` để `submission` xóa cache phiên tích cực (nếu cache) và dừng materialize operation đang chờ của session bị thu hồi. Quyết định từ chối admission cuối cùng vẫn đọc kiểm đồng bộ trạng thái phiên/tài khoản như `recheckSession` | Với session: `aggregateId` = session ID hash (không gửi sid thô trong event); `generation` = `1` cho mỗi session ID duy nhất (session mới có hash khác). Với user: `aggregateId` = `uid` (string); `generation` = `passwordVersion`/`statusVersion` đơn điệu nếu có, hoặc dùng `processedEventId` + trạng thái idempotent | `{ uid, sessionHash, status: 'suspended', revokedAt }` | Hành vi thu hồi (`revokeSession(sessionHash)` / set cờ phiên vô hiệu) là **phép gán trạng thái** nên tự idempotent (gọi 2 lần vẫn là `revoked`, không lỗi). Thêm `processedEventId` (`consumer_name = 'submission.session-guard'`) để lần phát lại cũ không xóa nhầm một phiên mới — điều kiện xóa luôn theo đúng `sessionHash`/`uid` và kiểm `status` hiện tại từ `identity` trước khi chặn. |
| E-19 | `identity` → `leaderboard` (đồng bộ tên hiển thị vào `user_profiles`) | Ngược chiều đẩy từ session middleware: mỗi request đã xác thực gọi `touchUser` (`session.ts:62`) → `LeaderboardService.touchUser` (throttle 5 phút trong RAM) → `LeaderboardRepository.upsertProfile` ghi `displayName` lên `codenavi.user.profiles`. Không audit action | `codenavi.identity.user.profile_updated.v1` [ĐỀ XUẤT ĐÍCH] từ outbox của `identity` khi user đổi `displayName` → consumer của `leaderboard` cập nhật `displayName` trên projection `user_profiles` | `aggregateId` = `uid` (string); `generation` = `profileVersion` đơn điệu tăng mỗi lần đổi tên [ĐỀ XUẤT ĐÍCH cột `profile_version` trên `identity.users`], hoặc nếu chưa có cột version thì `generation = 1` và bắt buộc `processedEventId` | `{ uid, displayName (≤120 ký tự sau cắt), profileVersion }` | Nếu có `profileVersion`: cập nhật `WHERE uid = :uid AND (profile_version IS NULL OR profile_version <= :generation)` — replay 2× cùng `generation` cho cùng `displayName` (idempotent `$set`), và event đổi tên cũ đến muộn sau khi đổi tên mới không ghi đè tên mới (`profile_version` nhỏ hơn bị chặn). Luôn ghi `processedEventId` (`consumer_name = 'leaderboard.user-profile'`) trong cùng TX. Đây cũng là cơ chế thay thế dần `touchUser` cross-context khi tách service. |
| E-20 | `catalog` → `leaderboard` (phạm vi bài public cho bảng luyện tập) | Đọc đồng bộ mỗi lần tính bảng: `LeaderboardService.leaderboard` gọi `this.repository.publicProblems(domainId)` → `ProblemReadPort.publicProblemIds` (lọc `hidden: { $ne: true }`) rồi lọc `scoped = records.filter(r => publicPids.has(r.pid))` (`leaderboard-service.ts:46-49`). Vì thế bài vừa bị archive là bị loại khỏi bảng luyện tập **ngay lập tức ở lần đọc sau**, không chờ sự kiện | Sự kiện `codenavi.catalog.problem.visibility_changed.v1` [ĐỀ XUẤT ĐÍCH] (do `catalog` phát từ thay đổi projection `catalog.problems` hoặc `leaderboard` đọc thẳng view `catalog.problems` trong monolith). Nếu dùng projection cache bài public tại `leaderboard` thì tiêu thụ sự kiện này; nếu đọc trực tiếp read model `catalog` thì giữ đồng bộ | `aggregateId` = `problemId` (string); `generation` = `epoch` từ `publications` (được `catalog` truyền nguyên vào `catalog.problems.epoch`) | `{ problemId, visibility: 'published' | 'hidden', epoch }` | Cập nhật cache/mapping `problem → visibility` tại `leaderboard` với fence `epoch <= :generation` và `processedEventId` (`consumer_name = 'leaderboard.catalog-visibility'`). Khi tính bảng xếp hạng, luôn lọc lại tập bài public hiện tại trước khi reduce (không tăng counter solved theo sự kiện rồi quên trừ khi bài bị ẩn). |
| E-21 | `submission` → `learning` (nguồn dữ liệu ôn tập, tuyệt đối không cấp điểm) | Không có module `learning` và không có luồng liên module nào trên Node hiện tại | `codenavi.submission.record.finalized.v1` từ `submission.outbox_events` tới consumer `learning` (xây `ReviewPlan` cho `BuildReviewPlanService` dựa trên lịch sử lỗi theo `mode`/`problemId`/`verdict`) | `aggregateId` = `recordId`; `generation` = `generation` bản chấm | `{ recordId, problemId, uid, mode, purpose, verdict, reasonCode, generation, finishedAt }` (không có `code` nguồn, không có input ẩn) | Consumer `learning` (1) bỏ qua `purpose !== 'submit'` nếu luật review chỉ tính bài nộp thật (hoặc chọn policy riêng rõ ràng nhưng **không** ghi vào bảng điểm); (2) lưu `processedEventId` vào `platform.processed_events` (`consumer_name = 'learning.review-progress'`) và cập nhật bảng thống kê ôn tập của `learning` theo khóa `(domain_id, uid, problem_id)` với phép hợp tập `lastAttemptGeneration = max(lastAttemptGeneration, generation)` — replay 2× hoặc đảo thứ tự không nhân đôi lịch sử ôn tập và không làm thay đổi bất kỳ điểm/sao nào. |
| E-22 | `support` → `submission` (yêu cầu chấm lại từ phiếu khiếu nại) | Không có module `support` trong Node. Thao tác rejudge hiện chỉ đi qua HTTP admin `POST /admin/submissions/{rid}/rejudge` (quyền `rejudge`, audit `'submission.rejudge'`) | Lệnh đồng bộ gọi use case công khai của `submission` (`RejudgeBatchService` / `SubmissionUseCase.rejudge`, có kiểm quyền actor staff) khi chạy chung monolith; hoặc command event `codenavi.support.rejudge_requested.v1` [ĐỀ XUẤT ĐÍCH] qua outbox của `support` nếu tách tiến trình. **Tuyệt đối `support` không ghi trực tiếp `submission.records` hay `judging.tasks`** | `aggregateId` = `recordId` được yêu cầu rejudge; `generation` = `generation` đang mong đợi của record tại thời điểm duyệt ticket (`expectedGeneration`) | `{ ticketId, recordId, expectedGeneration, revisionId (tùy chọn), actorStaffUid, reason, idempotencyKey }` | Ba lớp bảo vệ để phát lại 2× không tạo 2 generation rejudge: (1) `support.tickets` có `UNIQUE (domain_id, uid, idempotency_key)` nên cùng ticket key không tạo hai yêu cầu; (2) `submission` consumer ghi `processedEventId` (`consumer_name = 'submission.support-rejudge'`) cùng TX với sổ `submission.operations` nơi `idempotencyKey` bên trong là **chuỗi tất định** suy ra từ ticket, ví dụ `support-ticket-${ticketId}-${expectedGeneration}` — unique `{domainId, uid, purpose, keyHash}` + kiểm `fingerprint` bảo đảm gọi lại trả cùng `recordId`; (3) use case rejudge của `submission` vốn chỉ CAS trên record khi `generation` và `lifecycle` khớp `expectedGeneration` (trạng thái `TERMINAL`, không `cleanupPending`) — lần thứ hai thấy record đang `'queued'` với `generation + 1` thì từ chối no-op thay vì tăng generation lần nữa. |
| E-23 | `submission` → `support` (trả trạng thái kết quả rejudge về phiếu) | Không có trên Node | `codenavi.submission.record.finalized.v1` (sự kiện chung đã có) → consumer `support` cập nhật tham chiếu/trạng thái xử lý trên `support.tickets` cho các phiếu liên quan `record_id` và `last_requested_generation` | `aggregateId` = `recordId`; `generation` = `generation` đã finalize | `{ recordId, generation, verdict, reasonCode, lifecycle }` (chỉ thông tin trạng thái, không kèm code hay feedback ẩn) | Consumer `support` cập nhật chỉ khi `ticket.last_requested_generation == :generation` và `ticket.record_id == :recordId` (không nhảy theo bản rejudge mới hơn do người khác vừa kích), kèm `processedEventId` (`consumer_name = 'support.rejudge-result'`). Vì cập nhật theo điều kiện bằng và gán cùng trạng thái nên phát lại 2× cho cùng kết quả trên `support.tickets`. |
| E-24 | `platform` / runner seed → `authoring` và `catalog` (nạp 99 bài từ Git lúc boot/migration) | Hàm `seedDevCatalog(service, options)` chạy lúc bootstrap Node: đọc `content/problems` qua `loadCatalogManifests`, gọi use case `service.createProblemDoc`, `service.createDraft`, `service.validateDraft`, `service.publish` cho nhánh local đã chứng nhận, và có nhánh fast-path dùng 4 lời gọi `updateOne` trực tiếp đã phân tích ở §5.1. Không có audit riêng cho seeder ngoài audit `'revision.create'`/`'revision.validate'`/`'revision.publish'` từ các use case chuẩn mà nó gọi được | **Không phát domain event mới từ runner**: runner là caller orchestration gọi tuần tự các use case công khai của `authoring` (`DraftService`, `ValidateRevisionService`, `PublishRevisionService`). Sau khi `authoring` commit publish thì sự kiện chuẩn `codenavi.authoring.revision.published.v1` (E-01) tự động đưa dữ liệu sang `catalog.problems` | `aggregateId` = `problemId` (hoặc `revisionId` khi publish); `generation` = `publications.epoch` do `authoring` sinh | Runner đọc file `content/` trực tiếp, không nhận payload từ bus ngoài | Checkpoint nằm ở `platform.content_seed_runs` với khóa chính `seed_key` (`sha256(git_sha || '|' || problem_id || '|' || content_digest)`). Runner `INSERT ... ON CONFLICT (seed_key) DO NOTHING` trước khi gọi use case, và use case `authoring` kiểm lại `activeRevision.digest === contentDigest` để bỏ qua nếu đã publish đúng bản. Chạy seed 2 lần: lần 2 gặp `seed_key` đã tồn tại và `digest` trùng active → không tạo draft mới, không tăng `publications.epoch`, không tăng số row `revisions`. |

Ghi chú quan trọng về **bảng outbox và vị trí sở hữu**:
- Trong 13 schema ở bảng group-19 A (`plan.md:2781`), bảng `outbox_events` được liệt kê cụ thể dưới schema `submission` (`submission.outbox_events` — vì luồng nóng phát sự kiện chủ yếu là `submission` finalize/admission). Với các module phát sự kiện khác (`authoring`, `game`, `identity`, `contest`, `catalog`, `support`), hợp đồng chung đòi hỏi **"ghi outbox nguyên tử trong cùng transaction với dữ liệu nghiệp vụ của module đó"**: nếu mở rộng sang nhiều module thì mỗi module cần bảng `outbox_events` **trong chính schema của mình** (`authoring.outbox_events`, `game.outbox_events`, ... — đây là phần mở rộng schema so với bảng 13 schema hiện liệt kê một `outbox_events` ở `submission`, phải bổ sung vào Flyway `V0001..V0013` trước khi bật consumer). Không bao giờ để `authoring` mở transaction ghi thẳng vào bảng `submission.outbox_events` vì như vậy hai module sẽ cùng ghi một bảng (vi phạm TC-20 "mọi trường có đúng 1 chủ ghi"). Nếu giữ đúng nguyên văn DDL 13 bảng `outbox` chỉ có `submission.outbox_events` ở giai đoạn đầu thì chỉ `submission` dùng đường outbox vật lý này, các module còn lại dùng synchronous port/in-process domain event dispatcher sau commit hoặc bổ sung migration bảng outbox riêng trước. Tài liệu này chọn hướng **bổ sung bảng outbox riêng cho module phát** để bảo toàn bất biến một chủ ghi mọi bảng.
- Với các cặp mà bảng ghi `eventType: giữ đọc đồng bộ` (E-03, E-04, E-12 đọc scoreboard, E-14 quota, E-20 đọc public problem), quyền ghi không hề thay đổi: bên đọc chỉ gọi port/HTTP read của chủ, không ghi collection của nhau.

## 8. Bảng sở hữu field group duy nhất và manifest máy kiểm được

Quy ước manifest máy đọc bên dưới (test `tests/api/bounded-contexts-tc20.test.ts` trích trực tiếp khối JSON này ra kiểm tra):

- Mỗi phần tử của `fieldOwnership` khai báo một `fieldGroup` duy nhất toàn cục trên một `collection` (tên collection Mongo thật thuộc `DATA_OWNERSHIP`), danh sách `fields` thuộc nhóm đó, `writerContext` là **một chuỗi tên context Node hợp lệ duy nhất**, và `readerContexts` là danh sách không rỗng các context được đọc (trực tiếp qua repository của chính nó hoặc gián tiếp qua port do context chủ cung cấp — khi port được gọi, dữ liệu do repository của chủ ghi thực thi truy vấn).
- Bốn điều kiện kiểm bằng test: (1) không có hai row trùng `fieldGroup`, và không có hai row trùng khóa ghép `collection.fieldGroup`; (2) **không có hai row nào liệt kê cùng một cặp `(collection, field)` trong mảng `fields`** (mỗi trường liệt kê chỉ thuộc đúng 1 nhóm và đúng 1 chủ ghi; các trường phụ trợ như `_id` mặc định tự sinh của Mongo được mặc định thuộc cùng `writerContext` của collection đó, ngoại trừ `_id` tất định của `tasks`/`record.histories`/lock counter đã liệt kê rõ); (3) trong mọi row của cùng một `collection`, mọi `writerContext` giống hệt nhau và bằng chủ trong `DATA_OWNERSHIP` live của `infra/scripts/gates/boundaries.mjs`; (4) mọi thuật ngữ bắt buộc (`domain`, `level`, `problem`, `revision`, `publication`, `submission`, `attempt`, `job`, `hint`, `profile`) đều được bao phủ ít nhất một lần trong cột `terms` của manifest.

Bảng đối chiếu trực quan cho từng field group (cùng nguồn sinh với khối JSON bên dưới):

| Nhóm trường (`fieldGroup`) | Collection | Các trường thuộc nhóm | Chủ ghi (`writerContext`) | Bên đọc (`readerContexts`) | Thuật ngữ bao phủ |
|---|---|---|---|---|---|
| `problems.catalogMetadata` | `problems` | `domainId`, `docId`, `title`, `content`, `tag`, `owner`, `hidden`, `codenavi.managed`, `codenavi.epoch`, `createdAt` | **catalog** | `catalog`, `submission`, `authoring`, `contest`, `game`, `leaderboard` | problem, domain, level |
| `bookmarks.userStar` | `bookmarks` | `domainId`, `pid`, `uid`, `star`, `updatedAt` | **catalog** | `catalog` | problem |
| `revisions.manifestSnapshot` | `codenavi.revisions` | `domainId`, `problemId`, `manifest`, `digest`, `status`, `createdBy`, `createdAt` | **authoring** | `authoring`, `submission`, `judging` | revision, problem, domain |
| `revisions.validationLeaseCertificate` | `codenavi.revisions` | `certificate`, `validationActive`, `validationAttemptId`, `validationCleanupPending`, `validationStartedAt`, `validationStartedBy`, `validationFinishedAt` | **authoring** | `authoring`, `submission` | revision, attempt |
| `revisions.epochAndPublishTimestamps` | `codenavi.revisions` | `controlEpoch`, `publishedAt`, `publishedBy`, `archivedAt`, `archivedBy` | **authoring** | `authoring`, `submission`, `contest` | revision, publication |
| `publications.activePointer` | `codenavi.publications` | `domainId`, `problemId`, `revisionId`, `digest`, `updatedAt`, `updatedBy` | **authoring** | `authoring`, `submission`, `contest`, `judging` | publication, revision |
| `publications.lockAndEpoch` | `codenavi.publications` | `epoch`, `lockToken`, `lockUntil` | **authoring** | `authoring` | publication |
| `records.admissionPin` | `records` | `domainId`, `pid`, `uid`, `lang`, `codenavi.contractVersion`, `codenavi.purpose`, `codenavi.mode`, `codenavi.runtimeId`, `codenavi.revisionId`, `codenavi.revisionDigest`, `codenavi.runKind`, `codenavi.requestFingerprint`, `codenavi.createdAt`, `rejudged` | **submission** | `submission`, `judging`, `leaderboard`, `contest`, `game` | submission, revision, problem, domain |
| `records.sourceAndCustomInput` | `records` | `code`, `codenavi.customInput`, `codenavi.customInputDigest` | **submission** | `submission`, `judging` | submission |
| `records.lifecycleLeaseAttempt` | `records` | `codenavi.lifecycle`, `codenavi.attemptId`, `codenavi.generation`, `codenavi.sequence`, `codenavi.retryCount`, `codenavi.leaseHash`, `codenavi.leaseUntil`, `codenavi.cleanupPending`, `codenavi.cleanupAttemptId`, `judgeAt` | **submission** | `submission`, `judging` | attempt, job, submission |
| `records.verdictScoreStars` | `records` | `status`, `score`, `time`, `memory`, `judger`, `judgeTexts`, `compilerTexts`, `testCases`, `codenavi.verdict`, `codenavi.reasonCode`, `codenavi.stars`, `codenavi.monthlyCostUsd`, `codenavi.systemDesignPreview`, `codenavi.designPatternPreview`, `codenavi.updatedAt` | **submission** | `submission`, `leaderboard`, `contest`, `game` | submission, attempt |
| `recordHistories.generationSnapshot` | `record.histories` | `_id`, `rid` | **submission** | `submission` | submission, attempt, job |
| `operations.idempotencyLedger` | `codenavi.operations` | `domainId`, `uid`, `purpose`, `keyHash`, `fingerprint`, `recordId`, `pendingRecord`, `readyAt`, `quotaUnitRef`, `createdAt` | **submission** | `submission`, `game`, `judging` | submission, domain |
| `admissionLocks.lease` | `codenavi.admission.locks` | `_id`, `owner`, `expiresAt`, `createdAt`, `updatedAt` | **submission** | `submission` | submission |
| `tasks.queueUnit` | `tasks` | `_id`, `type`, `rid`, `domainId`, `generation`, `priority`, `createdAt` | **judging** | `judging` | job, attempt, domain |
| `tasks.routingAndClaimStatus` | `tasks` | `capabilityKey`, `executorVersion`, `runtimeDigest`, `status`, `claimedAt` | **judging** | `judging` | job |
| `executorCapabilities.heartbeat` | `codenavi.executor.capabilities` | `key`, `instanceId`, `lastHeartbeatAt`, `expiresAt`, `registeredAt` | **judging** | `judging`, `submission` | job |
| `gameRuns.budgetReservation` | `codenavi.game.runs` | `_id`, `domainId`, `uid`, `levelId`, `dayKey`, `designDigest`, `refs`, `settled`, `holdKeys`, `recordId`, `createdAt`, `updatedAt`, `settledAt` | **game** | `game` | level, domain, submission |
| `gameHintUnlocks.tierUnlock` | `codenavi.game.hintunlocks` | `domainId`, `uid`, `levelId`, `tier`, `openedAt` | **game** | `game` | hint, level |
| `contests.definitionWindow` | `codenavi.contests` | `domainId`, `title`, `description`, `problemIds`, `startAt`, `endAt`, `freezeAt`, `penaltyMinutes`, `status`, `createdBy`, `createdAt`, `updatedAt` | **contest** | `contest` | problem, domain |
| `contestRegistrations.entry` | `codenavi.contest.registrations` | `domainId`, `contestId`, `uid`, `joinedAt` | **contest** | `contest` | domain, submission |
| `contestClarifications.qa` | `codenavi.contest.clarifications` | `domainId`, `contestId`, `kind`, `body`, `answer`, `uid`, `displayName`, `createdAt`, `updatedAt` | **contest** | `contest` | problem, domain |
| `userProfiles.displayNameTouchCache` | `codenavi.user.profiles` | `domainId`, `uid`, `displayName`, `firstSeenAt`, `lastSeenAt` | **leaderboard** | `leaderboard`, `game` | profile, domain |
| `audit.appendOnlyLog` | `codenavi.audit` | `domainId`, `uid`, `action`, `subject`, `createdAt` | **audit** | `audit` | domain, revision, publication, submission, hint |
| `authUsers.account` | `codenavi.auth.users` | `domainId`, `uid`, `username`, `displayName`, `passwordHash`, `email`, `emailVerifiedAt`, `role`, `status`, `passwordVersion`, `createdAt`, `updatedAt` | **identity** | `identity` | domain |
| `authSessions.session` | `codenavi.auth.sessions` | `domainId`, `uid`, `userName`, `role`, `devUser`, `csrfToken`, `createdAt`, `lastSeenAt`, `expiresAt` | **identity** | `identity` | domain |
| `authCounters.uidSequence` | `codenavi.auth.counters` | `_id`, `domainId`, `scope`, `value` | **identity** | `identity` | domain |
| `authResets.token` | `codenavi.auth.resets` | `tokenHash`, `domainId`, `uid`, `usedAt`, `expiresAt`, `createdAt` | **identity** | `identity` | domain |
| `authEmailTokens.token` | `codenavi.auth.emailtokens` | `tokenHash`, `domainId`, `uid`, `usedAt`, `expiresAt`, `createdAt` | **identity** | `identity` | domain |
| `authExternals.identityLink` | `codenavi.auth.externals` | `domainId`, `uid`, `issuer`, `sub`, `createdAt` | **identity** | `identity` | domain |
| `authOidcStates.stateNonce` | `codenavi.auth.oidcstates` | `domainId`, `provider`, `expiresAt` | **identity** | `identity` | domain |

```json
{
  "schemaVersion": 1,
  "fieldOwnership": [
    {
      "fieldGroup": "problems.catalogMetadata",
      "collection": "problems",
      "writerContext": "catalog",
      "readerContexts": [
        "catalog",
        "submission",
        "authoring",
        "contest",
        "game",
        "leaderboard"
      ],
      "fields": [
        "domainId",
        "docId",
        "title",
        "content",
        "tag",
        "owner",
        "hidden",
        "codenavi.managed",
        "codenavi.epoch",
        "createdAt"
      ],
      "terms": [
        "problem",
        "domain",
        "level"
      ]
    },
    {
      "fieldGroup": "bookmarks.userStar",
      "collection": "bookmarks",
      "writerContext": "catalog",
      "readerContexts": [
        "catalog"
      ],
      "fields": [
        "domainId",
        "pid",
        "uid",
        "star",
        "updatedAt"
      ],
      "terms": [
        "problem"
      ]
    },
    {
      "fieldGroup": "revisions.manifestSnapshot",
      "collection": "codenavi.revisions",
      "writerContext": "authoring",
      "readerContexts": [
        "authoring",
        "submission",
        "judging"
      ],
      "fields": [
        "domainId",
        "problemId",
        "manifest",
        "digest",
        "status",
        "createdBy",
        "createdAt"
      ],
      "terms": [
        "revision",
        "problem",
        "domain"
      ]
    },
    {
      "fieldGroup": "revisions.validationLeaseCertificate",
      "collection": "codenavi.revisions",
      "writerContext": "authoring",
      "readerContexts": [
        "authoring",
        "submission"
      ],
      "fields": [
        "certificate",
        "validationActive",
        "validationAttemptId",
        "validationCleanupPending",
        "validationStartedAt",
        "validationStartedBy",
        "validationFinishedAt"
      ],
      "terms": [
        "revision",
        "attempt"
      ]
    },
    {
      "fieldGroup": "revisions.epochAndPublishTimestamps",
      "collection": "codenavi.revisions",
      "writerContext": "authoring",
      "readerContexts": [
        "authoring",
        "submission",
        "contest"
      ],
      "fields": [
        "controlEpoch",
        "publishedAt",
        "publishedBy",
        "archivedAt",
        "archivedBy"
      ],
      "terms": [
        "revision",
        "publication"
      ]
    },
    {
      "fieldGroup": "publications.activePointer",
      "collection": "codenavi.publications",
      "writerContext": "authoring",
      "readerContexts": [
        "authoring",
        "submission",
        "contest",
        "judging"
      ],
      "fields": [
        "domainId",
        "problemId",
        "revisionId",
        "digest",
        "updatedAt",
        "updatedBy"
      ],
      "terms": [
        "publication",
        "revision"
      ]
    },
    {
      "fieldGroup": "publications.lockAndEpoch",
      "collection": "codenavi.publications",
      "writerContext": "authoring",
      "readerContexts": [
        "authoring"
      ],
      "fields": [
        "epoch",
        "lockToken",
        "lockUntil"
      ],
      "terms": [
        "publication"
      ]
    },
    {
      "fieldGroup": "records.admissionPin",
      "collection": "records",
      "writerContext": "submission",
      "readerContexts": [
        "submission",
        "judging",
        "leaderboard",
        "contest",
        "game"
      ],
      "fields": [
        "domainId",
        "pid",
        "uid",
        "lang",
        "codenavi.contractVersion",
        "codenavi.purpose",
        "codenavi.mode",
        "codenavi.runtimeId",
        "codenavi.revisionId",
        "codenavi.revisionDigest",
        "codenavi.runKind",
        "codenavi.requestFingerprint",
        "codenavi.createdAt",
        "rejudged"
      ],
      "terms": [
        "submission",
        "revision",
        "problem",
        "domain"
      ]
    },
    {
      "fieldGroup": "records.sourceAndCustomInput",
      "collection": "records",
      "writerContext": "submission",
      "readerContexts": [
        "submission",
        "judging"
      ],
      "fields": [
        "code",
        "codenavi.customInput",
        "codenavi.customInputDigest"
      ],
      "terms": [
        "submission"
      ]
    },
    {
      "fieldGroup": "records.lifecycleLeaseAttempt",
      "collection": "records",
      "writerContext": "submission",
      "readerContexts": [
        "submission",
        "judging"
      ],
      "fields": [
        "codenavi.lifecycle",
        "codenavi.attemptId",
        "codenavi.generation",
        "codenavi.sequence",
        "codenavi.retryCount",
        "codenavi.leaseHash",
        "codenavi.leaseUntil",
        "codenavi.cleanupPending",
        "codenavi.cleanupAttemptId",
        "judgeAt"
      ],
      "terms": [
        "attempt",
        "job",
        "submission"
      ]
    },
    {
      "fieldGroup": "records.verdictScoreStars",
      "collection": "records",
      "writerContext": "submission",
      "readerContexts": [
        "submission",
        "leaderboard",
        "contest",
        "game"
      ],
      "fields": [
        "status",
        "score",
        "time",
        "memory",
        "judger",
        "judgeTexts",
        "compilerTexts",
        "testCases",
        "codenavi.verdict",
        "codenavi.reasonCode",
        "codenavi.stars",
        "codenavi.monthlyCostUsd",
        "codenavi.systemDesignPreview",
        "codenavi.designPatternPreview",
        "codenavi.updatedAt"
      ],
      "terms": [
        "submission",
        "attempt"
      ]
    },
    {
      "fieldGroup": "recordHistories.generationSnapshot",
      "collection": "record.histories",
      "writerContext": "submission",
      "readerContexts": [
        "submission"
      ],
      "fields": [
        "_id",
        "rid"
      ],
      "terms": [
        "submission",
        "attempt",
        "job"
      ]
    },
    {
      "fieldGroup": "operations.idempotencyLedger",
      "collection": "codenavi.operations",
      "writerContext": "submission",
      "readerContexts": [
        "submission",
        "game",
        "judging"
      ],
      "fields": [
        "domainId",
        "uid",
        "purpose",
        "keyHash",
        "fingerprint",
        "recordId",
        "pendingRecord",
        "readyAt",
        "quotaUnitRef",
        "createdAt"
      ],
      "terms": [
        "submission",
        "domain"
      ]
    },
    {
      "fieldGroup": "admissionLocks.lease",
      "collection": "codenavi.admission.locks",
      "writerContext": "submission",
      "readerContexts": [
        "submission"
      ],
      "fields": [
        "_id",
        "owner",
        "expiresAt",
        "createdAt",
        "updatedAt"
      ],
      "terms": [
        "submission"
      ]
    },
    {
      "fieldGroup": "tasks.queueUnit",
      "collection": "tasks",
      "writerContext": "judging",
      "readerContexts": [
        "judging"
      ],
      "fields": [
        "_id",
        "type",
        "rid",
        "domainId",
        "generation",
        "priority",
        "createdAt"
      ],
      "terms": [
        "job",
        "attempt",
        "domain"
      ]
    },
    {
      "fieldGroup": "tasks.routingAndClaimStatus",
      "collection": "tasks",
      "writerContext": "judging",
      "readerContexts": [
        "judging"
      ],
      "fields": [
        "capabilityKey",
        "executorVersion",
        "runtimeDigest",
        "status",
        "claimedAt"
      ],
      "terms": [
        "job"
      ]
    },
    {
      "fieldGroup": "executorCapabilities.heartbeat",
      "collection": "codenavi.executor.capabilities",
      "writerContext": "judging",
      "readerContexts": [
        "judging",
        "submission"
      ],
      "fields": [
        "key",
        "instanceId",
        "lastHeartbeatAt",
        "expiresAt",
        "registeredAt"
      ],
      "terms": [
        "job"
      ]
    },
    {
      "fieldGroup": "gameRuns.budgetReservation",
      "collection": "codenavi.game.runs",
      "writerContext": "game",
      "readerContexts": [
        "game"
      ],
      "fields": [
        "_id",
        "domainId",
        "uid",
        "levelId",
        "dayKey",
        "designDigest",
        "refs",
        "settled",
        "holdKeys",
        "recordId",
        "createdAt",
        "updatedAt",
        "settledAt"
      ],
      "terms": [
        "level",
        "domain",
        "submission"
      ]
    },
    {
      "fieldGroup": "gameHintUnlocks.tierUnlock",
      "collection": "codenavi.game.hintunlocks",
      "writerContext": "game",
      "readerContexts": [
        "game"
      ],
      "fields": [
        "domainId",
        "uid",
        "levelId",
        "tier",
        "openedAt"
      ],
      "terms": [
        "hint",
        "level"
      ]
    },
    {
      "fieldGroup": "contests.definitionWindow",
      "collection": "codenavi.contests",
      "writerContext": "contest",
      "readerContexts": [
        "contest"
      ],
      "fields": [
        "domainId",
        "title",
        "description",
        "problemIds",
        "startAt",
        "endAt",
        "freezeAt",
        "penaltyMinutes",
        "status",
        "createdBy",
        "createdAt",
        "updatedAt"
      ],
      "terms": [
        "problem",
        "domain"
      ]
    },
    {
      "fieldGroup": "contestRegistrations.entry",
      "collection": "codenavi.contest.registrations",
      "writerContext": "contest",
      "readerContexts": [
        "contest"
      ],
      "fields": [
        "domainId",
        "contestId",
        "uid",
        "joinedAt"
      ],
      "terms": [
        "domain",
        "submission"
      ]
    },
    {
      "fieldGroup": "contestClarifications.qa",
      "collection": "codenavi.contest.clarifications",
      "writerContext": "contest",
      "readerContexts": [
        "contest"
      ],
      "fields": [
        "domainId",
        "contestId",
        "kind",
        "body",
        "answer",
        "uid",
        "displayName",
        "createdAt",
        "updatedAt"
      ],
      "terms": [
        "problem",
        "domain"
      ]
    },
    {
      "fieldGroup": "userProfiles.displayNameTouchCache",
      "collection": "codenavi.user.profiles",
      "writerContext": "leaderboard",
      "readerContexts": [
        "leaderboard",
        "game"
      ],
      "fields": [
        "domainId",
        "uid",
        "displayName",
        "firstSeenAt",
        "lastSeenAt"
      ],
      "terms": [
        "profile",
        "domain"
      ]
    },
    {
      "fieldGroup": "audit.appendOnlyLog",
      "collection": "codenavi.audit",
      "writerContext": "audit",
      "readerContexts": [
        "audit"
      ],
      "fields": [
        "domainId",
        "uid",
        "action",
        "subject",
        "createdAt"
      ],
      "terms": [
        "domain",
        "revision",
        "publication",
        "submission",
        "hint"
      ]
    },
    {
      "fieldGroup": "authUsers.account",
      "collection": "codenavi.auth.users",
      "writerContext": "identity",
      "readerContexts": [
        "identity"
      ],
      "fields": [
        "domainId",
        "uid",
        "username",
        "displayName",
        "passwordHash",
        "email",
        "emailVerifiedAt",
        "role",
        "status",
        "passwordVersion",
        "createdAt",
        "updatedAt"
      ],
      "terms": [
        "domain"
      ]
    },
    {
      "fieldGroup": "authSessions.session",
      "collection": "codenavi.auth.sessions",
      "writerContext": "identity",
      "readerContexts": [
        "identity"
      ],
      "fields": [
        "domainId",
        "uid",
        "userName",
        "role",
        "devUser",
        "csrfToken",
        "createdAt",
        "lastSeenAt",
        "expiresAt"
      ],
      "terms": [
        "domain"
      ]
    },
    {
      "fieldGroup": "authCounters.uidSequence",
      "collection": "codenavi.auth.counters",
      "writerContext": "identity",
      "readerContexts": [
        "identity"
      ],
      "fields": [
        "_id",
        "domainId",
        "scope",
        "value"
      ],
      "terms": [
        "domain"
      ]
    },
    {
      "fieldGroup": "authResets.token",
      "collection": "codenavi.auth.resets",
      "writerContext": "identity",
      "readerContexts": [
        "identity"
      ],
      "fields": [
        "tokenHash",
        "domainId",
        "uid",
        "usedAt",
        "expiresAt",
        "createdAt"
      ],
      "terms": [
        "domain"
      ]
    },
    {
      "fieldGroup": "authEmailTokens.token",
      "collection": "codenavi.auth.emailtokens",
      "writerContext": "identity",
      "readerContexts": [
        "identity"
      ],
      "fields": [
        "tokenHash",
        "domainId",
        "uid",
        "usedAt",
        "expiresAt",
        "createdAt"
      ],
      "terms": [
        "domain"
      ]
    },
    {
      "fieldGroup": "authExternals.identityLink",
      "collection": "codenavi.auth.externals",
      "writerContext": "identity",
      "readerContexts": [
        "identity"
      ],
      "fields": [
        "domainId",
        "uid",
        "issuer",
        "sub",
        "createdAt"
      ],
      "terms": [
        "domain"
      ]
    },
    {
      "fieldGroup": "authOidcStates.stateNonce",
      "collection": "codenavi.auth.oidcstates",
      "writerContext": "identity",
      "readerContexts": [
        "identity"
      ],
      "fields": [
        "domainId",
        "provider",
        "expiresAt"
      ],
      "terms": [
        "domain"
      ]
    }
  ]
}
```


## 9. Tóm tắt nghiệm thu TC-20 và bằng chứng thực thi

Bộ test thực thi `tests/api/bounded-contexts-tc20.test.ts` (chạy bằng `node --test`, dùng `MemoryStore` cô lập, `createApp` với `port: 0`, `domainId` riêng `'tc20'`, executor System Design thật trong tiến trình `sysdesign_sim` — không cần go-judge sandbox hay Docker — và đóng app bằng `await app.close()` trong `finally`):

1. **Run vs Submit trên cùng nháp/source/idempotency scope**:
   - Dựng bài `problemId = 41` (tương ứng `levelId = '41'` trong campaign `01-viral-blog-launch`) qua đúng các endpoint HTTP `POST /authoring/problems` → `POST .../validate` → `POST .../publish` bằng executor `sysdesign_sim` thật. Dùng topology `referenceSolutions.sysdesign_sim` của bài này làm `source` chung.
   - Gửi Run (`POST /runs`) và Submit (`POST /submissions`) cùng `source`, cùng `revisionId`, cùng `runtimeId` và **cùng chuỗi `idempotencyKey`** → cả hai nhận `202` với 2 `recordId` khác nhau; cả hai cùng đạt `verdict = 'AC'` thật từ engine simulator.
   - Kiểm chứng Run AC không đi vào điểm ở mọi bề mặt: native `score = 0`, không có `codenavi.stars`, DTO `publicRecord` không có `stars`; `finishedSubmitRecords` rỗng, `acceptedStarRows` rỗng, `hasSolvedSubmission`/`hasSubmission` null, `scoreboardRecords` rỗng, `finishedCampaignRecords` rỗng; leaderboard rỗng (`items` không có user và `authoritativeRecords = 0`); `progress` vẫn là `'unattempted'` trên cả `service.progress` lẫn DTO `GET /problems/41`; `gameProfile.totalStars = 0`, `gameMap` level `'41'` `engineStars = 0` và `stars = 0`; `computeEngagement` của web trả `acceptedCount = 0`, `solved = 0`, `totalStars = 0`, `xp = 0`. (Ngược lại kiểm tra chứng minh reducer `computeLeaderboard` chỉ là hàm thuần: nếu cố tình truyền row Run AC thẳng vào reducer bỏ qua repository thì nó sẽ đếm — chốt thật nằm ở repository filter `purpose: 'submit'`.)
   - Sau đó chạy Submit AC trên đúng source đó: native `score = 100`, `codenavi.stars = 3`, DTO `stars = 3`; tất cả các hàm read port của `SubmissionRecordReadPort` chỉ trả về **đúng 1 bản Submit** (không chứa `recordId` của Run dù tổng số row `records` trong store là 2); leaderboard có `solved = 1, submissions = 1, accepted = 1` (Run không lọt vào cả `submissions` lẫn `accepted`); `progress = 'solved'`, `bestStars = 3`, `gameProfile.totalStars = 3`, `gameMap` level `'41'` `stars = 3`, weekly có điểm tương ứng; `computeEngagement` trên `[runDto, submitDto]` trả `acceptedCount = 1` (không phải 2) và `totalStars = 3` (không phải 6); contest `computeScoreboard` kể cả khi truyền thẳng cả hai record vẫn chỉ tính Submit. Cuối cùng kiểm tra doc profile trong `codenavi.user.profiles` có `displayName` nhưng không có khóa `stars`/`solved`/`score`, và hàm `effectiveStarsFor` của `progression` kẹp sao xuống `1` khi mở hint `'solution'` mà không sửa `engineStars`.
2. **Publish giữa hai lần Submit truy về đúng revision**:
   - Publish revision v1 của bài (manifest có marker statement v1, đã validate bằng engine thật) → learner gửi **Submit A** với `revisionId = v1` → chờ chấm xong (AC).
   - Tạo nháp v2 mới (khác `statement.vi` và `title` nên khác `digest`) → `validate` → `publish` v2 thành công. Lúc này kiểm: con trỏ `codenavi.publications` trỏ v2; `GET /problems/41` công khai trả `revisionId = v2` và `statement.vi` chứa marker v2; một submit cố chấp gửi lại `revisionId = v1` sau publish nhận `409 REVISION_CHANGED` và không tạo thêm row `records`.
   - Learner gửi **Submit B** với `revisionId = v2` (bản active mới) → chờ chấm xong (AC).
   - Kết quả: bản ghi A vẫn pin `codenavi.revisionId = v1` và `codenavi.revisionDigest = digestV1` (đọc lại qua `GET /submissions/{recordIdA}` trả `revisionId` v1, `verdict` vẫn `AC`); gọi `service.revision(domainId, pid, recA.codenavi.revisionId)` lấy đúng snapshot revision của A trả `manifest.statement.vi` marker **v1**, `digest` bằng `revisionDigest` đã pin trên record A (không phải manifest v2 active); bản ghi B pin `codenavi.revisionId = v2` và `revisionDigest = digestV2`; đọc `revision` của B khớp manifest v2. (V1 trên `revisions` vẫn giữ `status = 'published'` cho lịch sử nhưng con trỏ active chỉ trỏ v2.)
3. **Mọi trường một chủ ghi + bảng sở hữu đồng bộ tài liệu**: test đọc `docs/domain-dictionary-contexts.md`, lấy manifest JSON và bảng Markdown để kiểm tính duy nhất `fieldGroup`, `collection.fieldGroup`, `(collection, field)`, một `writerContext` cho mỗi collection, khớp `DATA_OWNERSHIP` live và 24 collection, tên context hợp lệ, bao phủ đủ 10 thuật ngữ. Kèm test âm bằng chính hàm kiểm tra trên dữ liệu giả mạo (chèn 2 chủ ghi cho cùng `(collection, field)` / trùng `fieldGroup` / `writerContext` sai `DATA_OWNERSHIP`) để chứng minh kiểm tra thực sự bắt lỗi chứ không chạy cho vui.
4. **Ba vùng mơ hồ**: test đọc trực tiếp file `problem-seeder.ts`, `ports.ts`, `game-context.ts`, `game-repository.ts` live và assert đúng các điều kiện đã chốt ở mục 5 (4 lời gọi `.updateOne(` của seeder hiện hữu với phân bổ chủ use case đã định, `ContestCorePort` 0 khai báo/consumer trong `ports.ts`, `releaseRun(` 0 lời gọi và `releaseRunHold` giữ điều kiện `refs`/`settled`).

