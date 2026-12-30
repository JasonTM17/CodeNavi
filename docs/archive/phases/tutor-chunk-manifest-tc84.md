<!-- layout: historical -->

# Phase 84 bàn giao — Manifest chunk JSON độc lập và đối chiếu hai lần nạp

Bổ sung artifact lưu trữ ngoài bộ test cho hạng mục bàn giao của Phase 84 (`TC-84` và các mục cắt đoạn đã tick ở `2f76111e`).

## Artifact và lệnh sinh lại

- Artifact: [`infra/release/tutor-chunk-manifest-tc84-v1.json`](../../../infra/release/tutor-chunk-manifest-tc84-v1.json).
- Bộ sinh/đối chiếu: [`infra/release/tutor-chunk-manifest-audit.mjs`](../../../infra/release/tutor-chunk-manifest-audit.mjs) — chạy `node infra/release/tutor-chunk-manifest-audit.mjs` (hoặc thêm `--out <thư_mục_tạm>` để xuất ra ngoài cây).
- Kiểm chứng: `node --test tests/infra/tutor-chunk-manifest-tc84.test.mjs`.

## Nội dung kiểm chứng

1. **Chạy đúng hàm thật, không qua lớp giả**: audit nạp trực tiếp file `chunking.py` bằng `importlib.util.spec_from_file_location` trong tiến trình Python `python -B -c` (đặt `PYTHONDONTWRITEBYTECODE=1`), không import `__init__` của package, không chạm `pg_harness`, không đọc thư mục plan hay `.git`, không chạy Docker và không tạo file `.pyc`. Đầu vào/đầu ra Python dùng `stdin.buffer`/`stdout.buffer` UTF-8 tường minh (tránh lỗi stdin mặc định cp1252 trên Windows khi có ký tự emoji ngoài BMP).
2. **Artifact tự chứa**: chứa đầu vào (`sourceId`, `revision = 4`, `domainId`, `aclScope`, `maxChars`, `pillar`, `approvedBy`, nguyên văn `originalText` và SHA-256 UTF-8 của nguyên văn), `normVer`, `splitterVersion`, `manifestChecksum`, `chunkCount` (4 đoạn), danh sách `chunks` đầy đủ provenance, kết quả so hai lần nạp và bảng `sliceChecks`.
3. **So hai lần nạp cùng revision**: `split_document` chạy 2 lần độc lập trả danh sách `chunks` giống hệt nhau từng trường (`deepStrictEqual`), danh sách `chunkId` trùng thứ tự, `manifest_checksum` bằng nhau và 0 `chunk_id` trùng trong cùng lô.
4. **Bộ kiểm tra trích lại đoạn**:
   - Python kiểm `0 <= start < end <= len(original)`, `unicodedata.normalize("NFC", original[start:end]) == content_norm`, `text_hash == sha256(content_norm)` và công thức `chunk_id = sha256(source_id|revision|norm_ver|start|end)` cho từng đoạn.
   - Test Node kiểm lại độc lập bằng lát cắt **codepoint** (`[...originalText].slice(start, end).join('')`) và `.normalize('NFC')` — fixture cố tình chứa emoji `🚀` ngoài BMP (1 codepoint, 2 UTF-16 code unit) để chứng minh quy ước offset là codepoint, không phải chỉ số UTF-16 của JavaScript.
5. **Bất biến cấu trúc**: đoạn có chứa code fence được giữ trọn vẹn cả cặp ```` ``` ```` trong một chunk; bảng Markdown nhỏ giữ cả header và các dòng trong một chunk.

## Phạm vi và giới hạn (`NOT_RUN`)

- `evidenceClass = synthetic-teaching-source` — nguồn văn bản giảng dạy tổng hợp, không phải dữ liệu ngườ học thật.
- Đây là kiểm chứng thuần chunker ngoại tuyến; việc nạp vào chỉ mục PostgreSQL thật và kiểm hai lần nạp trên DB ở mức integration nằm ở bằng chứng Phase 85 (`RAG-04`/`05`) đã có. Nguồn live từ revision đã duyệt qua message broker thật vẫn `NOT_RUN` (ghi ở Phase 83).
