# Kiến trúc CodeNavi

> Trạng thái: tài liệu canonical hiện hành. Các mô tả Hydro cũ đã được thay thế; xem thêm chi tiết tại [architecture-current.md](architecture-current.md) và lộ trình tách service tại [architecture-target.md](architecture-target.md).

CodeNavi là **standalone modular monolith** Node.js 24/TypeScript-JavaScript ESM phục vụ bốn trụ cột:

1. Algorithm Arena
2. SQL Lab
3. System Design Crash Lab
4. Design Pattern Studio

MongoDB là authoritative store production. Backend và frontend không phụ thuộc Hydro hay một nền OJ khác.

## Sơ đồ hiện hành

```mermaid
flowchart TD
    Browser["SPA vanilla ESM /codenavi"] --> HTTP["backend/src/app.ts\nsession, CSRF, security headers, routes"]
    HTTP --> Identity["Identity context"]
    HTTP --> Problems["Problem context"]
    HTTP --> Authoring["Authoring context"]
    HTTP --> Submissions["Submission context"]
    HTTP --> Contests["Contest context"]
    HTTP --> Leaderboard["Leaderboard context"]
    Identity --> Mongo[(MongoDB)]
    Problems --> Mongo
    Authoring --> Mongo
    Submissions --> Mongo
    Contests --> Mongo
    Leaderboard --> Mongo
    Submissions --> Orchestrator["Judge Orchestrator\ngeneration/attempt/lease/sequence fencing"]
    Orchestrator --> Mongo
    Orchestrator --> Algorithm["Algorithm executor adapters"]
    Orchestrator --> SysDesign["Deterministic System Design simulator"]
    Orchestrator --> Patterns["Pattern structural + harness executor"]
    Orchestrator --> SQL["Private Python SQL worker"]
```

## Bounded contexts

- `modules/identity`: account credentials, persistent sessions, reset tokens, suspension, roles.
- `modules/problems`: problem documents, catalog, visibility, bookmarks.
- `modules/revision`: revision read models and active publication lookup.
- `modules/authoring`: immutable draft validation/certification/publication/archive.
- `modules/submissions`: idempotent admission, detail/history, cancellation intent, rejudge/progress.
- `modules/judging`: queue orchestration, attempt fencing, lease heartbeat, finalization, retry recovery.
- `modules/contest`: live contests, registration, clarifications, replay-safe ACM projection.
- `modules/leaderboard`: practice leaderboard projection.
- `modules/audit`: append-only operational audit events.
- `modules/core`: composition root/compatibility facade and indexes.

## Invariants bắt buộc

- Published revision immutable; submission gắn exact revision digest.
- Hidden testcases/reference/mutants/private harness không lộ qua public API.
- Custom Run không verdict, không score, không solved/rating/contest score.
- Runtime không certified không advertise available.
- Finalization phải qua generation/attempt/lease/sequence fencing.
- Retry không nhân đôi logical result; rejudge snapshot lịch sử và audit được.
- Contest score replayable từ authoritative submission records.
- AI không quyết định verdict.
- Không degrade sandbox để demo.

## Production shape hiện tại

- API và judge dispatcher cùng một process khi `worker=true`.
- Capability registry process-local nên chưa hỗ trợ multi-replica hoặc tách dispatcher.
- SQL worker là service riêng và là ranh giới điều khiển database execution containers.
- `/livez` tách `/readyz`; readiness ping Mongo/store.
- Production fail-closed nếu thiếu Mongo hoặc bật dev bypass.

Chi tiết kiến trúc microservices-ready và thứ tự tách service nằm ở [architecture-target.md](architecture-target.md).
