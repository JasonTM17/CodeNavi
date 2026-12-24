# SQL execution and validation policies

## Decision and trust boundary

The SQL component is a narrow Python worker, as required by the CodeNavi master specification (A1, B4, SQL-01–SQL-12). Hydro retains native identities, records, tasks and the only authoritative finalizer. The worker receives a versioned internal attempt, performs isolated execution, and returns a semantic envelope. There is no SQL-specific account store, submissions table or business queue.

A browser can choose only its permitted runtime and source. It cannot choose Docker images, local paths, fixture contents, expected rows, credentials, limits or verdicts. The adapter verifies domain/object permission and immutable revision digests, selects the requested dialect explicitly, and builds the private job. PostgreSQL and MySQL are native independent adapters; there is no regex translation or fallback to another engine.

## Parser policy

The pinned parser is SQLGlot 30.35.0. Read the entire AST with its explicit `ErrorLevel.RAISE` enum: a regression test demonstrated that passing the string `"RAISE"` could produce a partial AST instead of raising. The policy accepts one read query, including tested CTEs, joins, grouping, windows, subqueries and set operations. All descendants are checked against an allowlist. Writes, writable CTEs, SELECT INTO, locks, transaction commands, utility statements, custom functions/types, catalog/database-qualified relations, executable comments, optimizer hints and uncontrolled variables are rejected. Literal/comment semicolons are not treated as statement separators by a regex.

Source bytes are checked before parsing. Parsing happens in a short-lived Python subprocess under a parent wall deadline. On POSIX platforms (`os.name != "nt"`) the child applies `RLIMIT_AS` (256 MiB), `RLIMIT_CPU` (2 s soft/hard) and `RLIMIT_NOFILE` (32) before reading its input; on Windows those POSIX rlimits are not applied, so the child is bounded only by the parent wall timeout, the 2 MiB stdin read cap, and the source/AST limits. The parent deadline is `(parse_ms + startup_ms) / 1000`, where `startup_ms` is 2000 ms on Windows or 750 ms on POSIX only when `parse_ms >= 500`, and 0 below that threshold. For direct callers the deadline is computed before the lazy parser warmup, so a slow or blocked warmup consumes the same wall budget and cannot extend it; if the deadline expires during or before warmup, validation fails with `SQL_PARSER_TIMEOUT` without launching a child, while an import failure fails with `SQL_PARSER_ERROR`. At worker boot (`serve()`) the trusted parent imports the pinned SQLGlot installation once before accepting work; the lazy path is only for direct callers. The parent never parses untrusted SQL, and the child remains the only AST inspector. The iterative AST walk enforces depth and node ceilings. These limits reduce parser damage but do not replace native database restrictions or the disposable container, and Windows parser limits are not production isolation evidence. Repeated validation of exactly the same immutable payload is memoized in-process with a 256-entry/4 MiB LRU bound as a performance optimization only: the first use still runs the subprocess, timeouts/resource failures are never cached, and only deterministic successful or policy-rejection results may be reused.

Author schemas and seeds are also untrusted. Only declared CREATE TABLE statements and literal INSERT VALUES are accepted; they run under a restricted fixture author. Bootstrap creates identities/grants with fixed platform SQL. No author statement runs with the cluster bootstrap credential.

## Typed comparison

Tables use an ordered list of column descriptors and positional row arrays. Duplicate aliases therefore never overwrite a column. Null has its own tag. Integers and exact decimals travel as strings and decode to Python int/Decimal. No bigint goes through JavaScript Number, no whole table is stringified for semantic equality, and strings retain case, whitespace and Unicode identity. Date, local timestamp and timestamp-as-instant are separate semantic types. Unsupported physical types fail explicitly. A semantic MySQL boolean conversion is opt-in through the column contract and checks the value domain 0/1.

The default bag comparison retains multiplicity. Ordered comparison checks the whole sequence. Ordered-with-ties validates direction and NULL placement of keys present in the output, then compares a bag inside each group. Floating keys are forbidden in the ties policy. Tolerant float bags use bounded augmenting-path bipartite matching, so a locally greedy match cannot reject a valid perfect pairing. Default tolerant matching permits at most 200 rows and 100,000 pair checks; the comparator has a wall deadline. Budget exhaustion is a system/configuration error, never a guessed WA.

The judge consumes the full bounded result. Default ceilings are 10,000 rows, 8 MiB of encoded table output and 64 KiB per cell. It neither injects LIMIT nor accepts a matching prefix. The 50-row, 512-byte-per-cell preview is a separate projection with a truncation flag. Oracle overflow blocks validation. Empty output still checks column count/type. No hashing-only shortcut determines row equality.

## Native driver evidence from inspected package code

Psycopg 3.3.9 `ServerCursor._declare_gen` sends the DECLARE through `force_extended=True`, then describes the portal before fetching. The implementation uses that API with single-row iteration: multiple-statement rejection is enforced by the native protocol, and empty results retain column metadata. A direct native integration test bypasses the parser to verify this layer.

PyMySQL 1.2.4 uses a streaming SSCursor with `CLIENT.MULTI_STATEMENTS` and `CLIENT.LOCAL_FILES` verified absent. `local_infile=False` is explicit. Candidate overflow kills the actual isolated database and detaches the streaming result before closing so SSCursor cannot drain an unbounded remainder. Socket timeout alone is never recorded as proof of server cancellation.

MySQL Connector/Python was deliberately not selected: its 9.2.0 release unified single/multiple statement execution, so relying on the historical absence of `multi=True` would be insufficient. The chosen drivers and parser are pinned with downloaded wheel SHA256 hashes for Linux x86_64 CPython 3.12.

## Isolation and cleanup

Each dataset gets a fresh database container and bounded tmpfs data directory. Its network is `none`; the trusted worker reaches only its private Unix socket. The container drops all capabilities, uses no-new-privileges and default seccomp, has a read-only root filesystem, runs at UID 999 and has CPU/RAM/PID/disk limits. Images must be supplied by exact repository digest. Guests receive neither application secrets nor the Docker socket, expected results or oracle source. Reference validation uses an independent clean slot.

PostgreSQL local sockets require SCRAM authentication, not trust. PUBLIC database/schema/temporary/function grants are revoked and only selected built-ins are regranted. Fixture author and candidate are separate nonsuperusers; candidate is not a schema/database owner. PostgreSQL disables parallel query initially and combines role/session timeouts with external watchdog enforcement. MySQL grants candidate SELECT only, disables local files and uses strict sql_mode, UTC and `utf8mb4_0900_bin`. The latter preserves case and avoids padding away significant trailing spaces.

Timeout/cancel stops the actual engine container. Success, failure, exception and output overflow all enter cleanup. Removal must be confirmed by Docker; otherwise the manifest remains quarantined. An expiry janitor requires both a local ownership manifest and matching Docker labels before it removes a resource. It never deletes arbitrary containers by name wildcard. A bounded 180-second cancellation tombstone closes the cancel-before-execute admission race; exact attempt identity and generation prevent cancellation from crossing into a later attempt. Root/native fencing still decides which attempt result is authoritative after retry/cancel/rejudge.

## Feedback and measurement

Hidden datasets yield only aggregate allowed diagnostics. The worker never returns raw database exception text, notices, hidden expected/actual cells, seed SQL, oracle SQL or internal file paths. Public feedback is limited and typed, and the Hydro adapter still checks its visibility before projecting it. A marker regression checks that a hidden fixture string does not enter the response.

Stage timings separate parse, fixture preparation, query/stream, comparison and total time. Query/stream currently includes decode work; an independent decode-only measurement remains a follow-up. `timeMs` is that measured wall duration, not claimed database CPU time. `memoryKiB` remains absent because a reliable execution peak has not been measured. No placeholder zero is reported as an observation.

## Requirement evidence and outstanding gates

| Requirement | Implementation and evidence | Native status |
| --- | --- | --- |
| SQL-01 / SQL-02 | Python service, strict contract, native driver variants, original dataset packages and digest checks | Windows native engine gates pass; Linux/no-network production identity evidence pending |
| SQL-03 | Dialect AST allowlist, subprocess limits, nested write rejection; parser unit corpus | Native multi-statement and privileged-catalog/write defense passed on Windows PostgreSQL/MySQL |
| SQL-04 / SQL-05 | Exact bags, duplicate counts, ties, typed codecs, perfect matching; unit adversarial cases | Real PostgreSQL/MySQL duplicate, NULL, bigint and decimal checks passed on Windows |
| SQL-06 | Full bounded collector, independent preview and output-limit path; beyond-preview unit regression | Physical output-limit stream termination passed on Windows native gates |
| SQL-07 / SQL-08 | Separate disposable slots, restricted author/candidate, private expected data and no network | Privilege and separate-state gates passed on Windows; network isolation remains unproven because Windows uses default-bridge loopback TCP |
| SQL-09 / SQL-10 | Stage budgets, actual container termination, native cancellation endpoint and scoped janitor | Watchdog, cancellation, clean subsequent attempt, concurrent slots and expired-slot recovery passed on Windows native gates |
| SQL-11 | Allowlisted response and public-only preview; hidden marker test | Hydro REST/WS/UI leak tests remain platform gate |
| SQL-12 / A19–A23 | Explicit PostgreSQL/MySQL gate commands, nonzero blocked result | PostgreSQL 17.12 and MySQL 8.4.13 Windows functional gates passed; production certificate validation now requires Linux + Docker-inspected network-none/Unix-socket/socket-mount metadata and rejects the Windows reports |
| E5 / P09 / A32 | Twenty original SQL packages, both dialect variants, one public plus three hidden demo datasets, references/mutants/provenance | Native catalog validation passed on Windows Docker Desktop at exact stable source `5493116`: PostgreSQL 17.12 20/20 reference AC + 20/20 mutant WA in 375 s; MySQL 8.4.13 20/20 reference AC + 20/20 mutant WA in 1177 s. Publication still requires Linux production isolation and platform ACL/digest certification |

Pure unit, local HTTP and package validation is not evidence of a real database run. On 2026-12-08 the exact digest-pinned PostgreSQL image (`postgres:17-bookworm@sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7`, observed server 17.12) and MySQL image (`mysql:8.4@sha256:8c233bad33d520a7aae1c1e619c3a9775f4a1ba2d463d692fada04ec7f40be00`, observed server 8.4.13) passed the worker-native gates on Windows Docker Desktop. That evidence is intentionally **not** production isolation certification: `os.name == "nt"` uses the default bridge with loopback TCP, not network `none` plus a private Unix socket. Certificate validation now fails closed unless the report environment is Linux/posix with Docker-inspected network `none`, Unix-socket transport, `/run/codenavi` bind mount and `productionIsolationEvidence: true`. Use the exact commands in the worker README and retain native JSON reports with code SHA and observed runtime identity. The integration CLI resolves the source commit before execution, requires the Git checkout to be clean and at that commit, re-checks it after execution, and stamps `sourceTreeVerified: true` only when both boundaries match; certificate validation rejects reports without that marker. This is a controlled-checkout boundary check, not a claim that a transient modification reverted mid-run is impossible, so release certification must still run in an immutable CI/checkout environment. Engine availability in health is a preflight result; it is not a publication certificate.

## Primary sources consulted

- [Psycopg prepared execution](https://www.psycopg.org/psycopg3/docs/advanced/prepare.html) and [server-side binding limitations](https://www.psycopg.org/psycopg3/docs/basic/from_pg2.html).
- [PostgreSQL 17 connection configuration](https://www.postgresql.org/docs/17/runtime-config-client.html) and [PUBLIC privilege defaults](https://www.postgresql.org/docs/17/ddl-priv.html).
- [SQLGlot AST API](https://sqlglot.com/sqlglot.html) and [AST primer](https://github.com/tobymao/sqlglot/blob/main/posts/ast_primer.md).
- [MySQL 8.4 execution-time setting](https://dev.mysql.com/doc/refman/8.4/en/server-system-variables.html#sysvar_max_execution_time) and [KILL behavior](https://dev.mysql.com/doc/refman/8.4/en/kill.html).
- [MySQL 8.4 collation pad attributes](https://dev.mysql.com/doc/refman/8.4/en/charset-mysql.html).
- [Connector/Python 9.2.0 execution change](https://dev.mysql.com/doc/relnotes/connector-python/en/news-9-2-0.html).
- [PyMySQL connection flags](https://pymysql.readthedocs.io/en/latest/modules/connections.html) and [the pinned 1.2.4 release](https://github.com/PyMySQL/PyMySQL/releases/tag/v1.2.4).
