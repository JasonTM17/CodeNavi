# Implementation backlog

Backlog có dependency; trạng thái cập nhật trong `progress.md`.

## Phase 00 — Repository audit

| ID | Status | Task | Depends on |
|---|---|---|---|
| CN-AUDIT-001 | DONE | Audit source, routes, stores, config, tests, Docker, stale docs | — |
| CN-DOC-001 | DONE | Current/target architecture documents | CN-AUDIT-001 |
| CN-DOC-002 | DONE | Rewrite stale deployment/integration docs | CN-AUDIT-001 |

## Phase 01 — Production platform foundation

| ID | Status | Task | Depends on |
|---|---|---|---|
| CN-ARCH-001 | DONE | Extract bounded context services from core facade | characterization tests |
| CN-ARCH-002 | DONE | Split submission admission and judge orchestration | CN-ARCH-001 |
| CN-ARCH-003 | DONE | Assign API routes to bounded context modules | CN-ARCH-001 |
| CN-ARCH-004 | DONE | Isolate Revision and Audit boundaries | CN-ARCH-001 |
| CN-AUTH-001 | DONE | Register/login/logout/password reset/change/password hashing | CN-AUDIT-001 |
| CN-AUTH-002 | DONE | Persistent sessions, expiration, rotation, revocation, secure cookies | CN-AUTH-001 |
| CN-AUTH-003 | DONE | Account suspension and bootstrap admin without default password | CN-AUTH-001 |
| CN-AUTH-004 | DONE | Seven-role authorization model and admin user role APIs | CN-AUTH-001 |
| CN-AUTH-005 | DONE | Auth frontend flow and browser E2E | CN-AUTH-001 |
| CN-CONF-001 | DONE | Production env validation, Mongo fail-closed, no dev bypass | CN-AUDIT-001 |
| CN-HTTP-001 | DONE | Security headers/CSP/request IDs/safe errors/probes/request limits | CN-AUDIT-001 |
| CN-OPS-001 | PARTIAL | Rate limiting trusted proxy-aware but still process-local | CN-HTTP-001 |
| CN-MAIL-001 | OPEN | Real email verification/reset provider integration with retry/outbox | CN-AUTH-001 |
| CN-OIDC-001 | OPEN | Optional OAuth/OIDC integration | CN-AUTH-001 |

## Phase 02 — Production-grade judge engine

| ID | Status | Task | Depends on |
|---|---|---|---|
| CN-JUDGE-001 | PARTIAL | Execution contract already has version/record/revision/runtime/purpose/attempt/generation/lease/sequence; needs full runtime image/resource/cleanup fields consistently | CN-ARCH-002 |
| CN-JUDGE-002 | OPEN | Full lifecycle state machine: claimed/preparing/compiling/running/judging/finished/canceling/canceled/failed/cleanup_pending | CN-JUDGE-001 |
| CN-JUDGE-003 | OPEN | Durable distributed capability registry/heartbeat replacing process-local map | CN-ARCH-002 |
| CN-JUDGE-004 | OPEN | Remote cleanup evidence protocol and reconciliation for lost workers | CN-JUDGE-003 |
| CN-JUDGE-005 | PARTIAL | Local Docker GoJudge 12-cell algorithm matrix/certified Compose execution done; isolated Linux production runner still open | runner + GoJudge |
| CN-JUDGE-006 | OPEN | Native PostgreSQL/MySQL container certification including cancellation and cleanup | runner + Docker isolation |
| CN-JUDGE-007 | OPEN | Backpressure/global quota correctness across multiple replicas | CN-JUDGE-003 |

## Phase 03 — Product/competitive depth

| ID | Status | Task | Depends on |
|---|---|---|---|
| CN-CONTEST-001 | OPEN | Reconcile live contest model with stricter draft lifecycle model | CN-ARCH-001 |
| CN-CONTEST-002 | OPEN | Rating, virtual participation, teams, upsolving | CN-CONTEST-001 |
| CN-LEARN-001 | OPEN | Study plans, editorials, skill taxonomy, guided feedback | Phase 01 |
| CN-COMM-001 | OPEN | Discussions/moderation/community privacy controls | roles + audit |

## Phase 04 — SRE/production operations

| ID | Status | Task | Depends on |
|---|---|---|---|
| CN-DEPLOY-001 | DONE | Fresh Docker Compose build/up/login/problem smoke drill | CN-CONF-001 |
| CN-BACKUP-001 | PARTIAL | Backup/restore shell guards pass; live restore drill open | CN-DEPLOY-001 |
| CN-OBS-001 | PARTIAL | Staff audit query API done; metrics/tracing/dashboards open | CN-HTTP-001 |
| CN-SEC-001 | OPEN | Hidden testcase private storage/provenance operations | Authoring boundary |
| CN-MIG-001 | OPEN | Schema migration collection/versioned migrations | database inventory |
| CN-SCALE-001 | BLOCKED | Multi-replica web/orchestrator topology | CN-JUDGE-003, distributed rate limiter |

## Phase 05 — Pre-service-split hardening

| ID | Status | Task | Depends on |
|---|---|---|---|
| CN-SPLIT-001 | OPEN | Introduce integration events/outbox for submission/revision/session lifecycle | Phases 01–02 |
| CN-SPLIT-002 | OPEN | Extract Judge Orchestrator as separate process behind versioned contract | CN-JUDGE-003/004 |
| CN-SPLIT-003 | OPEN | Extract Identity Service with migration/rehearsal | CN-AUTH-005, CN-MAIL-001 |
| CN-SPLIT-004 | OPEN | Independent Leaderboard/contest projections with rebuild verification | CN-SPLIT-001 |
