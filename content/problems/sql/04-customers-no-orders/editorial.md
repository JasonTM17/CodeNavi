# Hướng dẫn Khách hàng chưa có đơn

Dùng NOT EXISTS tương quan theo customer_id: một khách hàng được chọn khi không có bất kỳ đơn tương ứng. Không lọc trạng thái trong truy vấn con. Mutant chỉ xét paid nên nhầm khách có đơn pending/refunded là chưa từng đặt hàng.

## Truy vấn tham chiếu

### postgresql

```sql
SELECT c.id, c.name FROM customers c WHERE NOT EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = c.id)
```

### mysql

```sql
SELECT c.id, c.name FROM customers c WHERE NOT EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = c.id)
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
