<!-- layout: historical -->

# Sẵn sàng phát hành Phase 08 — khóa digest, khôi phục ngoài nguồn, mở đọc trước khi thử ghi

Tài liệu này tổng hợp bằng chứng đo được của audit Phase 08 cho hạng mục kiểm tra bàn giao: **khóa digest, khôi phục ngoài môi trường nguồn, mở đọc có kiểm tra trước khi thử ghi trên vùng đích riêng**. Toàn bộ số liệu lấy trực tiếp từ `infra/release/production-readiness-phase08-evidence-v1.json`, sinh bởi `infra/release/production-readiness-phase08-audit.mjs` và được khóa bởi `tests/infra/production-readiness-phase08.test.mjs`.

## 1. Phạm vi, nhãn và giới hạn

- **Nhãn phạm vi bắt buộc:** `LOCAL_TEMP_FILESYSTEM_RESTORE_OUTSIDE_REPO_SYNTHETIC_FIXTURE`.
- **Nội dung đo:** diễn tập hệ thống tệp cục bộ trên bốn thư mục tạm riêng biệt tạo bằng `os.tmpdir()`, nằm ngoài kho mã và được xóa trong `finally` (`count = 4`, `allOutsideRepo = true`, `allDistinct = true`, `createdUnderSystemTempDir = true`, `allRemovedAfterFinally = true`).
- **Dữ liệu thử:** 5 tệp JSON tổng hợp hoàn toàn (không mật khẩu, không bí mật, không dữ liệu cá nhân thật), tổng **862 byte**; cộng `manifest.json` 1038 byte thành thư mục đích 6 tệp / **1900 byte**.
- **Không dùng:** cơ sở dữ liệu thật, Docker, mạng/socket, git mutation, `.env*`, `plans/`, `.git` hay bất kỳ tệp nào đang dirty trong cây làm việc.
- **Tái sử dụng mẫu đã cam kết (không sửa):** mẫu khóa digest/sha256 của `infra/release/candidate-dossier.mjs` và luồng prepare/verify của `infra/scripts/ops/restore-acceptance.mjs` cùng `infra/scripts/lib/restore-fixture.mjs`. Kịch bản HTTP `restore-acceptance.mjs prepare/verify` cần origin `createApp` đang chạy và biến môi trường mật khẩu quản trị nên **không chạy** trong diễn tập tệp tổng hợp này; không giả lập biến môi trường.

### Bảng giới hạn `NOT_RUN` / người

| Hạng mục | Trạng thái | Lý do |
|---|---|---|
| E12 — sao lưu/phục hồi thật ngoài nguồn, pgBackRest/PITR, staging PG17 | `NOT_RUN_STAGING_E12` | Cần staging thật; tài liệu này chỉ chứng minh hệ thống tệp tổng hợp cục bộ |
| E22 — quay lui khi còn lượt chờ và hai phiên bản cùng hoạt động | `NOT_RUN_E22` | Cần staging/dịch vụ thật hai phiên bản |
| Phase 98 — PITR PostgreSQL 17 thật | `NOT_RUN_PHASE_98` | Không chạy Docker/PG17 trong audit này |
| Chữ ký chủ sở hữu G7 và biên bản bắt đầu/kết thúc | `PENDING_HUMAN` | Cần người xác nhận thật |
| Spring live | `NOT_RUN_SPRING_LIVE` | Không có tiến trình Spring thật |
| Sandbox Linux bên ngoài | `NOT_RUN_EXTERNAL_SANDBOX` | Chỉ chạy trên máy cục bộ |
| GitHub Actions CI | `NOT_RUN_CI` | Chỉ chạy cục bộ, chưa có lượt CI |
| Nghiên cứu người dùng | `NOT_RUN_HUMAN_STUDY` | Ngoài phạm vi kỹ thuật |
| pgBackRest/PITR/staging PG17 | `NOT_RUN` | Không có trong môi trường cục bộ |
| HTTP prepare/verify của `restore-acceptance.mjs` | `NOT_RUN_REQUIRES_RUNNING_ORIGIN_AND_ADMIN_PASSWORD` | Cần origin chạy và mật khẩu quản trị |

## 2. Khóa digest hồ sơ thử và đối chứng âm

Gói thử tổng hợp gồm 5 tệp JSON tất định (`trial-fixture/problem-defs/01-synthetic-alpha.json` 186 B, `02-synthetic-beta.json` 246 B, `03-synthetic-gamma.json` 204 B, `trial-fixture/records/synthetic-record-001.json` 116 B, `trial-fixture/accounts/synthetic-owner.json` 110 B) và `manifest.json` liệt kê đường dẫn, kích thước, sha256. Hồ sơ thử khóa đồng thời digest manifest, digest từng tệp và digest tự thân của hồ sơ (không tính trường `profileSha256`).

- `manifestSha256`: `5367589f962fc15c5ffea1ce76b38eff7bcddc889378685554b85d9980b3e28e`
- `profileSha256`: `e6804ad17fc09fec815b508f58714cea8800984cc5ae0d245b905154d3de8644`
- Hồ sơ gốc được chấp nhận: **5/5 tệp khớp sha256**, **7 digest đã xác minh** (5 digest tệp + digest manifest + digest hồ sơ), tổng 862 byte, `originalProfileAccepted = true`.

| Đối chứng âm (bản sao, không sửa nguồn gốc) | Trường bị sửa | Kết quả | Lý do từ chối | Trường báo lỗi | Digest đã xác minh trước khi từ chối |
|---|---|---|---|---|---|
| `profileDigestTamperWithoutRehash` | `files[1].sha256` | Từ chối | `profile-digest-mismatch` | `profileSha256` | profile 0, manifest 0, tệp 0 |
| `profileDigestTamperWithRehash` | `files[1].sha256` (tính lại `profileSha256`) | Từ chối | `file-digest-mismatch` | `files[1].sha256` | profile 1, manifest 1, tệp 1 |
| `manifestDigestTamperWithRehash` | `manifestSha256` (tính lại `profileSha256`) | Từ chối | `manifest-digest-mismatch` | `manifestSha256` | profile 1, manifest 0, tệp 0 |
| `manifestByteTamper` | 1 byte trong `manifest.json` | Từ chối | `manifest-digest-mismatch` | `manifestSha256` | profile 1, manifest 0, tệp 0 |
| `fixtureByteTamper` | 1 byte trong `01-synthetic-alpha.json` | Từ chối | `file-digest-mismatch` | `files[0].sha256` | profile 1, manifest 1, tệp 0 |

Mọi đối chứng âm đều `rejected = true`; đường dẫn báo lỗi đúng tệp bị sửa (`02-synthetic-beta.json` cho digest hồ sơ bị sửa, `01-synthetic-alpha.json` cho byte fixture bị sửa).

## 3. Khôi phục ngoài môi trường nguồn

Sao chép 5 tệp khóa và `manifest.json` từ gói nguồn sang thư mục đích tạm riêng, ngoài kho mã và khác thư mục nguồn; sau đó xác minh lại bằng đúng hồ sơ gốc.

| Hạng mục | Nguồn | Đích khôi phục | Kết luận |
|---|---|---|---|
| Thư mục ngoài kho mã | `true` | `true` | Đạt |
| Khác nhau và tách biệt nguồn/đích | — | `sourceAndTargetDistinct = true` | Đạt |
| Số tệp khóa | 5 | 5 | Khớp (`sourceFileCountMatchesTarget = true`) |
| Tổng byte tệp khóa | 862 | 862 | Khớp (`sourceBytesMatchTarget = true`) |
| Tệp khớp sha256 | — | 5/5 | 100% (`hashMatchPercent = 100`) |
| Digest manifest sau khôi phục khớp khóa | — | `true` | Đạt |
| Hồ sơ gốc chấp nhận thư mục đích | — | `true` | Đạt |
| Ảnh chụp nguồn gốc (7 tệp gồm gói + hồ sơ) | `treeDigest = d23bd33d73a648120ef0db27ee43c966f8a486d876f60b63399c3acf48b1a885` | Không đổi | 0 thêm/xóa/đổi nội dung/đổi mtime sau khôi phục và sau mọi pha |
| Cây đích khôi phục (6 tệp, 1900 byte) | — | `treeDigest = 03a2a17af6332aae0e1d3ce3e31ae54e441f2f0717bbfbae2834128a12e878cd` | Khớp ảnh chụp mở đọc và sau thử ghi |

## 4. Mở đọc có kiểm tra trước khi thử ghi trên vùng đích riêng

Thứ tự pha được ghi trong bằng chứng: `digest-lock` → `restore-outside-source` → `read-only-verification` → `separate-write-probe` (`phaseOrder`).

- **Ý nghĩa "vùng đích riêng":** vùng đích riêng là **thư mục bản sao dành riêng cho thử ghi** (`write-probe`), tách biệt hoàn toàn với thư mục đích đã mở đọc (`restore`). Thư mục đích mở đọc chỉ được mở bằng cờ chỉ đọc `r` để đọc byte và xác minh digest; không một lệnh ghi nào được gửi vào đó. Marker tổng hợp `write-probe/marker.json` (`recordId = phase08-write-probe-001`, sha256 `3565ec204a813219f93568c6b7d6c13c0a04c87202f8c50f7dbdd286f1a0a82b`) chỉ được tạo trong thư mục thử ghi riêng và không hiện diện trong thư mục đích mở đọc (`markerAbsentInReadOnlyTarget = true`).

| Pha | Số đo | Kết luận |
|---|---|---|
| Mở đọc thư mục đích khôi phục | Mở chỉ đọc `openFlag = r`: 5 tệp, đọc 862 byte, xác minh 5/5 sha256 | `allHashesMatchLock = true` |
| Không ghi trong pha mở đọc | `writesPerformed = 0`; ảnh chụp trước/sau đều 6 tệp, 1900 byte, cùng `treeDigest = 03a2a17a...`; danh sách tệp, hash nội dung, mtime đều không đổi | `noMutationObserved = true` |
| Thử ghi trên vùng đích riêng | Sao chép 5 tệp khóa sang thư mục thử ghi riêng (khác thư mục đích mở đọc, ngoài kho mã); ghi marker, đọc lại khớp từng byte | `markerWritten = markerExists = markerReadBackMatches = true` |
| Bảo toàn vùng đích đã mở đọc | Sau thử ghi, thư mục đích mở đọc vẫn khớp khóa và ảnh chụp trước/sau giống hệt (6 tệp, 1900 byte, cùng `treeDigest`; mtime, hash, danh sách tệp không đổi) | `readOnlyTargetUnchangedAfterWriteProbe = true` |
| Bảo toàn nguồn gốc | 0 tệp thêm/xóa/đổi/mtime đổi sau mọi pha | `sourceOriginUntouchedThroughAllPhases = true` |

## 5. Kết luận và mục tick đề xuất

- `checksPassed = true` với **16/16 check** đạt; bộ test `tests/infra/production-readiness-phase08.test.mjs` chạy **6/6 PASS, 0 FAIL, 0 SKIPPED** (gồm chạy lại `runAudit()` so khớp byte-identical với JSON bằng chứng đã cam kết, CLI `--out`, đối chứng âm digest hồ sơ/tệp/manifest, thứ tự mở đọc trước thử ghi, bảo toàn nguồn gốc và bộ phát hiện thay đổi ảnh chụp).
- **Đủ điều kiện tick hạng mục kiểm tra bàn giao** "Khóa digest, khôi phục ngoài môi trường nguồn, mở đọc có kiểm tra trước khi thử ghi trên vùng đích riêng" trong phạm vi nhãn `LOCAL_TEMP_FILESYSTEM_RESTORE_OUTSIDE_REPO_SYNTHETIC_FIXTURE`.
- **Không tick** TC-08, G7, E22, R1.1, R1.3/R1.4 hay mục P0 vì các mục này cần E12 thật (sao lưu/phục hồi ngoài nguồn bằng pgBackRest/PITR/staging PG17/Phase 98), E22 thật (quay lui khi còn lượt chờ và hai phiên bản cùng hoạt động), xác nhận G1–G6/G6 và chữ ký người G7.
- Liên quan: [Chính sách tương thích API v1 và TC-22](../../api-compatibility-policy.md), [Diễn tập PITR PostgreSQL 17 TC-98](disaster-recovery-tc98.md).
