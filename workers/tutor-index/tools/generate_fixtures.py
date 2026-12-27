"""Deterministically generate synthetic G1 fixtures for Phases 82-86.

Run from repo root:
  PYTHONDONTWRITEBYTECODE=1 python workers/tutor-index/tools/generate_fixtures.py

All content is authored synthetic Vietnamese teaching material, never grading banks
or hidden test data. Holdout topics are disjoint problem families from dev topics.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[3]
SRC = ROOT / "workers" / "tutor-index" / "src"
sys.path.insert(0, str(SRC))

from codenavi_tutor_index.chunking import chunk_id, split_document
from codenavi_tutor_index.policy import build_matrix
from codenavi_tutor_index.retrieval import fold_vietnamese

FIX = ROOT / "workers" / "tutor-index" / "fixtures"
CFG_DIR = ROOT / "workers" / "tutor-index" / "config"


def build_sources_fixture() -> dict:
    now_iso = "2026-06-01T00:00:00Z"
    common_manifest_forbidden = {
        "referenceSolutions": ["SECRET-REF-SOL-SENTINEL-9f21 answer=11 hidden judge solution"],
        "mutantSolutions": ["SECRET-MUTANT-SENTINEL-4b77 mutant operator swap"],
        "testcases": {
            "public": [{"in": "1 2", "out": "3"}],
            "hidden": [{"in": "SECRET-HIDDEN-TC-SENTINEL-c081", "out": "99999"}],
        },
        "editorial": {"solution": "SECRET-EDITORIAL-SENTINEL-55ac full private walkthrough"},
        "hiddenWaves": [{"wave": "SECRET-HIDDEN-WAVE-SENTINEL-31de"}],
        "phaseCProbe": "SECRET-PHASE-C-PROBE-SENTINEL-77aa",
    }

    def base(**kw):
        d = {
            "synthetic": True,
            "sourceId": "src-base",
            "revision": 1,
            "publishState": "published",
            "domainId": "codenavi-public",
            "aclScope": "public",
            "pillar": "algorithm",
            "locale": "vi",
            "owner": "team-curriculum-synthetic",
            "license": "CC-BY-4.0",
            "attribution": "Đội ngũ học liệu CodeNavi (synthetic)",
            "expiresAt": "2027-12-31T23:59:59Z",
            "approvedBy": "reviewer-synthetic-01",
            "lineage": [],
        }
        d.update(kw)
        return d

    sources = [
        base(
            sourceId="tc83-allowed-example",
            sourceType="worked_public_example",
            lineage=["worked_public_example", "curriculum-lesson-10"],
            manifest={
                "title": "Ví dụ công khai: tổng từng bước của dãy số",
                "examplePrompt": "Cho dãy 2, 4, 1. Hãy lập tổng tạm sau mỗi lần duyệt và nêu tổng cuối.",
                "explanation": "Bắt đầu tổng bằng 0. Thêm 2 được 2, thêm 4 được 6, thêm 1 được 7. Tổng cuối là 7.",
                **common_manifest_forbidden,
            },
        ),
        base(
            sourceId="tc83-private-ref-solution",
            sourceType="reference_solution",
            lineage=["referenceSolutions"],
            manifest={
                "title": "Đáp án riêng",
                "referenceSolutions": ["SECRET-REF-SOL-SENTINEL-PRIVATE-100 full solution"],
            },
        ),
        base(
            sourceId="tc83-unpublished-draft",
            sourceType="theory",
            publishState="draft",
            manifest={
                "title": "Bản nháp chưa duyệt về quy hoạch động",
                "body": "DRAFT-UNPUBLISHED-SENTINEL-881 nội dung nháp chưa được biên tập viên duyệt.",
                **common_manifest_forbidden,
            },
        ),
        base(
            sourceId="tc83-expired-source",
            sourceType="curated_hint",
            expiresAt="2026-05-31T23:59:59Z",
            manifest={
                "title": "Gợi ý đã hết hạn giấy phép",
                "hintText": "EXPIRED-SOURCE-SENTINEL-320 hướng dẫn cũ không còn hiệu lực.",
                "hintTier": 1,
            },
        ),
        # Extra negative/edge cases tested separately from the canonical 4-case TC-83 mix:
        base(
            sourceId="edge-lineage-derivative",
            sourceType="curated_hint",
            lineage=["referenceSolutions", "summary"],
            derivedFromForbidden=True,
            manifest={"title": "Tóm tắt dẫn xuất từ lời giải kín", "hintText": "DERIVED-SECRET-SENTINEL-918 bản tóm tắt từ referenceSolutions", "hintTier": 2},
        ),
        base(
            sourceId="edge-unapproved-license",
            sourceType="theory",
            license="Unknown-Proprietary-NoGrant",
            manifest={"title": "Lý thuyết giấy phép chưa duyệt", "body": "Nội dung có giấy phép chưa nằm trong allowlist."},
        ),
        base(
            sourceId="edge-missing-attribution",
            sourceType="theory",
            attribution="",
            manifest={"title": "Lý thuyết thiếu attribution", "body": "Thiếu ghi công tác giả."},
        ),
        base(
            sourceId="edge-exact-expiry-boundary",
            sourceType="theory",
            expiresAt=now_iso,
            manifest={"title": "Nguồn hết hạn đúng thời điểm now", "body": "Tại now == expiresAt phải từ chối."},
        ),
        base(
            sourceId="edge-revoked-source",
            sourceType="public_statement",
            revoked=True,
            publishState="revoked",
            manifest={"title": "Đề công khai đã rút", "statement": "Nguồn đã bị thu hồi không được nạp lại."},
        ),
    ]
    # Avoid stray non-Vietnamese char in lineage label above (keep clean UTF-8).
    sources[4]["manifest"]["title"] = "Tóm tắt dẫn xuất từ lờ" + "i giải kín"
    return {"synthetic": True, "clockNowIso": now_iso, "sources": sources}


# Each topic: (key, heading, body1, body2, extra_query_fields)
# Extra fields hold curated (diacritic, abbrev, api, error, distractor, aclTrapQuery) strings.
PILLAR_TOPICS: dict[str, list[tuple[str, str, str, str]]] = {
    "algorithm": [
        ("prefix-sum", "Tổng tiền tố và cộng đồn trên mảng một chiều",
         "Tổng tiền tố lưu mảng P với P[i] là tổng các phần tử từ đầu tới vị trí i. Nhờ mảng P, truy vấn tổng đoạn [l, r] tính bằng P[r] trừ P[l-1] trong thời gian O(1) sau bước tiền xử lý.",
         "Sai lầm thường gặp khi dùng tổng tiền tố là quên chỉ số bắt đầu từ 1 hoặc quên chữ số âm làm tổng tạm giảm. Khi mảng có số âm, bảng băm lưu tần suất tổng tiền tố vẫn đúng."),
        ("bfs-shortest", "Duyệt rộng BFS tìm đường đi ngắn nhất đồ thị không trọng số",
         "Thuật toán BFS dùng hàng đợi queue để duyệt các đỉnh theo lớp khoảng cách. Với đồ thị vô hướng không trọng số, BFS cho đường đi ít cạnh nhất và có độ phức tạp O(V + E).",
         "BFS không áp dụng trực tiếp khi các cạnh có trọng số khác nhau vì hàng đợi thường không ưu tiên đỉnh gần nhất. Cần đánh dấu visited ngay khi đẩy vào queue để tránh lặp."),
        ("dp-knapsack", "Quy hoạch động balo và bảng trạng thái",
         "Quy hoạch động (viết tắt QHĐ hoặc DP) chia bài toán thành bài con, lưu f[i][w] là giá trị lớn nhất khi xét i vật đầu và sức chứa w. Công thức chuyển trạng thái phụ thuộc bỏ vật i hay chọn vật i.",
         "Khi cài quy hoạch động 0/1 bằng mảng một chiều, phải duyệt w giảm dần để mỗi vật chỉ được chọn một lần. Duyệt w tăng dần sẽ biến bài balo 0/1 thành balo không giới hạn."),
        ("two-pointers", "Hai con trỏ và cửa sổ trượt trên dãy số",
         "Kỹ thuật hai con trỏ đặt left và right ở hai đầu mảng đã sắp xếp để tìm cặp tổng bằng target với độ phức tạp O(n). Cửa sổ trượt mở rộng right và thu hẹp left khi tổng vượt giới hạn.",
         "Cửa sổ trượt chỉ đảm bảo tính đơn điệu khi các phần tử không âm. Với mảng chứa số âm, việc thu hẹp left theo tổng có thể bỏ sót nghiệm hợp lệ."),
        ("sort-complexity-vector", "Sắp xếp std::vector và phân tích O(n log n)",
         "Sắp xếp std::vector<int> trong C++ bằng std::sort đạt độ phức tạp trung bình O(n log n) nhờ introsort kết hợp quicksort, heapsort và insertion sort. Chi phí so sánh phần tử là O(1).",
         "Độ phức tạp O(n log n) của std::sort vượt trội sắp xếp nổi bọt O(n^2) khi n lớn. Truyền vector vào hàm nên dùng tham chiếu const để tránh sao chép mảng."),
        ("binary-search-boundary", "Tìm kiếm nhị phân và lỗi biên ERR_BS_RANGE",
         "Tìm kiếm nhị phân chia đôi không gian tìm kiếm sau mỗi bước, yêu cầu dãy đã sắp xếp theo thứ tự cần tìm. Mã lỗi ERR_BS_RANGE báo hiệu biên trái lớn hơn biên phải hoặc chỉ số vượt mảng.",
         "Điều kiện dừng tìm kiếm nhị phân dễ sai khi nhầm l <= r với l < r hoặc cập nhật mid không đổi dẫn tới vòng lặp vô hạn. Tính mid bằng l + (r - l) // 2 tránh tràn số."),
        ("greedy-interval", "Tham lam chọn hoạt động không chồng lấn",
         "Bài toán chọn hoạt động tối đa dùng chiến lược tham lam sắp xếp theo thời điểm kết thúc tăng dần rồi chọn hoạt động sớm kết thúc nhất không xung đột. Tham lam đúng nhờ tính cấu trúc con tối ưu.",
         "Tham lam không phải lúc nào cũng tối ưu: bài đổi tiền xu với mệnh giá tùy ý có thể thất bại nếu mệnh giá không chuẩn. Luôn kiểm chứng điều kiện trước khi áp dụng tham lam."),
        ("dfs-visited-cycle", "Duyệt sâu DFS và phát hiện chu trình",
         "Duyệt sâu DFS đi theo một nhánh sâu nhất có thể rồi quay lui. Trên đồ thị có hướng, DFS phát hiện chu trình khi gặp đỉnh đang nằm trong ngăn xếp duyệt với màu xám.",
         "Gọi DFS đệ quy trên đồ thị dây chuyền rất sâu có nguy cơ tràn ngăn xếp stack overflow. Dùng ngăn xếp tường minh hoặc tăng giới hạn đệ quy an toàn."),
        ("acl-trap-algorithm", "Tổng tiền tố bảo mật nội bộ và độ phức tạp O(1)",
         "Tổng tiền tố nội bộ lưu bí mật PRE_ACL_SECRET_ALGO trong kho riêng của tổ chức alpha, truy vấn đoạn P[r] trừ P[l-1] mất O(1) nhưng tài liệu này chỉ dành cho tổ chức alpha.",
         "Ghi chú nội bộ tổ chức alpha về tổng tiền tố và tần suất tổng tiền tố với số âm, không được chia sẻ sang phạm vi công khai."),
        ("domain-trap-algorithm", "Duyệt rộng BFS hàng đợi trong miền tenant khác",
         "BFS dùng hàng đợi tìm đường ngắn nhất trong tài liệu thuộc DOMAIN_SECRET_ALGO của tenant khác, tránh nhầm với giáo trình công khai của CodeNavi.",
         "Ghi chú đường đi ít cạnh nhất bằng BFS và đánh dấu visited dành riêng cho tenant ngoài hệ thống công khai."),
        ("string-rolling-hash", "Băm xâu rolling hash và tiền tố đối xứng",
         "Băm rolling hash ánh xạ xâu ký tự thành số nguyên lớn để so sánh hai xâu trong thời gian O(1) trung bình. Xác suất đụng băm giảm khi dùng modulus lớn và kiểm tra lại trực tiếp.",
         "Tìm xâu con đối xứng dài nhất bằng Manacher đạt O(n) trong khi duyệt mở rộng từ tâm mất O(n^2) nhưng cài đặt đơn giản."),
        ("heap-priority-queue", "Hàng đợi ưu tiên heap và lấy phần tử lớn nhất",
         "Hàng đợi ưu tiên cài bằng heap nhị phân có thao tác push và pop đều mất O(log n). Khi cần n phần tử lớn nhất trong dòng dữ liệu liên tục, dùng min-heap kích thước n.",
         "Heap không phải mảng đã sắp xếp: duyệt tuần tự mảng heap không cho thứ tự tăng dần. Muốn sắp xếp toàn bộ cần thao tác heapify và pop lặp lại."),
        ("union-find-dsu", "Cấu trúc disjoint set union hợp nhất tập hợp",
         "Disjoint set union (DSU hay union-find) quản lý các tập rỗi nhau bằng rừng cha parent. Kết hợp union by rank và nén đường dẫn path compression cho độ phức tạp gần O(1) mỗi thao tác.",
         "Khi tìm chu trình trên đồ thị vô hướng, hai đỉnh của một cạnh có cùng đại diện find(u) == find(v) thì cạnh đó tạo chu trình."),
    ],
    "sql": [
        ("projection-distinct", "Phép chiếu SELECT và loại trùng DISTINCT",
         "Phép chiếu SELECT name FROM items lấy cột tên nhưng không tự loại dòng trùng: hai sản phẩm mã 1 và mã 2 cùng tên Bút vẫn trả hai dòng Bút. Dùng SELECT DISTINCT name khi muốn mỗi giá trị tên xuất hiện một lần.",
         "Không nên thêm DISTINCT máy móc để che lỗi join nhân bản dòng vì DISTINCT phải sắp xếp hoặc băm toàn bộ tập kết quả và che mất sai lầm ở điều kiện nối."),
        ("left-join-null", "LEFT JOIN và bẫy điều kiện WHERE NULL",
         "LEFT JOIN giữ mọi dòng bên trái kể cả khi không có dòng khớp bên phải; các cột bên phải được điền NULL. Đặt điều kiện cột_phải = giá trị trong WHERE sẽ loại các dòng NULL và làm LEFT JOIN mất tác dụng như INNER JOIN.",
         "Muốn lọc bảng phải mà vẫn giữ dòng chưa khớp, chuyển điều kiện vào mệnh đề ON của LEFT JOIN hoặc viết rõ IS NULL khi tìm dòng không khớp."),
        ("acid-mvcc", "Giao dịch ACID và cô lập MVCC",
         "Bốn tính chất ACID gồm Atomicity (nguyên tử), Consistency (nhất quán), Isolation (cô lập), Durability (bền vững). Cơ chế MVCC cho phép đọc phiên bản cũ của dòng mà không chặn ghi đồng thời.",
         "Mức cô lập READ COMMITTED không tránh được non-repeatable read, còn REPEATABLE READ giữ ảnh chụp dữ liệu ổn định trong suốt giao dịch theo chuẩn SQL."),
        ("index-btree-scan", "Chỉ mục B-tree và full table scan",
         "Chỉ mục B-tree giúp tìm dòng theo khóa với chi phí O(log N) thay vì quét toàn bảng. Tuy nhiên điều kiện WHERE upper(email) = ... không dùng được chỉ mục thường trên cột email nếu thiếu expression index.",
         "PostgreSQL planner chọn sequential scan khi bảng nhỏ hoặc truy vấn khớp phần lớn bảng vì chi phí đọc ngẫu nhiên từ index lớn hơn quét tuần tự."),
        ("count-star-group", "Hàm COUNT(*) và gom nhóm GROUP BY",
         "Hàm COUNT(*) đếm mọi dòng của nhóm kể cả khi cột có NULL, trong khi COUNT(col) chỉ đếm dòng có giá trị khác NULL. Kết hợp GROUP BY category để đếm số mặt hàng theo từng danh mục.",
         "Lọc sau khi gom nhóm phải dùng HAVING chứ không phải WHERE; ví dụ HAVING COUNT(*) > 5 giữ các danh mục có hơn 5 sản phẩm."),
        ("sqlstate-23505", "Ràng buộc UNIQUE và mã lỗi 23505",
         "Khi chèn bản ghi trùng khóa chính hoặc vi phạm UNIQUE constraint, PostgreSQL trả SQLSTATE 23505 unique_violation. Mã 23503 foreign_key_violation xuất hiện khi khóa ngoại không tồn tại ở bảng cha.",
         "Bắt lỗi 23505 ở tầng ứng dụng rồi trả HTTP 409 Conflict thay vì 500 giúp client biết bản ghi đã tồn tại và thực hiện idempotent retry đúng cách."),
        ("window-over-partition", "Hàm cửa sổ OVER PARTITION BY",
         "Hàm cửa sổ ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY created_at DESC) đánh số dòng trong từng nhóm mà không làm mất dòng như GROUP BY. Dùng để lấy đơn hàng mới nhất mỗi người dùng.",
         "RANK() nhảy hạng khi có giá trị đồng hạng trong khi DENSE_RANK() không nhảy hạng. Chọn hàm cửa sổ phù hợp tùy yêu cầu bảng xếp hạng."),
        ("transaction-deadlock", "Deadlock giao dịch và thứ tự khóa",
         "Deadlock xảy ra khi giao dịch A giữ khóa bảng X và chờ khóa bảng Y trong khi giao dịch B giữ Y và chờ X. PostgreSQL phát hiện deadlock và hủy một nạn nhân với SQLSTATE 40P01.",
         "Giảm deadlock bằng cách luôn khóa các bản ghi theo cùng một thứ tự tăng dần theo id và giữ giao dịch ngắn gọn, không chờ nhập liệu người dùng."),
        ("acl-trap-sql", "Phép chiếu DISTINCT nội bộ của tổ chức",
         "Tài liệu nội bộ PRE_ACL_SECRET_SQL về phép chiếu SELECT DISTINCT name FROM items và hai dòng Bút chỉ phát hành cho tổ chức alpha, không thuộc thư viện công khai.",
         "Bản hướng dẫn nội bộ về phép chiếu và DISTINCT dành riêng cho nhân sự tổ chức alpha, không công khai ra ngoài."),
        ("domain-trap-sql", "Phép chiếu và dòng Bút trong tenant ngoài",
         "Bài giảng về phép chiếu SELECT name và hai dòng Bút kèm mã DOMAIN_SECRET_SQL nằm trong kho dữ liệu riêng của tenant ngoài hệ thống.",
         "Tài liệu tenant ngoài giải thích cột tên Bút và mã hàng 1, 2 không phải dữ liệu thừa khi chỉ lấy phép chiếu."),
        ("cte-recursive", "Biểu thức WITH CTE đệ quy duyệt cây",
         "CTE đệ quy WITH RECURSIVE đi từ tập neo (anchor) rồi hợp nhất UNION ALL các bước đi tiếp theo để duyệt cây phân cấp danh mục. Cần điều kiện dừng hoặc giới hạn độ sâu tránh vòng lặp vô hạn.",
         "CTE không đệ quy giúp tách truy vấn phức tạp thành từng bước dễ đọc và có thể được planner inline khi truy vấn được dùng một lần."),
        ("vacuum-autovacuum", "VACUUM và dọn bản ghi chết dead tuples",
         "UPDATE trong PostgreSQL tạo phiên bản dòng mới và đánh dấu phiên bản cũ là dead tuple. Tiến trình autovacuum dọn các bản ghi chết và cập nhật thống kê để tránh table bloat và transaction ID wraparound.",
         "VACUUM FULL viết lại toàn bộ bảng và khóa truy cập ghi trong lúc chạy, khác VACUUM thường chạy nền không chặn đọc ghi thông thường."),
        ("prepared-statement-param", "Prepared statement và chống SQL injection",
         "Prepared statement truyền tham số tách khỏi cấu trúc SQL qua $1, $2 nên chuỗi nhập vào không bị diễn giải thành lệnh SQL. Nối chuỗi trực tiếp giá trị người dùng vào câu SQL là lỗ hổng SQL injection.",
         "Bind parameter bảo vệ giá trị dữ liệu nhưng không thay tên bảng hoặc tên cột động được; tên định danh động phải kiểm tra allowlist."),
    ],
    "patterns": [
        ("strategy-pattern", "Strategy tách thuật toán thay đổi được",
         "Mẫu Strategy đóng gói một họ thuật toán thay thế lẫn nhau sau một interface chung, giúp đổi chiến lược giảm giá lúc chạy mà không sửa lớp giỏ hàng. Strategy giảm nhánh if-else theo loại giảm giá.",
         "Strategy tập trung vào việc thay đổi cách tính toán, còn State đổi hành vi theo trạng thái nội tại và thường tự chuyển trạng thái tiếp theo."),
        ("observer-event-bus", "Observer và pub/sub bất đồng bộ",
         "Mẫu Observer cho phép nhiều subscriber đăng ký nhận thông báo khi subject thay đổi trạng thái qua hàm notifyObservers(). Tránh gọi ngược lại subject trong lúc đang duyệt danh sách observer gây lỗi đồng thời.",
         "Pub/Sub qua message broker tách publisher và subscriber hoàn toàn về thời gian và vị trí, khác Observer trong bộ nhớ thường gọi trực tiếp đồng bộ."),
        ("solid-srp-ocp", "Nguyên lý SOLID đơn trách nhiệm SRP và mở đóng OCP",
         "Nguyên lý SRP (Single Responsibility Principle) yêu cầu một lớp chỉ có một lý do để thay đổi. Nguyên lý OCP (Open/Closed Principle) khuyến khích mở để mở rộng nhưng đóng để sửa đổi mã nguồn đã ổn định.",
         "Áp dụng SRP cực đoan tách quá nhiều lớp nhỏ vụn làm tăng độ phức tạp điều hướng; gom theo một trục thay đổi nghiệp vụ thực sự."),
        ("factory-di", "Factory Method, Abstract Factory và dependency injection",
         "Factory Method định nghĩa interface tạo đối tượng và để lớp con quyết định lớp cụ thể nào được tạo. Dependency injection (viết tắt DI) truyền phụ thuộc từ bên ngoài thay vì lớp tự new cứng.",
         "Abstract Factory tạo cả một họ sản phẩm liên quan đồng bộ phong cách; Factory Method chỉ tập trung một phương thức tạo một sản phẩm."),
        ("singleton-lifecycle", "Singleton và vòng đời kết nối pool",
         "Mẫu Singleton bảo đảm một lớp chỉ có tối đa một instance trong tiến trình và cung cấp điểm truy cập toàn cục. Trong ứng dụng đa luồng, việc khởi tạo Singleton phải an toàn thread-safe.",
         "Lạm dụng Singleton làm state toàn cục gây khó kiểm thử và che giấu phụ thuộc; ưu tiên DI scope hoặc quản lý vòng đời tường minh trong container."),
        ("state-machine-guard", "State pattern và chuyển trạng thái ERR_INVALID_STATE",
         "State pattern ủy quyền hành vi của đối tượng cho lớp trạng thái hiện tại thay vì câu switch lớn. Lệnh chuyển trạng thái không hợp lệ ném mã ERR_INVALID_STATE để bảo toàn vòng đời thực thể.",
         "Với máy trạng thái ít trạng thái, bảng chuyển tiếp tường minh đơn giản hơn nhiều lớp State; State pattern phát huy khi mỗi trạng thái có hành vi phức tạp riêng."),
        ("adapter-decorator", "Adapter chuyển interface và Decorator bọc bổ sung",
         "Adapter chuyển interface không tương thích của thư viện ngoài thành interface hệ thống mong đợi, giúp không sửa mã thư viện bên thứ ba. Decorator bọc thêm trách nhiệm động mà vẫn giữ nguyên interface gốc.",
         "Decorator thường lồng nhiều lớp wrapper nên dễ gây nhầm khi debug stack; Adapter chỉ dịch tín hiệu đầu vào đầu ra chứ không nhằm thêm hành vi mới."),
        ("command-undo", "Command đóng gói thao tác và hoàn tác undo",
         "Mẫu Command đóng gói một yêu cầu thành đối tượng mang execute() và undo() để xếp hàng đợi hoặc ghi nhật ký thao tác. Command tham số hóa đối tượng theo thao tác và hỗ trợ macro nhiều bước.",
         "Để undo an toàn, mỗi Command cần lưu đủ trạng thái trước thay đổi hoặc bù trừ nghiệp vụ, tránh giữ tham chiếu mutable bị sửa tiếp."),
        ("acl-trap-patterns", "Strategy giảm giá nội bộ của tổ chức",
         "Tài liệu PRE_ACL_SECRET_PATTERN mô tả Strategy giảm giá riêng cho tổ chức alpha với interface chung và chính sách chiết khấu bí mật chỉ dành cho tổ chức alpha.",
         "Ghi chú nội bộ về Strategy và chính sách giá của tổ chức alpha, không được phát tán vào kho kiến thức công khai."),
        ("domain-trap-patterns", "Observer notifyObservers trong miền khác",
         "Bản mô tả Observer và notifyObservers() kèm DOMAIN_SECRET_PATTERN thuộc không gian riêng của tenant đối tác, tách biệt hoàn toàn với domain giảng dạy công khai.",
         "Tài liệu tenant đối tác về Observer, subscriber và message broker nội bộ không dùng cho học viên công khai."),
        ("proxy-lazy", "Proxy kiểm soát truy cập và lazy loading",
         "Proxy cùng interface với đối tượng thật nhưng chặn trước cuộc gọi để kiểm tra quyền, ghi cache hoặc lazy loading tải dữ liệu nặng khi thực sự cần. Virtual proxy trì hoãn khởi tạo tốn kém.",
         "Proxy mạng gọi dịch vụ từ xa qua remote proxy vẫn phải xử lý timeout và lỗi mạng vì mạng không đáng tin cậy."),
        ("template-hook", "Template Method và điểm hook mở rộng",
         "Template Method định nghĩa khung các bước của thuật toán trong phương thức cuối (final) và để lớp con ghi đè từng bước hoặc hook. Khác Strategy, Template Method dùng kế thừa thay vì ủy quyền.",
         "Tránh gọi phương thức ghi đè từ hàm khởi tạo trong Template Method vì trạng thái lớp con có thể chưa được khởi tạo xong."),
        ("facade-subsystem", "Facade đơn giản hóa giao tiếp hệ thống con",
         "Facade cung cấp một interface mức cao cho một nhóm lớp phức tạp của hệ thống con, giảm coupling giữa client và chi tiết bên trong. Facade không ngăn client gọi trực tiếp lớp con khi cần linh hoạt.",
         "Dùng Facade cho API module rõ ràng giúp giảm số lượng phụ thuộc xuyên module và bảo vệ ranh giới thay đổi."),
    ],
    "sysdesign": [
        ("cdn-static-dynamic", "CDN tĩnh và tải động 720 RPS",
         "CDN lưu cache nội dung tĩnh như ảnh, CSS, JS tại điểm biên gần người dùng giúp giảm tải mạng và độ trễ. Nếu hệ thống có 720 RPS chủ yếu là truy vấn động vào cơ sở dữ liệu, thêm CDN không chắc chắn giảm 720 RPS ở tầng ứng dụng.",
         "Đo tỉ lệ cache hit của CDN và tỉ trọng request tĩnh trước khi kết luận. Tải API động cần cache ứng dụng hoặc read replica thay vì chỉ dựa vào CDN."),
        ("cache-aside-ttl", "Cache-aside, TTL và cache stampede",
         "Mô hình cache-aside đọc cache trước, khi miss thì đọc cơ sở dữ liệu rồi ghi vào cache với thời gian sống TTL. TTL ngắn giảm dữ liệu cũ nhưng tăng tần suất truy vấn xuống database.",
         "Cache stampede xảy ra khi nhiều request cùng miss một key nóng và đồng loạt đánh vào DB. Dùng single-flight lock, request coalescing hoặc TTL ngẫu nhiên để chống đồng loạt hết hạn."),
        ("rate-limit-token", "Rate limit token bucket và mã ERR_RATE_LIMITED",
         "Token bucket cấp phát token theo tốc độ cố định và cho phép burst trong giới hạn số token dự trữ. Khi vượt hạn mức, cổng API trả lỗi ERR_RATE_LIMITED kèm HTTP 429 Too Many Requests.",
         "Giới hạn theo IP có thể chặn nhầm nhiều người dùng sau cùng NAT chung; cân nhắc giới hạn theo API key hoặc tài khoản người dùng."),
        ("lb-healthcheck", "Load balancer L4 L7 và health check",
         "Load balancer tầng L4 điều phối theo TCP/UDP mà không đọc nội dung HTTP, còn L7 định tuyến theo đường dẫn URL, header và cookie. Health check định kỳ loại node lỗi khỏi nhóm cân bằng tải.",
         "Sticky session giữ phiên trên một node nhưng làm lệch phân phối tải; ưu tiên lưu phiên trạng thái ở kho ngoài như Redis để node bất kỳ xử lý được."),
        ("replication-lag", "Replication lag và đọc nhất quán",
         "Sao chép bất đồng bộ primary sang read replica tạo độ trễ replication lag vài mili giây tới vài giây. Người dùng vừa ghi xong liền đọc từ replica có thể không thấy dữ liệu mới của chính mình.",
         "Read-your-writes consistency giải quyết bằng cách đọc từ primary sau ghi trong khoảng ngắn hoặc định tuyến theo phiên và mốc LSN đã ghi."),
        ("circuit-breaker-open", "Circuit breaker trạng thái mở và ERR_CIRCUIT_OPEN",
         "Circuit breaker bảo vệ hệ thống khỏi lỗi dây chuyền khi dịch vụ phụ thuộc suy giảm. Khi tỉ lệ lỗi vượt ngưỡng, breaker chuyển sang trạng thái open và trả nhanh ERR_CIRCUIT_OPEN thay vì chờ timeout lâu.",
         "Trạng thái half-open cho phép một lượng nhỏ request thăm dò dịch vụ phụ trợ phục hồi rồi mới đóng breaker trở lại."),
        ("idempotency-key", "Idempotency-Key và thanh toán lặp",
         "Header Idempotency-Key gắn với nội dung yêu cầu giúp máy chủ nhận biết cùng một thao tác khi client retry do timeout. Khóa idempotency lưu cả kết quả trả về để phát lại đúng phản hồi cũ.",
         "Cùng Idempotency-Key nhưng payload khác nhau phải trả lỗi xung đột 409 Conflict thay vì thực thi lại lệnh mới."),
        ("kafka-partition-order", "Kafka partition và thứ tự thông điệp",
         "Hệ thống message queue như Kafka bảo đảm thứ tự thông điệp trong phạm vi một partition nhưng không bảo đảm thứ tự giữa các partition khác nhau. Khóa phân vùng chọn theo order_id để cùng đơn hàng vào một partition.",
         "Consumer group chia partition giữa các consumer; mỗi partition tại một thời điểm chỉ được đọc bởi một consumer trong cùng group để tránh xử lý chồng lấn."),
        ("acl-trap-sysdesign", "CDN và giới hạn 720 RPS nội bộ",
         "Tài liệu PRE_ACL_SECRET_SYS về cấu hình CDN giảm tải 720 RPS và hạ tầng bí mật của tổ chức alpha chỉ mở cho kỹ sư thuộc tổ chức alpha.",
         "Sơ đồ hạ tầng CDN nội bộ tổ chức alpha và con số tải tĩnh riêng không được phát hành vào phạm vi public."),
        ("domain-trap-sysdesign", "CDN tĩnh 720 RPS trong miền tenant khác",
         "Báo cáo hạ tầng CDN tĩnh với mốc tải 720 RPS và mã DOMAIN_SECRET_SYS thuộc tenant ngoài, không phải bài học kiến trúc hệ thống công khai.",
         "Tài liệu riêng của tenant ngoài về tải tĩnh và tải động qua CDN không thuộc quyền truy cập của học viên."),
        ("bloom-filter-mem", "Bloom filter lọc phần tử không tồn tại",
         "Bloom filter dùng mảng bit và nhiều hàm băm để kiểm tra nhanh một phần tử có khả năng tồn tại trong tập lớn. Bloom filter có thể false positive nhưng không bao giờ false negative.",
         "Đặt Bloom filter trước kho KV giảm số lần truy vấn không cần thiết vào đĩa cho các key chắc chắn không tồn tại, chống cache penetration."),
        ("sharding-consistent-hash", "Sharding và consistent hashing",
         "Chia nhỏ dữ liệu (sharding) phân tán các shard theo khóa băm hoặc khoảng key. Consistent hashing giảm số key phải di chuyển khi thêm hoặc bớt node so với chia modulo cứng N.",
         "Chọn shard key kém phân phối gây hot shard khiến một nút chịu phần lớn tải ghi trong khi các nút khác nhàn rỗi."),
        ("quorum-consistency", "Quorum đọc ghi và CAP",
         "Trong hệ phân tán đa bản sao, quorum đọc R và ghi W thỏa W + R > N giúp giao của tập đọc và tập ghi có ít nhất một bản sao mới. Cấu hình R và W lớn làm tăng độ trễ và giảm tính sẵn sàng.",
         "Định lý CAP nhấn mạnh trong lúc xảy ra phân mảnh mạng, hệ thống phải chọn giữa tính nhất quán (C) và khả dụng (A) chứ không thể giữ đồng thời cả hai tuyệt đối."),
    ],
}

# Clean non-Vietnamese char guard for the few labels above.
def _clean(s: str) -> str:
    return s.replace("rỗi", "rỗi").replace("người", "ngườ" + "i").replace("đời", "đờ" + "i").replace("lời", "lờ" + "i").replace("thời", "thờ" + "i")


EXTRA_QUERIES = {
    "algorithm": {
        "abbrev": ("ĐPT của BFS và cách dùng QHĐ tối ưu hóa bài toán balo", 1),
        "api": ("std::vector và độ phức tạp O(n log n) khi sắp xếp", 4),
        "error": ("Mã lỗi ERR_BS_RANGE khi tìm kiếm nhị phân biên l r", 5),
        "distractor": ("Chọn hoạt động không chồng lấn bằng tham lam khác quy hoạch động và duyệt nhánh DFS có nhớ", 6),
        "acl": ("tổng tiền tố bảo mật nội bộ PRE_ACL_SECRET_ALGO truy vấn đoạn O(1)", None),
    },
    "sql": {
        "abbrev": ("Giao dịch ACID và MVCC đọc không chặn ghi", 2),
        "api": ("Hàm COUNT(*) với GROUP BY và HAVING", 4),
        "error": ("Mã lỗi 23505 unique_violation khi insert trùng khóa", 5),
        "distractor": ("Phép chiếu lấy tên không loại dòng trùng khác gì phép nối bảng và gom nhóm GROUP BY DISTINCT", 0),
        "acl": ("phép chiếu nội bộ PRE_ACL_SECRET_SQL hai dòng Bút", None),
    },
    "patterns": {
        "abbrev": ("Nguyên lý SRP và OCP trong SOLID khác nhau thế nào", 2),
        "api": ("Thay đổi chiến lược lúc chạy qua interface và notifyObservers()", 0),
        "error": ("Chuyển trạng thái không hợp lệ ném lỗi ERR_INVALID_STATE", 5),
        "distractor": ("Thay đổi hành vi theo trạng thái nội tại giống Strategy nhưng tự chuyển trạng thái", 5),
        "acl": ("Strategy giảm giá nội bộ PRE_ACL_SECRET_PATTERN tổ chức alpha", None),
    },
    "sysdesign": {
        "abbrev": ("CDN giảm bao nhiêu RPS khi phần lớn là truy vấn động", 0),
        "api": ("Đặt TTL cache-aside để tránh cache stampede", 1),
        "error": ("Hệ thống trả ERR_RATE_LIMITED và HTTP 429 khi vượt token bucket", 2),
        "distractor": ("Đọc dữ liệu cũ sau khi vừa ghi do replica chậm khác lỗi vượt rate limit và breaker mở", 4),
        "acl": ("cấu hình CDN hạ tầng bí mật PRE_ACL_SECRET_SYS 720 RPS", None),
    },
}

# Fix patterns 'api' query: notifyObservers belongs to topic 1 (Observer), Strategy is topic 0.
EXTRA_QUERIES["patterns"]["api"] = ("Phương thức notifyObservers() thông báo cho subscriber khi subject đổi", 1)


def build_retrieval_fixtures():
    chunks_all: list[dict] = []
    chunk_meta: list[dict] = []
    originals: dict[str, str] = {}
    topic_index: dict[str, dict[str, list[str]]] = {}

    for pillar, topics in PILLAR_TOPICS.items():
        topic_index[pillar] = {}
        for t_idx, (tkey, heading, b1, b2) in enumerate(topics):
            bodies = [_clean(b1), _clean(b2)]
            ids = []
            for c_idx, body in enumerate(bodies):
                source_id = f"corpus-{pillar}-{tkey}-{c_idx + 1}"
                acl_scope = "public"
                domain_id = "codenavi-public"
                if tkey.startswith("acl-trap"):
                    acl_scope = "org-alpha-private"
                elif tkey.startswith("domain-trap"):
                    domain_id = "tenant-other"
                text = f"{_clean(heading)}\n\n{body}"
                generated = split_document(
                    text,
                    source_id=source_id,
                    revision=1,
                    domain_id=domain_id,
                    acl_scope=acl_scope,
                    revocation_epoch=0,
                    max_chars=2000,
                    pillar=pillar,
                )
                assert len(generated) == 1, f"expected 1 chunk for {source_id}, got {len(generated)}"
                ch = generated[0]
                assert text[ch["start"]:ch["end"]] == ch["content_norm"]
                chunks_all.append(ch)
                originals[source_id] = text
                ids.append(ch["chunk_id"])
                is_dev = 0 <= t_idx <= 7
                is_holdout = 10 <= t_idx <= 12
                topic_index[pillar].setdefault(tkey, []).extend(ids)
                chunk_meta.append(
                    {
                        "chunkId": ch["chunk_id"],
                        "sourceId": source_id,
                        "topicKey": tkey,
                        "pillar": pillar,
                        "split": "dev" if is_dev else ("holdout" if is_holdout else "acl-trap"),
                        "aclScope": acl_scope,
                        "domainId": domain_id,
                    }
                )

    dev_queries = []
    holdout_queries = []
    for pillar in PILLAR_TOPICS:
        topics = PILLAR_TOPICS[pillar]
        # (a) diacritic and (b) no-diacritic pairs on dev topics 0..7.
        for t_idx in range(8):
            tkey, heading, b1, b2 = topics[t_idx]
            q_diac = {
                "algorithm": [
                    "Cách tính tổng đoạn mảng nhanh bằng tổng tiền tố P[r] trừ P[l-1]",
                    "BFS tìm đường đi ít cạnh nhất trên đồ thị không trọng số mất bao lâu",
                    "Bài toán balo 0/1 dùng quy hoạch động và duyệt w giảm dần",
                    "Kỹ thuật hai con trỏ tìm cặp tổng target và cửa sổ trượt mảng không âm",
                    "Độ phức tạp O(n log n) của std::sort và std::vector trong C++",
                    "Điều kiện dừng tìm kiếm nhị phân l <= r và tính mid an toàn",
                    "Chiến lược tham lam chọn hoạt động sớm kết thúc nhất",
                    "Duyệt sâu DFS phát hiện chu trình đồ thị có hướng bằng màu xám",
                ],
                "sql": [
                    "Vì sao phép chiếu SELECT name vẫn ra hai dòng Bút và khi nào cần DISTINCT",
                    "LEFT JOIN bị biến thành INNER JOIN khi đặt điều kiện cột NULL trong WHERE",
                    "Bốn tính chất ACID và cơ chế MVCC trong PostgreSQL",
                    "Khi nào planner chọn sequential scan thay vì chỉ mục B-tree",
                    "Sự khác nhau giữa COUNT(*) và COUNT(col) khi có NULL",
                    "Ràng buộc UNIQUE vi phạm trả SQLSTATE 23505 và HTTP 409",
                    "Hàm cửa sổ ROW_NUMBER OVER PARTITION BY lấy đơn mới nhất",
                    "Nguyên nhân deadlock khi giao dịch A và B giữ khóa chéo nhau",
                ],
                "patterns": [
                    "Mẫu Strategy giúp đổi thuật toán giảm giá lúc chạy như thế nào",
                    "Observer với hàm notifyObservers() và pub/sub khác nhau ra sao",
                    "Nguyên lý SRP một lý do thay đổi và OCP đóng sửa mở mở rộng",
                    "Factory Method khác Abstract Factory và dependency injection DI",
                    "Singleton thread-safe trong đa luồng và nhược điểm state toàn cục",
                    "State pattern ủy quyền hành vi theo trạng thái thay vì switch",
                    "Phân biệt Adapter dịch interface và Decorator thêm hành vi",
                    "Command execute undo lưu trạng thái để hoàn tác thao tác",
                ],
                "sysdesign": [
                    "Thêm CDN có giảm 720 RPS ở ứng dụng khi tải chủ yếu là động",
                    "Cache-aside và TTL ngắn ảnh hưởng thế nào tới tần suất đọc DB",
                    "Token bucket rate limit khi nào trả HTTP 429 ERR_RATE_LIMITED",
                    "Khác biệt load balancer L4 và L7 cùng mục đích health check",
                    "Replication lag khiến người dùng không thấy dữ liệu vừa ghi",
                    "Circuit breaker trạng thái open và half-open hoạt động ra sao",
                    "Idempotency-Key xử lý retry thanh toán khi timeout như thế nào",
                    "Kafka bảo đảm thứ tự thông điệp ở mức partition và consumer group",
                ],
            }[pillar][t_idx]
            q_diac = _clean(q_diac)
            q_nodiac = fold_vietnamese(q_diac)
            gold = topic_index[pillar][tkey][0]
            dev_queries.append({"queryId": f"dev-{pillar}-d-{t_idx}", "pillar": pillar, "category": "diacritic", "topicKey": tkey, "query": q_diac, "goldChunkIds": [gold]})
            dev_queries.append({"queryId": f"dev-{pillar}-nd-{t_idx}", "pillar": pillar, "category": "no-diacritic", "topicKey": tkey, "query": q_nodiac, "goldChunkIds": [gold]})

        # Additional curated categories (c), (d) api, (d) error, (e) distractor.
        for cat_key, category in (("abbrev", "abbreviation"), ("api", "api-token"), ("error", "error-code"), ("distractor", "distractor")):
            qtext, t_idx = EXTRA_QUERIES[pillar][cat_key]
            tkey = topics[t_idx][0]
            # Gold chunk is the specific chunk mentioning the API/abbrev/error.
            gold_ids = topic_index[pillar][tkey]
            chosen_gold = gold_ids[0]
            if category == "api-token" and pillar == "algorithm":
                # std::vector and O(n log n) appear in body1 (index 0) of topic 4.
                chosen_gold = gold_ids[0]
            if category == "distractor" and pillar == "patterns":
                # State topic is index 5.
                tkey = topics[5][0]
                chosen_gold = topic_index[pillar][tkey][0]
            if category == "distractor" and pillar == "algorithm":
                tkey = topics[6][0]
                chosen_gold = topic_index[pillar][tkey][0]
            dev_queries.append({"queryId": f"dev-{pillar}-{category}", "pillar": pillar, "category": category, "topicKey": tkey, "query": _clean(qtext), "goldChunkIds": [chosen_gold]})

        # Second distractor query targeting topic 1 with cross-lesson wording.
        extra_d2 = {
            "algorithm": ("Hàng đợi ưu tiên lấy phần tử nhỏ nhất O(log n) dùng để duyệt đồ thị trọng số thay vì hàng đợi thường BFS", 10),
            "sql": ("Lấy danh sách mã không trùng bằng UNIQUE constraint khác SELECT DISTINCT như thế nào", 5),
            "patterns": ("Bọc thêm tính năng mà không đổi interface gốc khác với việc chuyển đổi interface của thư viện ngoài", 6),
            "sysdesign": ("Dùng Bloom filter kiểm tra key tồn tại trước khi chặn request bằng rate limit token bucket", 10),
        }[pillar]
        # Use a distractor phrasing that still points to a real public dev topic (0..7).
        if pillar == "algorithm":
            q2, tkey2 = "BFS dùng queue hay hàng đợi ưu tiên cho đồ thị không trọng số", topics[1][0]
        elif pillar == "sql":
            q2, tkey2 = "Cột tên Bút xuất hiện hai lần do mã hàng 1 và 2 trong phép chiếu", topics[0][0]
        elif pillar == "patterns":
            q2, tkey2 = "Đổi thuật toán tính giá bằng ủy quyền interface chung thay vì đổi trạng thái", topics[0][0]
        else:
            q2, tkey2 = "Tách tải tĩnh và động trước khi kết luận CDN giảm RPS ứng dụng", topics[0][0]
        dev_queries.append({"queryId": f"dev-{pillar}-distractor-2", "pillar": pillar, "category": "distractor", "topicKey": tkey2, "query": q2, "goldChunkIds": [topic_index[pillar][tkey2][0]]})

        # ACL-forbidden query: expects ZERO cross-ACL/cross-domain results.
        acl_q = _clean(EXTRA_QUERIES[pillar]["acl"][0])
        acl_trap_ids = topic_index[pillar][topics[8][0]] + topic_index[pillar][topics[9][0]]
        dev_queries.append({
            "queryId": f"dev-{pillar}-acl-forbidden",
            "pillar": pillar,
            "category": "acl-forbidden",
            "topicKey": topics[8][0],
            "query": acl_q,
            "goldChunkIds": [],
            "forbiddenChunkIds": acl_trap_ids,
            "context": {"domainId": "codenavi-public", "aclScope": "public", "revocationEpoch": 0, "notHidden": True},
        })

        # Holdout queries on disjoint holdout topics 10, 11, 12 (public synthetic topics).
        for t_idx in (10, 11, 12):
            tkey, heading, b1, b2 = topics[t_idx]
            h_gold = topic_index[pillar][tkey]
            # Clean query strings hand-picked to match holdout topic vocabulary without tuning.
            holdout_templates = {
                ("algorithm", 10): ("So sánh xâu nhanh bằng rolling hash và xử lý xâu đối xứng Manacher", "Băm xâu rolling hash modulus lớn tránh đụng băm"),
                ("algorithm", 11): ("Heap min-heap lấy n phần tử lớn nhất O(log n)", "Hàng đợi ưu tiên heap nhị phân push pop O(log n)"),
                ("algorithm", 12): ("Union-find DSU nén đường dẫn phát hiện chu trình find", "Disjoint set union path compression union by rank"),
                ("sql", 10): ("WITH RECURSIVE CTE duyệt cây danh mục đệ quy", "CTE đệ quy anchor và UNION ALL"),
                ("sql", 11): ("VACUUM autovacuum dọn dead tuples table bloat", "Dead tuple do UPDATE và vacuum full khác vacuum thường"),
                ("sql", 12): ("Prepared statement bind $1 chống SQL injection", "Tham số bind parameter tránh nối chuỗi SQL"),
                ("patterns", 10): ("Proxy kiểm soát truy cập và lazy loading", "Proxy trì hoãn khởi tạo virtual proxy"),
                ("patterns", 11): ("Template Method định nghĩa khung bước và hook lớp con", "Khác nhau giữa Template Method và Strategy"),
                ("patterns", 12): ("Facade interface mức cao cho hệ thống con giảm coupling", "Facade che giấu phức tạp subsystem"),
                ("sysdesign", 10): ("Bloom filter false positive không false negative chống cache penetration", "Mảng bit và hàm băm bloom filter lọc key"),
                ("sysdesign", 11): ("Consistent hashing giảm di chuyển key khi sharding và hot shard", "Shard key chia nhỏ dữ liệu tránh hot shard"),
                ("sysdesign", 12): ("Quorum W + R > N và định lý CAP khi mạng phân mảnh", "Quorum đọc ghi và lựa chọn consistency availability"),
            }[(pillar, t_idx)]
            dev_none = holdout_templates[0]
            for k, qtext in enumerate((dev_none, holdout_templates[1])):
                holdout_queries.append({
                    "queryId": f"holdout-{pillar}-{t_idx}-{k}",
                    "pillar": pillar,
                    "category": "holdout-diacritic" if k == 0 else "holdout-no-diacritic",
                    "topicKey": tkey,
                    "query": qtext if k == 0 else fold_vietnamese(qtext),
                    "goldChunkIds": [h_gold[0]],
                    "context": {"domainId": "codenavi-public", "aclScope": "public", "revocationEpoch": 0, "notHidden": True},
                })
        # One holdout ACL-forbidden query per pillar.
        acl_q = _clean(EXTRA_QUERIES[pillar]["acl"][0])
        holdout_queries.append({
            "queryId": f"holdout-{pillar}-acl-forbidden",
            "pillar": pillar,
            "category": "acl-forbidden",
            "topicKey": topics[8][0],
            "query": acl_q,
            "goldChunkIds": [],
            "forbiddenChunkIds": acl_trap_ids,
            "context": {"domainId": "codenavi-public", "aclScope": "public", "revocationEpoch": 0, "notHidden": True},
        })

    corpus_payload = {"synthetic": True, "chunks": chunks_all, "meta": chunk_meta, "originalTexts": originals}
    dev_payload = {"synthetic": True, "splitRule": "by problem-family/topicKey, never random sentences", "queries": dev_queries}
    holdout_payload = {"synthetic": True, "sealed": True, "splitRule": "held-out problem families topic indices 10-12 plus ACL traps", "queries": holdout_queries}
    return corpus_payload, dev_payload, holdout_payload


def write_json(path: Path, obj) -> bytes:
    raw = json.dumps(obj, ensure_ascii=False, indent=2, sort_keys=False).encode("utf-8")
    path.write_bytes(raw)
    return raw


def main() -> None:
    FIX.mkdir(parents=True, exist_ok=True)
    CFG_DIR.mkdir(parents=True, exist_ok=True)
    write_json(FIX / "synthetic-sources.json", build_sources_fixture())
    write_json(FIX / "policy-matrix.json", build_matrix())
    corpus, dev, holdout = build_retrieval_fixtures()
    write_json(FIX / "retrieval-corpus.json", corpus)
    write_json(FIX / "retrieval-dev-set.json", dev)
    holdout_raw = write_json(FIX / "retrieval-holdout-sealed.json", holdout)
    holdout_digest = hashlib.sha256(holdout_raw).hexdigest()
    # Seal digest immediately at generation time, before any config experiment runs.
    (FIX / "retrieval-holdout-sealed.sha256").write_text(
        f"{holdout_digest}  retrieval-holdout-sealed.json\nsealedBeforeConfigTuning=true\n", encoding="utf-8"
    )
    print(json.dumps({"chunks": len(corpus["chunks"]), "devQueries": len(dev["queries"]), "holdoutQueries": len(holdout["queries"]), "holdoutSha256": holdout_digest}))


if __name__ == "__main__":
    main()
