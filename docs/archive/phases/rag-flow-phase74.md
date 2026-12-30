<!-- layout: historical -->

# Phase 74 — Sơ đồ đường truy xuất, cache và gọi mô hình gắn token, ngân sách và thông lượng wave

Bổ sung phần còn thiếu của mục mở đầu tiên Phase 74: *"Vẽ đường truy xuất, cache và gọi mô hình. Gắn số token mỗi yêu cầu, ngân sách và thông lượng giả định của wave."* Các mục khác của Phase 74 đã tick từ commit `a403fde` (domain/offline); mục nghiệm thu còn lại liên quan nhận thức của người học thật tiếp tục được giữ mở.

## Sản phẩm bàn giao

- **Mô hình đồ thị thuần + sinh SVG** trong [`tests/spec-models/domain/sysdesign/rag-flow-diagram.mjs`](../../../tests/spec-models/domain/sysdesign/rag-flow-diagram.mjs): module domain lá thuần (không DOM, không `node:*`, không gọi mạng/mô hình). Tái dùng trực tiếp `computeRagTokenLoad` từ `rag-lab.mjs` (không tự viết lại công thức tính lưu lượng cache/model) và hằng số giá/cửa sổ từ `rag.mjs` (`RAG_MONTHLY_AI_PEAK_SECONDS = 2000`, `RAG_FRONTIER_USD_PER_1M_TOKENS = 3.0`, `RAG_TIERED_USD_PER_1M_TOKENS = 0.95`, `RAG_TIERED_TOKEN_FACTOR = 0.70`).
- **Hai sơ đồ SVG tự chứa** (có `<title>`, `<desc>`, mũi tên liên kết đúng nút, khung số liệu token/ngân sách/thông lượng và nhãn phạm vi bắt buộc, 0 script, 0 tham chiếu ngoài):
  - [`rag-flow-phase74-before-retrieval-v1.svg`](../../../infra/release/rag-flow-phase74-before-retrieval-v1.svg) — **cache trước truy xuất** (`before_retrieval`): wave → cache → (hit trả ngay bỏ qua truy xuất & model / miss đi truy xuất rồi gọi model).
  - [`rag-flow-phase74-after-retrieval-v1.svg`](../../../infra/release/rag-flow-phase74-after-retrieval-v1.svg) — **cache sau truy xuất** (`after_retrieval`): wave → truy xuất → cache → (hit trả ngay bỏ qua model / miss gọi model).
- **Bằng chứng canonical JSON**: [`rag-flow-phase74-evidence-v1.json`](../../../infra/release/rag-flow-phase74-evidence-v1.json) sinh bởi `node infra/release/rag-flow-phase74-audit.mjs` (hỗ trợ `--out`). Các khóa JSON được sắp xếp ổn định, LF, không timestamp/cổng/tệp tạm.
- **Test**: `node --test tests/infra/rag-flow-phase74.test.mjs` — kiểm canonical byte-identical trên cây sạch (chuẩn hóa CRLF khi `git archive` trên Windows `core.autocrlf=true` xuất SVG), guard chặn hidden wave, XML escape và chạy **Chromium thật** trên nguồn ảo `http://ragflow74.test` qua `context.route('**/*')` (0 socket lắng nghe, không dùng cổng 8888) để đối chiếu cấu trúc nút/cạnh SVG và chữ hiển thị trong DOM.

## Số liệu gắn trên sơ đồ (lấy từ bài 50 và public wave thật, 0 dữ liệu ẩn)

- **Nguồn**: bài `10-rag-support-copilot` (màn 50), public wave `wave-rag-normal` (`visibility = "public"`): thông lượng giả định của wave `rps = 180` lượt/s, tỷ trọng AI `aiRatio = 0.85` → `153` lượt AI/s, trung bình `1200` token mỗi yêu cầu. Giả định tỷ lệ cache trả trực tiếp cho sơ đồ minh họa là **25%** (cùng tỷ lệ ví dụ TC-74), chưa bật định tuyến từng bậc.
- **Token mỗi yêu cầu và thông lượng ghi rõ trên sơ đồ**:
  - Lượt **cache hit trực tiếp**: `0 token model` (nhãn riêng trên nhánh hit).
  - Lượt **miss gọi model**: `1200 token` mỗi lượt; số lượt gọi model `114.75 lượt/s` trên cả hai vị trí cache (vì tỷ lệ miss giống nhau); tổng thông lượng token model `137,700 token/s`.
  - Điểm khác biệt cốt lõi giữa hai vị trí cache được vẽ thành nhãn số trên cạnh: **cache trước truy xuất** có `114.75` lượt truy xuất/s (chỉ lượt miss mới truy xuất), còn **cache sau truy xuất** có `153` lượt truy xuất/s (mọi lượt AI đều truy xuất trước rồi mới tra cache).
- **Đối chiếu TC-74**: chạy lại ví dụ chuẩn `20 lượt/s, cache trả 25%, 200 token/miss` cho `15` lời gọi model/s, `3000 token/s` và truy xuất `15/s` (cache trước) vs `20/s` (cache sau); `providerRealCallCount = 0` trên toàn bộ.
- **Ngân sách ghi trên sơ đồ** (tách bạch 2 loại, tránh nhầm ngân sách tổng với giá token):
  - Ngân sách SLA tham chiếu của bài 50 (`sla`): gold **550**, silver **620**, hard **700 USD/tháng** — ghi chú rõ trên sơ đồ là *ngân sách tổng hệ thống tham chiếu*, không phải ngân sách riêng của token LLM và không phải verdict đạt trần ngân sách tổng.
  - Proxy chi phí token LLM mô phỏng tính theo công thức cửa sổ peak của simulator (`2000 s`): không định tuyến từng bậc thì `137,700 × 2000 / 1e6 × $3.0 = $826.20` (`150.22%` trần gold tham chiếu — tín hiệu vượt ngân sách token mà màn 50 cảnh báo `TOKEN_BUDGET_BLOWOUT`); khi bật định tuyến từng bậc (`tieredRouting: true`, hệ số token `0.70`, giá `$0.95/1M`) proxy giảm xuống `840 / 1e6 × $0.95` quy ra **`$183.14`** (`33.3%` trần gold tham chiếu) — con số này được tính trong `budgetAndCostTieredRoutingAfter` của JSON bằng chứng. Mọi dòng chi phí đều mang cờ `isRealQuote: false` và kèm nhãn `RAG_SIMULATOR_SCOPE_NOTICE` giữ nguyên byte từ hằng số `rag-lab.mjs`.
- **Bảo vệ dữ liệu ẩn**: `buildRagFlowDiagramModel` ném lỗi `HIDDEN_WAVE_NOT_ALLOWED` nếu truyền wave có `visibility !== "public"`; audit và test cả hai lớp assert không có ID hay số RPS nhận diện của hidden wave nào xuất hiện trong JSON/SVG/DOM.

## Ranh giới `NOT_RUN` và giới hạn mô hình

- **Không gọi mô hình thật** (`providerRealCallCount = 0`, real LLM `NOT_RUN`) và không đánh giá chất lượng câu trả lời hay grounding.
- Proxy chi phí token dùng công thức cửa sổ peak `2000s` của simulator chỉ để minh họa định lượng tải/chi phí giả lập, **không phải báo giá thật** và **không dùng để đánh giá Trợ giảng AI Phases 82–94**.
- Sơ đồ vẽ bằng SVG và được kiểm chứng DOM bằng Chromium kỹ thuật; việc gắn SVG tương tác vào màn chơi production (`workspace-view.mjs`) **không thuộc commit này** (không sửa file production UI đang dirty của phiên khác).
- Mục `Người học phân biệt nghẽn truy xuất và nghẽn sinh...` tiếp tục **OPEN**: cần học viên thật làm bài/phân biệt hai loại nghẽn (`NOT_RUN_HUMAN_STUDY`). Sơ đồ mới chỉ hỗ trợ phần nhìn/kỹ thuật: tách cột số `lượt truy xuất/s` và `lời gọi model/s` cùng vị trí cache ngay trên hình để có thể dùng làm học liệu cho bài đo sau.
