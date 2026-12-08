# Hướng dẫn Doanh thu đã thu theo cửa hàng

Lọc paid trước khi GROUP BY store_id, sau đó COALESCE từng amount thành 0 và cộng. CAST kết quả về decimal giữ hợp đồng cột. Mutant cộng cả đơn chưa thanh toán hoặc đã hoàn tiền, nên có thể tăng doanh thu sai.

## Truy vấn tham chiếu

### postgresql

```sql
SELECT store_id, CAST(SUM(COALESCE(amount, 0)) AS DECIMAL(20,2)) AS revenue FROM orders WHERE status = 'paid' GROUP BY store_id
```

### mysql

```sql
SELECT store_id, CAST(SUM(COALESCE(amount, 0)) AS DECIMAL(20,2)) AS revenue FROM orders WHERE status = 'paid' GROUP BY store_id
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
