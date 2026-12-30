# Runbook: Judge Worker Recovery (`go-runner` & `workers/sql`)

## Mục đích
Khôi phục `workers/go-runner` (native/polyglot judge) và `workers/sql` (PostgreSQL/MySQL read-only SQL judge), thu hồi lease treo và xác nhận capability attestation.

## Kiểm tra trạng thái
```bash
docker compose -f infra/docker/compose.yaml ps
docker compose -f infra/docker/compose.yaml logs --tail=100 go-runner sql-worker
```
Với hồ sơ đa ngôn ngữ (`--profile polyglot`):
```bash
docker compose -f infra/docker/compose.yaml --profile polyglot ps
```

## Khởi động lại có kiểm soát
```bash
docker compose -f infra/docker/compose.yaml restart go-runner sql-worker
```

## Thu hồi lease treo
1. Kiểm tra các job đang giữ lease quá hạn trên `apps/server` (scheduler requeue mặc định tắt nếu không cấu hình `CODENAVI_REQUEUE_SCHEDULER_ENABLED=true`).
2. Kiểm tra endpoint `/codenavi/api/v1/capabilities` để chắc chắn chỉ các runtime đã được chứng nhận (`available: true`) mới mở cho người dùng.
3. Đối với `go-runner`, xác nhận production binary được build **không** kèm `-tags audit` (`go test -race ./...`).

## Ghi chú giới hạn
Kiểm thử cô lập kernel Linux `cgroups v2` + `seccomp-bpf` hiện ở trạng thái `BLOCKED_EXTERNAL` trên máy trạm Windows.
