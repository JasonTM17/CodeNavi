# Hướng dẫn Phễu chuyển đổi theo kênh (Conditional Pivot)

Dùng COUNT(DISTINCT CASE WHEN stage=... THEN user_id END) để vừa pivot cột vừa khử trùng theo user.

## Truy vấn tham chiếu

### postgresql

```sql
SELECT channel, COUNT(DISTINCT CASE WHEN stage = 'visit' THEN user_id END) AS visited, COUNT(DISTINCT CASE WHEN stage = 'signup' THEN user_id END) AS signed_up, COUNT(DISTINCT CASE WHEN stage = 'paid' THEN user_id END) AS paid FROM funnel_events GROUP BY channel
```

### mysql

```sql
SELECT channel, COUNT(DISTINCT CASE WHEN stage = 'visit' THEN user_id END) AS visited, COUNT(DISTINCT CASE WHEN stage = 'signup' THEN user_id END) AS signed_up, COUNT(DISTINCT CASE WHEN stage = 'paid' THEN user_id END) AS paid FROM funnel_events GROUP BY channel
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
