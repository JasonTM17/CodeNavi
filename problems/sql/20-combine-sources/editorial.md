# Hướng dẫn Gộp báo cáo từ hai nguồn

UNION ALL nối hai luồng dòng mà không khử trùng. Các cột cùng vị trí có cùng kiểu theo schema. UNION thông thường xóa các dòng bằng nhau, vi phạm yêu cầu giữ mọi lần xuất hiện kể cả NULL.

## Truy vấn tham chiếu

### postgresql

```sql
SELECT label,amount FROM source_a UNION ALL SELECT label,amount FROM source_b
```

### mysql

```sql
SELECT label,amount FROM source_a UNION ALL SELECT label,amount FROM source_b
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
