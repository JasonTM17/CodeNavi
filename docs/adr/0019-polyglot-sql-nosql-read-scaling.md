# ADR 0019 - Polyglot SQL + NoSQL Read Scaling (PostgreSQL 17 + Redis 7 + MongoDB 8.0 Projection)

- Status: accepted
- Date: 2026-12-29
- Owner: Backend + Infra Lead
- Extends: [ADR 0015](0015-spring-pure-postgresql-modular-monolith.md) (keeps PostgreSQL 17 as the sole authoritative OLTP store)

## Context

Under heavy concurrent browsing of problems and campaign pages, serving repeated read-heavy nested problem documents exclusively from PostgreSQL 17 wastes pool connections and CPU on serialization. At the same time, introducing dual-write MongoDB inside the Spring OLTP core creates split-brain risks (`lease_hash`, S5 erasure drift, no cross-engine ACID transactions) and violates ADR 0015 / ArchUnit (`noJpaOrMongoInServer`).

## Decision

Combine **SQL** and **NoSQL** with strict single-writer ownership and **zero split-brain**:

| Store | Type | Role | Authoritative? | Failure behavior |
| --- | --- | --- | --- | --- |
| **PostgreSQL 17** | SQL (relational, ACID) | Users, sessions, submissions, judging leases, contests, leaderboards, game progress/runs, catalog metadata, active revision pointers, outbox, audit | **YES (sole source of truth)** | Fail closed (`/readyz` 503) |
| **Redis 7** | NoSQL (key-value) | Ephemeral L2 shared cache behind `CatalogSharedCachePort` (`RedisCatalogSharedCache.kt`, pure-JDK RESP2, zero new Maven deps, `SCAN`+`DEL` invalidation paired with PG `LISTEN/NOTIFY`) | **NO** | Fail open → L1 `BoundedSingleFlightCache` → PG17 |
| **MongoDB 8.0** | NoSQL (document store) | Optional CQRS read-side catalog projection mirror (`codenavi_projection.catalog_read_projections`, synced from Spring Boot HTTP via `infra/scripts/local/polyglot-projection-sync.mjs` with SHA-256 parity and zero private/OLTP fields) | **NO** | Rebuilt idempotently from PG17; never accepts OLTP writes |

## Operational Boundaries

- Default `infra/docker/compose.yaml` remains pure PostgreSQL 17 (`gateway`, `spring-server`, `postgres`, plus opt-in `judge` profile), preserving all cutover tests and ArchUnit rules.
- Optional polyglot profile inside `infra/docker/compose.yaml` activates Redis 7 L2 caching (`redis-cache`) and MongoDB 8.0 read-side projection (`mongo-projection`) together (`docker compose -f infra/docker/compose.yaml --profile polyglot up -d`).
- `apps/server/` continues enforcing zero JPA/Hibernate/MongoDB drivers (`ArchitectureBoundaryTest`, `ModuleFolderStructureTest`).
