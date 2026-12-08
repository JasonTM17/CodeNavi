# Hướng dẫn Chuỗi cấp quản lý có giới hạn

CTE đệ quy có anchor id 1 và bước nối manager_id. Depth tăng đúng một ở mỗi bước; điều kiện depth < 3 trước khi sinh con giới hạn kết quả đến depth 3. UNION ALL giữ các đường đi; vòng trong dữ liệu vẫn kết thúc nhờ giới hạn.

## Truy vấn tham chiếu

### postgresql

```sql
WITH RECURSIVE chain AS (SELECT id, name, 0 AS depth FROM employees WHERE id=1 UNION ALL SELECT e.id, e.name, c.depth+1 FROM employees e JOIN chain c ON e.manager_id=c.id WHERE c.depth<3) SELECT id,name,depth FROM chain
```

### mysql

```sql
WITH RECURSIVE chain AS (SELECT id, name, 0 AS depth FROM employees WHERE id=1 UNION ALL SELECT e.id, e.name, c.depth+1 FROM employees e JOIN chain c ON e.manager_id=c.id WHERE c.depth<3) SELECT id,name,depth FROM chain
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
