# Tổng kiện hàng tại các kho

Cho n số nguyên mô tả chênh lệch kiện hàng của n kho. Tính tổng có dấu.

**Input:** dòng đầu n; tiếp theo n số nguyên. **Output:** một số nguyên là tổng.

**Giới hạn:** 0 ≤ n ≤ 100000; |aᵢ| ≤ 10¹²; tổng nằm trong int64. JavaScript cần BigInt.

## Hướng giải

Cộng dồn bằng số nguyên 64 bit. Độ phức tạp O(n), bộ nhớ phụ O(1). Mutant luôn trả 0 bị loại bởi tổng dương, âm và tổng vượt 2^53.

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.
