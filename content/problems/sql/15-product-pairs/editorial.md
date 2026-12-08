# Hướng dẫn Cặp mặt hàng cùng đơn

Khử trùng cặp order_id/product_id trước khi self join. Điều kiện a.product_id < b.product_id tạo một hướng duy nhất và không ghép sản phẩm với chính nó. COUNT trên các đơn sau bước khử trùng cho đúng số đơn có cặp.

## Truy vấn tham chiếu

### postgresql

```sql
WITH unique_items AS (SELECT DISTINCT order_id, product_id FROM items) SELECT a.product_id AS first_product, b.product_id AS second_product, COUNT(*) AS order_count FROM unique_items a JOIN unique_items b ON a.order_id=b.order_id AND a.product_id<b.product_id GROUP BY a.product_id,b.product_id
```

### mysql

```sql
WITH unique_items AS (SELECT DISTINCT order_id, product_id FROM items) SELECT a.product_id AS first_product, b.product_id AS second_product, COUNT(*) AS order_count FROM unique_items a JOIN unique_items b ON a.order_id=b.order_id AND a.product_id<b.product_id GROUP BY a.product_id,b.product_id
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
