# Hướng dẫn Chuỗi ngày đăng nhập liên tiếp dài nhất

Khử trùng (user_id, login_date) trước khi đánh ROW_NUMBER. Hiệu giữa ngày và ROW_NUMBER là hằng số trên mỗi chuỗi ngày liên tiếp (island). Mutant bỏ DISTINCT sẽ đếm sai khi có nhiều lượt cùng ngày.

## Truy vấn tham chiếu

### postgresql

```sql
WITH days AS (SELECT DISTINCT user_id, login_date FROM user_logins), grp AS (SELECT user_id, login_date - CAST(ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY login_date) AS INT) AS island FROM days), runs AS (SELECT user_id, island, COUNT(*) AS len FROM grp GROUP BY user_id, island) SELECT user_id, MAX(len) AS max_streak FROM runs GROUP BY user_id
```

### mysql

```sql
WITH days AS (SELECT DISTINCT user_id, login_date FROM user_logins), grp AS (SELECT user_id, DATE_SUB(login_date, INTERVAL ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY login_date) DAY) AS island FROM days), runs AS (SELECT user_id, island, COUNT(*) AS len FROM grp GROUP BY user_id, island) SELECT user_id, MAX(len) AS max_streak FROM runs GROUP BY user_id
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
