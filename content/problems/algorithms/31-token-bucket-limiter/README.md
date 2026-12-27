# Bộ giới hạn tốc độ Token Bucket

Xây dựng bộ rate limiter Token Bucket khởi đầu đầy capacity token. Mỗi lần gọi allow(timestampSec, cost) (timestampSec không giảm), nạp thêm (timestampSec − last) × refillPerSec token (không vượt capacity). Nếu còn đủ ≥ cost thì trừ token và trả true, ngược lại giữ nguyên số token và trả false. available() trả số token hiện tại.

**Giới hạn:** 0 ≤ capacity, refillPerSec, cost ≤ 10¹²; timestampSec không giảm.

## Hướng giải

Lần gọi đầu tiên neo last = timestampSec. Khi thời gian tiến lên, cần kẹp trần capacity và phòng tràn số khi nhân dt × rate (dùng BigInt trong JS, __int128 trong C++, chia kiểm trần trong Java). O(1) mỗi thao tác.

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.
