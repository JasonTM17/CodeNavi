# Hình chữ nhật lớn nhất trong biểu đồ cột

Cho biểu đồ gồm n cột liên tiếp độ rộng 1 và chiều cao heights[i] ≥ 0. Tìm diện tích hình chữ nhật lớn nhất nằm gọn trong biểu đồ. Kết quả trả về int64.

**Giới hạn:** 0 ≤ n ≤ 100000; 0 ≤ heights[i] ≤ 10⁹.

## Hướng giải

Duy trì stack đơn điệu tăng của chỉ số cột. Khi gặp cột thấp hơn (hoặc sentinel 0 ở cuối), pop cột đỉnh và tính diện tích với chiều rộng kéo dài đến phần tử trước đó trong stack. O(n) thời gian, O(n) bộ nhớ.

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.
