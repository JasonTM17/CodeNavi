<!-- layout: historical -->

# Phase 51 mở rộng — Đo process thật cold/warm compile-run-check và diễn tập giết tiến trình worker thật

Tài liệu này bổ sung bằng chứng cho hai mục mở cuối của Phase 51 bằng hai tệp Go **mới hoàn toàn** trong package `internal/recovery` (không sửa bất kỳ file `.go` nào đã có trong package này):

- `workers/go-runner/internal/audit/recovery/real_process_audit.go` (`//go:build audit`) — hàm `RunP51RealProcessAudit` chạy tiến trình hệ điều hành thật.
- `workers/go-runner/internal/audit/recovery/real_process_audit_test.go` (`//go:build audit`) — test `TestPhase51RealProcessDeterministicSummary` xuất JSON tóm tắt cấu trúc xác định.
- `infra/release/worker-recovery-phase51-audit.mjs` và `infra/release/worker-recovery-phase51-evidence-v1.json` — audit Node gọi `go vet` + `go test -race` toàn package `internal/recovery` và chuẩn hóa JSON canonical LF.
- `tests/infra/worker-recovery-phase51.test.mjs` — test `node --test` chạy lại toàn bộ audit trên cây sạch và so `deepStrictEqual` với evidence JSON.

## 1. Nhãn phạm vi và ranh giới `NOT_RUN`

- **Phạm vi đo thật** (`scopeLabel`): `windows-host-real-os-processes-cpp-python-node`.
  - Ba runtime compiler/interpreter thật được dùng trực tiếp qua `PATH`:
    - `cpp`: `g++` thật (`C:\msys64\mingw64\bin\g++.exe` khi chạy tại thời điểm kiểm tra) với cờ cố định `-O1 -std=c++17`.
    - `python`: CPython 3.14 thật với `py_compile` (`-B`, xuất file bytecode `.pyc` vào thư mục tạm ngoài repo qua tham số `cfile` rõ ràng, `PYTHONDONTWRITEBYTECODE=1` — 0 `.pyc` phát sinh trong repo).
    - `javascript`: Node.js thật (`node --check` cho pha kiểm tra cú pháp biên dịch và `node` để chạy).
  - Điểm kiểm chứng (`check`) dùng một tiến trình Python riêng (`python -B checker.py <expected> <actualFile>`) so khớp chuỗi output chính xác với ground-truth tính từ bộ sinh ngẫu nhiên seed cố định.
  - Các tiến trình worker trong diễn tập mất worker cũng là tiến trình OS thật độc lập theo từng ngôn ngữ: file binary C++ `worker.exe` được biên dịch bằng `g++`, tiến trình `python -B worker.py` và tiến trình `node worker.cjs`.
- **Ranh giới `NOT_RUN` và giới hạn diễn giải**:
  - Java runtime trong phép đo process thật đợt này: `NOT_RUN` (chỉ đo 3 runtime `cpp`, `python`, `javascript`; không tính Java vào bằng chứng process thật).
  - Linux go-judge cô lập (cgroups v2/seccomp) và chế tài bộ nhớ CPU/RAM kernel: `NOT_RUN_EXTERNAL_SANDBOX`.
  - Hàng đợi và giám sát lease trên Spring thật: `NOT_RUN`. Điều phối lease/generation ở đây dùng `FakeOrchestrator` sẵn có của repo (bộ điều phối thử độc lập có sở hữu đơn nhất theo lease token, generation, TTL trên đồng hồ monotonic server ảo `ClockHub` và kiểm `contract.ValidateResult` trước khi chốt kết quả); tiến trình worker và lệnh giết tiến trình thì là OS process thật. Phần "Spring sở hữu hàng đợi thật" thuộc Phase 47/06J vẫn mở đúng phạm vi của nó.
  - Cold/warm ở đây có nghĩa **build cache và chế độ chuẩn bị artifact**: `cold` = ghi source mới vào thư mục tạm sạch rồi biên dịch từ source mỗi lượt; `warm` = tái sử dụng artifact đã dựng sẵn một lần trước khi chạy (với C++ là `sol.exe` chạy trực tiếp, Python chạy file `sol.pyc` đã biên dịch sẵn, JavaScript dùng lại script đã kiểm cú pháp — pha compile của warm là bước kiểm tồn tại/kích thước artifact cache và được ghi nhãn `artifact-cache-verify-reuse`). Mỗi lượt `run` và `check` đều spawn tiến trình OS mới — không phải daemon nóng giữ state trong bộ nhớ.

## 2. Kết quả phần A — Cố định config/seed, chia nhóm compile/run/check và cold/warm, đảo thứ tự runtime, cùng tỷ lệ bài

- **Cấu hình và seed cố định**: seed `20261228` cho bộ mẫu giá trị đầu vào và thứ tự xáo nhóm bài; cờ build cố định ghi rõ trong evidence (`buildConfigLabel`).
- **Đảo thứ tự runtime**: pass 0 chạy `cpp -> python -> javascript`, pass 1 chạy thứ tự đảo ngược `javascript -> python -> cpp`. Trường `runtimeOrderMatchesForwardAndReverse = true`.
- **Tỷ lệ bài bằng nhau tuyệt đối**: hai loại bài `sum_mod` (tổng modulo 10^9+7 với chuẩn hóa không âm trên cả ba ngôn ngữ — trong quá trình làm phát hiện và sửa cả lỗi `%` âm của `BigInt` trong JavaScript) và `max_subarray` (Kadane). Mỗi tổ hợp `(runtime, condition)` có đúng **30 mẫu**, gồm **15 `sum_mod` và 15 `max_subarray`** (`ProblemCounts` ghi đúng `{max_subarray: 15, sum_mod: 15}` cho cả 6 nhóm).
- **Tất cả 180 lượt đo đều pass pha thật**: mỗi nhóm ghi `compileExitZeroCount = 30`, `runExitZeroCount = 30`, `checkPassCount = 30` (không ca bỏ qua, không ca lỗi hạ tầng).
- **Bảng thời gian trung bình quan sát được ở một lần chạy thực nghiệm (ms, làm tròn 2 số)** — lưu ý con số ms dao động theo tải máy và không đưa vào JSON canonical để kiểm `deepStrictEqual`; JSON canonical kiểm số mẫu, tỷ lệ bài và hai boolean bất biến:

| Runtime | Điều kiện | Pha compile TB (ms) | Pha run TB (ms) | Pha check TB (ms) | Tổng trung bình (ms) |
| --- | --- | --- | --- | --- | --- |
| `cpp` | cold (biên dịch mới từ source) | 768.89 | 76.35 | 59.90 | **905.14** |
| `cpp` | warm (dùng lại artifact cache) | 0.13 | 18.09 | 57.26 | **75.47** |
| `python` | cold (`py_compile` mới) | 121.89 | 56.34 | 56.70 | **234.93** |
| `python` | warm (chạy `sol.pyc` có sẵn) | 0.13 | 50.33 | 54.13 | **104.59** |
| `javascript` | cold (`node --check` mới) | 57.43 | 71.15 | 55.43 | **184.02** |
| `javascript` | warm (script đã cache) | 0.15 | 67.80 | 56.62 | **124.57** |

Cả 3 runtime đều đạt bất biến `meanColdTotalMsExceedsWarmMeanPerRuntime = true` (trung bình tổng cold lớn hơn hẳn warm nhờ phần biên dịch thật) và `allMeasuredTimingsPositive = true`.

## 3. Kết quả phần B — Giết tiến trình worker OS thật, không đổi điểm và tách mẫu thiếu theo từng ngôn ngữ

Mỗi ngôn ngữ trong ba ngôn ngữ (`cpp`, `python`, `javascript`) có **17 mẫu bài** với tỷ lệ bài cố định theo seed: 6 mẫu victim (mục tiêu giết worker), 4 mẫu `normal_ac`, 2 mẫu `wa` (worker cố ý tính sai giá trị), 2 mẫu `ce` (biên dịch source lỗi cú pháp thật bằng chính `g++` / `py_compile` / `node --check`), 1 mẫu `se` hạ tầng (`GOJUDGE_UNAVAILABLE`) và 2 mẫu thiếu input fixture (`MISSING_INPUT_FIXTURE`).

Trình tự diễn tập thật đã chạy:

1. **Giết 18 tiến trình worker OS thật giữa pha chạy**: 18 job victim được `Claim` và `SlotPool.Acquire` tới 18 worker ID riêng; 18 tiến trình OS worker tương ứng được spawn thật, tự ghi file `claimed-<attemptId>.flag` báo đã nhận việc rồi đi vào vòng lặp chờ dài. Bộ kiểm soát đợi thấy file cờ rồi gọi **`Process.Kill()`** giết thẳng tiến trình OS (không chạy cleanup ở user-space) và chờ `Wait()` thu hồi PID xác nhận tiến trình đã chết hẳn.
2. **Không có tác động điểm từ sự kiện giết worker**: ngay sau 18 lần giết, `orch.Stats()` ghi `SettledCount = 0` và `ScoreAwards = 0` (mọi job bị giết dở đều chưa chốt, 0 verdict WA gán nhầm cho lỗi hạ tầng). Thu hồi slot bằng `SlotPool.ReclaimDeadWorkerSlots` chỉ khi `isAliveFn(workerID)` xác nhận tiến trình OS đã chết — kết quả thu hồi **18/18 slot**.
3. **Hết hạn lease và tái cấp đúng một lần**: đồng hồ monotonic server tiến qua TTL lease (500 ms ảo) → `ReapExpiredLeases` trả đúng **18 job** về hàng chờ với `generation` tăng thêm 1 (`requeueCount = 18`). Sau khi lease hết hạn/cách ly, 18 lần `Heartbeat` với token cũ đều bị từ chối (`postExpiryHeartbeatAccepted = 0`).
4. **Chặn kết quả muộn từ thế hệ cũ**: gửi kết quả giả mạo từ `attemptId`/`generation`/`leaseToken` cũ cho 18 job đã reap → cả **18 bị từ chối** (`staleRejected = 18`, mã lỗi generation/lease stale). Mỗi job victim sau đó được một worker sống sót (`survivor-main`) nhận lại qua tiến trình worker thật mới và chốt **đúng 1 lần** ở `generation` mới (`SettleTransitions == 1`, `victimJobsSettledOnceByNewGeneration = 6/6` cho từng ngôn ngữ, verdict `AC`).
5. **Idempotent khi gửi lặp**: 3 lần gửi lại envelope giống hệt kết quả vừa chốt đều trả `ALREADY_SETTLED_SAME` (`idempotentHits = 3`) và không tạo thêm lần chốt hay thưởng điểm (`idempotentExtraScoreAwards = 0`, `DuplicateSettles = 0`).
6. **Đối chứng điểm với lượt chạy không giết worker**: một lượt đối chứng chạy lại các worker thật trên cùng đầu vào không có sự cố cho ra tổng điểm học viên (`learnerScoreTotalControl`) **bằng tuyệt đối** tổng điểm lượt có 18 lần giết worker (`learnerScoreTotalFault` — mỗi mẫu `AC` tính 10 điểm, mẫu lỗi/mất worker/mẫu thiếu tính 0 điểm trừ). Kết quả ở cả 3 ngôn ngữ: **100 = 100**, `scoreDiffVsNoKillControlCount = 0` cho từng mẫu.

### Bảng báo cáo tách lỗi hạ tầng, lỗi người học và số mẫu thiếu cho từng ngôn ngữ

| Ngôn ngữ | Tổng mẫu kỳ vọng | Đã chốt | `AC` | Lỗi người học (`WA` + `CE`) | Lỗi hạ tầng `SE` (`infraErrorCode`) | **Số mẫu thiếu** | ID mẫu thiếu | Điểm fault vs control |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `cpp` | 17 | 15 | 10 | 4 (2 `WA` + 2 `CE` biên dịch thật) | 1 (`GOJUDGE_UNAVAILABLE`) | **2** | `00000000000000000000002e`, `00000000000000000000002f` | 100 / 100 |
| `python` | 17 | 15 | 10 | 4 (2 `WA` + 2 `CE` biên dịch thật) | 1 (`GOJUDGE_UNAVAILABLE`) | **2** | `000000000000000000000030`, `000000000000000000000031` | 100 / 100 |
| `javascript` | 17 | 15 | 10 | 4 (2 `WA` + 2 `CE` biên dịch thật) | 1 (`GOJUDGE_UNAVAILABLE`) | **2** | `000000000000000000000032`, `000000000000000000000033` | 100 / 100 |

- Với 6 mẫu thiếu, tiến trình worker thật thoát mã `42` và ghi tệp báo `MISSING_INPUT_FIXTURE`; runner **không chốt kết quả** và để job chưa có verdict (không gán `WA`/`SE` giả), nên số mẫu thiếu được đếm đúng và có danh sách ID cụ thể từng mẫu (được kiểm tồn tại đủ 2 ID duy nhất sau khi sắp xếp trong mỗi nhóm; danh sách đầy đủ nằm trong `missingSampleJobIds` của evidence JSON).
- Kế toán tổng toàn hệ sau diễn tập (`orchFinalStats`): `settledCount = 45`, `scoreAwards` (theo nghĩa bộ đếm số lần chốt của `FakeOrchestrator`) = 45, `staleRejected = 18`, `idempotentHits = 3`, `requeueCount = 18`, `lostJobs = 0`, `duplicateSettles = 0`.

## 4. Kết quả kiểm chứng trên cây sạch (`git archive HEAD`)

- `go vet -tags=audit ./internal/recovery/... ./internal/audit/recovery/...`: exit 0.
- `go test -tags=audit -race -count=1 ./internal/recovery/... ./internal/audit/recovery/...`: toàn package **10/10 test top-level pass, 0 fail, 0 skipped, 0 data race** — gồm các test TC-51 sẵn có và 1 test real-process mới (riêng lượt chạy audit tốn khoảng 50–65 giây tùy tải máy do chạy hàng trăm tiến trình compiler/runner thật).
- Test Node `tests/infra/worker-recovery-phase51.test.mjs`: **1/1 pass, 0 skipped**, chạy lại toàn bộ `go vet` + `go test -race` cả package và so `deepStrictEqual` khớp tuyệt đối với `worker-recovery-phase51-evidence-v1.json`.
