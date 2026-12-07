# Database inventory

MongoDB là authoritative store production. Database mặc định `codenavi` qua `CODENAVI_MONGO_DB`. Không có migration framework riêng; indexes được tạo idempotent khi `IdentityService.initialize()` và `CodeNaviService.initialize()` chạy.

## Collections và ownership

| Collection | Owner/context | Dữ liệu chính | Indexes hiện có |
|---|---|---|---|
| `problems` | Problem | problem document, numeric `docId`, owner/hidden/title/tags | unique `(domainId,docId)` |
| `bookmarks` | Problem | learner bookmark/star | unique `(domainId,pid,uid)` |
| `codenavi.revisions` | Revision/Authoring | immutable manifest, digest, status draft/validated/published/archived, certificate | `(domainId,problemId,createdAt)`; cursor collation index `(domainId,problemId,createdAt,_id)` |
| `codenavi.publications` | Revision/Authoring | active revision pointer, publication lock epoch/token | unique `(domainId,problemId)` |
| `codenavi.operations` | Submission | idempotent operation reservation, keyHash/fingerprint, pendingRecord recovery | unique `(domainId,uid,purpose,keyHash)`; `(readyAt,createdAt)` |
| `records` | Submission/Judge | native-shaped submission record + `codenavi` lifecycle/fencing metadata | `(domainId,uid,createdAt)`, `(lifecycle,leaseUntil)`, purpose/pid/time indexes |
| `tasks` | Judge Orchestrator | deterministic queue items per generation | `(type,status,priority,createdAt)` |
| `record.histories` | Submission/Judge | immutable snapshots of previous generations for rejudge audit | `_id`; `(rid,codenavi.generation)` unique |
| `codenavi.contests` | Contest | contest metadata/status/timing/freeze | `(domainId,status,startAt)` |
| `codenavi.contest.registrations` | Contest | participant registration | unique `(domainId,contestId,uid)`; `(domainId,contestId,joinedAt)` |
| `codenavi.contest.clarifications` | Contest | questions/answers | `(domainId,contestId,createdAt)` |
| `codenavi.user.profiles` | Identity/Profile | display/profile learning projection | unique `(domainId,uid)` |
| `codenavi.audit` | Audit | append-only audit events | `(domainId,createdAt)`, `(domainId,action,createdAt)` |
| `codenavi.identity.users` | Identity | uid/email normalized/displayName/scrypt hash/role/suspension | unique `(domainId,email)`; unique `(domainId,uid)` |
| `codenavi.identity.sessions` | Identity | sid hash, csrf token, expiry, rotation predecessor/successor, revocation | unique `sidHash`; `(domainId,uid)`; TTL `expiresAt` |
| `codenavi.identity.tokens` | Identity | password reset token hashes, expiry, consumed/single-use metadata | unique `tokenHash`; TTL `expiresAt` |

## Data safety notes

- `records` giữ source code người dùng; public DTO phải redact theo owner/staff rules.
- Reset/session token plaintext không được lưu; chỉ hash.
- Session `csrfToken` hiện lưu plaintext trong DB server-side để so sánh header; không phải password/reset secret nhưng vẫn cần bảo vệ database.
- `operations.pendingRecord` là recovery snapshot tạm thời; sau materialize được unset.
- `record.histories` đã có `(rid,codenavi.generation)` unique cho audit/rejudge lookup; vẫn chưa có retention policy.
- Chưa có schema version/migration collection. Mọi migration nên thêm `codenavi.schema.migrations` trước khi tách microservices.

## MemoryStore parity

`MemoryStore` implements cùng interface, clone values, unique index violation code 11000, query operators cơ bản, catalog query thủ công. Nó phù hợp characterization/unit tests nhưng không thay thế Mongo concurrency/transactions/TTL thật.
