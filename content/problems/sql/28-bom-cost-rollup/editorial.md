# Hướng dẫn Tổng chi phí định mức nguyên vật liệu (Recursive BOM)

UNION ALL giữ mọi nhánh trong DAG linh kiện (nếu 2 cụm cùng dùng part 3 thì phải cộng cả hai). Mutant dùng UNION sẽ gộp nhầm nhánh trùng.

## Truy vấn tham chiếu

### postgresql

```sql
WITH RECURSIVE tree AS (SELECT part_id, CAST(1 AS DECIMAL(20,0)) AS mult, 0 AS depth FROM parts WHERE part_id = 1 UNION ALL SELECT e.child_id, CAST(t.mult * e.qty AS DECIMAL(20,0)), t.depth + 1 FROM tree t JOIN bom_edges e ON e.parent_id = t.part_id WHERE t.depth < 5) SELECT p_root.part_id AS root_id, CAST(SUM(t.mult * p.unit_cost) AS DECIMAL(20,2)) AS total_cost FROM parts p_root JOIN tree t ON 1 = 1 JOIN parts p ON p.part_id = t.part_id WHERE p_root.part_id = 1 GROUP BY p_root.part_id
```

### mysql

```sql
WITH RECURSIVE tree AS (SELECT part_id, CAST(1 AS DECIMAL(20,0)) AS mult, 0 AS depth FROM parts WHERE part_id = 1 UNION ALL SELECT e.child_id, CAST(t.mult * e.qty AS DECIMAL(20,0)), t.depth + 1 FROM tree t JOIN bom_edges e ON e.parent_id = t.part_id WHERE t.depth < 5) SELECT p_root.part_id AS root_id, CAST(SUM(t.mult * p.unit_cost) AS DECIMAL(20,2)) AS total_cost FROM parts p_root JOIN tree t ON 1 = 1 JOIN parts p ON p.part_id = t.part_id WHERE p_root.part_id = 1 GROUP BY p_root.part_id
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
