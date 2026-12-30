# Kiến trúc CodeNavi hiện tại

> **Trạng thái (2026-12-30, ADR 0020):** backend production là **Spring Boot** trong `apps/server` (compose
> service `spring-server`, PostgreSQL 17), phục vụ `/codenavi/api/v1/**` và SPA của `apps/web`. Trang này mô
> tả **sealed reference oracle** Node trong `apps/api`: cây chỉ đọc, không deploy và không được import bởi
> runtime zone ([ADR 0020](adr/0020-legacy-api-sealed-reference.md), `apps/api/SEALED.md`). Sơ đồ, tên
> collection và entrypoint dưới đây thuộc oracle đó; kiến trúc production ở
> [backend/README.md](backend/README.md).

Tài liệu này mô tả topology **standalone hiện tại** của repository và cách phân chia thư mục. Nguồn chi tiết canonical tiếng Anh là [architecture-current.md](architecture-current.md); nếu hai tài liệu lệch nhau, source trong `apps/api/src` và `apps/web/src` là chuẩn cho oracle, còn `apps/server` là chuẩn cho production.

## Topology runtime

```mermaid
flowchart TD
    Browser["Browser apps/web/ ESM"] --> App["apps/api/src/app.ts node:http"]
    App --> Transport["transport/api-context.ts: session, CSRF, rate, first-match routing"]
    Transport --> Core["CodeNaviService (composition root)"]
    Core --> Ctx["contexts/: identity, audit, leaderboard, catalog, authoring, contest, submission, judging, game"]
    Ctx --> Ports["platform/contracts/ports.ts (seams cross-context)"]
    Core --> Store["Store: MemoryStore dev | MongoStore prod (platform/store/)"]
    Core --> Executors["executors/: algorithm, sql, sysdesign, pattern"]
    Store --> Mongo["MongoDB collections"]
```

- HTTP server là `node:http`, không framework; frontend là ESM tĩnh.
- Session cookie `codenavi_sid` là server-side session, HttpOnly, SameSite=Lax, Secure theo cấu hình production.
- `CodeNaviService` (`application/codenavi-service.ts`) là composition root: nối dây **chín** bounded contexts trong `contexts/`, không còn giữ logic đơn trách nhiệm. Cross-context đi qua `platform/contracts/ports.ts`.
- Capability registry dùng chung qua Mongo (`codenavi.executor.capabilities`, lease 10 s + heartbeat 2 s), nên API và worker khác tiến trình thấy cùng capability set. Topology mặc định vẫn gộp API + trusted dispatcher một process (`worker: true`); phần còn thiếu để split không còn là primitive mà là bằng chứng vận hành (xem [architecture-current.md](architecture-current.md)).
- Admission quota không còn counters process-local: quota check và durable operation insert được serialize qua singleton lease lock `codenavi.admission.locks/admission:global`. Lock này có renewal/fencing nhưng vẫn là coarse lease lock, không phải high-throughput distributed ledger.
- Queue claim dùng atomic `findOneAndUpdate`, priority trước rồi FIFO. Execution dùng generation/attempt/lease/sequence fencing và finalization idempotent.

## Phân chia thư mục

Repository là **modular monolith** chia theo loại đơn vị triển khai, thư viện dùng chung, worker ngoài tiến trình và nội dung:

```text
apps/
  api/
    src/
      app.ts / main.ts / worker.ts   # entrypoint của role all|http|worker
      application/                   # composition root duy nhất nối contexts + ports
      bootstrap/
        config/runtime-config.ts     # một env parser cho mọi role
        content/{campaign-catalog,problem-seeder}.ts
        judge/judge-runtime.ts       # một executor roster + runtime drainable
      contexts/<context>/            # 9 bounded contexts: controller/ dto/ service/ repository/
      executors/
        algorithm/ pattern/ sql/ sysdesign/   # adapter theo track + facade *-executor.ts ở root
      platform/
        contracts/{errors,ports}.ts  # error contract + cross-context ports
        execution/{execution-spec,grading-ids}.ts
        http/{request,response,rate-limit}.ts
        messaging/smtp-mailer.ts
        observability/{index,routing,logger,metrics}.ts
        store.ts (facade) -> store/{types,query,memory-store,mongo-store}.ts
      domain/                        # pure rules (no I/O): validation.cjs facade -> validation/{primitives,manifest,projection,lifecycle}.cjs
      transport/
        api-context.ts               # ApiContext contract + router
        openapi.ts                   # facade -> openapi/{helpers,components,<domain>}.ts
  web/
    src/
      core/                          # hạ tầng trình duyệt: state/ i18n/ ui/ http/ interactions/
      components/
        system-design/               # workbench, canvas, inspector, palette, verdict
        pattern-studio/              # blueprint, verdict, labels (facade pattern-studio.mjs)
      domain/                        # pure client rules; domain/sysdesign/*
      features/                      # route-level UI slices (không import nhau)
      styles/design-system/          # tokens, components, features, responsive
packages/
  contracts/                         # protocol-v1 schema + sanitizers
  judge-algorithm/ judge-patterns/ judge-sysdesign/   # pure grading libraries
workers/sql/                         # Python SQL worker ngoài tiến trình
content/
  problems/{algorithms,sql,system-design,design-patterns}/
  game/                              # campaign manifest + topic verdicts
infra/
  docker/                            # compose, Dockerfiles, Caddy, digest locks
  scripts/                           # check/boundaries, doc-links, certify, benchmark
tests/                               # unit, contract, API/Mongo, SQL, E2E
docs/                                # kiến trúc, ADRs, contracts, audit, evidence
```

Quy tắc phụ thuộc được **thực thi bằng gate** trong `npm run check` (`infra/scripts/gates/boundaries.mjs` + `infra/scripts/gates/check-doc-links.mjs`): 20 quy tắc chiều import, reachability cho mọi module API, data-ownership một chủ sở hữu cho mỗi collection (`24` collection), và so khớp bảng tài liệu (inventory/rule table) với code. Xem [ADR 0009](adr/0009-modular-monolith-service-boundaries.md) cho luật đầy đủ và lộ trình tách service; xem [infrastructure-map.md](infrastructure-map.md) cho bản đồ hạ tầng theo mô hình LeetCode (client → API domains → judge plane → data/content → CI/ops) và [ADR 0012](adr/0012-leetcode-inspired-infrastructure-and-folder-topology.md).

## Bốn trụ cột

1. **Algorithm Arena**: các mode `stdin_stdout`, `function`, `class_sequence`; production GoJudge Linux certification vẫn blocked/fail-closed.
2. **SQL Lab**: Python policy/worker, PostgreSQL/MySQL thật trong one-shot containers; production certificate yêu cầu Linux network-none/Unix-socket evidence.
3. **System Design Crash Lab**: simulator deterministic in-process (`packages/judge-sysdesign/`) với bản đồ khả năng ở [system-design-capability-ledger.md](system-design-capability-ledger.md). Executor `codenavi-sysdesign/3` chấm thêm **replication lag** (`replicaLagMs`), **fallback edge** cho failover, fault **node_unhealthy**/**deploy_rollout**, và **token throughput** (`tokenCapacityPerSec`) bên cạnh 7 failure mode cũ; xem [system-design-engine.md](system-design-engine.md) và [ADR 0011](adr/0011-sysdesign-engine-capability-envelope.md).
4. **Design Pattern Studio**: structural/static analysis và hidden Phase C probes; live GoJudge certification vẫn blocked.

## System Design: ownership giữa các tầng

| Tầng | Thư mục / file | Vai trò |
| --- | --- | --- |
| Pure rules (browser) | `apps/web/src/domain/sysdesign/` | catalog mirror, topology layout/validation, labels, diagnoses |
| Shared rendering | `apps/web/src/components/system-design/` | workbench, canvas, inspector, palette, verdict/timeline/waves |
| Pure engine | `packages/judge-sysdesign/src/` | `types.ts`, `catalog.ts`, `contract.ts`, `simulator.ts` |
| Executor adapter | `apps/api/src/executors/sysdesign-executor.ts` | self-attestation, version/digest, `ExecutorRegistryPort` |
| Content | `content/problems/system-design/` + `content/game/` | 12 level đã publish, campaign manifest/topics |

Các file gốc `components/sd-board.mjs`, `components/sd-verdict.mjs`, `components/pattern-studio.mjs` và `domain/sysdesign.mjs` chỉ còn là facade mỏng để giữ tương thích import.

## Collections chính

`problems`, `bookmarks`, `records`, `tasks`, `record.histories`, `codenavi.revisions`, `codenavi.publications`, `codenavi.operations`, `codenavi.admission.locks`, `codenavi.audit`, contest collections, `codenavi.game.*`, `codenavi.user.profiles` và auth collections. Inventory chi tiết: [audit/database-inventory.md](audit/database-inventory.md).

## Privacy và replay safety

- Public projections phải đi qua sanitizers; hidden tests/waves/probes/source/lease không được expose.
- Contest/leaderboard standings là projection replay từ finished submit records, không counters tích lũy.
- Idempotency key là unique `(domainId, uid, purpose, keyHash)`; cùng key cùng payload replay cùng record, đổi payload trả `IDEMPOTENCY_CONFLICT`.
- Cancellation cleanup chưa xác nhận thì `cleanupPending` block rejudge/claim tiếp theo.

## Trạng thái production

Hiện chỉ có evidence local Windows/Docker/MongoMemoryServer cho nhiều gate. Linux GoJudge, production SQL isolation, staging deploy, CI exact SHA và full backup/restore acceptance vẫn chưa hoàn thành. Không diễn giải tài liệu này thành production certification.
