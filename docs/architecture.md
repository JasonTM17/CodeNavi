# Kiến trúc CodeNavi hiện tại

Tài liệu này mô tả topology **standalone hiện tại** của repository. Nguồn chi tiết canonical tiếng Anh là [architecture-current.md](architecture-current.md); nếu hai tài liệu lệch nhau, source trong `apps/api/src` và `apps/web/` là chuẩn.

## Topology runtime

```mermaid
flowchart TD
    Browser["Browser apps/web/ ESM"] --> App["apps/api/src/app.ts node:http"]
    App --> Auth["AuthService: users/sessions Mongo"]
    App --> Core["CodeNaviService"]
    Core --> Store["Store: MemoryStore dev | MongoStore prod"]
    Core --> Executors["Verified executor capabilities"]
    Store --> Mongo["MongoDB collections"]
```

- HTTP server là `node:http`, không framework; apps/web là ESM tĩnh.
- Session cookie `codenavi_sid` là server-side session, HttpOnly, SameSite=Lax, Secure theo cấu hình production.
- `CodeNaviService` hiện là monolith nội bộ đa trách nhiệm: catalog, authoring, submissions, queue, contest, audit.
- Executor capability registry vẫn process-local. Vì vậy topology được hỗ trợ hiện tại là API và trusted dispatcher cùng process (`worker=true`); split web/dispatcher chưa an toàn.
- Admission quota không còn counters process-local: quota check và durable operation insert được serialize qua singleton lease lock `codenavi.admission.locks/admission:global`. Lock này có renewal/fencing nhưng vẫn là coarse lease lock, không phải high-throughput distributed ledger.
- Queue claim dùng atomic `findOneAndUpdate`, priority trước rồi FIFO. Execution dùng generation/attempt/lease/sequence fencing và finalization idempotent.

## Bốn trụ cột

1. **Algorithm Arena**: các mode `stdin_stdout`, `function`, `class_sequence`; production GoJudge Linux certification vẫn blocked/fail-closed.
2. **SQL Lab**: Python policy/worker, PostgreSQL/MySQL thật trong one-shot containers; production certificate yêu cầu Linux network-none/Unix-socket evidence.
3. **System Design Crash Lab**: simulator deterministic in-process với self-attestation.
4. **Design Pattern Studio**: structural/static analysis và hidden Phase C probes; live GoJudge certification vẫn blocked.

## Collections chính

`problems`, `bookmarks`, `records`, `tasks`, `record.histories`, `codenavi.revisions`, `codenavi.publications`, `codenavi.operations`, `codenavi.admission.locks`, `codenavi.audit`, contest collections, profile và auth collections. Inventory chi tiết: [audit/database-inventory.md](audit/database-inventory.md).

## Privacy và replay safety

- Public projections phải đi qua sanitizers; hidden tests/waves/probes/source/lease không được expose.
- Contest/leaderboard standings là projection replay từ finished submit records, không counters tích lũy.
- Idempotency key là unique `(domainId, uid, purpose, keyHash)`; cùng key cùng payload replay cùng record, đổi payload trả `IDEMPOTENCY_CONFLICT`.
- Cancellation cleanup chưa xác nhận thì `cleanupPending` block rejudge/claim tiếp theo.

## Trạng thái production

Hiện chỉ có evidence local Windows/Docker/MongoMemoryServer cho nhiều gate. Linux GoJudge, production SQL isolation, staging deploy, CI exact SHA và full backup/restore acceptance vẫn chưa hoàn thành. Không diễn giải tài liệu này thành production certification.
