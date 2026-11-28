# Hướng dẫn Đơn hàng đã thanh toán

Lọc trực tiếp status bằng phép so sánh chính xác với chuỗi paid. Không thêm điều kiện amount vì trạng thái thanh toán và việc biết số tiền là hai thuộc tính khác nhau. Amount 0 và NULL vẫn được giữ. Mutant thêm amount > 0 và làm mất các dòng hợp lệ.

## Truy vấn tham chiếu

### postgresql

```sql
SELECT id, amount FROM orders WHERE status = 'paid'
```

### mysql

```sql
SELECT id, amount FROM orders WHERE status = 'paid'
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
