/** Pure Pattern Studio label maps. No DOM or I/O. */

export const RULE_KIND_LABELS = Object.freeze({
    require_declarations: { vi: 'Khai báo lớp / interface', en: 'Required Declarations' },
    forbid_type_dispatch: { vi: 'Cấm rẽ nhánh kiểu / chuỗi', en: 'No Type/String Dispatch' },
    forbid_concrete_coupling: { vi: 'Tách phụ thuộc lớp cụ thể', en: 'Decoupled From Concretes' },
    require_delegation: { vi: 'Ủy quyền qua abstraction', en: 'Abstraction Delegation' },
    require_encapsulation: { vi: 'Đóng gói thuộc tính', en: 'Field Encapsulation' },
});

export const REASON_HINTS = Object.freeze({
    ALL_PATTERN_CHECKS_PASSED: {
        vi: 'Kiến trúc và hành vi đạt chuẩn mẫu thiết kế (kể cả kiểm thử mở rộng OCP).',
        en: 'Structure, behavioral parity, and OCP extensibility checks all passed.',
    },
    ANTI_PATTERN_TYPE_SWITCH_DETECTED: {
        vi: 'Phát hiện rẽ nhánh if/switch trên kiểu hoặc chuỗi; hãy đưa logic vào đa hình.',
        en: 'Detected conditional type/string branching; delegate behavior polymorphically.',
    },
    TIGHT_CONCRETE_COUPLING: {
        vi: 'Lớp điều phối đang phụ thuộc trực tiếp vào lớp cụ thể; hãy phụ thuộc qua interface/abstract.',
        en: 'Orchestrator references concrete classes directly; depend on the abstraction instead.',
    },
    MISSING_COMPOSITION_DELEGATION: {
        vi: 'Thiếu ủy quyền gọi phương thức sang collaborator abstraction.',
        en: 'Missing delegation call to collaborator abstraction.',
    },
    MISSING_REQUIRED_DECLARATION: {
        vi: 'Thiếu lớp, interface hoặc phương thức bắt buộc theo bản thiết kế.',
        en: 'Required class, interface, or method declaration is missing.',
    },
    BROKEN_ENCAPSULATION: {
        vi: 'Thuộc tính nội bộ cần được đóng gói (private / _prefix).',
        en: 'Internal state fields must be encapsulated cleanly.',
    },
    OCP_EXTENSION_PROBE_FAILED: {
        vi: 'Bài kiểm thử mở rộng Phase C (Open/Closed Principle) thất bại khi gắn lớp mới.',
        en: 'Phase C Open/Closed extension probe failed when plugging a new collaborator.',
    },
});
