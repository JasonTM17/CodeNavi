<!-- layout: historical -->

# Đối chiếu bốn bộ chấm trên Linux cô lập (Phase 16, mục 3)

Tài liệu này ghi bằng chứng đo được của mục 3 Phase 16: chạy bốn bộ chấm Algorithm, Patterns, System Design, SQL trong các container Linux cô lập cục bộ, kèm kịch bản timeout, hủy và worker mất kết nối thật. Phạm vi là Docker Desktop trên Windows (container Linux) với ảnh local đã ghim digest; **không phải** dịch vụ go-judge trên host Linux production và **không phải** cô lập cgroup/seccomp/namespace cấp host production.

- Audit: `infra/release/linux-judge-parity-phase16-audit.mjs` (import an toàn, không đọc `plans/` hay `.git`, không dùng cổng 8888).
- Bằng chứng canonical: `infra/release/linux-judge-parity-phase16-evidence-v1.json` (LF, có newline cuối, không chứa đường dẫn host/mật khẩu/token/cổng ngẫu nhiên/ID container/thời gian thực).
- Test: `tests/infra/linux-judge-parity-phase16.test.mjs` chạy `runAudit({ root })`, so khớp toàn bộ object canonical với bằng chứng đã commit và kiểm tra các bất biến ngữ nghĩa; mọi container/network/thư mục tạm được dọn trong `finally` và xác minh còn 0.

## 1. Ảnh local và cờ cô lập

| Vai trò | Tham chiếu ghim (repoDigest) | Image ID |
| --- | --- | --- |
| Sandbox Go judge | `codenavi-sandbox@sha256:a8121937f240a2ab5dd299f4122d5c32df9906fbe2e04b1723187cd3027f8f84` | `sha256:a8121937f240a2ab5dd299f4122d5c32df9906fbe2e04b1723187cd3027f8f84` |
| SQL worker | `codenavi-sql-worker@sha256:fc0875ffa6ccba0f28100352368566e61cf3dd218f8cea982f9907c2ef6b38e7` | `sha256:fc0875ffa6ccba0f28100352368566e61cf3dd218f8cea982f9907c2ef6b38e7` |
| PostgreSQL 17 | `postgres@sha256:00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57` | `sha256:00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57` |
| MySQL 8.4 | `mysql@sha256:40cbe63f35f4ebcf8261d4bf3eceabce8a7d0043fef38b36315206a0c91a60ea` | `sha256:40cbe63f35f4ebcf8261d4bf3eceabce8a7d0043fef38b36315206a0c91a60ea` |

Cờ container sandbox (Go judge): `--cpus 1`, `--memory 512m`, `--memory-swap 512m`, `--pids-limit 128`, `--network none`, `--cap-drop ALL`, `--security-opt no-new-privileges`, `--read-only`, tmpfs `/tmp` 128 MB, mount cây nguồn sạch `/work:ro`, binary test Go dựng cho `linux/amd64` `/bins:ro`, thư mục tóm tắt tạm `/out:rw` (chỉ ở lượt parity; lượt kill dài không ghi kết quả). Không publish cổng host.

Cờ SQL worker: `--cpus 1`, `--memory 512m`, `--memory-swap 512m`, `--pids-limit 128`, mạng bridge riêng do audit tạo, publish `127.0.0.1::8110` và `127.0.0.1::8112` (cổng ephemeral, không phải 8888), `--cap-drop ALL`, `--security-opt no-new-privileges`, `--read-only`, tmpfs `/tmp` 64 MB, mount cây nguồn sạch `/work:ro`, harness `/harness:ro`, mount Docker socket để worker tự tạo/hủy container DB slot của riêng nó. Container DB slot dùng `--network` bridge riêng, `--network-alias` riêng, `--cap-drop ALL`, `--security-opt no-new-privileges`, `--read-only`, `--user 999:999`, `--ulimit nofile=256:256`, tmpfs dữ liệu/runtime riêng, `--memory 512m`, `--cpus 1`, `--pids-limit 128`, không publish cổng host.

Quan sát bên trong container sandbox: `uname -s` = `Linux`; có `g++`, `python3`, `node` và binary `/usr/local/sbin/go-judge`; cgroup v2 hiển thị `cpu.max = 100000 100000`, `memory.max = 536870912`, `pids.max = 128`; `CapEff` và `CapBnd` đều bằng 0; ghi vào rootfs read-only thất bại; không có `eth0`. Docker inspect xác nhận `NetworkMode=none`, `Memory=536870912`, `MemorySwap=536870912`, `NanoCpus=1000000000`, `PidsLimit=128`, `ReadonlyRootfs=true`, `CapDrop` gồm `ALL`, có `no-new-privileges`, 0 cổng publish. Các giá trị này là cô lập mức container Docker Desktop, không chứng minh cấu hình host Linux production.

## 2. Bốn bộ chấm trên Linux

| Bộ chấm | Phạm vi chạy trong container | Kết quả đo | Dọn dẹp |
| --- | --- | --- | --- |
| Algorithm (Go runner) | Binary test Go `linux/amd64` của `workers/go-runner/internal/algorithm` chạy trong container sandbox; thực thi thật `g++`, `python3`, `node` bên trong Linux | PASS, exit 0, 1 test top-level, 16/16 ca: AC 4/4 cho cpp/python/javascript; WA token/count/exact; numeric trong và ngoài ngưỡng 0.001; bag không thứ tự; CE thật cho cpp/python/javascript; RE exit 3; TLE timeout 300 ms (`python_tle` = TLE/TIME_LIMIT_EXCEEDED, timedOut=true); OLE giới hạn 512 byte; từ chối runtime lạ và comparator lạ | 16/16 cleanupConfirmed, 16/16 workspaceRemoved, 0 `.pyc` |
| Patterns (Go runner) | Binary test Go `linux/amd64` của `workers/go-runner/internal/patterns` đọc `content/problems/design-patterns/01-factory-method-logistics/problem.json` từ cây sạch mount read-only | PASS, exit 0, 1 test top-level, 7/7 ca: tham chiếu python/javascript/cpp AC 7/7 (cấu trúc 4/4, Phase A 3/3, B 2/2, C 2/2); mutant cấu trúc python/javascript WA 2/7 `ANTI_PATTERN_TYPE_SWITCH_DETECTED` (cấu trúc 2/4); mutant hành vi python WA 4/7 `FUNCTIONAL_PARITY_FAILED` (Phase A 2/3, B/C bỏ qua); lỗi cú pháp python CE 4/7 `COMPILE_ERROR`; runtime Java bị từ chối là chưa hỗ trợ | 7/7 cleanupConfirmed, 7/7 workspaceRemoved, 0 `.pyc` |
| System Design (Go simulator) | Binary test Go `linux/amd64` của `workers/go-runner/internal/sysdesign` đọc `content/problems/system-design/01-viral-blog-launch/problem.json` | PASS, exit 0, 1 test top-level, 9/9 ca, 17 loại thành phần: reference submit AC `SLO_AND_BUDGET_MET` 3 sao 253 USD; reference run AC 1 wave; starter WA `ORIGIN_BANDWIDTH_EXHAUSTED` 70 USD; mutant 0 WA `DB_WRITE_IOPS_SATURATED` 190 USD; mutant 1 WA `SLA_LATENCY_EXCEEDED` 210 USD; mutant 2 WA `BUDGET_EXCEEDED` 640 USD; thiếu ingress CE `MISSING_INGRESS`; thành phần cấm CE `DISALLOWED_COMPONENT`; quá tải WA 133 USD; các cờ golden đều true | Không tạo workspace; simulator thuần trong tiến trình Go |
| SQL (Python worker) | Container `codenavi-sql-worker` riêng chạy `codenavi_sql` từ cây sạch, `WorkerServer` HTTP thật trên mạng bridge riêng; mỗi job tạo container DB Linux thật mới từ ảnh ghim | PASS: PostgreSQL 17.12 (Debian 17.12-1.pgdg13+1), psycopg 3.3.9: AC/ACCEPTED passed 1/1; MySQL 8.4.13, PyMySQL 1.2.4: AC/ACCEPTED passed 1/1; cùng bộ dữ liệu có duplicate, NULL, BIGINT 9007199254740993; policy/parse/provision/execute/compare/cleanup là mã sạch thật | Worker chính tạo 7 slot, tự dọn 6 (slot còn lại do kịch bản giết worker làm mồ côi, audit dọn 1); worker retry tạo 1 slot, tự dọn 1; tổng 8 slot, còn 0 |

Lưu ý trung thực: hằng `ScopeLabel` trong mã Go vẫn mang chuỗi lịch sử `windows-host-...` và chuỗi này được ghi lại nguyên văn trong bằng chứng; quan sát thực tế của audit là binary Go test `linux/amd64` chạy trong container có `uname -s` = Linux. Bộ SQL dùng adapter `NetSlot` trong harness tạm: container DB vẫn là container Linux thật với đầy đủ cờ cô lập, nhưng endpoint kết nối dùng DNS bridge riêng thay vì Unix socket/loopback của `Slot` production (do Docker Desktop không chia sẻ được đường dẫn bind nguồn nằm trong container worker cho container DB anh em); logic policy, parse, provision, execute, compare, cleanup không bị thay đổi. Harness còn gọi thật `validate_sql` cho các fixture cố định lúc khởi động worker để làm ấm cache kiểm tra policy (tránh subprocess parser 1,75 s bị trượt do tải CPU host); mỗi job vẫn gọi `validate_sql` và nhận kết quả cache hợp lệ của cùng process.

## 3. Timeout, hủy và worker mất kết nối

| Kịch bản | Bộ chấm | Cơ chế thật | Kết quả đo | Dọn và tái dùng slot |
| --- | --- | --- | --- | --- |
| Timeout | Go judge container | Hạn chót host 700 ms giết binary test Go chạy dài (`-test.count=5`, nhiều vòng thật) đang chạy trong container sandbox | Container bị SIGKILL, exit 137, `completedResultProducedBeforeDeadline=false`, không chấp nhận kết quả bộ phận | 0 container sót; chạy lại container mới exit 0, 16 ca, cleanup xác nhận; ca timeout mức runner `python_tle` = TLE/TIME_LIMIT_EXCEEDED, timedOut=true |
| Timeout | SQL PostgreSQL | Job thật `query_ms=2000` với truy vấn cross join 12 nhánh trên bộ dữ liệu 5 dòng (5^12 dòng) trong DB container Linux; `WorkerServer` thật | Bắt đầu truy vấn trước timeout=true; container DB đang chạy lúc truy vấn=true; HTTP 200, verdict TLE, reason `SQL_QUERY_TIMEOUT`, lifecycle `finished`; trả lời trong hạn 40000 ms | 0 container DB sót sau phản hồi; job đối chứng mới AC/ACCEPTED |
| Hủy | Go judge container | Lệnh `docker kill SIGKILL` rõ ràng vào binary test Go chạy dài (`-test.count=4`) sau 300 ms | Container bị giết giữa chừng, exit 137, `completedResultProducedBeforeCancel=false`, không chấp nhận kết quả bộ phận | 0 container sót; chạy lại container mới exit 0, 7 ca, cleanup xác nhận |
| Hủy | SQL PostgreSQL | Gửi `/v1/cancel` thật tới `WorkerServer` trong container khi truy vấn nặng `query_ms=2000` đang chạy trên DB container thật | Bắt đầu truy vấn=true; container DB đang chạy=true; phản hồi hủy HTTP 202 `{"cancelRequested":true}`; execute HTTP 200, lifecycle `canceled`, verdict SE, reason `CANCELED`; sequence danh tính tăng 0→1; leaseToken giữ nguyên; hạn hủy ack 5000 ms và execute 15000 ms | 0 container DB sót sau phản hồi; job đối chứng mới AC/ACCEPTED |
| Worker mất kết nối | Go judge container | Giết container judge chạy dài (`-test.count=5`) giữa job; hàng đợi thử lại trên container mới | Lần 1 exit 137, không sinh kết quả; lần 2 exit 0, AC, 16 ca; chỉ 1 kết quả được chấp nhận | 0 container sót |
| Worker mất kết nối | SQL worker container | Giết SIGKILL container `codenavi-sql-worker` sau khi slot DB thật bắt đầu provision (giữa job, trước khi trả lời HTTP); dọn container DB mồ côi; gửi lại đúng payload job sang worker container mới | Lần 1: provision slot bắt đầu=true, queryStarted=false, không có phản hồi HTTP, lỗi kết nối, trong hạn 8000 ms; phát hiện 1 container DB mồ côi, dọn 1, còn 0. Lần 2: worker mới, HTTP 200, AC/ACCEPTED, passed 1/1, lifecycle `finished`; tổng kết quả được chấp nhận = 1 | 0 container DB sót sau khi chạy xong |

## 4. Dọn dẹp tài nguyên

- Audit tạo 12 container trực tiếp (1 probe cô lập, 3 sandbox parity, 3 container Go bị giết, 3 container Go chạy lại, 2 SQL worker) và worker SQL tạo 8 container DB slot, tổng 20 container; tất cả bị xóa bằng ID chính xác hoặc theo nhãn run riêng.
- 1 mạng bridge riêng được tạo và xóa; sau khi dọn: 0 container sót, 0 mạng sót, thư mục harness tạm đã xóa; không dùng cổng 8888; không chạm container lạ.

## 5. Ranh giới và mục chưa chạy

- `NOT_RUN`: dịch vụ go-judge Linux production, cô lập cgroup/seccomp/namespace trên host Linux production (chỉ có cô lập mức container Docker Desktop; nhãn `NOT_RUN_EXTERNAL_SANDBOX`).
- `NOT_RUN_SPRING_LIVE`: không chạy Spring thật; bằng chứng là audit cục bộ + SQL worker Python + Go runners.
- `NOT_RUN`: chứng nhận G6, UI trình duyệt, runtime Java cho Algorithm/Patterns, MongoDB production.
- `NOT_RUN_CI`: không có lần chạy GitHub Actions nào được quan sát trong phiên này.
- `NOT_RUN_HUMAN_STUDY`: không có nghiên cứu người dùng.
- Giới hạn tin cậy: container SQL worker được mount Docker socket để tự quản lý vòng đời DB slot (mã riêng, không phải biên tin cậy production); cô lập socket/daemon production chưa được chứng minh. Các job SQL nặng chỉ chạy trên PostgreSQL cho kịch bản lỗi; MySQL chỉ chạy job parity AC thật.
