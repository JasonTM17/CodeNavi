# Hướng dẫn Tỷ lệ hoàn tất theo nhóm

LEFT JOIN giữ cả nhóm không có task. COUNT(k.id) đếm task thật, bao gồm status NULL; SUM(CASE...) đếm done. Nhân 100.0 trước khi chia để tránh chia nguyên; CAST decimal làm tròn hai số lẻ và CASE xử lý mẫu số 0.

## Truy vấn tham chiếu

### postgresql

```sql
SELECT t.id, CAST(CASE WHEN COUNT(k.id)=0 THEN 0 ELSE SUM(CASE WHEN k.status='done' THEN 1 ELSE 0 END)*100.0/COUNT(k.id) END AS DECIMAL(10,2)) AS completion_percent FROM teams t LEFT JOIN tasks k ON k.team_id=t.id GROUP BY t.id
```

### mysql

```sql
SELECT t.id, CAST(CASE WHEN COUNT(k.id)=0 THEN 0 ELSE SUM(CASE WHEN k.status='done' THEN 1 ELSE 0 END)*100.0/COUNT(k.id) END AS DECIMAL(10,2)) AS completion_percent FROM teams t LEFT JOIN tasks k ON k.team_id=t.id GROUP BY t.id
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
