# Hướng dẫn Đếm số phiên truy cập (30 phút không hoạt động)

Dùng LAG theo user_id để lấy event_at liền trước. Đánh dấu 1 cho mọi lượt đầu hoặc khoảng cách > 1800 giây, sau đó cộng theo user_id. Biên >= 1800 bị loại bởi cặp sự kiện cách nhau đúng 30 phút.

## Truy vấn tham chiếu

### postgresql

```sql
WITH lagged AS (SELECT user_id, event_at, LAG(event_at) OVER (PARTITION BY user_id ORDER BY event_at) AS prev_at FROM clicks) SELECT user_id, SUM(CASE WHEN prev_at IS NULL OR EXTRACT(EPOCH FROM (event_at - prev_at)) > 1800 THEN 1 ELSE 0 END) AS session_count FROM lagged GROUP BY user_id
```

### mysql

```sql
WITH lagged AS (SELECT user_id, event_at, LAG(event_at) OVER (PARTITION BY user_id ORDER BY event_at) AS prev_at FROM clicks) SELECT user_id, SUM(CASE WHEN prev_at IS NULL OR event_at > DATE_ADD(prev_at, INTERVAL 30 MINUTE) THEN 1 ELSE 0 END) AS session_count FROM lagged GROUP BY user_id
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
