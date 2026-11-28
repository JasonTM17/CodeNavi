# Hướng dẫn Tài khoản chưa hoạt động trong ba mươi ngày

LEFT JOIN giữ tài khoản chưa có event, MAX lấy ngày cuối và HAVING kiểm tra NULL hoặc khoảng cách ít nhất 30 ngày so với mốc cố định. PostgreSQL trừ hai DATE; MySQL dùng DATEDIFF. Biên >= 30 khác > 30.

## Truy vấn tham chiếu

### postgresql

```sql
SELECT a.id, MAX(e.observed_on) AS last_seen FROM accounts a LEFT JOIN events e ON e.account_id=a.id GROUP BY a.id HAVING MAX(e.observed_on) IS NULL OR DATE '2026-06-30' - MAX(e.observed_on) >= 30
```

### mysql

```sql
SELECT a.id, MAX(e.observed_on) AS last_seen FROM accounts a LEFT JOIN events e ON e.account_id=a.id GROUP BY a.id HAVING MAX(e.observed_on) IS NULL OR DATEDIFF('2026-06-30', MAX(e.observed_on)) >= 30
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
