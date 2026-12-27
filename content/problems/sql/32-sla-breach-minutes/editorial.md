# Hướng dẫn Tỷ lệ vi phạm SLA theo hàng đợi hỗ trợ

Biên > sla_limit giữ các ticket hoàn tất đúng hạn. Kiểm tra cả closed <> yes và minutes_open IS NULL để không bỏ sót ticket chưa đóng.

## Truy vấn tham chiếu

### postgresql

```sql
SELECT queue, SUM(CASE WHEN closed <> 'yes' OR minutes_open IS NULL OR minutes_open > sla_limit THEN 1 ELSE 0 END) AS breached, CAST(SUM(CASE WHEN closed <> 'yes' OR minutes_open IS NULL OR minutes_open > sla_limit THEN 1 ELSE 0 END) * 100.0 / COUNT(*) AS DECIMAL(10,2)) AS breach_pct FROM tickets GROUP BY queue
```

### mysql

```sql
SELECT queue, SUM(CASE WHEN closed <> 'yes' OR minutes_open IS NULL OR minutes_open > sla_limit THEN 1 ELSE 0 END) AS breached, CAST(SUM(CASE WHEN closed <> 'yes' OR minutes_open IS NULL OR minutes_open > sla_limit THEN 1 ELSE 0 END) * 100.0 / COUNT(*) AS DECIMAL(10,2)) AS breach_pct FROM tickets GROUP BY queue
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
