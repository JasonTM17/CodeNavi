# Tổng đường đi lớn nhất trong cây nhị phân

Một đường đi hợp lệ nối hai node bất kỳ trên cây nhị phân (có thể chỉ gồm 1 node), đi theo cạnh cha-con, mỗi node đi qua tối đa 1 lần. Tìm tổng giá trị lớn nhất trên một đường đi. Đảm bảo cây có ít nhất 1 node.

**Giới hạn:** 1 ≤ số node ≤ 50000; −10⁹ ≤ node.val ≤ 10⁹.

## Hướng giải

Duyệt post-order lặp (hoặc đệ quy) trả về đóng góp đơn nhánh lớn nhất max(0, gain) từ mỗi con. Cập nhật đáp án toàn cục bằng node.val + left + right. Dùng int64 để tránh tràn khi cộng nhiều node lớn và khởi tạo best bằng -∞ (không dùng 0 để xử lý đúng cây toàn số âm!).

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.
