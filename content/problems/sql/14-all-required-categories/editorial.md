# Hướng dẫn Mua đủ nhóm hàng yêu cầu

Hai lớp NOT EXISTS diễn đạt không có nhóm yêu cầu nào mà khách chưa mua. Nếu required_categories rỗng, mệnh đề đúng cho mọi khách hàng. Đếm số lượt mua không giải quyết được mua trùng hoặc nhóm ngoài danh sách.

## Truy vấn tham chiếu

### postgresql

```sql
SELECT c.id FROM customers c WHERE NOT EXISTS (SELECT 1 FROM required_categories r WHERE NOT EXISTS (SELECT 1 FROM purchases p WHERE p.customer_id=c.id AND p.category=r.category))
```

### mysql

```sql
SELECT c.id FROM customers c WHERE NOT EXISTS (SELECT 1 FROM required_categories r WHERE NOT EXISTS (SELECT 1 FROM purchases p WHERE p.customer_id=c.id AND p.category=r.category))
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
