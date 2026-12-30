# Runbook: PostgreSQL 17 Backup & Restore (`V0001..V0019`)

## Mục đích
Sao lưu, khôi phục và kiểm chứng toàn vẹn dữ liệu PostgreSQL 17 cho `apps/server`, bao gồm toàn bộ schema `V0001..V0019` và kho thu hồi độc lập `tutor.tombstones`.

## Sao lưu (Logical Backup)
```bash
pg_dump "$CODENAVI_PG_DIRECT_URL" --format=custom --no-owner --file="codenavi-$(date -u +%Y%m%dT%H%M%SZ).dump"
sha256sum codenavi-*.dump > codenavi-backup.sha256
```

## Khôi phục & kiểm chứng
1. Kiểm tra checksum trước khi khôi phục: `sha256sum -c codenavi-backup.sha256`.
2. Khôi phục vào instance PG17 sạch bằng `pg_restore --clean --if-exists --no-owner -d "$TARGET_PG_URL" <file.dump>`.
3. Khởi động `apps/server` (Flyway kiểm tra `validate-on-migrate: true`, `out-of-order: false`) và đối soát lịch sử migration:
   ```sql
   SELECT installed_rank, version, description, success
   FROM flyway_schema_history
   ORDER BY installed_rank DESC
   LIMIT 5;
   ```
4. Xác minh các bảng quan trọng:
   - `tutor.runtime_flags` có `tutor_llm_enabled = FALSE` (trừ khi chủ dự án chủ động bật).
   - `tutor.tombstones` và `platform.erasure_tombstones` giữ nguyên số dòng trước sự cố.
   - `pg_available_extensions` cho biết có sẵn `vector` (`pgvector`) hay đang chạy chế độ lexical-only an toàn.

## Ghi chú giới hạn
Compose PostgreSQL 17 HA & read-replica phục vụ kiểm chứng cục bộ được khai báo tập trung tại `infra/docker/compose.yaml` (`--profile ha`, `--profile replica`). Kiểm thử tải failover primary/replica trực tiếp trên cluster thật hiện là `BLOCKED_EXTERNAL` cho đến khi có hạ tầng staging multi-AZ.
