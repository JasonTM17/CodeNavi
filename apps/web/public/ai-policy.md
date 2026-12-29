# Chính sách truy cập AI và tác nhân tự động / AI and Automated-Agent Access Policy

Cập nhật lần cuối / Last updated: 2026-12-29
URL chính tắc / Canonical URL: <https://codenavi.vn/ai-policy.md>

Chính sách này áp dụng cho trang web công khai tại codenavi.vn. / This policy applies to the public website at codenavi.vn.

## Tiếng Việt

### Tóm tắt nhanh

- **Được phép:** người truy cập tương tác thủ công bằng trình duyệt thông thường, và các công cụ tìm kiếm thông thường lập chỉ mục theo [robots.txt](https://codenavi.vn/robots.txt).
- **Không được phép:** tác nhân AI, trợ lý, trình thu thập, trợ lý lập trình, trình duyệt tự động, khung thu thập/truy xuất và mọi hành vi truy cập, huấn luyện, RAG, duyệt hoặc thao tác tự động trên trang.
- **Chính sách:** không có sự đồng ý hay giấy phép; robots.txt, ai.txt và llms.txt vẫn có hiệu lực; llms.txt chỉ là thông báo, không có kho nội dung cho AI.
- **Thực thi:** Edge WAF AI Bots managed ruleset (`deny`) và quy tắc deny tùy chỉnh theo user-agent tại edge; client tự khai báo đúng user-agent khớp quy tắc AI nhận HTTP 403.
- **Giới hạn:** tệp chính sách là advisory; quy tắc user-agent không nhận diện được trình duyệt headless dùng user-agent thông thường hoặc proxy dân cư; không có tuyên bố chặn 100%.

### 1. Phạm vi và sự cho phép

- Các tác nhân AI, trợ lý AI, trình thu thập dữ liệu (crawler), trợ lý lập trình, trình duyệt tự động và khung thu thập/truy xuất dữ liệu (scraping/retrieval framework) **không được cho phép theo chính sách này** để truy cập, thu thập (scrape), lập chỉ mục, huấn luyện, truy xuất (RAG), duyệt hoặc thực hiện hành động trên codenavi.vn hoặc đối với bất kỳ nội dung, tệp và tài nguyên nào được phục vụ tại đây.
- Các hoạt động bị từ chối bao gồm việc dùng nội dung của trang để huấn luyện hoặc tinh chỉnh mô hình, xây dựng kho tri thức, truy xuất tăng cường (RAG), tóm tắt, trả lời, duyệt web tự động, điền biểu mẫu, gọi API hoặc thực hiện hành động thay mặt người dùng.
- Không có sự đồng ý, giấy phép hay quyền truy cập nào được cấp cho các hoạt động này. Chính sách áp dụng cho mọi tác nhân tự động, bất kể nhà cung cấp, sản phẩm hay tên user-agent; việc một tác nhân không được nêu tên không có nghĩa là được phép.
- Chính sách này không cấp quyền truy cập tự động và không phải là lời mời cấp phép nội dung, thỏa thuận chia sẻ dữ liệu hay cơ sở để xây dựng kho nội dung cho AI.
- Chính sách không có ngoại lệ riêng cho mục đích thương mại, học thuật hay cá nhân, kể cả khi yêu cầu đi qua proxy, mạng trung gian hoặc bên thứ ba.

### 2. Tìm kiếm thông thường và các tệp chính sách

- Việc lập chỉ mục của các công cụ tìm kiếm thông thường vẫn được cho phép theo [robots.txt](https://codenavi.vn/robots.txt). Sự cho phép này không bao gồm truy cập AI, huấn luyện AI, đầu vào AI, duyệt web bằng trợ lý hay tác nhân tự động.
- [robots.txt](https://codenavi.vn/robots.txt) đặt `Disallow: /` cho nhóm user-agent AI, công bố mã tùy chọn `__usage_ai-training` với `Disallow: /`, và liệt kê các đường dẫn bẫy/thăm dò bị từ chối tại edge.
- [ai.txt](https://codenavi.vn/ai.txt) là lựa chọn từ chối toàn trang dạng máy đọc được cho tác nhân AI (`User-agent: *`, `Disallow: /`).
- [llms.txt](https://codenavi.vn/llms.txt) là thông báo chính sách, không phải chỉ mục nội dung hay nguồn tiếp nhận để AI huấn luyện hoặc truy xuất.
- [security.txt](https://codenavi.vn/security.txt) và [.well-known/security.txt](https://codenavi.vn/.well-known/security.txt) công bố kênh liên hệ bảo mật riêng tư theo RFC 9116. Xem [security.md](https://codenavi.vn/security.md) để biết tổng quan bảo mật.

### 3. Thực thi tại edge

- Edge WAF AI Bots managed ruleset được bật với hành động `deny` trước khi tệp tĩnh hoặc route `/api/*` được phục vụ.
- Quy tắc `deny` tùy chỉnh theo user-agent bổ sung cho các tác nhân, trợ lý lập trình và khung thu thập nằm ngoài ruleset được quản lý (Claude-Code, Claude-User, ChatGPT Agent, Cursor, Codex, Devin, Manus-User, Crawl4AI, FirecrawlAgent, GeminiCLI, DeepSeekBot, QwenBot, Kimi, Grok, Perplexity và các khung liên quan).
- Phản hồi của trang mang `X-Robots-Tag: noai, noimageai` và `Content-Signal: search=yes, ai-train=no, ai-input=no`.
- Client tự khai báo user-agent khớp quy tắc AI nhận HTTP 403. Tầng edge cũng từ chối các đường dẫn quét/thăm dò lỗ hổng phổ biến (HTTP 403) và giới hạn tần suất cho các endpoint xác thực/phiên.
- robots.txt, ai.txt, llms.txt và các tệp chính sách là thông báo tư vấn (advisory), không phải biện pháp kiểm soát truy cập; chúng phụ thuộc vào sự tuân thủ tự nguyện.

### 4. Giới hạn và tính minh bạch

- Quy tắc user-agent không thể phân biệt trình duyệt headless dùng user-agent trình duyệt thông thường hoặc lưu lượng qua proxy dân cư. Chúng tôi không tuyên bố chặn 100%.
- Các tên user-agent và nhóm đường dẫn trong tài liệu này là ví dụ, không phải danh sách đầy đủ.

### 5. Báo cáo bảo mật & liên hệ

- Báo cáo lỗ hổng riêng tư qua: [mở báo cáo riêng tư](https://github.com/JasonTM17/CodeNavi/security/advisories/new).
- Không đăng chi tiết lỗ hổng, mật khẩu, token hoặc dữ liệu người dùng thật trong issue công khai.
- Đối với câu hỏi về truy cập tự động hợp lệ, vui lòng liên hệ trước và mô tả mục đích, phạm vi URL, tần suất và user-agent dự kiến.

## English

### At a glance

- **Allowed:** people browsing interactively with an ordinary browser, and conventional search engines indexing under [robots.txt](https://codenavi.vn/robots.txt).
- **Not allowed:** AI agents, assistants, crawlers, coding assistants, automated browsers, scraping/retrieval frameworks, and any automated access, training, RAG, browsing, or actions on the site.
- **Policy:** no consent or license; robots.txt, ai.txt and llms.txt remain in force; llms.txt is a notice, not a corpus.
- **Enforcement:** Edge WAF AI Bots managed ruleset (`deny`) and a custom user-agent deny rule at the edge; clients that honestly identify with a matched AI user agent receive HTTP 403.
- **Limits:** policy files are advisory; user-agent rules cannot identify a headless browser using an ordinary browser UA or a residential proxy; no 100% blocking claim is made.

### 1. Scope and permission

- AI agents, AI assistants, crawlers, coding assistants, automated browsers, and scraping/retrieval frameworks are **not authorized under this policy** to access, scrape, index, train on, retrieve from (RAG), browse, or take actions on codenavi.vn or on any content, file, or resource served there.
- Prohibited uses include using site content to train or fine-tune models, build knowledge bases, perform retrieval-augmented generation, summarize, answer questions, browse automatically, fill in forms, call APIs, or take actions on a user's behalf.
- No consent or license is granted for these activities. The policy applies to every automated agent regardless of vendor, product, or user-agent name; an agent not named here is not thereby permitted.
- No separate exception exists for commercial, academic, or personal use, including requests routed through proxies, intermediary networks, or third parties.

### 2. Conventional search and policy files

- Conventional search-engine indexing remains allowed under [robots.txt](https://codenavi.vn/robots.txt). That allowance does not extend to AI access, AI training, AI input, assistant browsing, or automated-agent activity.
- [robots.txt](https://codenavi.vn/robots.txt) sets `Disallow: /` for AI crawlers/agents, publishes `__usage_ai-training` with `Disallow: /`, and lists deflection/scanner paths denied at the edge.
- [ai.txt](https://codenavi.vn/ai.txt) is a machine-readable site-wide AI opt-out (`User-agent: *`, `Disallow: /`).
- [llms.txt](https://codenavi.vn/llms.txt) is a policy notice, not an invitation, content index, or ingestion target for AI training or retrieval.
- [security.txt](https://codenavi.vn/security.txt) and [.well-known/security.txt](https://codenavi.vn/.well-known/security.txt) publish the private RFC 9116 security contact. See [security.md](https://codenavi.vn/security.md) for the public security overview.

### 3. Edge enforcement

- The Edge WAF AI Bots managed ruleset is enabled with action `deny` before static files or `/api/*` rewrites are served.
- A custom user-agent deny rule covers additional agents, coding assistants, and crawling frameworks outside the managed ruleset (Claude-Code, Claude-User, ChatGPT Agent, Cursor, Codex, Devin, Manus-User, Crawl4AI, FirecrawlAgent, GeminiCLI, DeepSeekBot, QwenBot, Kimi, Grok, Perplexity, and related frameworks).
- Site responses carry `X-Robots-Tag: noai, noimageai` and `Content-Signal: search=yes, ai-train=no, ai-input=no`.
- Clients identifying with a matched AI user agent receive HTTP 403. The edge also denies common vulnerability-scanner/probe paths (HTTP 403) and rate-limits credential/session endpoints.
- robots.txt, ai.txt, llms.txt, and policy files are advisory notices, not access controls; they depend on voluntary compliance.

### 4. Limits and transparency

- User-agent rules cannot distinguish a headless browser using an ordinary browser UA or traffic routed through a residential proxy. We make no claim of 100% blocking.
- User-agent names and path categories in this document are examples, not an exhaustive list.

### 5. Security reports & contact

- Report vulnerabilities privately through: [open a private report](https://github.com/JasonTM17/CodeNavi/security/advisories/new).
- Do not publish vulnerability details, passwords, tokens, keys, or real user data in public issues.
- For legitimate automated-access inquiries, contact us first describing purpose, URL scope, expected frequency, and user agent.
