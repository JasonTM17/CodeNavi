# Hướng dẫn Đối soát sổ cái nội bộ và ngân hàng

Tách rõ 3 loại sai lệch bằng UNION ALL (tránh phụ thuộc FULL OUTER JOIN không có trên MySQL). So sánh NULL tường minh để bắt lỗi khi một bên NULL.

## Truy vấn tham chiếu

### postgresql

```sql
SELECT i.tx_id, 'MISSING_BANK' AS issue FROM internal_ledger i LEFT JOIN bank_settlement b ON b.tx_id = i.tx_id WHERE b.tx_id IS NULL UNION ALL SELECT b.tx_id, 'MISSING_INTERNAL' AS issue FROM bank_settlement b LEFT JOIN internal_ledger i ON i.tx_id = b.tx_id WHERE i.tx_id IS NULL UNION ALL SELECT i.tx_id, 'AMOUNT_MISMATCH' AS issue FROM internal_ledger i JOIN bank_settlement b ON b.tx_id = i.tx_id WHERE COALESCE(i.amount, -999999999) <> COALESCE(b.amount, -999999999) OR (i.amount IS NULL AND b.amount IS NOT NULL) OR (i.amount IS NOT NULL AND b.amount IS NULL)
```

### mysql

```sql
SELECT i.tx_id, 'MISSING_BANK' AS issue FROM internal_ledger i LEFT JOIN bank_settlement b ON b.tx_id = i.tx_id WHERE b.tx_id IS NULL UNION ALL SELECT b.tx_id, 'MISSING_INTERNAL' AS issue FROM bank_settlement b LEFT JOIN internal_ledger i ON i.tx_id = b.tx_id WHERE i.tx_id IS NULL UNION ALL SELECT i.tx_id, 'AMOUNT_MISMATCH' AS issue FROM internal_ledger i JOIN bank_settlement b ON b.tx_id = i.tx_id WHERE COALESCE(i.amount, -999999999) <> COALESCE(b.amount, -999999999) OR (i.amount IS NULL AND b.amount IS NOT NULL) OR (i.amount IS NOT NULL AND b.amount IS NULL)
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
