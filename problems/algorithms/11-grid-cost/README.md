# Chi phí đường trên lưới

Từ góc trên trái đến góc dưới phải, mỗi bước chỉ đi sang phải hoặc xuống. Chi phí là tổng giá trị các ô đã đi qua, gồm hai đầu. Trả chi phí nhỏ nhất. Lưới rỗng trả 0.

**Giới hạn:** hình chữ nhật h,w ≤ 100; mỗi ô 0…10⁶.

## Hướng giải

DP theo một hàng: d[c] là chi phí tốt nhất đến ô hiện tại; lấy min từ trên và trái. O(h×w), bộ nhớ O(w).

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.
