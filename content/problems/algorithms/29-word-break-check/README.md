# Tách chuỗi theo từ điển

Kiểm tra xem chuỗi text có thể ghép từ một hoặc nhiều từ trong dictionary (có thể lặp lại từ) hay không. Chuỗi text rỗng luôn trả true.

**Giới hạn:** 0 ≤ |text| ≤ 500; 0 ≤ |dictionary| ≤ 500; mỗi từ dài 1..50.

## Hướng giải

Duy trì dp[i] = true nếu tiền tố độ dài i tách được. Lưu từ điển vào hash set và chỉ kiểm tra độ dài từ có thật để tránh TLE do quay lui mũ trên chuỗi kiểu "aaaa...ab". O(n × L).

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.
