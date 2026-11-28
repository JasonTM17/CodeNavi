# Hướng dẫn Giao dịch mới nhất của tài khoản

ROW_NUMBER phân vùng theo account_id và sắp ngày giảm, id giảm. Chọn position 1 tạo đúng một dòng mỗi tài khoản; id là tiêu chí phá hòa xác định. Mutant id tăng chọn giao dịch cũ hơn khi trùng ngày.

## Truy vấn tham chiếu

### postgresql

```sql
WITH ranked AS (SELECT id, account_id, amount, ROW_NUMBER() OVER (PARTITION BY account_id ORDER BY occurred_on DESC, id DESC) AS position FROM transactions) SELECT account_id, id, amount FROM ranked WHERE position = 1
```

### mysql

```sql
WITH ranked AS (SELECT id, account_id, amount, ROW_NUMBER() OVER (PARTITION BY account_id ORDER BY occurred_on DESC, id DESC) AS position FROM transactions) SELECT account_id, id, amount FROM ranked WHERE position = 1
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
