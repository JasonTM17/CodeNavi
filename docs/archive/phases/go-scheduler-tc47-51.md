<!-- layout: historical -->

# Phase 47 & Phase 51 — Bằng chứng bộ điều phối slot Go và diễn tập kill OS process

Tài liệu bàn giao cho hai nhóm tiêu chí của roadmap: đo lường và biểu đồ slot theo thời gian (Phase 47) và diễn tập phục hồi khi giết tiến trình worker thật ở cấp hệ điều hành (Phase 51). Mọi số liệu trong trang này lấy từ ảnh chụp đã commit trong evidence JSON; thời gian đồng hồ thật có biến động giữa các lượt chạy nên test kiểm chứng tương thích schema/trường, bất biến và hình học SVG thay vì đòi số liệu thời gian giống từng byte.

- Evidence JSON (canonical, LF, trailing newline): [infra/release/go-scheduler-evidence-v1.json](../../../infra/release/go-scheduler-evidence-v1.json)
- Biểu đồ slot theo thời gian (pure XML SVG): [infra/release/go-scheduler-slot-timeline-v1.svg](../../../infra/release/go-scheduler-slot-timeline-v1.svg)
- Script audit độc lập: [infra/release/go-scheduler-audit.mjs](../../../infra/release/go-scheduler-audit.mjs)
- Test Node: [tests/infra/go-scheduler-tc47-51.test.mjs](../../../tests/infra/go-scheduler-tc47-51.test.mjs)

## 1. Nhãn phạm vi và ranh giới NOT_RUN

| Nhãn | Giá trị | Ý nghĩa |
| --- | --- | --- |
| Phase 47 model | `go-scheduler-simulation` | Chạy code Go thật `runner.NewScheduler`, dispatch loop, weighted semaphore compile/run, lease slot và `Shutdown` drain; phần mô phỏng là thời lượng job, lịch đến tải thi, hệ số worker chậm và điểm tiêm lỗi quarantine cleanup. |
| Phase 51 scope | `local-os-process-kill-drill` | Tiến trình worker con thật chạy trên OS host, bị giết bằng `os.Process.Kill()` thật; lease/settlement authority là `FakeOrchestrator` trong bộ nhớ (stand-in của Spring). |
| Cơ chế kill trên Windows | `os.Process.Kill()` → `TerminateProcess` | Hard kill cấp hệ điều hành tương đương SIGKILL: không chạy user-space cleanup handler hay defer của worker; không phải SIGTERM graceful. |
| Đồng hồ đo wall-clock | `time.Now()` phần monotonic qua `Sub` / `time.Since` | Thời gian cấp lại, thời gian phát hiện chết tiến trình và p50/p95 latency đều đo bằng đồng hồ monotonic thật của Go. |
| Cổng mạng dùng trong drill | `127.0.0.1:63609` (ephemeral từ port 0) | HTTP POST kết quả thật qua TCP loopback trên cổng ngẫu nhiên do OS cấp; không dùng cổng 8888. Control/barrier dùng JSON qua stdin/stdout pipes. |
| Spring live queue / claim / heartbeat register | `NOT_RUN` | Không chạy Spring queue thật, không nối claim/heartbeat tới Spring sống. |
| Spring production cluster | `NOT_RUN` | Không phải cụm production Spring; chỉ dùng `FakeOrchestrator` cục bộ. |
| Linux go-judge sandbox | `NOT_RUN_EXTERNAL_SANDBOX` | Không chạy sandbox go-judge Linux/cgroup/seccomp trên host này. |
| Real multi-language compiler/sandbox runs | `NOT_RUN` | Nhãn ngôn ngữ `cpp`, `python`, `java` là **workload profile mô phỏng** (khối lượng CPU và thời lượng khác nhau) chạy bên trong tiến trình Go helper thật, không phải lượt biên dịch/chạy sandbox bằng compiler/runtime thật của từng ngôn ngữ. |
| Ngân sách RAM tổng toàn host | `NOT_RUN` | Chưa kiểm giới hạn RAM tổng hợp toàn host. |

Ghi chú quan trọng về chế độ chạy test Go: package mới `workers/go-runner/internal/schedaudit` đặt harness trong `TestMain` và chỉ chạy audit khi có biến môi trường `CN_SCHEDAUDIT_RUN=1`. Các lệnh `go test ./...` thông thường chạy `m.Run()` với 0 hàm `Test*` mới nên không làm lệch số đếm test cũ của repo và không sinh tiến trình con ngoài ý muốn. Không sửa file Go có sẵn nào.

## 2. Phase 47 — Mô phỏng hỗn hợp, tải thi, worker chậm, drain và đo lường

Ba instance `runner.Scheduler` thật đại diện 3 worker với trần slot khác nhau và budget compile/run tách biệt:

| Worker | Profile | Slot limit | Compile budget | Run budget | Speed multiplier |
| --- | --- | ---: | ---: | ---: | ---: |
| worker-a | cpu-fast | 4 | 3 | 4 | 1 |
| worker-b | cpu-fast-drain | 4 | 3 | 4 | 1 |
| worker-c | slow-worker | 2 | 1 | 2 | 2 |

Lịch mô phỏng chạy ~1619.18 ms wall time với seed cố định 47: giai đoạn trộn job ngắn/dài, bùng nổ tải thi (110 job gửi dồn ở 5 mode có ModeWeights chống đói), worker chậm (worker-c hệ số 2.0x) tích backlog, hủy job đang chờ và hủy job đang chạy, drain sạch worker-b khi worker-a vẫn nhận việc tiếp, drain timeout trên worker-c và quarantine một slot trên worker-a. Bộ lấy mẫu chu kỳ 4 ms ghi chuỗi `series` (401 mẫu) gồm busy slots, quarantined, pending, tổng claim tích lũy và tuổi job trung bình đang bay/cũ nhất trong hàng chờ.

### Độ chờ hàng đợi và tuổi job

| Chỉ số | Count | Mean (ms) | P50 (ms) | P95 (ms) | P99 (ms) | Max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Độ chờ hàng đợi (submit → start trên slot) | 121 | 156.46 | 134.54 | 361.56 | 717.46 | 730.53 |
| Tuổi job tới kết thúc (submit → done, mọi job kết thúc) | 165 | 216.84 | 201.34 | 718.99 | 979.41 | 1194.75 |

| Histogram tuổi job (ms) | Số job |
| --- | ---: |
| 0-50 | 43 |
| 50-100 | 20 |
| 100-250 | 34 |
| 250-500 | 57 |
| 500-1000 | 10 |
| 1000+ | 1 |

### Số lượt hủy và kết quả drain

- Hủy khi đang chờ (`Handle.Cancel` trước start): **12** (job hủy lúc chờ bị khởi chạy: **0**; `canceledQueuedNeverStarted = 44` tương ứng tổng số job chưa start `44`).
- Hủy khi đang chạy (`Handle.Cancel` sau start): **4**.
- Hủy hàng chờ do drain (`ErrSchedulerDraining`): **32**.
- Hủy job đang chạy do drain timeout (`ErrDrainTimeout` qua `context.Cause`): **2**.
- Tổng mọi loại hủy/hủy do drain: **50**; tổng job gửi: **165**, đã start: **121**, hoàn tất thành công (err nil): **115**, terminal: **165** (không job kẹt).
- Drain sạch worker-b: `Shutdown` trả `nil`, `Deregistered() == true`, từ chối mọi `Submit` mới bằng `ErrSchedulerDraining` và `postDrainStartedDelta == 0` (0 claim mới sau khi `Shutdown` trả, đo trong cửa sổ quan sát sau drain khi worker-a vẫn chạy).
- Drain timeout worker-c: `Shutdown` trả `context.DeadlineExceeded` sau timeout 120 ms, job đang chạy bị cancel bằng cause `ErrDrainTimeout`, sau khi cleanup kết thúc `InUse() == 0` và `FreeSlots() + Quarantined() == TotalSlots()`.

### Đối chiếu claim/busy với giới hạn mỗi worker

| Worker | Slot limit | PeakInUse (scheduler) | Max busy theo mẫu | Max busy+quarantined theo mẫu | Free cuối | Quarantined cuối | InUse cuối | Đạt trần trên mọi mẫu |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| worker-a | 4 | 4 | 4 | 4 | 3 | 1 | 0 | Có |
| worker-b | 4 | 4 | 4 | 4 | 4 | 0 | 0 | Có |
| worker-c | 2 | 2 | 2 | 2 | 2 | 0 | 0 | Có |

Các bất biến Phase 47 đã kiểm trong Go và kiểm lại trong Node:
- `allPerWorkerLimitsRespected`: **true**
- `allSlotsAccounted`: **true**
- `allSubmittedJobsTerminal`: **true**
- `canceledQueuedNeverStarted`: **true**
- `drainStopsNewClaims`: **true**
- `drainTimeoutCancelsRunningAndReleasesSlots`: **true**
- `localSlotBeforeRun`: **true**
- `perWorkerLimitNeverExceeded`: **true**
- `quarantinedSlotNeverReused`: **true**
- `releaseExactlyOnceAfterCleanup`: **true**
- `slotHeldDuringCleanup`: **true**

Trong đó: local slot được acquire trước khi `RunFunc` chạy (`InUse()` lớn hơn 0 và không vượt limit khi hàm bắt đầu), slot còn giữ trong lúc chạy cleanup và chỉ được `runJob` giải phóng sau khi `RunFunc` trả; `SlotLease.Release` dùng `sync.Once` (đã kiểm gọi `Release()` hai lần liên tiếp chỉ giải phóng đúng một slot). Slot bị quarantine không bao giờ được tái dùng (`FreeSlots() = limit - 1`, mọi mẫu sau quarantine đều có busy ≤ limit − 1).

### Biểu đồ slot theo thời gian (SVG)

Mở [biểu đồ SVG](../../../infra/release/go-scheduler-slot-timeline-v1.svg): file pure XML SVG thuần (không thư viện ngoài, không script, đọc được không cần trình duyệt chạy JS), có `<title>` và `<desc>` làm text alternative. Biểu đồ vẽ 401 điểm mỗi đường polyline busy slot cho 3 worker cùng 3 đường ngang gạch nối cho trần slot tương ứng. Test Node tách riêng các polyline và limit line từ chuỗi SVG, kiểm số điểm bằng độ dài series và dựng lại giá trị busy từ tọa độ pixel để đối chiếu khớp với series JSON cùng điều kiện max busy đồ thị không vượt đường limit.

## 3. Phase 51 — Diễn tập giết OS worker process thật (local-os-process-kill-drill)

### Cơ chế diễn tập

- Worker binary thật được biên dịch bằng `go build -trimpath` vào thư mục temp cô lập (không nằm trong repo) từ package `workers/go-runner/internal/schedaudit/workerbin`. Mỗi worker A bị kill là một tiến trình OS mới (`os/exec`), giữ bộ đếm slot cục bộ riêng (`localBusy`, giới hạn cục bộ 2) và thư mục workspace temp riêng từng attempt.
- Điều khiển và barrier đồng bộ qua JSON lines trên stdin/stdout pipes (không race do sleep mù tại các điểm barrier). Kết quả được worker tự POST qua HTTP thật tới coordinator trên `127.0.0.1:0` và ghi vào `FakeOrchestrator.SubmitResult` (có validate bằng `contract.ValidateResult`).
- Tiến trình bị giết bằng `os.Process.Kill()` thật (`TerminateProcess` trên Windows). Phát hiện chết gồm `Process.Wait()` thu hồi tiến trình, `ProcessState.Exited() == true` và lần gọi `Kill()` thứ hai trả lỗi. Chỉ sau khi xác nhận PID chết, supervisor mới gọi `SlotPool.ReclaimDeadWorkerSlots` thu hồi slot cục bộ và dọn workspace mồ côi.
- Năm profile kill/quarantine, mỗi profile **36 lần lặp** (>= 30 để p95 có nghĩa), mỗi job có một baseline ghép cặp chạy sạch không kill trên cùng loại workload và cùng `workMs`; ngoài ra có các ca fault-injection xác định riêng.
- Định nghĩa đo: `latencyMs` = từ lúc enqueue tới lần settle đầu tiên được ghi tại coordinator HTTP handler. `requeueMs` = từ lúc bắt đầu kill tới lúc worker B `Claim` nhận được lease mới (generation + 1, attemptId mới). `killToDeadConfirmedMs` = từ lúc gọi `Kill()` tới khi xác nhận tiến trình chết hoàn toàn.
- Với các vị trí mà kết quả **đã commit trước khi kill** (hoặc job đã settle trước khi chết giữa cleanup), verdict đã chốt nên chi phí phục hồi không nằm ở việc chạy lại mà nằm ở thu hồi slot/quarantine và bảo đảm không chốt trùng; các profile kill trước khi chốt kết quả mới là nhóm chịu tác động p95 trực tiếp của requeue + chạy lại trên worker B.

### Bảng kết quả theo profile kill và baseline

| Profile | Vị trí vòng đời | Lặp | Base P50/P95 (ms) | Kill P50/P95 (ms) | P50/P95 impact (ms) | Paired delta P95 (ms) | Requeue mean/P95 (ms) | Kill→dead P95 (ms) | Late cũ từ chối | Lost / chốt trùng / mất mẫu | Slot cấp / trả hoặc thu / cách ly | Quyết định |
| --- | --- | ---: | --- | --- | --- | ---: | --- | ---: | ---: | --- | --- | --- |
| `kill_running_after_claim` | (i) after claim while running job | 36 | 21.53/29 | 51.28/71.03 | 29.75/42.03 | 45.83 | 5.25/7.17 | 7.17 | 36/36 | 0/0/0 | 72/72/0 | `keep` |
| `kill_before_result_send` | (ii) after result computed but before result delivered | 36 | 21.31/28.92 | 71.59/84.44 | 50.28/55.52 | 56.18 | 6.1/8.92 | 8.39 | 36/36 | 0/0/0 | 72/72/0 | `keep` |
| `kill_during_result_send` | (ii) during result POST send (pre-commit and post-commit ACK hold) | 36 | 21.55/29.17 | 57.25/81.99 | 35.7/52.82 | 55.22 | 6.24/11.98 | 7.68 | 36/36 | 0/0/0 | 54/54/0 | `keep` |
| `kill_after_result_sent_before_cleanup_ack` | (iii) after result sent before cleanup ack (killed mid-cleanup) | 36 | 22.09/28.94 | 45.4/55.07 | 23.31/26.13 | 26.57 | 0/0 | 9.21 | 36/36 | 0/0/0 | 36/36/0 | `keep` |
| `cleanup_hang_quarantine` | (iii) cleanup hang past deadline -> permanent slot quarantine (pre-result SE and post-result kill) | 36 | 22.56/29.47 | 70.39/159.67 | 47.83/130.2 | 133.1 | 0/0 | 0 | 36/36 | 0/0/0 | 36/0/36 | `quarantine_slots_and_stop_profile_on_host` |

Tổng hợp toàn Phase 51:
- **0 lượt mất job** (`lostJobs = 0`), **0 chốt trùng** (`duplicateSettles = 0`), **0 chốt/cấp điểm thêm lần hai** (`ScoreAwards == SettledCount` trong mọi orchestrator và mọi job có `SettleTransitions == 1`), **0 mẫu thiếu** (`missingSamples = 0`).
- **100% slot được kế toán**: cấp 270 slot lượt, trả sạch hoặc thu từ PID đã xác nhận chết 234, quarantine vĩnh viễn 36, `busy` cuối = **0**. Mọi lần thử `pool.Release()` trên slot đã quarantine đều trả `false` và reaper thu slot của PID chết cũng không hủy trạng thái quarantine.
- **100% tiến trình con được thu hồi**: spawn 186, đã exit & Wait 186, giết bằng OS Kill 162 lượt, còn sống cuối lượt 0, leftover processes **0** (test Node kiểm thêm qua bảng tiến trình Windows `tasklist`).
- Replay kết quả cũ sau khi đã settle: mọi lượt replay đều bị từ chối (`ERR_GENERATION_MISMATCH` khi generation cũ hơn hoặc `ERR_STALE_LEASE` khi cùng generation nhưng digest khác); các bản replay cũng kiểm chứng không làm đổi `SettledCount`/`ScoreAwards`.

### Bảng p95, lỗi hạ tầng SE vs verdict người học và mẫu thiếu theo ngôn ngữ

Lưu ý phạm vi: hàng `cpp`/`python`/`java` là các **workload profile mô phỏng** chạy trên tiến trình Go helper OS thật bị kill thật, không phải chạy sandbox thật của ba ngôn ngữ đó. Learner verdict (`AC`/`WA` — có cả `WA` từ workload định kỳ) tách hoàn toàn khỏi lỗi hạ tầng `SE` (`CLEANUP_FAILED` do cleanup treo quá deadline). Số mẫu thiếu được tính tường minh theo đẳng thức `assigned = AC + WA + SE + missing`; các lượt lần đầu bị kill không tạo verdict từ tiến trình A cũng được đếm riêng ở cột `killedFirstAttempts` thay vì âm thầm bỏ rơi.

| Ngôn ngữ (workload profile) | Job kill/fault gán | AC | WA (learner) | SE hạ tầng | Tỷ lệ SE | Mẫu thiếu | Lần đầu bị OS kill | Baseline P95 (ms) | Kill P95 (ms) | Requeue mean/P95 (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| cpp | 60 | 45 | 9 | 6 | 0.1 | 0 | 54 | 21.53 | 119.84 | 5.7/9.68 |
| python | 60 | 45 | 9 | 6 | 0.1 | 0 | 54 | 25.58 | 129.27 | 5.74/6.51 |
| java | 60 | 45 | 9 | 6 | 0.1 | 0 | 54 | 29.3 | 130.39 | 5.92/7.9 |

### Fault-injection xác định trong cùng harness

| Ca | Kết quả | Chi tiết đo kiểm |
| --- | --- | --- |
| `network_drop_before_commit_retry_same_attempt` | PASS | POST thật bị rớt kết nối TCP; child retry 2 lần với cùng attemptId/generation/leaseToken (`sameAttemptId=true`, `sameGeneration=true`); mã cuối `SETTLED`; SettledCount=1, ScoreAwards=1, idempotentHits=0. |
| `network_drop_ack_after_commit_retry_same_attempt` | PASS | POST thật bị rớt kết nối TCP; child retry 2 lần với cùng attemptId/generation/leaseToken (`sameAttemptId=true`, `sameGeneration=true`); mã cuối `ALREADY_SETTLED_SAME`; SettledCount=1, ScoreAwards=1, idempotentHits=1. |
| `clock_skew_minus30s_logical_offset` | PASS | Lệch đồng hồ logic -30s (không đổi OS clock); monotonic lease chấp nhận=true (lỗi monotonic=0); nếu tính lease còn lại bằng wall clock naive được 49988 ms (báo hết hạn sai: false). |
| `clock_skew_plus30s_logical_offset` | PASS | Lệch đồng hồ logic 30s (không đổi OS clock); monotonic lease chấp nhận=true (lỗi monotonic=0); nếu tính lease còn lại bằng wall clock naive được -10013 ms (báo hết hạn sai: true). |
| `replay_old_result_after_worker_b_settled` | PASS | Reaper thật `ReapExpiredLeases` sau khi advance lease TTL trả job gen 1 → worker B chốt gen 2; replay result gen cũ qua HTTP bị từ chối accepted=false mã `ERR_GENERATION_MISMATCH`. |

### Ca ngoại lệ có nguyên nhân

| Mã ca | Nguyên nhân gốc | Kết quả / hành vi đã kiểm chứng | Số lần quan sát |
| --- | --- | --- | ---: |
| OS_KILL_RUNNING_AFTER_CLAIM | Worker A TerminateProcess during job execution before result computed; lease held by dead PID | ReleaseClaimToQueue bumps generation -> worker B claims gen+1 and settles; late A result rejected ERR_GENERATION_MISMATCH | 36 |
| OS_KILL_BEFORE_RESULT_DELIVERY | Worker A killed after computing ResultEnvelopeV1 but before HTTP POST | Lease requeued to worker B (new attemptId+generation), single finalization | 36 |
| RESULT_POST_KILL_PRE_AND_POST_COMMIT | Worker A killed during TCP result POST (pre-commit hold vs post-commit ACK hold) | Pre-commit: requeue+re-execute on B; Post-commit: already settled on A, no re-execution, mutated late replay rejected | 36 |
| OS_KILL_AFTER_RESULT_SENT_MID_CLEANUP | Worker A killed during cleanup scrub after result committed | Job remains settled exactly once (ScoreAwards=1); dead worker slot reclaimed after confirmed PID death | 36 |
| CLEANUP_HANG_PAST_DEADLINE | Cleanup exceeds real wall-clock deadline (80ms < 400ms scrub); unconfirmed cleanup | Slot permanently quarantined (never released/reused even by dead-worker reaper); pre-result emits SE CLEANUP_FAILED (never learner WA); profile stopped on host | 36 |
| TCP_DROP_BEFORE_COMMIT_AND_ACK_AFTER_COMMIT | Network EOF injected on real TCP result POST | Child retries identical attemptId+generation+leaseToken -> SETTLED or ALREADY_SETTLED_SAME with SettledCount=1 | 2 |
| WORKER_CLOCK_SKEW_30S | Logical worker wall-clock offset +/-30s injected (OS clock untouched) | Monotonic lease authority accepts 2/2; naive wall comparison would falsely declare lease expired under +30s skew | 2 |

### Quyết định ngừng/cách ly profile

Bộ luật quyết định `evaluateProfileDecision` chạy trực tiếp trên số liệu đo (và có unit self-check bằng dữ liệu giả lập lỗi để chứng minh luật không rỗng):
1. Nếu `lost > 0` hoặc `doubleFinalize > 0` hoặc `missingSamples > 0` → `stop_profile` (tắt hẳn profile).
2. Nếu có slot quarantine do cleanup không xác nhận (`slotsQuarantined > 0`) → `quarantine_slots_and_stop_profile_on_host`: giữ slot quarantine vĩnh viễn không tái cấp, đồng thời dừng cấp profile trên host đó tới khi kiểm chứng lại cleanup. Đây là quyết định **được kích hoạt thật bởi số liệu đo** ở profile `cleanup_hang_quarantine`.
3. Nếu có `SE` hạ tầng vượt ngưỡng (`SE > 0` với trần tỷ lệ SE 2% của profile thường) → `stop_profile_pending_infra_fix`.
4. Nếu `p95ImpactMs` vượt ngân sách cấu hình (ngưỡng mặc định kiểm tra 200 ms) → `throttle_or_stop_profile`; các profile kill thông thường đo được p95 impact trong ngưỡng và có `lost=0`, `SE=0`, `missing=0` nên giữ `keep` trong phạm vi drill cục bộ.
   - `all_normal_kill_recovery_profiles` → `keep` (Profiles 1-4 measured on real OS processes: 0 lost, 0 double settle, 0 missing samples, 0 quarantined slots, all late old results rejected.).
   - `cleanup_hang_quarantine` → `quarantine_slots_and_stop_profile_on_host` (unconfirmed cleanup quarantined 36 slot(s); quarantine slots permanently and stop profile on host until cleanup verified).

## 4. Lệnh tái lập và kiểm chứng

```text
node infra/release/go-scheduler-audit.mjs
node infra/release/go-scheduler-audit.mjs --out out-temp --no-race
node --test tests/infra/go-scheduler-tc47-51.test.mjs
```

Mặc định script audit và test chạy `go test -count=1 -json -race` trên package `internal/schedaudit` (đo thực tế khoảng 27–35 giây, dưới trần ngân sách 120 giây) và sinh evidence ra thư mục `--out` tạm để không làm bẩn cây repo. Cờ `--no-race` chỉ dùng khi muốn chạy nhanh không race detector; bản evidence commit kèm repo được sinh với `-race`. Test kiểm tra JSON canonical, SVG khớp series đo thật, invariants qua fixture âm tính, schema/trường giữa bản commit và bản sinh mới, và kiểm chứng 0 tiến trình `sched-worker.exe` còn sót.
