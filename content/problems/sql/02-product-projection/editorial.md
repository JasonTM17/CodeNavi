# Hướng dẫn Danh sách tên sản phẩm

Chiếu cột name của mỗi dòng. SQL SELECT thông thường giữ multiplicity; DISTINCT sẽ gộp các sản phẩm có cùng tên và sai yêu cầu. Khoảng trắng, chữ hoa và giá trị NULL là một phần của dữ liệu.

## Truy vấn tham chiếu

### postgresql

```sql
SELECT name FROM products
```

### mysql

```sql
SELECT name FROM products
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
