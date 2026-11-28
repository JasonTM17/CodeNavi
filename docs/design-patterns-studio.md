# CodeNavi Design Pattern Studio

## Tổng quan

**Design Pattern Studio** (`mode: "design_pattern"`) là trụ cột đánh giá kỹ năng tái cấu trúc kiến trúc hướng đối tượng và áp dụng các mẫu thiết kế (Creational, Structural, Behavioral, Resilience) trên **4 ngôn ngữ thực thi**: C++17 (`cpp`), Python 3 (`python`), Java (`java`), và Node.js (`javascript`).

Khác với bài toán thuật toán thuần túy chỉ kiểm tra input/output, một lời giải Design Pattern hợp lệ phải vượt qua **hai tầng kiểm định song song**:

1. **Phân tích cấu trúc tĩnh (`structural-analyzer.ts`)**: Quét mã nguồn an toàn trước comment, chuỗi thô (`R"(...)"`), text block (`"""..."""`), template literal và regex literal, dựng bảng ký hiệu (classes, interfaces/abstract bases, methods, access modifiers) và đánh giá 5 loại luật cấu trúc:
   - `require_declarations` (`MISSING_REQUIRED_DECLARATION`): Bắt buộc tồn tại các interface/abstract class, collaborator class và phương thức hợp đồng.
   - `forbid_type_dispatch` (`ANTI_PATTERN_TYPE_SWITCH_DETECTED`): Phát hiện `switch`, `match`, hoặc chuỗi `if / else if / elif` rẽ nhánh trên literal loại/trạng thái hoặc `instanceof` / `isinstance` / `dynamic_cast` trong lớp điều phối.
   - `forbid_concrete_coupling` (`TIGHT_CONCRETE_COUPLING`): Phát hiện khởi tạo trực tiếp lớp cụ thể bên trong lớp/client đã phải tách rời phụ thuộc.
   - `require_delegation` (`MISSING_COMPOSITION_DELEGATION`): Kiểm tra composition và lời gọi ủy quyền đa hình sang collaborator/hàm ảo.
   - `require_encapsulation` (`BROKEN_ENCAPSULATION`): Kiểm tra tính đóng gói của các trường trạng thái nội bộ.

2. **Kiểm định hành vi 3 pha trong một lần chạy (`harness.ts`)**:
   - **Phase A (Functional Parity)**: Kiểm thử chức năng tương đương với starter code ban đầu.
   - **Phase B (Pattern Lifecycle & Spy Invariants)**: Kiểm tra bất biến đặc thù của mẫu thiết kế (ví dụ: đếm khởi tạo trễ của Proxy, hủy đăng ký giữa vòng lặp của Observer, xóa redo stack của Command, từ chối chuyển trạng thái bất hợp pháp của State, xếp lớp đệ quy tùy ý của Decorator, hoàn tác kho của Facade).
   - **Phase C (Open/Closed Principle Extensibility Probe — chỉ chạy ở `submit`/`validate`)**: Định nghĩa một lớp cụ thể **hoàn toàn mới** ngay trong harness ngoài mã thí sinh và cắm trực tiếp vào hệ thống của thí sinh (`OCP_EXTENSION_PROBE_FAILED` nếu thí sinh hardcode hoặc kiểm tra kiểu cụ thể).

## Bảo mật chống giả mạo & giới hạn hiển thị

- Mỗi lần chạy sinh một **per-run cryptographic nonce** (128-bit hex) truyền qua `stdin` vào harness trước khi nạp/gọi mã thí sinh. Harness phát khung sentinel `__CN_PAT_<nonce>__ {...}` kèm sentinel kết thúc `DONE`; mọi nỗ lực in giả `AC` từ mã thí sinh đều bị từ chối với `HARNESS_PROTOCOL_VIOLATION` (`RE`).
- Với `purpose === "run"`, `publicDesignPatternSpec` loại bỏ toàn bộ `phaseC.harness` / `ocpProbeHarnesses`, `buildPatternHarness` không phát Phase C, và `sanitizeDesignPatternPreview` từ `@codenavi/contracts` chặn nghiêm ngặt `phaseC` (`HIDDEN_DATA_FORBIDDEN`).
- Executor mặc định **fail-closed** (`SANDBOX_NOT_CONFIGURED`) nếu không có kết nối `GO_JUDGE_URL` được chứng nhận hoặc cờ chứng nhận corpus cục bộ `CODENAVI_LOCAL_PATTERN_CERT=1`.

## Danh mục 15 Pack (`examples/codenavi-problems/patterns/`)

- **Creational**: `01-factory-method-logistics`, `02-abstract-factory-cloud-kit`, `03-builder-query-pipeline`, `04-prototype-sandbox-snapshot`
- **Structural**: `05-adapter-legacy-ledger`, `06-decorator-telemetry-stream`, `07-proxy-lazy-vault`, `08-composite-org-permissions`, `09-facade-checkout-orchestrator`
- **Behavioral & Resilience**: `10-strategy-dynamic-pricing`, `11-observer-market-ticker`, `12-command-transactional-editor`, `13-state-order-lifecycle`, `14-chain-middleware-guard`, `15-circuit-breaker-resilience`

## Lệnh kiểm thử & chứng nhận

- Unit & catalog validation: `node --test tests/codenavi/patterns/*.test.ts`
- Live 4-language corpus certification (60 reference + 120 mutants): `CODENAVI_LOCAL_PATTERN_CERT=1 node --test tests/codenavi/patterns/catalog-live.integration.ts`
