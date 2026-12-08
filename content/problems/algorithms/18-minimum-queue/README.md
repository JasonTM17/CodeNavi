# Hàng đợi có truy vấn nhỏ nhất

Hỗ trợ push(value), pop() lấy phần tử đầu và minimum() xem giá trị nhỏ nhất mà không xóa. Khi rỗng, pop và minimum trả null. Giữ các giá trị trùng.

**Giới hạn:** ≤ 2000 thao tác; value int32.

## Hướng giải

Dùng queue thường và deque đơn điệu. Khi thêm, chỉ loại giá trị lớn hơn, giữ bản sao của giá trị bằng nhau. Mỗi phần tử vào/ra tối đa một lần. Mutant trả phần tử đầu thay vì minimum bị loại.

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.
