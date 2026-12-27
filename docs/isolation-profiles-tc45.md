# Hồ sơ cô lập máy chấm và cổng attestation host (Phase 45 / TC-45 — phạm vi offline)

Trạng thái: **hồ sơ 8 nhóm giới hạn cứng, kiểm trần budget của envelope và cổng từ chối cấp việc khi host chưa chứng thực đã được chứng minh offline (`PASS`)**, kèm probe tiến trình thật trên host hiện tại cho giới hạn wall-time và lượng output. **Thực thi mã không tin cậy dưới go-judge/seccomp/cgroups v2 trên Linux chuyên dụng vẫn `NOT_RUN_EXTERNAL_SANDBOX`** — không dùng kết quả probe Windows để thay chứng nhận kernel Linux, microVM hay ADR 0016 S4.

## 1. Biên tin cậy bốn vùng và lựa chọn công nghệ (kế thừa [ADR 0016](adr/0016-go-runner-isolation-profiles-and-judge-protocol.md))

```text
[Vùng API / Spring]  --(HTTP/job-v1 envelope qua queue, KHÔNG truy cập docker.sock)-->  [Vùng điều phối worker Go]
       |  chỉ sở hữu admission, quota, idempotency, lease                                 |  chỉ claim job qua HMAC token TTL<=5m, bind workerId+profiles
       v                                                                                 v
[Dữ liệu PostgreSQL 17 HA] <--(ghi kết quả qua port Spring, REVOKE cứng)--  [Host thực thi chuyên dụng (VM Linux riêng)]
                                                                             |-- go-judge không privileged, cgroups v2 + seccomp filter + no-new-privs
                                                                             |-- SQL qua restricted unix-socket proxy (không mount docker.sock)
```

- **Tách VM khỏi sandbox tiến trình**: host thực thi là **VM Linux chuyên dụng** tách khỏi API, PostgreSQL và Mongo (trong giai đoạn chuyển đổi); bên trong VM, từng lượt chạy mã không tin cậy là một **tiến trình go-judge** có seccomp filter, cgroups v2 (`cpu`, `memory`, `pids` controller) và rootfs chỉ đọc + `tmpfs` giới hạn byte.
- **Tuyệt đối không tin nonce hay driver in-process là ranh giới an ninh** (`JUDGING-003`): bộ driver Patterns chạy trong cùng tiến trình với nonce chỉ dùng cho chẩn đoán cục bộ (`diagnostic-only`). Hồ sơ `patterns-out-of-process-sandbox` bắt buộc `judgeInProcessAllowed: false` và cổng attestation từ chối host khai `inProcessDriverOnly: true` bằng lý do `JUDGING-003-inprocess-nonce-driver-is-not-sandbox`.

### So sánh lựa chọn máy ảo / sandbox (số khởi động & RAM dưới đây là ước lượng thiết kế từ tài liệu công nghệ phổ biến, `NOT_MEASURED_LOCALLY` — không phải số đo của dự án)

| Phương án | Khởi động lạnh (ước lượng, chưa đo local) | Chi phí RAM thêm mỗi phiên (ước lượng) | Chi phí vận hành | Sức mạnh ranh giới & phạm vi dùng |
|---|---|---|---|---|
| **Process sandbox go-judge trên VM Linux riêng** (lựa chọn ADR 0016) | ~50–200 ms (fork/exec + namespace/cgroup setup, warm image) | Rất thấp (~10–30 MB mức hạ tầng go-judge/cgroup + RAM của chương trình) | Trung bình: cần host Linux chuyên dụng, kernel hỗ trợ cgroup v2/seccomp/user namespace, cập nhật go-judge pin digest | Rất tốt cho chấm code cạnh tranh khi cấu hình đúng unprivileged + seccomp + `network: none` + cgroups v2; **chưa được chứng nhận escape trên host thật** (`JUDGE-001` NOT_RUN) |
| **Kata Containers** (microVM nhẹ cho container) | ~300 ms – 1.5 s (boot guest kernel tối giản) | ~50–128 MB overhead guest kernel mỗi VM/container | Cao hơn: cần KVM/VirtioFS quản trị, tích hợp containerd/runsc phụ thuộc | Mạnh hơn process namespace nhờ kernel guest riêng; phù hợp nâng cấp nếu threat model đòi tách kernel giữa các lượt chạy |
| **Firecracker microVM** | ~125 ms – 500 ms (MVP microVM boot) | ~5 MB mức VMM overhead + guest kernel memory footprint (~20–128 MB tùy rootfs/kernel) | Cao nhất: quản lý vòng đờI VM, snapshot/restore pool, virtio-fs/network policy, host KVM | Ranh giới phần cứng ảo hóa (VT-x/AMD-V) mạnh nhất cho multi-tenant chưa tin cậy; **cấm lấy kết quả chạy container để xác nhận microVM** — cổng attestation kiểm `isolationClass` khớp tuyệt đối nên báo cáo container không bao giờ chứng minh Firecracker |

Dấu hiệu đảo quyết định (revisit trigger): chỉ cân nhắc chuyển từ go-judge VM sang Kata/Firecracker khi có bằng chứng thực nghiệm escape seccomp/cgroup trên kernel mục tiêu chưa vá được, hoặc mô hình đe dọa yêu cầu kernel-per-attempt mạnh hơn — khi đó phải đo lại p95 thờI gian khởi tạo thật, tổng RAM host và ngân sách slot trước khi đổi ADR 0016.

## 2. Tám nhóm giới hạn cứng + `tmpfsSizeBytes`

Hồ sơ máy đọc được nằm tại `packages/contracts/judging/isolation-profiles-v1.json` (schema JSON 2020-12 đi kèm `isolation-profiles-v1.schema.json`), dùng đúng tên trường `limits` của `job-v1.schema.json`:

1. `cpuQuotaMs` — ngân sách CPU tính bằng ms (giá trị nguyên dương hữu hạn).
2. `wallMs` — hạn thờI gian thực monotonic (bắt buộc `wallMs >= cpuQuotaMs`).
3. `memoryLimitBytes` — trần bộ nhớ cứng của cgroup (tính cả trang tmpfs tính vào cgroup).
4. `pidsLimit` — trần số tiến trình/task (`1..4096`).
5. `fsizeBytes` — trần kích thước một tệp đầu ra (`>= 1024` byte; lượng stdout/stderr gộp còn được worker reader chặn thêm).
6. `nofile` — trần số file descriptor (`16..65536`).
7. `network: 'none'` — const `'none'` (không chấp nhận `bridge`/`host`/`null`). Với SQL, kênh điều khiển tới slot đi qua **restricted unix-socket socket-proxy** nên namespace chạy truy vấn vẫn giữ `network: 'none'` mà không cần TCP bridge ra ngoài.
8. `readonlyRootfs: true` — rootfs chỉ đọc bắt buộc; trường bổ sung đi kèm bắt buộc **`tmpfsSizeBytes`** (`>= 1 MiB` và **chặt chẽ nhỏ hơn** `memoryLimitBytes`).

Catalog có **4 profile** phủ hết **6 execution mode** hiện hành của `contracts.EXECUTION_MODES`:

| `profileId` | Modes | Runtimes | `isolationClass` |
|---|---|---|---|
| `code-unprivileged-sandbox` | `stdin_stdout`, `function`, `class_sequence` | `cpp, python, java, javascript` | `go-judge-seccomp-cgroupv2-vm` |
| `patterns-out-of-process-sandbox` | `design_pattern` | `cpp, python, java, javascript` | `go-judge-seccomp-cgroupv2-vm` (`judgeInProcessAllowed: false`) |
| `sql-single-use-socketproxy` | `sql_query` | `postgresql, mysql` | `rootless-slot-socketproxy-no-docker-sock` |
| `sysdesign-deterministic-sim` | `system_design` | `sysdesign_sim` | `deterministic-sim-in-worker` (chỉ hợp lệ cho simulator xác định đóng kín, không dùng cho mã compile ngườI học) |

Profile chỉ chứa 7 runtime đã chứng nhận (`c` C17 và `rust` bị từ chối bởi `validateIsolationProfile`). Trần budget trong envelope `job-v1` không bao giờ được lớn hơn trần profile (`assertJobLimitsWithinProfile` — từ chối rõ lý do, **không âm thầm clamp ngược rồi chạy khác yêu cầu**).

## 3. Cổng từ chối cấp việc khi profile chưa chứng thực trên host

`infra/release/profile-attestation.mjs` triển khai `attestHostForProfile` **fail-closed** (mọi trường chứng minh bắt buộc thiếu đều bị từ chối, không có mặc định cho phép):

- **Vòng đờI attestation**: `attestedAtMs <= nowMs < expiresAtMs` và TTL attestation `<= 15` phút (`ATTESTATION_MAX_TTL_MS`), chống dùng lại giấy chứng nhận hết hạn hoặc dấu thờI gian tương lai. Đồng hồ `nowMs` được truyền tường minh để kiểm thử xác định.
- **Image pin digest**: `expectedImageDigest` và `host.imageDigest` đều phải là `sha256:<64hex>` thường và **bằng nhau từng ký tự** (tag `latest` bị loại).
- **Khớp `isolationClass` tuyệt đối**: báo cáo chạy container (`go-judge-seccomp-cgroupv2-vm`) trình lên cho profile `firecracker-microvm` bị từ chối `isolation-class-mismatch` — thực thi quy tắc "Không dùng kết quả chạy container để xác nhận microVM".
- **Đủ điều kiện host**: seccomp ở chế độ `filter` và enforced, cgroups v2 kèm đủ controller `cpu`, `memory`, `pids`, `noNewPrivs: true`, `privileged: false`, không `cgroup: host` namespace, không mount `/sys/fs/cgroup` ở `rw`, không mount `docker.sock`, đã kiểm chứng cô lập mạng (`networkIsolationVerified: true`) và rootfs chỉ đọc (`readonlyRootfsVerified: true`), riêng SQL đòi thêm `socketProxyPolicyEnforced: true`.

### Đối chiếu trực tiếp `infra/docker/compose.yaml` hiện hành (test đọc file thật, không sửa file)

Test đọc block YAML của hai service trong `infra/docker/compose.yaml` và chứng minh cổng **từ chối cả hai** cho mục tiêu unprivileged chưa được vá:

| Service | Dòng hiện trạng trong compose | Lý do bị từ chối |
|---|---|---|
| `sandbox` | `:130–132` — `privileged: true`, `cgroup: host`, mount `"/sys/fs/cgroup:/sys/fs/cgroup:rw"` | `compose-privileged-true`, `compose-cgroup-host`, `compose-cgroup-rw-mount` |
| `sql-worker` | `:143` `group_add` nhóm docker socket và `:156` mount `/var/run/docker.sock:/var/run/docker.sock` | `compose-docker-socket-group-add`, `compose-docker-socket-mount` |

Lưu ý tích cực: `sql-worker` đã có sẵn các cờ tốt ở `:162–167` (`read_only: true`, `tmpfs` `/tmp` giới hạn, `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]`, `pids_limit: 128`, `mem_limit: 1g`), nhưng quyền truy cập `docker.sock` tương đương root trên host daemon khiến các lớp phòng thủ container đó **không đủ**. File `compose.yaml` không bị sửa trong đợt này vì việc vá hạ tầng chạy thuộc Phase 04/16 cùng nhánh Linux thật; cấu hình remediated đầu vào tương ứng đã được test chứng minh qua được cổng khi đầy đủ attestation.

## 4. Bốn ca giới hạn và job đối chứng

### Đã đo thật trên host hiện tại (`measured-host-process-probe`, Windows)

Test chạy tiến trình con Node thật (mã tổng hợp vô hại của chính test, không phải mã ngườI học):

1. **Wall-time**: tiến trình sleeper bị tiến trình cha giết sau `wallMs=300` ms (`killedByWall=true`, exit code khác 0, kết thúc trước ngưỡng an toàn 5 giây), trong khi lệnh điều khiển cùng hạn 5 giây chạy xong tự nhiên exit 0 và in đủ 7 byte `ok-wall`.
2. **Output (`fsizeBytes` mô phỏng bởi bộ đếm byte cha)**: tiến trình ghi 512 KiB bị cha dừng ngay sau khi vượt trần 16 KiB (`receivedBytes > 16384` và `< 524288`, `killedByOutput=true`), trong khi tiến trình điều khiển ghi 1 KiB không bị cắt, exit 0, đủ `1024` byte. Tất cả tiến trình con đều nhận sự kiện `close` (không rò tiến trình nền).

Hai probe này chứng minh logic bộ giám sát (watchdog wall clock và bộ đếm byte) hoạt động đúng và không làm hại job đối chứng; **chúng không thay thế `RLIMIT_FSIZE` kernel hay cgroup**.

### Kiểm mô hình tổng hợp (`synthetic-modeled`, ghi nhãn rõ không phải đo kernel)

Mô hình 4 ca `cpu-spin` (`cpuMs > cpuQuotaMs` → `TLE`), `memory-bomb` (`allocatedBytes > memoryLimitBytes` → `MLE`), `wall-sleep` (`elapsedMs > wallMs` → `TLE`), `output-flood` (`writtenBytes > fsizeBytes` → `OLE`) đều bị giới hạn đúng với verdict không-SE (không phải lỗi hạ tầng làm hỏng kết quả bài bình thường), còn job điều khiển nằm trong cả 4 trần giữ `AC` (`controlUnaffected=true`).

## 5. Lệnh kiểm chứng

```sh
node --test tests/infra/isolation-profiles-tc45.test.mjs tests/contracts/job-v1-contract.test.mjs
```

## 6. Phạm vi chưa chạy (`NOT_RUN`)

- **go-judge trên host Linux thật** chạy mã learner có ý đồ vượt trần CPU/RAM/tiến trình (fork bomb dưới `pidsLimit` thật, `RLIMIT_FSIZE` kernel thật) và kiểm chứng escape seccomp/cgroups (`JUDGE-001` / `S4`) — `NOT_RUN_EXTERNAL_SANDBOX`.
- **Attestation host thật** từ agent trên VM chuyên dụng và chữ ký attestation do Spring kiểm — mới kiểm hợp đồng và logic cổng từ chối bằng đối tượng attestation kiểm thử, chưa có chữ ký khóa dịch vụ thật.
- **Kata và Firecracker** cold-start/RAM: chưa triển khai chạy trên host nào (`NOT_RUN_EXTERNAL_SANDBOX`); các con số ở bảng 1 là ước lượng tài liệu, không dùng để nghiệm thu số đo.
- Vá `infra/docker/compose.yaml` (`sandbox` bỏ `privileged`/`cgroup: host` và `sql-worker` chuyển sang socket-proxy thay `docker.sock`) và chạy lại stack compose thật — phụ thuộc Phase 04/16 trên Linux.
