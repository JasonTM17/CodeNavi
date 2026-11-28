# Benchmark các OJ quốc tế

Tài liệu này ghi lại các đặc trưng được tham khảo từ [DMOJ/online-judge](https://github.com/DMOJ/online-judge), [DOMjudge/domjudge](https://github.com/DOMjudge/domjudge) và [hydro-dev/Hydro](https://github.com/hydro-dev/Hydro) khi mở rộng CodeNavi. Đây là benchmark sản phẩm/kiến trúc, không phải cam kết sao chép nguyên xi một hệ thống.

## Đặc trưng lặp lại

- **Contest là không gian vận hành realtime:** ngoài scoreboard còn có clarification/announcement, trạng thái freeze và quyền xem record khác nhau giữa thí sinh, ban tổ chức và sau contest.
- **Scoreboard theo rule và export được:** Hydro có nhiều dạng scoreboard, DOMjudge nhấn mạnh cache/scorecache/rankcache để đọc nhanh ở quy mô lớn; CodeNavi ưu tiên projection replay-safe trước, materialization chỉ thêm khi có invalidation chứng minh được.
- **Danh sách submission công khai và xếp hạng:** DMOJ có global/per-problem/per-contest submission lists và ranking/virtual participation. CodeNavi không sao chép virtual participation vội vì cần rule thời gian/record visibility riêng.
- **Tổ chức/team là tầng riêng:** các hệ ICPC có team/organization/export metadata; CodeNavi V1 giữ contest open và registration cá nhân để không khóa sai phạm vi.
- **UX realtime phải có fallback:** countdown/auto-refresh chỉ là tiện ích trên client; dữ liệu có thẩm quyền vẫn là API/records, tránh tin tưởng trạng thái đồng hồ trình duyệt.

## Lát cắt áp dụng vào CodeNavi

1. **Clarification công khai trong contest:** thí sinh đã đăng ký đặt câu hỏi, creator/staff trả lời hoặc phát announcement. V1 hiển thị công khai để tránh kênh private chưa có moderation.
2. **Live contest shell:** countdown, trạng thái upcoming/running/ended, refresh scoreboard định kỳ khi đang xem; server vẫn xác thực window/freeze ở mọi request.
3. **Leaderboard practice:** xếp hạng theo authoritative finished submit records, không counter có thể cộng trùng; run/validation không tính.
4. **Design system:** các control có trạng thái hover/focus/disabled rõ ràng, responsive và dark/light tương đương nhau.

## Không đưa vào lát cắt này

- Virtual contest, team/organization, rating, anti-cheat và private clarification moderation: cần mô hình quyền/lịch sử/audit riêng, không nên bắt chước bề mặt UI rồi làm sai invariant.
- Materialized rank cache: DOMjudge cho thấy lợi ích scale, nhưng CodeNavi chỉ thêm sau khi có benchmark và proof invalidation theo record generation/update.
