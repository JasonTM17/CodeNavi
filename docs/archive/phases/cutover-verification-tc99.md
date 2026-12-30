<!-- layout: historical -->

# Kiểm tra đầu vào chuyển hệ — Phase 99 / TC-99 (cổng Go/No-Go ngoại tuyến)

## 1. Phạm vi, nguyên tắc an toàn và vị trí tệp

Tài liệu này mô tả cổng quyết định Go/No-Go cho **diễn tập chuyển hệ** (Phase 99, trong mốc 17) trên kiến trúc đích **Spring Boot Kotlin + thuần PostgreSQL 17 HA (0% MongoDB)** theo [ADR 0015](../../adr/0015-spring-pure-postgresql-modular-monolith.md). Các nguyên tắc bất di bất dịch của cổng:

- **Chỉ kiểm điều kiện bắt đầu diễn tập**, tuyệt đối không chuyển lưu lượng thật. Mọi hồ sơ hợp lệ đều phải có `rehearsalScope === "rehearsal"` và `trafficSwitchAuthorized === false`. Nếu `trafficSwitchAuthorized !== false` cổng chặn ngay với mã `LIVE_TRAFFIC_SWITCH_FORBIDDEN_IN_TC99`.
- **Trung thực bằng chứng:** hồ sơ giả dùng để test cổng mang nhãn `synthetic-fixture`, các đoạn bằng chứng trong nó có `evidenceType: "synthetic"`. Hồ sơ quan sát thực tế từ repo hôm nay được đánh dấu rõ và **không** được coi là đã chạy failover/PITR trên hạ tầng thật.
- **Fail-closed mặc định:** tham số `mode` mặc định là `'production'`. Ở `mode = 'production'`, mọi mục có `requiresMeasuredEvidence: true` đều bắt buộc `evidenceType === 'measured'`; nếu hồ sơ chỉ mang `'synthetic'` thì mục đó bị đánh `status: 'NOT_RUN'`, `reasonCode: 'MISSING_LIVE_EVIDENCE'`, xuất hiện đồng thời trong `failedChecks` và `notRunChecks`, và quyết định chung là `NO_GO`. Chỉ khi chọn tường minh `mode = 'synthetic-rehearsal'` cổng mới chấp nhận `'synthetic'` (vẫn kiểm đủ cấu trúc và giá trị đo của cả 12 mục).
- **Module thuần:** `infra/release/cutover-gate.mjs` không import `fs`/`child_process`, không chạy shell/docker/git và không đọc đồng hồ hệ thống khi import. Hàm `buildCurrentRepoObservationDossier(facts)` chỉ nhận plain object facts do caller đọc và truyền vào. `evaluatedAtLogical` lấy từ `dossier.context` chứ không lấy giờ máy thật.

Các tệp triển khai:

- Module cổng thuần: `infra/release/cutover-gate.mjs`
- Catalog cấu hình 12 mục: `packages/contracts/operations/cutover-go-no-go-v1.json`
- Bộ test tự động: `tests/infra/cutover-verification-tc99.test.mjs`
- Tài liệu phần quan sát liên quan: [observability-tc96.md](observability-tc96.md)
- Tài liệu nền tảng liên quan (đã có trên git `HEAD`): [chính sách tương thích API](../../api-compatibility-policy.md), [sao lưu và phục hồi](../../backup-restore.md), [quyền sở hữu dữ liệu và xoá dữ liệu](../../data-ownership-erasure.md), [ADR 0009](../../adr/0009-modular-monolith-service-boundaries.md).

Bằng chứng JSON và báo cáo phase nằm trong thư mục gitignored (ghi bằng chữ thường, không Markdown link):

- plans/261226-1624-codenavi-judge-roadmap/reports/phase-99-cutover-evaluation.json
- plans/261226-1624-codenavi-judge-roadmap/reports/phase-99-report.md

## 2. Cổng 12 mục thuần PostgreSQL 17 HA

Hàm `evaluateCutoverRehearsal(dossier, options)` trả về `{ decision: 'GO_FOR_REHEARSAL' | 'NO_GO', go, mode, failedChecks, notRunChecks, checklist, evaluatedAtLogical, ownerSummary }`, trong đó `checklist` luôn có đủ 12 phần tử với `status` thuộc `PASS` / `FAIL` / `NOT_RUN`, và `failedChecks` có dạng `{ id, reasonCode, detail }`.

| # | `id` | Điều kiện cấu trúc & giá trị được cổng tự kiểm (không nhận `true` trơ trụi) | `requiresMeasuredEvidence` | `ownerRole` | Mã lý do fail tiêu biểu |
|---|---|---|---|---|---|
| 1 | `patroni_failover_rpo_zero` | `patroniFailover`: `rpoLossBytes === 0`, `rpoLossMs === 0`, `committedTxLost === 0`, `method` không rỗng, `durationMs` hữu hạn > 0 | Có | `dba-owner` | `RPO_LOSS_DETECTED`, `INVALID_FAILOVER_EVIDENCE` |
| 2 | `amcheck_zero_corruption` | `amcheck`: `tool === "amcheck"`, số nguyên `indexesChecked > 0`, `corruptionErrors === 0` | Có | `dba-owner` | `AMCHECK_CORRUPTION_FOUND`, `INVALID_AMCHECK_EVIDENCE` |
| 3 | `explain_no_seq_scan_hot_queries` | `explainHotQueries.queryResults` có đúng **9** phần tử, mỗi `queryId` thuộc 9 ID cố định trong catalog và không trùng; `plan` là JSON EXPLAIN hợp lệ. **Cổng tự gọi `countSeqScans(plan)` trên từng plan và cộng tổng phải `=== 0`** — tuyệt đối không tin `seqScanCount` tự khai trong dossier | Có | `dba-owner` | `SEQ_SCAN_DETECTED`, `HOT_QUERY_COUNT_INVALID`, `HOT_QUERY_IDS_MISMATCH` |
| 4 | `pg_dump_restore_immutable_unaccent` | `pgDumpRestore`: `pgDumpExitCode === 0`, `pgRestoreExitCode === 0`, `unaccentSearchPathSafe === true` (chạy được dưới `SET search_path = ''` nhờ schema-qualify `public.unaccent('public.unaccent'::regdictionary, $1)` theo ADR 0015), `tombstoneSqlCount` nguyên ≥ 0 | Có | `dba-owner` | `PG_DUMP_RESTORE_FAILED`, `IMMUTABLE_UNACCENT_UNSAFE` |
| 5 | `spring_rollback_compatibility` | `springRollback`: `fromVersion` khác `toVersion` (cùng hệ version), `rollbackToVersion` là bản ngay trước `toVersion`, `backwardCompatibleSchema === true`, `contractTestsPassed === true` | Có | `release-commander` | `ROLLBACK_VERSION_MISMATCH`, `SCHEMA_NOT_BACKWARD_COMPATIBLE`, `CONTRACT_TESTS_FAILED` |
| 6 | `pgbackrest_pitr_and_tombstone_replay` | `pgbackrestPitr`: `backupTool === "pgBackRest"`, `pitrCompleted === true`, `revivedDeletedRows === 0`, `duplicateSettledJobs === 0`, `rpoSeconds`/`rtoSeconds` nằm trong trần của profile `dossier.profile` (`contest`: RPO = 0 s, RTO ≤ 1800 s = 30 phút; `practice`: RPO ≤ 300 s = 5 phút, RTO ≤ 7200 s = 2 giờ theo Phase 98) | Có | `dba-owner` | `RPO_THRESHOLD_EXCEEDED`, `RTO_THRESHOLD_EXCEEDED`, `DELETED_DATA_RESURRECTED`, `DUPLICATE_SETTLED_JOBS` |
| 7 | `zero_mongodb_in_target_product` | `targetConfig`: `mongoEnabled === false`, `mongodbUriCount === 0`, `springDataMongodbOnClasspath === false`, và (`runtimeDependencyTablesPresent === false` hoặc mảng `runtimeExternalStores` không rỗng chỉ chứa `"postgresql"`). Ngoài ra serialize toàn bộ `targetConfig` **sau khi lược bỏ mọi trường `notes`** để quét regex `mongodb://` / `mongodb+srv://` — nếu có bất kỳ URI nào thì chặn ngay | Không (kiểm tĩnh cấu hình) | `security-owner` | `MONGODB_URI_IN_TARGET_CONFIG`, `MONGODB_PRESENT_IN_TARGET` |
| 8 | `write_lock_and_fencing` | `writeLock`: `sourceWriteLocked === true`, epoch (`fencingEpoch` hoặc `writeEpoch`/`fencingToken`) là số nguyên an toàn dương **lớn hơn nghiêm ngặt** `previousEpoch` (`previousWriteEpoch`), `writeLockOwnerRole` không rỗng | Có | `write-gate-owner` | `WRITE_LOCK_DISABLED`, `FENCING_EPOCH_INVALID`, `WRITE_LOCK_OWNER_MISSING` |
| 9 | `lsn_consistency_and_client_digests` | `targetReplayLsn >= sourceConsistentLsn` so bằng LSN BigInt; `pinnedDigests` và `candidateManifestDigests` đủ 5 key (`springServer`, `goWorker`, `pythonSqlWorker`, `webClient`, `databaseSchema`), mỗi giá trị khớp `^sha256:[0-9a-f]{64}$`, và **khớp từng ký tự** với nhau lẫn với `options.manifestReference` tin cậy bên ngoài; `compatibilityMatrix` đóng băng đủ 5 nhóm `web`, `android`, `spring`, `node`, `workers` mỗi nhóm một lần với `minSupportedVersion <= maxTestedVersion` | Có | `independent-verifier` | `DIGEST_MISMATCH`, `DIGEST_KEYS_INCOMPLETE`, `INVALID_DIGEST_FORMAT`, `MANIFEST_REFERENCE_MISSING`, `TARGET_LSN_BEHIND_SOURCE`, `LSN_FORMAT_INVALID` |
| 10 | `legacy_client_maintenance_notice` | `legacyClientMaintenanceNoticeReady === true`, `maintenanceStateHandledByMinClients === true`, mọi entry `compatibilityMatrix` có `supportsMaintenanceMode === true` và `minSupportedVersion <= legacyClientFloorVersion` (so version số) | Không | `release-commander` | `MAINTENANCE_NOTICE_NOT_READY`, `LEGACY_CLIENT_MAINTENANCE_UNSUPPORTED`, `LEGACY_CLIENT_FLOOR_UNSUPPORTED` |
| 11 | `rollback_runbook_and_schedule` | `trafficSwitchAuthorized === false` (kiểm đầu tiên), `rehearsalScope === "rehearsal"`, `schedule` chứa đủ 3 mốc `T-24h` (`atOffsetHours: -24`), `T0` (`0`), `T+7d` (`168`) (cho phép mốc trung gian hợp lệ có `atOffsetHours` hữu hạn), `rollbackDecisionTree` liên kết M16 (`milestone` thuộc `["M16", "16"]`) và Phase 18 (`phase` thuộc `["18", 18]`) | Không | `release-commander` | `LIVE_TRAFFIC_SWITCH_FORBIDDEN_IN_TC99`, `REHEARSAL_SCOPE_INVALID`, `SCHEDULE_MILESTONES_MISSING`, `ROLLBACK_LINK_INVALID` |
| 12 | `separation_of_duties_and_stop_owners` | `roles.commandRole` (người ra lệnh dừng/rào), `roles.counterVerifyRole` (người kiểm số độc lập), `roles.reopenWriteRole` (người mở lại quyền ghi) **khác rỗng và đôi một khác nhau** (`Set` size 3); `independentHumanSignoffPresent === true` (production đòi thêm `signoffEvidenceRef` không rỗng); `stopConditions` mảng không rỗng, mỗi phần tử có `condition` không rỗng và `ownerRole` thuộc tập vai trò `allowedOwnerRoles` định nghĩa trong catalog | Không (production vẫn đòi `signoffEvidenceRef` không rỗng) | `independent-verifier` | `SEPARATION_OF_DUTIES_VIOLATION`, `INDEPENDENT_SIGNOFF_MISSING`, `STOP_CONDITIONS_INVALID` |

### 2.1. Điểm kỹ thuật đảm bảo cổng không dễ bị lừa

- **`countSeqScans(explainJson, hotTableNames = null)`:** nhận cả `[{ Plan: {...} }]`, `{ Plan: {...} }` hay node `Plan` trực tiếp; duyệt đệ quy toàn bộ mảng `Plans` (bao gồm cả node SubPlan/InitPlan nằm trong `Plans` có trường `Subplan Name`). Chỉ đếm node có `Node Type === "Seq Scan"` — không nhầm `Bitmap Heap Scan` (có con là `Bitmap Index Scan`) hay `Index Scan`. Test bắt được `Seq Scan` lồng sâu **3 tầng** trong `Hash Join` → `Hash` → `Nested Loop` → `Materialize` → `Seq Scan` ngay cả khi dossier khai `seqScanCount: 0`. Khi truyền `hotTableNames` (mảng hoặc `Set`), chỉ đếm Seq Scan trên các bảng nóng đó (hỗ trợ tên có hoặc không có schema).
- **LSN BigInt:** `parsePgLsn("XXXXXXXX/YYYYYYYY")` kiểm regex 1–8 hex mỗi nửa và trả `(BigInt("0x" + high) << 32n) + BigInt("0x" + low)` (dùng tiền tố `0x` vì `BigInt("16B6A50")` không có tiền tố hex sẽ ném lỗi). `comparePgLsn(a, b)` trả `-1`, `0`, `1`. Test đã kiểm `0/16B6A50` < `0/16B6A51` và qua biên giới 32-bit cao `1/0` (`4.294.967.296`) > `0/FFFFFFFF` (`4.294.967.295`).
- **`manifestReference` tin cậy bên ngoài:** `evaluateCutoverRehearsal` chỉ đọc `options.manifestReference`, **không bao giờ** đọc `dossier.manifestReference`. Test chứng minh kẻ xấu đổi `pinnedDigests` + `candidateManifestDigests` cùng một digest mới và bỏ thêm `dossier.manifestReference` giả khớp với digest mới vẫn bị `NO_GO` (`DIGEST_MISMATCH`) vì `manifestReference` thật nằm ngoài dossier.
- **Quy tắc version rollback (`parseReleaseVersion` / `isExpectedRollbackTarget`):**
  - Dạng ordinal `"v14"` hoặc `"14"` (`^v?([1-9][0-9]*)$`): `N >= 2`, target phải cùng loại version và giá trị ordinal đúng `N - 1` (ví dụ `v14 → v13`, `14 → 13`, `v14 → 13` đều hợp lệ vì ordinal đều là 13; `v14 → v12`, `v14 → v15`, `14 → 14` đều bị từ chối).
  - Dạng semver `"X.Y.Z"` hoặc `"vX.Y.Z"` (`^v?(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$`): target phải là bản trước ngay tức thời — hoặc cùng `X.Y` lùi 1 patch (`Z - 1` khi `Z >= 1`, ví dụ `1.5.2 → 1.5.1`), hoặc lùi 1 minor (`X.(Y-1).z` khi `Y >= 1` và `z` nguyên ≥ 0, ví dụ `1.5.0 → 1.4.2`). Lùi nhiều minor/patch hoặc tiến lên bản mới hơn đều bị từ chối.

Hàm `runRehearsalPlan({ dossier, manifestReference, mode, steps })` gọi `evaluateCutoverRehearsal` **đầu tiên**. Nếu `decision !== 'GO_FOR_REHEARSAL'` nó ném `CutoverGateRefusalError` (`code = 'CUTOVER_REHEARSAL_NO_GO'`, kèm `failedChecks` và `notRunChecks`) trước cả khi đọc hay kiểm kiểu mảng `steps` — nghĩa là **không thể chạy lẻ thao tác đầu tiên của Phase 17 khi cổng NO_GO**. Chỉ khi GO nó mới duyệt tuần tự các hàm đồng bộ trong `steps` theo đúng thứ tự mảng.

## 3. Đối chiếu hồ sơ giả hợp lệ với hồ sơ quan sát thật của repo hôm nay

Hồ sơ quan sát thực tế được xây bằng `buildCurrentRepoObservationDossier(facts)` từ các fact đọc thật trong test (đều là tệp **tracked trên HEAD**, không đọc `.env*` và không đụng file chưa commit của session khác): `infra/docker/compose.yaml`, `package.json` và các file observability `judge-metrics.ts` / `metrics.ts`. Digest trong `manifestReference` được test tính bằng SHA-256 thật trên nội dung các tệp tracked đó và truyền tách biệt qua `options.manifestReference`.

Các fact thật đã đọc được từ repo:

- `infra/docker/compose.yaml` hiện vẫn chạy dịch vụ `mongo:` cho stack Node hiện tại và **không có** cụm Patroni 3-node lẫn dịch vụ pgBackRest. Do đó chưa thể có bằng chứng `measured` cho Patroni failover sync RPO=0 hay pgBackRest PITR trên chính hạ tầng compose này.
- `judge-metrics.ts` đã có 5 family nhãn giới hạn (chi tiết đối chiếu ở [observability-tc96.md](observability-tc96.md)), nhưng không có metric PG 17 HA/Hikari hay bằng chứng `measured` của 9 truy vấn nóng trên DB Spring thật.
- Ma trận tương thích client Android/Spring chưa đóng băng bằng chứng xử lý màn hình bảo trì trên bản build thật (`supportsMaintenanceMode` chỉ bật mô phỏng cho `web` trong hồ sơ quan sát, `android` để `false`).
- Hôm nay chưa có người thật ký xác nhận độc lập cho cuộc diễn tập 17 (`independentHumanSignoffPresent = false`).

Bảng trạng thái 12 mục từ kết quả chạy thật (lưu tại `phase-99-cutover-evaluation.json` nêu ở mục 1):

| # | `id` | Hồ sơ giả (`synthetic-fixture`), mode `synthetic-rehearsal` | Hồ sơ quan sát repo hôm nay, mode `production` | Hồ sơ quan sát repo hôm nay, mode `synthetic-rehearsal` |
|---|---|---|---|---|
| 1 | `patroni_failover_rpo_zero` | `PASS` (evidence `synthetic`) | `NOT_RUN` — `MISSING_LIVE_EVIDENCE` | `PASS` (chỉ là giả lập `synthetic`) |
| 2 | `amcheck_zero_corruption` | `PASS` (`synthetic`) | `NOT_RUN` — `MISSING_LIVE_EVIDENCE` | `PASS` (giả lập) |
| 3 | `explain_no_seq_scan_hot_queries` | `PASS` (`synthetic`, tự tính lại plan = 0 Seq Scan) | `NOT_RUN` — `MISSING_LIVE_EVIDENCE` (chưa chạy EXPLAIN trên DB Spring thật) | `PASS` (chỉ trên plan fixture) |
| 4 | `pg_dump_restore_immutable_unaccent` | `PASS` (`synthetic`) | `NOT_RUN` — `MISSING_LIVE_EVIDENCE` | `PASS` (giả lập) |
| 5 | `spring_rollback_compatibility` | `PASS` (`synthetic`, `v13 → v14` quay lui `v13`) | `NOT_RUN` — `MISSING_LIVE_EVIDENCE` (chưa diễn tập `vN ↔ v(N-1)` thật) | `PASS` (giả lập) |
| 6 | `pgbackrest_pitr_and_tombstone_replay` | `PASS` (`synthetic`, profile `practice`: RPO 60 s ≤ 300 s, RTO 900 s ≤ 7200 s) | `NOT_RUN` — `MISSING_LIVE_EVIDENCE` (chưa chạy PITR thật) | `PASS` (giả lập) |
| 7 | `zero_mongodb_in_target_product` | `PASS` | `FAIL` — `MONGODB_PRESENT_IN_TARGET` (runtime hiện hữu trong compose vẫn phụ thuộc MongoDB; đây không phải cấu hình sản phẩm đích 0% Mongo) | `FAIL` — `MONGODB_PRESENT_IN_TARGET` |
| 8 | `write_lock_and_fencing` | `PASS` (`synthetic`, epoch 42 > 41) | `NOT_RUN` — `MISSING_LIVE_EVIDENCE` (chưa có biên bản khóa ghi/fencing trên hệ thật) | `PASS` (giả lập) |
| 9 | `lsn_consistency_and_client_digests` | `PASS` (`synthetic`, LSN hợp lệ và 3 bảng digest khớp `manifestReference`) | `NOT_RUN` — `MISSING_LIVE_EVIDENCE` (chưa có LSN replay thật trên cụm đích; bảng digest cấu trúc hợp lệ so với reference nhưng thiếu LSN đo thật) | `PASS` (chỉ đối chiếu digest cấu trúc) |
| 10 | `legacy_client_maintenance_notice` | `PASS` | `FAIL` — `MAINTENANCE_NOTICE_NOT_READY` (cũng chưa xác nhận `supportsMaintenanceMode` cho Android cũ) | `FAIL` — `MAINTENANCE_NOTICE_NOT_READY` |
| 11 | `rollback_runbook_and_schedule` | `PASS` | `PASS` (chỉ ở mức **cấu trúc kế hoạch**: có lịch T-24h/T0/T+7d, link M16/Phase 18, `rehearsalScope="rehearsal"`, `trafficSwitchAuthorized=false` — không có nghĩa đã diễn tập lịch này trên staging) | `PASS` |
| 12 | `separation_of_duties_and_stop_owners` | `PASS` (3 vai trò khác nhau + signoff fixture `synthetic-fixture`) | `FAIL` — `INDEPENDENT_SIGNOFF_MISSING` (chưa có người thật ký xác nhận độc lập) | `FAIL` — `INDEPENDENT_SIGNOFF_MISSING` |
| **Tổng** | **Quyết định** | **`GO_FOR_REHEARSAL` (`go: true`, 12/12 PASS, chỉ có giá trị trong `synthetic-rehearsal`)** | **`NO_GO` (`go: false`, 11 mục không đạt: 8 `NOT_RUN`/`MISSING_LIVE_EVIDENCE` + 3 `FAIL` cấu trúc, chỉ 1 mục kế hoạch PASS)** | **`NO_GO` (3 mục cấu trúc thật vẫn FAIL bất kể chế độ)** |

Kết quả này chứng minh cổng **fail-closed trên trạng thái thật hôm nay**: nó không vì có 1 file catalog đẹp hay vì 3 bảng digest khớp nhau mà phát phiếu `GO` cho diễn tập thật.

## 4. Kết quả các phép thử phá bắt buộc của TC-99 và 12 phép phá âm

Tất cả các phép phá dưới đây đều kiểm cả hai lớp: (a) `evaluateCutoverRehearsal` trả `decision: 'NO_GO'`, và (b) gọi `runRehearsalPlan` với spy steps thì **ném `CutoverGateRefusalError`** (`code === 'CUTOVER_REHEARSAL_NO_GO'`) và mảng `executedSteps` của spy **có `length === 0`** (chưa một thao tác nào của Phase 17 được gọi).

| Phép thử phá TC-99 | Thay đổi trên hồ sơ synthetic đang đạt 12/12 | Mã lý do cổng trả về | Kết quả `runRehearsalPlan` / `executedSteps.length` |
|---|---|---|---|
| 1. Bỏ khóa ghi | `writeLock.sourceWriteLocked = false` | `WRITE_LOCK_DISABLED` | Ném `CutoverGateRefusalError`, **0 bước chạy** |
| 2a. Thay digest (`springServer` hoặc `databaseSchema`) | Đổi đúng 1 ký tự hex đầu của `pinnedDigests[key]` so với `manifestReference` ngoài | `DIGEST_MISMATCH` | Ném trước `steps[0]`, **0 bước chạy** |
| 2b. Thay cả hai bảng digest trong dossier + gắn `dossier.manifestReference` giả | Đổi cả `pinnedDigests` lẫn `candidateManifestDigests` thành cùng digest mới, kèm `dossier.manifestReference` tự khai | `DIGEST_MISMATCH` (vì cổng đối chiếu `options.manifestReference` tin cậy) | Ném trước `steps[0]`, **0 bước chạy** |
| 2c. Truyền sai `manifestReference` từ bên ngoài / thiếu `manifestReference` | `manifestReference` qua options bị đổi 1 digest hoặc `undefined` | `DIGEST_MISMATCH` / `MANIFEST_REFERENCE_MISSING` | Ném trước `steps[0]`, **0 bước chạy** |
| 3. Loại thông báo/hướng dẫn bảo trì client cũ | `legacyClientMaintenanceNoticeReady = false` | `MAINTENANCE_NOTICE_NOT_READY` | Ném trước `steps[0]`, **0 bước chạy** |
| 4. Biến thể của phép 3 (flag vẫn `true` nhưng client cũ không hỗ trợ) | Giữ `legacyClientMaintenanceNoticeReady = true`, đặt `supportsMaintenanceMode = false` ở nhóm `android` (hoặc nâng `minSupportedVersion` của `web` lên `1.5.0` > floor `1.4.0`) | `LEGACY_CLIENT_MAINTENANCE_UNSUPPORTED` / `LEGACY_CLIENT_FLOOR_UNSUPPORTED` | Ném trước `steps[0]`, **0 bước chạy** |

Ngoài các phép phá trên, bộ test chạy **12 test negative độc lập (12 mục không mục nào trang trí)** — mỗi test chỉ hỏng đúng 1 mục và khẳng định `failedChecks` chỉ chứa đúng 1 mục đó với đúng mã lý do, đồng thời `executedSteps.length === 0`:

1. `patroni_failover_rpo_zero` hỏng bằng `rpoLossBytes = 4096` → `RPO_LOSS_DETECTED`.
2. `amcheck_zero_corruption` hỏng bằng `corruptionErrors = 1` → `AMCHECK_CORRUPTION_FOUND`.
3. `explain_no_seq_scan_hot_queries` hỏng bằng `Seq Scan` lồng sâu kèm `seqScanCount: 0` nói dối → `SEQ_SCAN_DETECTED`.
4. `pg_dump_restore_immutable_unaccent` hỏng bằng `unaccentSearchPathSafe = false` → `IMMUTABLE_UNACCENT_UNSAFE`.
5. `spring_rollback_compatibility` hỏng bằng `rollbackToVersion = "v12"` (trong khi `toVersion = "v14"`) → `ROLLBACK_VERSION_MISMATCH`.
6. `pgbackrest_pitr_and_tombstone_replay` hỏng bằng `revivedDeletedRows = 1` → `DELETED_DATA_RESURRECTED`.
7. `zero_mongodb_in_target_product` hỏng bằng `springDataMongodbOnClasspath = true` → `MONGODB_PRESENT_IN_TARGET`.
8. `write_lock_and_fencing` hỏng bằng `writeEpoch = 40` không lớn hơn `previousWriteEpoch = 41` → `FENCING_EPOCH_INVALID`.
9. `lsn_consistency_and_client_digests` hỏng bằng `targetReplayLsn = "0/16B6A4F"` nhỏ hơn `sourceConsistentLsn = "0/16B6A50"` → `TARGET_LSN_BEHIND_SOURCE`.
10. `legacy_client_maintenance_notice` hỏng bằng `maintenanceStateHandledByMinClients = false` → `MAINTENANCE_STATE_NOT_HANDLED`.
11. `rollback_runbook_and_schedule` hỏng bằng `trafficSwitchAuthorized = true` → `LIVE_TRAFFIC_SWITCH_FORBIDDEN_IN_TC99`.
12. `separation_of_duties_and_stop_owners` hỏng bằng `reopenWriteRole` trùng `commandRole` (chỉ còn 2 vai trò khác nhau) → `SEPARATION_OF_DUTIES_VIOLATION`.

Các test bổ sung còn kiểm riêng đường biên RPO/RTO của profile `contest` (`rpoSeconds = 0, rtoSeconds = 1800` đạt; `1` hay `1801` fail) và `practice` (`300 / 7200` đạt; `301` hay `7201` fail), URI `mongodb+srv://` giấu trong trường lồng nhau vẫn bị bắt còn ghi chú lịch sử trong `notes` được miễn trừ đúng mô tả, và hồ sơ `vN`/`14` lẫn semver `1.5.0 → 1.4.2` hợp lệ đều qua được mục 5.

## 5. Lịch diễn tập chi tiết `T-24h → T0 → T+7d` (thiết kế cho Phase 17 — chưa chạy trên staging thật)

Lưu ý trung thực bằng chứng: toàn bộ bảng lịch dưới đây là **kế hoạch diễn tập được thiết kế sẵn trong mô hình cổng**. Việc mục 11 PASS trong hồ sơ chỉ nghĩa là hồ sơ **mang đủ các mốc và liên kết bắt buộc về mặt cấu trúc**. Toàn bộ việc thực thi lịch này trên hạ tầng thật hiện ở trạng thái **`NOT_RUN`**.

Ba vai trò chủ chốt được tách bạch tuyệt đối (`Set` 3 phần tử size = 3 — không ai kiêm nhiệm chéo):

- `commandRole` = `release-commander` — người ra lệnh bắt đầu/dừng/rào, người duy nhất cấp lệnh đóng mở cửa hàng rào trên môi trường diễn tập; **không** được tự mình kiểm số nghiệm thu và **không** được tự mở lại quyền ghi.
- `counterVerifyRole` = `independent-verifier` — người kiểm số độc lập (`amcheck`, `EXPLAIN`, LSN, D6, số bản ghi thiếu/trùng, pin digest); có quyền bác bỏ tiếp tục nhưng **không** tự bấm mở ghi.
- `reopenWriteRole` = `write-gate-owner` — người duy nhất được phép thực hiện bước **mở lại quyền ghi** sau khi đã rào, và chỉ khi nhận được xác nhận kiểm số của `counterVerifyRole` và lệnh tiếp tục của `commandRole` kèm biên bản xác nhận độc lập.

| Mốc (`atOffsetHours`) | Hoạt động dự kiến (trong vùng diễn tập cô lập) | Điều kiện vào | Điều kiện dừng ngay (stop condition) | Người chịu trách nhiệm chính |
|---|---|---|---|---|
| `T-24h` (`-24`) | Đóng băng manifest 5 digest (`springServer`, `goWorker`, `pythonSqlWorker`, `webClient`, `databaseSchema`), chốt `compatibilityMatrix` 5 nhóm (`web`, `android`, `spring`, `node`, `workers`) và `legacyClientFloorVersion`, thông báo cửa sổ diễn tập nội bộ. Chạy cổng 12 mục ở `mode` phù hợp môi trường | Hồ sơ 08 và 14 có sẵn, manifest ứng viên không đổi, `trafficSwitchAuthorized=false` | Bất kỳ digest nào lệch `manifestReference`, ma trận thiếu 1 trong 5 nhóm, hoặc phát hiện URI/driver MongoDB trong target | `release-commander` ra lệnh; `independent-verifier` đối chiếu pin digest |
| `T-12h` (`-12`, mốc trung gian) | Kiểm lại backup/WAL archiving, sẵn sàng vùng cụm PostgreSQL 17 HA trống cho kịch bản PITR, kiểm trạng thái Patroni Sync Standby (`synchronous_commit=on`) và số host Linux | Backup WAL trạng thái xanh, không chạy trên cổng hoặc cụm của người dùng thật | Sync Standby không ở trạng thái `sync` (làm mất giả định RPO=0), WAL archive đỏ, `pgBackRest` chưa sẵn sàng | `dba-owner` thực hiện kỹ thuật, `release-commander` quyết dừng |
| `T-1h` (`-1`) | Chạy lại dry-run đối chiếu kịch bản và kích bản client cũ từ `legacyClientFloorVersion`, kiểm `legacyClientMaintenanceNoticeReady` và màn hình bảo trì trên thiết bị thật của nhóm diễn tập | Cổng 12/12 đã đạt ở lần chạy gần nhất, không có P0 mở | Bất kỳ client cũ nào từ floor version trở lên crash parse khi gặp trạng thái bảo trì | `release-commander`; `qa-lead` hỗ trợ kiểm chứng |
| `T0` (`0`) | Bắt đầu diễn tập trong vùng cô lập: rào khóa ghi nguồn (`sourceWriteLocked=true`, fencing epoch mới lớn hơn `previousWriteEpoch`, ghi lại `sourceConsistentLsn`), đối soát delta rồi diễn tập 2 chiều trên hàng đợi riêng biệt theo 17. Chèn lượt đang xử lý tại điểm cắt theo TC-17 | Khóa ghi xác nhận thành công bởi `write-gate-owner` và kiểm chéo bởi `independent-verifier`; epoch đơn điệu tăng | **0 thời điểm có hai bên ghi** bị vi phạm, `sourceWriteLocked` bị hạ, fencing epoch lùi, hoặc xuất hiện quyền ghi ngoài epoch hiện hành | `release-commander` ra lệnh rào; `write-gate-owner` thao tác khóa; `independent-verifier` đếm cửa sổ hai bên ghi (phải = 0) |
| `T+1h` (`+1`, mốc trung gian) | Thực thi các kịch bản bắt buộc tại 17/98: Patroni failover `RPO=0`, `amcheck` 0 lỗi, `EXPLAIN` 0 Seq Scan 9 truy vấn nóng, `pg_dump`/`pg_restore` `immutable_unaccent` với search_path rỗng, Spring `vN ↔ v(N-1)` rollback và `pgBackRest` PITR + Tombstone Replay nếu diễn tập hỏng dữ liệu; kiểm M16 trên hai client trong phạm vi diễn tập được duyệt | Mọi bước trước đạt và chưa từng vượt RPO/RTO profile đã chọn | `amcheck` corruption > 0, `revivedDeletedRows > 0`, `duplicateSettledJobs > 0`, `rpoSeconds`/`rtoSeconds` vượt profile, hoặc mất/nhân đôi lượt đã tiếp nhận | `dba-owner` vận hành PG; `independent-verifier` chạy `amcheck`/`EXPLAIN`/D6 độc lập |
| `T+4h` (`+4`, mốc trung gian) | Đối soát D6 toàn phần, kiểm 0 lượt mất/trùng, đối chiếu LSN `targetReplayLsn >= sourceConsistentLsn` trước bất kỳ quyết định mở lại nào | Các kịch bản phục hồi/rollback hoàn tất hoặc đã dừng có kiểm soát | D6 mismatch > 0, LSN đích còn chậm hơn LSN nhất quán nguồn, digest client/server sau rollback không khớp | `independent-verifier` chủ trì đối số |
| `T+7d` (`168`) | Kết thúc cửa sổ quan sát diễn tập, rà soát bằng chứng đã lọc, đánh giá tiêu chí vào Phase 17 tiếp theo, lưu biên bản có chữ ký độc lập thật | 7 ngày không có lỗi chặn chưa giải thích, mọi nhánh `NOT_RUN` đã được chạy hoặc ghi nhận rõ còn mở | Chưa đủ bằng chứng `measured` của các mục bắt buộc, chưa có `independentHumanSignoffPresent` thật, hoặc còn lỗi sai quyền/verdict lệch chưa điều tra | `release-commander` tổng kết; `independent-verifier` ký xác nhận độc lập (bản thật) |

Với mỗi điều kiện dừng trong cổng (`stopConditions`), `ownerRole` bắt buộc thuộc tập `allowedOwnerRoles` của catalog (`release-commander`, `independent-verifier`, `write-gate-owner`, `dba-owner`, `qa-lead`, `security-owner`, `api-owner`) nên không tồn tại điều kiện dừng "không ai chịu trách nhiệm".

## 6. Cây quyết định rollback đồng bộ M16 và Phase 18

### 6.1. Ranh giới quan trọng: Node/Mongo không phải đích quay lại ghi sau `T0` thật

ADR 0015 ([ADR 0015](../../adr/0015-spring-pure-postgresql-modular-monolith.md), Decision §1, §4 và phần Reversible trigger) cùng Phase 18 của plan (dòng 2792) quy định rõ:

- Sau khi đã **chuyển ghi thật** sang PostgreSQL 17 HA tại Phase 18 (`T0` production), nếu có P0 thì **không được trỏ quyền ghi ngược về MongoDB/Node**, vì như vậy sẽ bỏ rơi bài nộp đã được nhận trên PostgreSQL sau `T0` và tái tạo split-brain. Hướng rollback chuẩn là **hạ traffic về `Spring v(N-1)` ngay trên cùng cụm PostgreSQL 17 HA** (Flyway giữ Expand trong suốt cửa sổ quay lui, chưa chạy Contract phá hủy trước khi hết `T+7d` và hết cửa sổ rollback).
- Trường hợp **quay lại chủ ghi cũ Node** chỉ đúng trong hai kịch bản giới hạn:
  1. **Diễn tập hai chiều trên hệ staging cô lập của Phase 17** (plan dòng 2734 "Lặp theo chiều ngược" với hai hàng đợi tách biệt trên staging): ở đây chưa có lưu lượng production thật và mọi bản ghi thử đều đối soát được trong phạm vi thử nghiệm sau khi đã rào chặt phía đang ghi (`0` thời điểm hai bên cùng ghi).
  2. **Trước khi chuyển ghi production thật** (chưa có bài nộp thật nào được ghi lên PostgreSQL đích): hoãn diễn tập/cutover và giữ nguyên chủ ghi hiện hành (Node trên môi trường hiện hành) theo đúng "Khi không đạt" của Phase 99 ("Hoãn diễn tập, giữ nguyên chủ ghi hiện hành").

Cây quyết định dưới đây phản ánh đúng sự phân biệt đó (và không tuyên bố đã thực hiện nhánh nào trên hạ tầng thật):

```text
[Bat dau phat hien P0 / su co trong dien tap 17 hoac rollout 18]
    |
    v
(1) commandRole (release-commander) ra lenh DUNG rollout, dong feature flag vN va route chi co tren vN,
    dong bang viec thu thap goi Android moi. KHONG bam mo ghi nong.
    |
    v
(2) Rao quyen ghi co kiem soat: rào nguon dang ghi, kiem writeEpoch (fencing) moi > previousWriteEpoch,
    ghi nhan LSN nhat quan. counterVerifyRole xac nhan doc lap rang tai mot thoi diem khong co 2 ben ghi.
    |
    +-- Co vi pham fencing / 2 ben cung ghi? -- Co --> GIỮ HANG TRANG THAI KHOA GHI, bao dong P0,
    |                                                dieu tra nguon ghi la, CHI reopenWriteRole mo lai
    |                                                sau khi da loai tru writer trai phep.
    v
(3) Phan loai loi:
    |
    +-- A. Loi logic/ung dung/SLA/tuong thich client NHUNG du lieu khong hong (amcheck = 0, D6 chi lech do chua settle)
    |       |
    |       v
    |   Da tung chuyen ghi that len PostgreSQL 17 HA tai T0 production chua?
    |       |
    |       +-- CO (Phase 18 production) --> Ha traffic ve Spring v(N-1) TREN CUNG CUM PostgreSQL 17 HA.
    |       |                                GIU 100% bai nop sau T0 (Flyway Expand-only).
    |       |                                TUYET DOI KHONG tro ghi ve MongoDB / Node.
    |       |
    |       +-- CHUA (dien tap staging co lap o 17 chua co bai nop that) --> Co the dien tap quay chieu ve chu ghi Node
    |                                                                       tren MOI TRUONG THU sau khi da khoa/rào sach
    |                                                                       phia Spring va doi soat delta fixture = 0 lech.
    |
    +-- B. Hoai du lieu / sai lech ben vung (amcheck corruption > 0, audit hash chain loi, du lieu hong xac nhan)
            |
            v
        Co lap Primary khoi luu luong -> pgBackRest PITR TREN CUM TRONG (khong restore de len Primary dang song)
        -> pg_checksums --check + amcheck (0 loi)
        -> Post-PITR Tombstone Replay TU SO TOMBSTONE DOC LAP DANG SONG (khong chi lay bang tombstone trong snapshot da khoi phuc):
           dat lai source_code = NULL tren submission.record_payloads va xu ly tutor tombstones (xem docs data-ownership-erasure)
        -> Kiem so 0 forbidden marker (0 mau da xoa song lai), revivedDeletedRows = 0, duplicateSettledJobs = 0
        -> Phat lai delta da kiem chung (LSN replay >= sourceConsistentLsn) -> counterVerifyRole chay D6 phai = 0 lech
        -> Nguoi thu hai ky E12 / signoffEvidenceRef doc lap (independentHumanSignoffPresent that).
    |
    v
(4) Kiem M16 va dieu kien truoc khi mo quyen ghi (ap dung cho moi nhanh muon mo lai ghi):
    - Web tiep tuc hoc dung luong lich su, khong doi quyen.
    - Android giu ban nhap trong Room khi vao che do bao tri va noi lai khong mat nhap; moi client tu floor version
      deu hien dung man hinh trang thai bao tri (compatibilityMatrix + legacyClientFloorVersion dat).
    - Moi client tu floor version khong gap 404 route chi co tren ban moi; alias loi <= nguong api-compatibility-policy.
    - Readiness /system/ready?strict=1 trung thuc (khong chi process song la 200), 0 lease mo coi qua TTL lease,
      D6 snapshot sach.
    |
    +-- Moi dieu kien (4) da sach VA co xac nhan cua counterVerifyRole?
            |
            +-- CHUA / bat ky P0 con lai -> GIU khoa ghi, client o man hinh bao tri, Android giu nhap Room (M16).
            |                            reopenWriteRole TUYET DOI khong duoc bam mo ghi.
            |
            +-- DA SACH + lenh cua commandRole -> CHI reopenWriteRole (write-gate-owner) duoc bam MO LAI QUYEN GHI
                                               (mo doc truoc, quan sat canary tu 0% roi moi mo ghi theo nhom).
```

Tóm lại phân quyền bấm nút sau khi đã rào:

- Ai **ra lệnh rào / dừng**: `commandRole` (`release-commander`).
- Ai **kiểm số độc lập** (`amcheck`, `EXPLAIN`, LSN, D6, đếm lượt thiếu/trùng): `counterVerifyRole` (`independent-verifier`) — báo cáo số liệu sạch nhưng không có quyền mở ghi.
- Ai **bấm mở lại quyền ghi**: **chỉ** `reopenWriteRole` (`write-gate-owner`), và bắt buộc sau khi cây quyết định bước (4) đã xanh cùng chữ ký kiểm chứng độc lập. Cổng kiểm bằng `new Set([commandRole, counterVerifyRole, reopenWriteRole]).size === 3` nên ba trách nhiệm này không thể rơi vào cùng một người/vai trò trên hồ sơ được chấp nhận.

## 7. Phạm vi `NOT_RUN` và trạng thái checklist Phase 99

Tất cả các mục sau đây ở trạng thái **`NOT_RUN`** trong lần bàn giao này:

- **Diễn tập trên staging thật** và bất kỳ cuộc diễn tập chuyển hệ hai chiều nào trên hệ chạy thật. Cổng TC-99 cũng cấm chuyển lưu lượng thật (`trafficSwitchAuthorized` luôn `false`).
- **Patroni 3-node Linux HA thật** (`kill -9` Primary, đo `RPO=0`, `OJ-DRILL-01`), bao gồm đo mất dữ liệu commit thật bằng số byte/thời gian trên etcd/DCS thật.
- **pgBackRest PITR vật lý thật** lên cụm PostgreSQL 17 trống + `pg_checksums --check` + **Post-PITR Tombstone Replay thật** (`OJ-DRILL-06`), kiểm chứng bằng sổ tombstone sống ngoài hệ thống backup.
- **`amcheck` thật** trên toàn bộ B-Tree index của cụm PostgreSQL 17 sau backfill/failover/restore.
- **`EXPLAIN (ANALYZE, BUFFERS)` thật cho 9 truy vấn nóng** trên DB PostgreSQL 17 có ≥ 20.000 bản ghi của ứng dụng Spring. Trong session này chúng tôi **không chạy** Gradle hay kiểm thử trực tiếp trên cây Spring backend (chưa commit, thuộc session song song, ngoài phạm vi whitelist và an toàn).
- **`pg_dump` / `pg_restore` thật** trên PostgreSQL 17 để nghiệm thu `immutable_unaccent` dưới `SET search_path` rỗng, và diễn tập rollback hai chiều **`Spring vN ↔ Spring v(N-1)` thật** trên cùng cụm PG 17 HA.
- **Người thật ký xác nhận độc lập** (`independentHumanSignoffPresent = true` cùng `signoffEvidenceRef` của biên bản thật). Mọi giá trị `true` của trường này trong tài liệu này đều chỉ xuất hiện trên hồ sơ `synthetic-fixture`.
- Kiểm M16 trên **thiết bị Android thật** (không dùng emulator/adb trong brief này).

Đề xuất tick trong checklist Phase 99 (agent này **không** sửa `phase-99-cutover-verification.md`, `plan.md` hay file tracked nào; phần cập nhật checkbox thuộc quyền session điều phối):

| Mục trong checklist Phase 99 | Đề xuất | Ghi chú phạm vi chính xác |
|---|---|---|
| "Đóng băng bảng tương thích web, Android, Spring vN/v(N-1), PostgreSQL 17 HA (0% MongoDB) và worker. Phân người ra lệnh dừng, người kiểm số (`amcheck`, `EXPLAIN`, D6) và người mở lại quyền ghi." | **Giữ mở** phần đóng băng artifact thật; có thể ghi chú phần cấu trúc và phân quyền vai trò đã đạt trong mô hình | Cổng đã kiểm cấu trúc 5 nhóm `web/android/spring/node/workers` và tách bạch 3 vai trò; nhưng digest `measured` và build thật trên staging chưa đóng băng (`NOT_RUN`) |
| "Kiểm tra từ chối khởi động diễn tập khi thiếu khóa ngăn ghi, số liệu không đồng nhất hoặc client cũ không xử lý được trạng thái bảo trì." | **Có thể tick ở phạm vi chính sách với hồ sơ giả** (ghi rõ offline `synthetic-fixture`) | TC-99 yêu cầu thử chính sách với hồ sơ giả: bỏ khóa ghi, lệch digest/LSN, client cũ không hỗ trợ bảo trì đều `NO_GO` và dừng trước thao tác 0 của 17 (`executedSteps.length === 0`) |
| "Đủ hồ sơ để bắt đầu diễn tập 17, không có thay đổi lưu lượng thật. Mỗi điều kiện dừng có người chịu trách nhiệm." | **Giữ mở** phần "Đủ hồ sơ để bắt đầu diễn tập 17" thật | Hồ sơ quan sát repo hôm nay là `NO_GO` (thiếu 8 mục bằng chứng `measured` và chữ ký người thật). Phần "không có thay đổi lưu lượng thật" đã giữ đúng (và cổng chặn nếu bật `trafficSwitchAuthorized`); mọi stop condition đã có `ownerRole` hợp lệ |
| Kiểm tra bàn giao: "Đối chiếu phiên bản client, schema, digest và khả năng quay lại. Thử chính sách cho phép bắt đầu với hồ sơ giả, không chuyển lưu lượng thật." | **Có thể tick phạm vi hồ sơ giả** (ghi rõ chưa thay thế diễn tập thật ở 17) | Hồ sơ giả 12/12 cho `GO_FOR_REHEARSAL` trong `synthetic-rehearsal` và cho chạy `steps` khi cố ý go; hồ sơ thật quan sát được từ chối |
| "TC-99 · Bỏ khóa ghi, thay digest và loại hướng dẫn bảo trì client cũ từng lần. Cả 3 phải dừng trước thao tác đầu tiên của 17." | **Có thể tick** (kèm ghi chú bằng chứng chạy trên module cổng mô hình offline, `node --test` pass 0 fail/0 skip) | Cả 3 phép bắt buộc + biến thể thứ 4 (`supportsMaintenanceMode=false` trong khi flag `true`) đều dừng trước `steps[0]` với `executedSteps.length === 0` |
| "Bàn giao bằng chứng — Phiếu cho phép diễn tập hoặc hoãn có lý do, phân người ra lệnh và người xác nhận độc lập." | **Có thể tick phần phiếu hoãn có lý do trên trạng thái repo hiện nay**; **giữ mở** phiếu cho phép diễn tập thật có ký duyệt người thật | Cổng đã phát phiếu `NO_GO` với `failedChecks`/`notRunChecks` và mã lý do cụ thể cho hồ sơ thật hôm nay, cùng phiếu GO mẫu gắn nhãn `synthetic-fixture` |

## 8. Lệnh kiểm chứng ngoại tuyến

Các lệnh kiểm chạy từ gốc repo `D:\CodeNavi` (exit code và số test pass/fail/skip cụ thể ghi trong báo cáo bàn giao của agent):

- `node --test tests/infra/observability-tc96.test.mjs tests/infra/cutover-verification-tc99.test.mjs`
- `node --test tests/infra/folder-layout.test.mjs`
- `node infra/scripts/gates/boundaries.mjs`
- `node infra/scripts/gates/check-doc-links.mjs docs/observability-tc96.md docs/cutover-verification-tc99.md`
