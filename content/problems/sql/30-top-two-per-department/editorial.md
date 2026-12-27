# Hướng dẫn Hai mức lương cao nhất mỗi phòng ban

Dùng DENSE_RANK() PARTITION BY dept ORDER BY salary DESC để giữ mọi nhân viên đồng mức. Mutant dùng ROW_NUMBER() làm rơi người đồng hạng.

## Truy vấn tham chiếu

### postgresql

```sql
WITH ranked AS (SELECT dept, emp_id, salary, DENSE_RANK() OVER (PARTITION BY dept ORDER BY salary DESC) AS rnk FROM salaries) SELECT dept, emp_id, salary FROM ranked WHERE rnk <= 2
```

### mysql

```sql
WITH ranked AS (SELECT dept, emp_id, salary, DENSE_RANK() OVER (PARTITION BY dept ORDER BY salary DESC) AS rnk FROM salaries) SELECT dept, emp_id, salary FROM ranked WHERE rnk <= 2
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
