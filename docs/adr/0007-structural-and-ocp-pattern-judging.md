# ADR 0007 — Chấm điểm cấu trúc và tính mở rộng (OCP) cho Design Pattern Studio

<!-- layout: historical — ADR là hồ sơ quyết định, không viết lại; tên thành phần cũ được chú thích
     thêm chứ không thay. -->

Trạng thái: accepted cho thiết kế, implementation và chứng nhận corpus cục bộ 4 ngôn ngữ.

## Bối cảnh

Chấm bài Design Pattern chỉ bằng black-box input/output thất bại trước "fake-pattern cheating": thí sinh giữ nguyên một chuỗi `if/else` hoặc `switch(type)` khổng lồ bên trong một class vỏ bọc và vẫn vượt qua toàn bộ test đầu vào/đầu ra. Ngược lại, kiểm tra bằng regex thô dễ bị đánh lừa bởi comment/string literal hoặc gây false-positive trên code hợp lệ.

## Quyết định

1. **Bộ tách comment/string theo máy trạng thái (`stripCommentsAndStrings`)**:
   - Xử lý chính xác `//`, `/* */`, `#`, Python triple quotes (`"""`/`'''`), C++11 raw strings (`R"delim(...)delim"`), Java text blocks (`"""..."""`), JavaScript template literals với `${...}` nội suy, và JavaScript regex literals.
   - Bảo toàn số dòng để bộ trích xuất ký hiệu giữ nguyên cấu trúc block/indentation của Python và C++/Java/JS.
2. **Năm luật cấu trúc định tính (`structuralRules`)**:
   - Đánh giá trên bảng ký hiệu đã chuẩn hóa trước khi biên dịch/thực thi: `require_declarations`, `forbid_type_dispatch`, `forbid_concrete_coupling`, `require_delegation`, `require_encapsulation`.
   - Mọi vi phạm cấu trúc trả về `WA` với `reasonCode` rõ ràng (`ANTI_PATTERN_TYPE_SWITCH_DETECTED`, `TIGHT_CONCRETE_COUPLING`, `MISSING_REQUIRED_DECLARATION`, `MISSING_COMPOSITION_DELEGATION`, `BROKEN_ENCAPSULATION`).
3. **Driver 3 pha một lần chạy + OCP Probe ẩn**:
   - Thực thi Phase A (Functional Parity), Phase B (Lifecycle & Spy Invariants), và Phase C (OCP Extensibility Plug-in Probe) trong một lần chạy duy nhất dùng sentinel + 128-bit nonce truyền qua `stdin`.
   - Phase C chỉ tồn tại trong `submit`/`validate`; `run` bị cắt bỏ cả ở `publicDesignPatternSpec`, `buildPatternHarness` lẫn `sanitizeDesignPatternPreview` (`HIDDEN_DATA_FORBIDDEN`).
4. **Ranh giới thực thi fail-closed**:
   - Production chỉ chạy qua `GO_JUDGE_URL` đã chứng nhận (`apps/api/src/executors/pattern-executor.ts` + `packages/judge-patterns/`, formerly the `plugins/codenavi-patterns` addon); chế độ thực thi cục bộ (`g++`, `python`, `javac`/`java`, `node`) bị khóa chặt sau `CODENAVI_LOCAL_PATTERN_CERT=1` phục vụ kiểm định corpus.

## Hệ quả

- Ngăn chặn hoàn toàn mutant `if/else` giả dạng mẫu thiết kế và mutant phá vỡ bất biến vòng đời (eager load, shallow clone, stale redo stack, mid-emit skip, illegal state transition).
- Đòi hỏi mỗi bài mẫu thiết kế khai báo tên lớp/interface hợp đồng nhất quán giữa 4 ngôn ngữ.
