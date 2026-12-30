# Benchmark các OJ quốc tế

Tài liệu này ghi lại các đặc trưng được tham khảo từ [DMOJ/online-judge](https://github.com/DMOJ/online-judge), [DOMjudge/domjudge](https://github.com/DOMjudge/domjudge), [hydro-dev/Hydro](https://github.com/hydro-dev/Hydro) và mô hình hạ tầng công khai của LeetCode khi mở rộng CodeNavi. Đây là benchmark sản phẩm/kiến trúc, không phải cam kết sao chép nguyên xi một hệ thống.

## Tham khảo hạ tầng LeetCode

LeetCode tách nền tảng thành các lớp rõ ràng: client giải bài, API gateway + các domain service (problem/submission/user/contest), judge dispatcher/worker chạy sandbox cô lập, kho dữ liệu/testcase và CI/observability. CodeNavi ánh xạ các lớp đó vào taxonomy `apps/` · `packages/` · `workers/` · `content/` · `infra/` · `tests/` mà không phá vỡ modular monolith ADR 0009:

- **Client:** `apps/web/` (ESM SPA, route features + shared components/design-system).
- **API/product domains:** `apps/api/src/contexts/` (9 bounded contexts, controller/dto/service/repository của sealed oracle; production dùng 12 module `apps/server/modules/`) + `application/` composition root + `platform/` shared kernel.
- **Judge plane:** `apps/api/src/executors/{algorithm,pattern,sql,sysdesign}/` (mỗi track một thư mục, root chỉ còn facade tương thích), `workers/sql/` (Python worker chia lớp `contracts/grading/execution/transport/certification` + `cli.py`) và `packages/judge-*`.
- **Content & data:** `content/problems/` (problem bank), `content/game/` (campaign metadata), `platform/store/` + MongoDB ownership inventory.
- **Delivery/ops:** `infra/docker/` (compose cho gateway/spring-server/postgres, thêm `--profile judge` cho go-runner/sandbox/sql-worker và `--profile polyglot` cho redis-cache/mongo-projection; asset theo service trong `app/`, `gateway/`, `mongo/`, `sandbox/`, `sql/`), `infra/scripts/{gates,certify,content,ops,local}/` (gate, certification, content authoring/certification, backup/restore, local runtime) và `.github/workflows/ci.yml` (checks · browser · mongo, read-only, pinned actions).

Bản đồ đầy đủ và quy tắc bàn giao thư mục nằm ở [infrastructure-map.md](infrastructure-map.md) và [ADR 0012](adr/0012-leetcode-inspired-infrastructure-and-folder-topology.md). Những phần cố ý **không** sao chép: tách microservice/database vật lý trước khi có benchmark (ADR 0009), và UI/bề mặt sản phẩm đặc thù của LeetCode.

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
