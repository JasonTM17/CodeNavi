<!-- layout: historical -->

# Giới hạn CPU, RAM, thời gian và dung lượng đầu ra trên container Linux cục bộ (Phase 45 / TC-45)

Trạng thái: **PASS trong phạm vi `LOCAL_DOCKER_DESKTOP_LINUX_CONTAINER_CGROUP_LIMITS`** — bốn giới hạn được cưỡng chế thật trên workload tổng hợp chạy trong container Linux cục bộ (Docker Desktop, cgroup v2), job đối chứng chạy đồng thời không bị ảnh hưởng, dọn sạch 0 container/0 network còn sót. Kết quả này **không** chứng nhận go-judge trên VM Linux chuyên dụng, microVM hay môi trường production; xem mục phạm vi chưa chạy bên dưới.

Tài liệu liên quan: [isolation-profiles-tc45.md](isolation-profiles-tc45.md), [ADR 0016](../../adr/0016-go-runner-isolation-profiles-and-judge-protocol.md).

## 1. Ảnh container, cờ cô lập và cơ chế đo

| Thành phần | Giá trị đo/cấu hình |
|---|---|
| Ảnh | `python:3.12-slim`, digest `sha256:df5f432ededef71dda688441d1e57f631b2427541ac6cce5cf65da41745d3f76`, nền tảng `linux/amd64` |
| Runtime | Docker Desktop Linux containers, cgroup v2 (`docker info`: `OSType=linux`, `CgroupVersion=2`) |
| Cờ cô lập chung | `--network none --cap-drop ALL --read-only --tmpfs /tmp:rw,size=16m` |
| Cờ tài nguyên | `--cpus`, `--memory`, `--memory-swap`, `--pids-limit` theo từng ca (bảng dưới) |
| Cổng công bố | Không publish cổng nào (`publishedPortCount = 0`), không dùng cổng `8888` |
| Vòng đời container | Tạo container có tên riêng dưới tiền tố `codenavi-tc45lim-`, không dùng `--rm`; `docker start` → `docker wait` → `docker inspect`/`docker logs` → `docker rm -f <ID>` chính xác trong `finally` |
| Lưu bằng chứng | `infra/release/isolation-limits-phase45-audit.mjs` ghi `infra/release/isolation-limits-phase45-evidence-v1.json` (JSON LF, không đường dẫn host, không ms tường, không cổng, không dấu thời gian) |

Mã kiểm thử là workload tổng hợp vô hại của chính dự án (vòng lặp CPU, cấp phát bộ nhớ, ngủ, ghi tệp), không phải mã người học.

## 2. Kết quả bốn giới hạn và các ca đối chứng

| Giới hạn | Container bị giới hạn (cờ + workload) | Quan sát thật | Đối chứng cùng giới hạn | Kết luận |
|---|---|---|---|---|
| **CPU** | `--cpus=1 --memory=128m --memory-swap=128m --pids-limit=64`; đọc `cpu.max` = `100000 100000` (quota 100000 µs / period 100000 µs); 1 luồng bận 1200 ms CPU rồi 2 tiến trình bận trong cửa sổ 2000 ms | `cpu.stat`: `nr_throttled > 0` và `throttled_usec > 0` (`singleThreadNrThrottledPositive=true`, `singleThreadThrottledUsecPositive=true`); tổng CPU 2 tiến trình trong 2000 ms ≤ 2400000 µs (trần một nhân, `twoProcessCpuUsageWithinOneCoreBudget=true`); exit 0 | `--cpus=2`: `cpu.max` = `200000 100000`; cùng workload 1 luồng không bị throttle (`nr_throttled=0`, `throttled_usec=0`), 2 tiến trình vượt mốc một nhân ≥ 2800000 µs (`twoProcessCpuUsageAboveOneCoreBudget=true`); exit 0 | `cpuLimit.enforced=true`, `cpuControl.multiCoreThroughputObserved=true` |
| **RAM** | `--memory=64m --memory-swap=64m --pids-limit=64` (cgroup `memory.max=67108864` byte); Python cấp phát và chạm trang 96 MiB = 100663296 byte | Kernel OOM kill: `OOMKilled=true`, exit 137, `oomKillObserved=true`, không in dấu sống sót (`survivedMarkerPresent=false`) | Cùng `--memory=64m --memory-swap=64m`; cấp phát và chạm trang 32 MiB = 33554432 byte; in đúng `RAM_CONTROL_OK 33554432`, `OOMKilled=false`, exit 0 | `memoryLimit.enforced=true`, `memoryControl.succeeded=true` |
| **Thời gian** | `docker kill --signal=SIGKILL` theo hạn chót cố định 1000 ms của orchestrator; workload `sleep 30` | Bị giết đúng hạn (`deadlineFired=true`, `killSucceeded=true`), exit 137 (`128+9`), `OOMKilled=false`, trạng thái `exited`, `runningAfterExit=false` | Hạn chót 5000 ms; workload `sleep 0.2` tự kết thúc trước hạn (`deadlineFired=false`, `killedByDeadline=false`), exit 0 | `timeLimit.enforced=true`, `timeControl.completedBeforeDeadline=true` |
| **Dung lượng đầu ra** | Giới hạn trong container bằng `ulimit -f 16` (16 khối 512 byte = 8192 byte, `RLIMIT_FSIZE`); `head -c 65536 /dev/zero > /tmp/out.bin` | Nhận `SIGXFSZ`, exit 153 (`128+25`), tệp bị cắt đúng 8192 byte (`bytesWritten=8192`, `cappedAtLimit=true`) | Cùng `ulimit -f 16`; `head -c 4096 /dev/zero > /tmp/out.bin`; exit 0, tệp đúng 4096 byte (`exactBytes=true`) | `outputLimit.enforced=true`, `outputControl.succeeded=true` |

Ghi chú về số đo CPU: giá trị đếm thô `nr_throttled`, `throttled_usec`, `usage_usec` thay đổi theo từng lần chạy nên bằng chứng chuẩn chỉ ghi cấu hình cố định (quota/period/cửa sổ/ngưỡng), mã thoát, byte chính xác và các boolean suy ra từ số đo thật (`nr_throttled > 0`, `throttled_usec > 0`, tổng CPU ≤ trần một nhân, đối chứng ≥ mốc nhiều nhân). Nhờ vậy lần chạy lại `runAudit()` so khớp `assert.deepStrictEqual` với JSON đã commit mà không phụ thuộc thời gian tường.

## 3. Job đối chứng chạy đồng thời

Container đối chứng được tạo và khởi động **trước** bốn ca giới hạn, không có mount chung (`sharedMountWithLimitContainers=false`), chỉ được `docker wait` **sau khi cả bốn ca giới hạn kết thúc** (`startedBeforeLimitContainers=true`, `runningWhenLimitPhaseStarted=true`, `waitedOnlyAfterLimitTestsCompleted=true`):

- Cờ: `--cpus=2 --memory=128m --memory-swap=128m --pids-limit=64 --network none --cap-drop ALL --read-only --tmpfs /tmp:rw,size=16m`.
- Workload: ngủ 2000 ms, tính tổng bình phương `range(200000)` = `2666646666700000`, ghi tệp `/tmp/control.bin` 4096 byte tất định, đọc lại và in `CONTROL_OK 4096 511917 2666646666700000 5ab775379b00e0ca28b6ee8c0b71b2e54307875de77c156356740d946a181be6`.
- Quan sát: exit 0, `OOMKilled=false`, đúng 4096 byte, tổng byte 511917, đúng SHA-256, dòng stdout khớp tuyệt đối (`stdoutExactMatch=true`), `controlJob.unaffected=true`, `summary.controlJobUnaffected=true`.

## 4. Dọn dẹp và bằng chứng tổng hợp

- 9 container do bài kiểm tạo (4 ca giới hạn, 4 ca đối chứng cùng giới hạn và 1 job đối chứng đồng thời) đều được xóa bằng `docker rm -f` theo ID chính xác trong `finally`: `containersCreatedCount=9`, `containersRemovedCount=9`.
- Sau khi dọn: `leftoverContainerCount=0`, `leftoverNetworkCount=0`, `cleanupConfirmed=true`; không tạo network riêng, không publish cổng (`publishedPortCount=0`), `forbiddenPort8888Used=false`.
- Tổng hợp: `summary.fourLimitsEnforced=true`, `limitedCasesCount=4`, `limitedCasesEnforcedCount=4`, `controlJobUnaffected=true`, `cpuControlMultiCoreObserved=true`.
- Kiểm thử âm: sửa bất kỳ một trong bốn `enforced` thành `false` làm `fourLimitsEnforced=false` và `limitedCasesEnforcedCount=3`; sửa `controlJob.unaffected=false` làm `controlJobUnaffected=false`; giả lập còn sót container/network hoặc thiếu xóa làm `cleanupConfirmed=false`.

## 5. Lệnh kiểm chứng

```sh
node infra/release/isolation-limits-phase45-audit.mjs
node --test --test-concurrency=1 tests/infra/isolation-limits-phase45.test.mjs
```

Test chạy lại `runAudit()` một lần trong `before`, so khớp `assert.deepStrictEqual` với `infra/release/isolation-limits-phase45-evidence-v1.json`, kiểm cả bốn giới hạn, job đối chứng, kiểm thử âm và dọn dẹp; 7 test pass, 0 fail, 0 skip.

## 6. Phạm vi chưa chạy (`NOT_RUN`)

- `NOT_RUN_EXTERNAL_SANDBOX`: go-judge/seccomp/cgroups v2 trên host hoặc VM Linux chuyên dụng ngoài môi trường local, chạy mã người học thật và kiểm chứng escape sandbox; kết quả container Docker Desktop cục bộ không thay thế chứng nhận này.
- `NOT_RUN`: chi phí khởi động và RAM của VM/Kata/Firecracker trên host thật; không dùng kết quả container để xác nhận microVM.
- `NOT_RUN_SPRING_LIVE`: tích hợp Spring/worker thật với các giới hạn này.
- `NOT_RUN_CI`: chưa có lần chạy GitHub Actions nào cho đợt này.
- `NOT_RUN_HUMAN_STUDY`: chưa có nghiên cứu người dùng.
- `NOT_RUN`: kiểm thử production Mongo hoặc thay đổi hạ tầng production.
