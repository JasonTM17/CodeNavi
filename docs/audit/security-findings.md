# Security Findings

Scope: current standalone backend/frontend auth slice, judge trust boundaries, storage, and operations.
Severities consider asset, trust boundary, precondition, impact, and existing mitigation. Statuses are
evidence states, not broad production claims.

## Closed or mitigated in the current auth slice

| ID | Severity | Finding | Evidence and current state |
| --- | --- | --- | --- |
| AUTH-001 | HIGH | Production could silently boot with MemoryStore/default development behavior | **Fixed locally.** The boot environment matrix now lives in `apps/api/src/bootstrap/config/runtime-config.ts`, shared by every role: only development/test/staging/production are accepted; staging/production require `CODENAVI_MONGO_URL` and forbid `CODENAVI_DEV_LOCAL`; the 32-char session secret is required of the tier that signs cookies (`role=http\|all`), so a judging process holds neither a port nor a signing key. An 11-case boot matrix plus the role matrix in `tests/api/process-roles.test.ts` covers environment allowlist, port bounds, missing Mongo, devLocal ban, secret length per tier, and queue numeric bounds. |
| AUTH-002 | HIGH | Session ids in memory/store could be stolen or forged | **Mitigated.** Sessions are random 256-bit values, stored only as HMAC-SHA256 under the configured secret; expiry/revocation are checked server-side. Default secret is a random ephemeral process secret, not a hardcoded public value. |
| AUTH-003 | HIGH | No persistent register/login/password-change flow | **Implemented locally.** scrypt(16384,8,1), per-password salt, `timingSafeEqual`, unique username/uid indexes, bootstrap admin only from explicit password, password rotation revokes user sessions. |
| AUTH-004 | MEDIUM | Session fixation on login/register | **Mitigated.** Login revokes the prior session and issues a fresh sid/CSRF pair; register also revokes the anonymous caller session before issuing its authenticated session. |
| AUTH-005 | MEDIUM | CSRF/origin bypass on mutations | **Mitigated.** All POSTs pass `domain.assertSameOrigin`, require JSON content type, exact CSRF token match, same-host Origin/Referer, and reject `sec-fetch-site: cross-site`. Existing regression test passes. |
| AUTH-006 | MEDIUM | Unbounded rate-limiter/session-cache growth | **Mitigated locally.** Compatibility session cache removed; limiter entries carry per-window expiry and idle buckets are swept on activity, with a regression proving expiry without weakening active windows; first-session creation is rate-limited; expired Mongo sessions use a TTL index and opportunistic purge. MemoryStore remains non-durable dev-only. |
| AUTH-007 | MEDIUM | Username allocation race | **Fixed.** uid counters use atomic upsert-aware `findOneAndUpdate`; Mongo integration verifies eight concurrent registrations produce unique uids. |
| SEC-008 | MEDIUM | Inline theme bootstrap conflicted with strict CSP | **Fixed.** Inline script moved to same-origin `apps/web/src/theme-boot.js`; strict `script-src 'self'` is covered by E2E because the real UI boots. |

## Open release blockers / risks

| ID | Severity | Status | Finding | Required remediation |
| --- | --- | --- | --- | --- |
| JUDGE-001 | HIGH | BLOCKED | GoJudge is absent locally; Linux namespace/cgroup/seccomp certification for algorithm and GoJudge-backed pattern execution has not run. Production capability must remain fail-closed. | Certify the full runtime matrix on an isolated Linux judge host with source commit, image digest, attestation, isolation probes, cancellation and cleanup evidence. |
| JUDGE-002 | HIGH | PARTIAL | Local algorithm/pattern executors in devLocal are trusted fixture/development execution paths, not a production sandbox boundary. | Keep devLocal forbidden in staging/production; never advertise uncertified runtimes; certify real runtime isolation. |
| JUDGE-003 | MEDIUM | PARTIAL | Design Pattern harness nonces provide frame-integrity and accidental-mismatch checks only; submission code runs in the same process as the driver, so a malicious submission can read the nonce, write stdout, or alter driver state and is not contained by the nonce. | Treat harness frames as untrusted until pattern submissions run under certified process/VM/container isolation and the verdict is derived outside submission control; do not advertise anti-cheat or forged-verdict prevention. |
| SQL-001 | HIGH | PARTIAL | SQL worker defense-in-depth is implemented, but live Linux isolation proof (Unix socket, no network, read-only role, confirmed cleanup) is incomplete. | Run real PostgreSQL/MySQL escape, timeout, resource, cleanup and network-isolation drills on Linux. |
| SCALE-001 | MEDIUM | PARTIAL | The store-backed capability registry, heartbeats and exact routing are implemented; the local cross-process Mongo rehearsal passes. Live multi-container and mixed-version deployment evidence is still absent. | Run the split topology in a real container/CI environment, including rolling-upgrade and failure drills, before production claims. |
| OPS-001 | MEDIUM | PARTIAL | Backup/restore and staging deployment drills are not evidenced. | Perform and document restoration into a fresh MongoDB/project with ACL, record, revision and auth-session checks. |
| AUTH-008 | MEDIUM | PARTIAL | Local email verification, password reset, suspension administration and OIDC flows exist with regression evidence. Real external-provider integration and the full production role matrix remain unverified. | Run real-provider and complete RBAC/migration drills before claiming complete production identity. |
| AUTH-009 | LOW | PARTIAL | Mongo-backed deployments use the shared sliding-window limiter; MemoryStore retains local development limiting. Distributed edge abuse protection and its production drill remain unverified. | Keep the shared limiter for multi-process deployments and add a dedicated edge limiter/drill where the threat model requires it. |
| AUTH-010 | LOW | FIXED locally for correctness | MemoryStore now enforces TTL deterministically on collection activity, including earliest-date array semantics and invalid TTL rejection. It remains non-durable dev-only and has no background sweeper. | No production action; shared/durable expiry belongs to Mongo topology. |
| DOC-001 | MEDIUM | PARTIAL | Current architecture/audit claims found in the latest audit have been corrected against source; dated Hydro-era snapshots remain explicitly historical rather than being rewritten. | Continue current-doc audits and banner any remaining stale current section; preserve dated evidence unchanged. |

## Positive verified controls

- Hidden testcase data is not exposed by public problem/record projections in the covered regression tests.
- Custom run output is sanitized and does not produce an AC/WA learner verdict.
- Trusted checker/finalizer logic does not trust learner stdout as the verdict.
- Retry/finalization fences reject stale, duplicate, expired, canceled and wrong-lease attempts in unit tests.
- Client rendering uses DOM/textContent/SVG construction rather than HTML string injection in the audited auth view.
- Security headers, CSP and request ids are set centrally before routing and are regression-tested across redirect, API, static asset, error and 404 response classes.
- Unknown internal failures are converted to `INTERNAL_ERROR` without echoing implementation detail strings.
