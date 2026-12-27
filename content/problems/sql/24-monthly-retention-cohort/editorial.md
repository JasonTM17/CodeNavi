# Hướng dẫn Tỷ lệ giữ chân cohort tháng kế tiếp (M+1)

Tính chính xác tháng kế tiếp (xử lý rollover tháng 12 sang tháng 01 năm sau) và khử trùng lượt hoạt động trước khi LEFT JOIN. Mutant bỏ DISTINCT đếm trùng user quay lại nhiều lần.

## Truy vấn tham chiếu

### postgresql

```sql
WITH retained AS (SELECT DISTINCT s.cohort_month, s.user_id FROM signups s JOIN activity a ON a.user_id = s.user_id AND ((CAST(SUBSTRING(s.cohort_month, 6, 2) AS INT) < 12 AND SUBSTRING(a.active_month, 1, 4) = SUBSTRING(s.cohort_month, 1, 4) AND CAST(SUBSTRING(a.active_month, 6, 2) AS INT) = CAST(SUBSTRING(s.cohort_month, 6, 2) AS INT) + 1) OR (SUBSTRING(s.cohort_month, 6, 2) = '12' AND CAST(SUBSTRING(a.active_month, 1, 4) AS INT) = CAST(SUBSTRING(s.cohort_month, 1, 4) AS INT) + 1 AND SUBSTRING(a.active_month, 6, 2) = '01'))) SELECT s.cohort_month, COUNT(*) AS cohort_size, COUNT(r.user_id) AS retained_users, CAST(COUNT(r.user_id) * 100.0 / COUNT(*) AS DECIMAL(10,2)) AS retention_pct FROM signups s LEFT JOIN retained r ON r.cohort_month = s.cohort_month AND r.user_id = s.user_id GROUP BY s.cohort_month
```

### mysql

```sql
WITH retained AS (SELECT DISTINCT s.cohort_month, s.user_id FROM signups s JOIN activity a ON a.user_id = s.user_id AND ((CAST(SUBSTRING(s.cohort_month, 6, 2) AS DECIMAL(10,0)) < 12 AND SUBSTRING(a.active_month, 1, 4) = SUBSTRING(s.cohort_month, 1, 4) AND CAST(SUBSTRING(a.active_month, 6, 2) AS DECIMAL(10,0)) = CAST(SUBSTRING(s.cohort_month, 6, 2) AS DECIMAL(10,0)) + 1) OR (SUBSTRING(s.cohort_month, 6, 2) = '12' AND CAST(SUBSTRING(a.active_month, 1, 4) AS DECIMAL(10,0)) = CAST(SUBSTRING(s.cohort_month, 1, 4) AS DECIMAL(10,0)) + 1 AND SUBSTRING(a.active_month, 6, 2) = '01'))) SELECT s.cohort_month, COUNT(*) AS cohort_size, COUNT(r.user_id) AS retained_users, CAST(COUNT(r.user_id) * 100.0 / COUNT(*) AS DECIMAL(10,2)) AS retention_pct FROM signups s LEFT JOIN retained r ON r.cohort_month = s.cohort_month AND r.user_id = s.user_id GROUP BY s.cohort_month
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
