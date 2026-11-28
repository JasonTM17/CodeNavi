# Danh bạ tiền tố

insert(word) thêm từ, thêm trùng không tạo bản sao. search(word) kiểm tra từ chính xác. startsWith(prefix) kiểm tra có ít nhất một từ bắt đầu bằng prefix. Chuỗi rỗng được phép: prefix rỗng trả true khi danh bạ có ít nhất một từ. Chỉ dùng a–z.

**Giới hạn:** ≤ 2000 thao tác; mỗi chuỗi dài ≤ 100.

## Hướng giải

Có thể dùng trie cho thời gian theo độ dài chuỗi. Reference dùng tập hợp để minh họa rõ semantics trong giới hạn nhỏ; C++ dùng lower_bound. Mutant nhầm tìm tiền tố với tìm từ đầy đủ bị loại.

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.
