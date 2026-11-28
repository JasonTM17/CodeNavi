# Hướng dẫn Đơn có giá trị cao hơn trung bình

Truy vấn con AVG(amount) tự bỏ NULL; điều kiện ngoài dùng dấu > nghiêm ngặt. Khi tất cả amount NULL, AVG là NULL và không có dòng được chọn. Bộ biên có các amount cùng bằng trung bình để phân biệt mutant dùng >=.

## Truy vấn tham chiếu

### postgresql

```sql
SELECT id, amount FROM orders WHERE amount > (SELECT AVG(amount) FROM orders)
```

### mysql

```sql
SELECT id, amount FROM orders WHERE amount > (SELECT AVG(amount) FROM orders)
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
