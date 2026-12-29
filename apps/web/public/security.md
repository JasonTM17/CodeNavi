# Tổng quan bảo mật và báo cáo lỗ hổng / Security Overview and Vulnerability Disclosure

Cập nhật lần cuối / Last updated: 2026-12-29
URL chính tắc / Canonical URL: <https://codenavi.vn/security.md>

Tài liệu này tóm tắt các biện pháp bảo mật công khai cho CodeNavi và quy trình báo cáo lỗ hổng riêng tư. / This document summarizes the public security controls for CodeNavi and the private vulnerability-disclosure route.

## Tiếng Việt

### 1. Phạm vi và tài liệu liên quan

- Tài liệu này cung cấp tổng quan công khai về bảo mật của CodeNavi và cách báo cáo lỗ hổng. Đây không phải chứng nhận hay báo cáo kiểm toán độc lập; không có hệ thống nào an toàn tuyệt đối.
- Chính sách báo cáo lỗ hổng đầy đủ nằm trong [SECURITY.md](https://github.com/JasonTM17/CodeNavi/blob/main/SECURITY.md). Liên hệ máy đọc được theo RFC 9116 nằm trong [.well-known/security.txt](https://codenavi.vn/.well-known/security.txt) (bản sao [security.txt](https://codenavi.vn/security.txt)).
- Chính sách truy cập AI nằm tại [ai-policy.md](https://codenavi.vn/ai-policy.md).

### 2. Báo cáo lỗ hổng

- Báo cáo riêng tư qua GitHub Security Advisories: [mở báo cáo riêng tư](https://github.com/JasonTM17/CodeNavi/security/advisories/new). Không mở issue công khai trước khi phối hợp với người duy trì.
- Vui lòng cung cấp phiên bản/commit bị ảnh hưởng, mô tả tác động, các bước tái hiện tối thiểu (PoC) và nhật ký đã làm sạch (không chứa mật khẩu, token, khóa API hoặc dữ liệu người dùng thật).

### 3. Kỳ vọng phản hồi

- Người duy trì dự định xem xét các báo cáo riêng tư khi có thể. Không có SLA hay chương trình bug bounty nào được cam kết.

### 4. Nghiên cứu thiện chí

- Chỉ kiểm tra tài khoản và dữ liệu do bạn sở hữu hoặc được phép rõ ràng.
- Không thực hiện DoS, kiểm thử tải, spam, social engineering hoặc vượt qua kiểm soát truy cập.
- Tôn trọng giới hạn tần suất, bảo vệ tại edge và [chính sách truy cập AI](https://codenavi.vn/ai-policy.md).

### 5. Các biện pháp kiểm soát hiện tại

- **Trang web và edge:** HTTPS + HSTS, Content-Security-Policy nghiêm ngặt với `frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`.
- **Chống tác nhân AI và scanner:** Edge WAF AI Bots managed ruleset (`deny`), quy tắc deny tùy chỉnh theo user-agent cho tác nhân AI/trợ lý lập trình, chặn đường dẫn quét/bẫy phổ biến và giới hạn tần suất endpoint xác thực/phiên.

## English

### 1. Scope and related documents

- This document provides a public overview of CodeNavi security and how to report vulnerabilities. It is not a certification or independent audit report; no system is completely secure.
- The full vulnerability-disclosure policy is in [SECURITY.md](https://github.com/JasonTM17/CodeNavi/blob/main/SECURITY.md). The machine-readable RFC 9116 contact is [.well-known/security.txt](https://codenavi.vn/.well-known/security.txt) (mirror: [security.txt](https://codenavi.vn/security.txt)).
- The AI access policy is at [ai-policy.md](https://codenavi.vn/ai-policy.md).

### 2. Reporting a vulnerability

- Report privately through GitHub Security Advisories: [open a private report](https://github.com/JasonTM17/CodeNavi/security/advisories/new). Do not open a public issue before coordinating disclosure with the maintainers.
- Please include the affected release/commit, concise impact description, minimal reproduction steps (PoC), and sanitized logs with all passwords, tokens, keys, and real user data removed.

### 3. Response expectations

- Maintainers intend to review private reports as availability permits. No SLA and no bug bounty program are offered or promised.

### 4. Good-faith research

- Test only accounts and data that you own or are explicitly authorized to use.
- Do not conduct DoS attacks, load testing, spam, social engineering, or access-control bypasses.
- Respect rate limits, edge protections, and the [AI access policy](https://codenavi.vn/ai-policy.md).

### 5. Current controls

- **Website and edge:** HTTPS with HSTS, strict Content-Security-Policy with `frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `X-Frame-Options: DENY`.
- **Anti-AI and scanner controls:** Edge WAF AI Bots managed ruleset (`deny`), custom user-agent deny rule for AI agents and coding assistants, common scanner/trap path blocking, and rate limits on auth/session endpoints.
