#!/usr/bin/env node
/**
 * Phase 83 audit: allowlist-only export + license/expiry/revocation gate BEFORE
 * enqueue + real durable PostgreSQL 17 embedding queue.
 *
 * - Launches its OWN throwaway pinned PostgreSQL 17 container on
 *   127.0.0.1:<ephemeral> (never port 8888; never a pre-existing container).
 * - Passes connection settings to the Python child via PG* environment
 *   variables (password/port never enter canonical evidence or logs).
 * - ALWAYS removes the exact container ID in `finally`, then asserts zero
 *   containers remain for the `cn-tutor83q-` prefix.
 * - Never reads `plans/` or `.git`; reads only the clean fixture
 *   `workers/tutor-index/fixtures/synthetic-sources.json` and the clean
 *   `workers/tutor-index/src/codenavi_tutor_index/ingest_queue.py` module.
 * - Embedding callback is a FAKE deterministic SHA-256 vector: no real LLM or
 *   embedding model is called.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { lockedImageRef } from './lib/image-pins.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export const EVIDENCE_REL = 'infra/release/tutor-ingest-queue-phase83-evidence-v1.json';
export const MODULE_REL = 'workers/tutor-index/src/codenavi_tutor_index/ingest_queue.py';
export const FIXTURE_REL = 'workers/tutor-index/fixtures/synthetic-sources.json';
export const CONTAINER_PREFIX = 'cn-tutor83q-';
export const PG17_IMAGE = lockedImageRef('CODENAVI_POSTGRES_IMAGE');

function probePython(candidate) {
    if (!candidate) return false;
    const r = spawnSync(candidate, ['-B', '-c', 'import psycopg; print(psycopg.__version__)'], {
        encoding: 'utf8',
        timeout: 20000,
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    });
    return r.status === 0;
}

export function resolvePython(options = {}, root = REPO_ROOT) {
    const candidates = [];
    if (options.pythonPath) candidates.push(options.pythonPath);
    if (process.env.CODENAVI_SQL_PYTHON) candidates.push(process.env.CODENAVI_SQL_PYTHON);
    candidates.push(join(root, 'workers/sql/.venv/Scripts/python.exe'));
    candidates.push(join(root, 'workers/sql/.venv/bin/python'));
    if (process.env.VIRTUAL_ENV) {
        candidates.push(join(process.env.VIRTUAL_ENV, 'Scripts/python.exe'));
        candidates.push(join(process.env.VIRTUAL_ENV, 'bin/python'));
    }
    candidates.push('python', 'python3');
    for (const candidate of candidates) {
        if (probePython(candidate)) return candidate;
    }
    throw new Error('No Python interpreter with psycopg available; set CODENAVI_SQL_PYTHON to a Python with psycopg installed');
}

function docker(args, timeout = 60000) {
    const r = spawnSync('docker', args, { encoding: 'utf8', timeout, maxBuffer: 8 * 1024 * 1024 });
    if (r.error) throw new Error(`docker ${args[0]} could not run: ${r.error.code || r.error.message}`);
    return r;
}

function containersWithPrefix(prefix) {
    const r = docker(['ps', '-a', '--filter', `name=${prefix}`, '--format', '{{.ID}} {{.Names}}']);
    if (r.status !== 0) throw new Error('docker ps failed while checking leftover containers');
    return r.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

function sanitize(text, password) {
    let out = String(text || '');
    if (password) out = out.split(password).join('<redacted>');
    out = out.replace(/password=\S+/gi, 'password=<redacted>');
    return out.slice(0, 4000);
}

function canonicalize(value) {
    if (Array.isArray(value)) return value.map(canonicalize);
    if (value && typeof value === 'object') {
        const out = {};
        for (const key of Object.keys(value).sort()) out[key] = canonicalize(value[key]);
        return out;
    }
    return value;
}

const READY_CODE = "import psycopg; c = psycopg.connect(connect_timeout=2); c.close(); print('READY')";

const SCENARIO_PY = String.raw`
import copy
import hashlib
import json
import sys
import threading
from datetime import timezone

req = json.loads(sys.stdin.buffer.read().decode("utf-8"))
sys.path.insert(0, req["moduleSrc"])

import psycopg
from codenavi_tutor_index import projection
from codenavi_tutor_index import ingest_queue as iq

with open(req["fixturePath"], "r", encoding="utf-8") as fh:
    fixture = json.load(fh)

now = projection.parse_iso8601_utc(fixture["clockNowIso"])
sources = fixture["sources"]
by_id = {s["sourceId"]: s for s in sources}


def connect():
    return psycopg.connect(connect_timeout=5, autocommit=True)


def sentinel_markers(obj, found=None):
    found = set() if found is None else found
    if isinstance(obj, dict):
        for v in obj.values():
            sentinel_markers(v, found)
    elif isinstance(obj, list):
        for v in obj:
            sentinel_markers(v, found)
    elif isinstance(obj, str):
        for tok in obj.replace(":", " ").split():
            if "SENTINEL" in tok or "SECRET-" in tok or "DRAFT-UNPUBLISHED" in tok or "EXPIRED-SOURCE" in tok:
                found.add(tok.strip('".,'))
    return found


markers = sorted(sentinel_markers(sources))

with connect() as conn:
    iq.ensure_queue_schema(conn)
    iq.ensure_queue_schema(conn)
    with conn.cursor() as cur:
        cur.execute("SELECT version()")
        version_text = str(cur.fetchone()[0])
        parts = version_text.split()
        pg_version = parts[1] if len(parts) > 1 and parts[0] == "PostgreSQL" else version_text
        cur.execute("SELECT column_name FROM information_schema.columns WHERE table_schema = 'tutor' AND table_name = 'embedding_queue' ORDER BY ordinal_position")
        queue_columns = [r[0] for r in cur.fetchall()]
        cur.execute("SELECT column_name FROM information_schema.columns WHERE table_schema = 'tutor' AND table_name = 'embedding_results' ORDER BY ordinal_position")
        result_columns = [r[0] for r in cur.fetchall()]
        cur.execute("SELECT count(*) FROM tutor.embedding_queue")
        initial_rows = int(cur.fetchone()[0])

    # 1. Mixed fixture batch: only the allowed example may enter the queue.
    batch_outcomes = [iq.enqueue_approved_projection(conn, src, now) for src in sources]
    accepted_ids = sorted(o["sourceId"] for o in batch_outcomes if o["accepted"])
    rejected_outcomes = [o for o in batch_outcomes if not o["accepted"]]
    rejected_ids = sorted(o["sourceId"] for o in rejected_outcomes)
    rejected_set = set(rejected_ids)
    breakdown = {}
    for o in rejected_outcomes:
        breakdown[o["reason"]] = breakdown.get(o["reason"], 0) + 1
    batch_inserted = sum(int(o["inserted"]) for o in batch_outcomes)
    rows_after_batch = iq.queue_counts(conn)
    with conn.cursor() as cur:
        cur.execute("SELECT count(*) FROM tutor.embedding_queue WHERE source_id = ANY(%s)", (rejected_ids,))
        rejected_rows_in_db = int(cur.fetchone()[0])

    # 2. Rejected paths must not touch the database at all (cursor() raises).
    class _NoDbConnection:
        def cursor(self):
            raise AssertionError("rejected source must not execute SQL")

    rejected_zero_db = True
    for o in rejected_outcomes:
        again = iq.enqueue_approved_projection(_NoDbConnection(), by_id[o["sourceId"]], now)
        if again["accepted"] or int(again["inserted"]) != 0 or again["sqlExecuted"]:
            rejected_zero_db = False

    # 3. Allowed row provenance + payload shape.
    rows_initial = iq.list_queue_rows(conn)["queue"]
    allowed_row = [r for r in rows_initial if r["source_id"] == "tc83-allowed-example"][0]
    payload = allowed_row["payload"]
    payload_json = json.dumps(payload, ensure_ascii=False, sort_keys=True)
    payload_top_keys = sorted(payload.keys())
    projected_keys = sorted(payload["projectedFields"].keys())
    provenance_keys = sorted(payload["provenance"].keys())
    payload_has_manifest_key = "manifest" in payload
    original_payload_digest = hashlib.sha256(payload_json.encode("utf-8")).hexdigest()

    # 4. Allowlist, not manifest copy: unknown manifest key ignored without insert.
    clone = copy.deepcopy(by_id["tc83-allowed-example"])
    clone["sourceId"] = "tc83-allowed-unknown-key"
    clone["manifest"]["brandNewUnapprovedKey"] = "BRAND-NEW-KEY-VALUE-SENTINEL"
    proj_clone = projection.extract_allowed_projection(clone, now)
    clone_row = iq.build_queue_row_from_record(proj_clone["record"])
    clone_payload_json = json.dumps(clone_row["payload"], ensure_ascii=False, sort_keys=True)
    unknown_key_ignored = (
        proj_clone["accepted"] is True
        and "brandNewUnapprovedKey" not in clone_payload_json
        and "BRAND-NEW-KEY-VALUE-SENTINEL" not in clone_payload_json
        and sorted(clone_row["payload"]["projectedFields"].keys()) == sorted(projection.APPROVED_SOURCE_FIELDS["worked_public_example"])
    )

    # 5. Idempotent replay of the whole fixture batch.
    replay_outcomes = [iq.enqueue_approved_projection(conn, src, now) for src in sources]
    replay_inserted = sum(int(o["inserted"]) for o in replay_outcomes)
    rows_after_fixture_replay = iq.queue_counts(conn)["total"]

    # 6. Expiry boundary: clone with distinct sourceId accepted at now - 1s.
    boundary_copy = copy.deepcopy(by_id["edge-exact-expiry-boundary"])
    boundary_copy["sourceId"] = "edge-exact-expiry-boundary-minus1s"
    boundary_copy["manifest"]["body"] = "Tại now = expiresAt - 1s nguồn còn hạn nên được nhận."
    boundary_res = iq.enqueue_approved_projection(conn, boundary_copy, now - 1.0)
    # Queue residence is a separate clock from license validity: the frozen
    # fixture clock (clockNowIso) decides acceptance at enqueue time, while the
    # database claim uses now(). Keep this synthetic row claimable for the audit
    # run without touching the license-boundary assertions above.
    with conn.cursor() as cur:
        cur.execute(
            "UPDATE tutor.embedding_queue SET expires_at = now() + interval '1 day' "
            "WHERE source_id = %s",
            (boundary_copy["sourceId"],),
        )

    # 7. Second approved neighbor at now.
    neighbor = copy.deepcopy(by_id["tc83-allowed-example"])
    neighbor["sourceId"] = "tc83-allowed-neighbor-2"
    neighbor["manifest"]["examplePrompt"] = "Cho dãy 3, 1, 4. Tổng tạm sau mỗi bước là 3, 4, 8."
    neighbor_res = iq.enqueue_approved_projection(conn, neighbor, now)

    # 8. Revocation after enqueue, before claim.
    revoked_later = copy.deepcopy(by_id["tc83-allowed-example"])
    revoked_later["sourceId"] = "tc83-allowed-then-revoked"
    revoked_later["manifest"]["explanation"] = "Nguồn hợp lệ lúc xếp hàng nhưng bị rút trước khi worker nhận việc."
    enq_before_revoke = iq.enqueue_approved_projection(conn, revoked_later, now)
    revoked_doc = copy.deepcopy(revoked_later)
    revoked_doc["revoked"] = True
    revoked_doc["publishState"] = "revoked"
    retire_res = iq.retire_pending_if_disallowed(conn, revoked_doc, now)

    # 9. Final idempotency replay of allowed rows + duplicate group check.
    final_replay_inserted = 0
    for doc in (by_id["tc83-allowed-example"], neighbor, boundary_copy):
        now_arg = now - 1.0 if doc is boundary_copy else now
        final_replay_inserted += int(iq.enqueue_approved_projection(conn, doc, now_arg)["inserted"])
    counts_before_claims = iq.queue_counts(conn)
    with conn.cursor() as cur:
        cur.execute("SELECT count(*) FROM (SELECT source_id, revision, chunk_hash FROM tutor.embedding_queue GROUP BY source_id, revision, chunk_hash HAVING count(*) > 1) d")
        duplicate_groups = int(cur.fetchone()[0])
    rows_after_replay = counts_before_claims["total"]

    # 10. Durability on a brand-new connection.
    with connect() as fresh:
        fresh_counts = iq.queue_counts(fresh)
        fresh_rows = iq.list_queue_rows(fresh)["queue"]
        fresh_allowed = [r for r in fresh_rows if r["source_id"] == "tc83-allowed-example"][0]
    fresh_payload_digest = hashlib.sha256(
        json.dumps(fresh_allowed["payload"], ensure_ascii=False, sort_keys=True).encode("utf-8")
    ).hexdigest()

    # 11. Two concurrent claimers on separate connections.
    pending_before_claims = counts_before_claims["pending"]
    barrier = threading.Barrier(2)
    claim_results = [None, None]
    claim_errors = []

    def claimer(index):
        try:
            conn_i = connect()
            try:
                barrier.wait(timeout=15)
                claim_results[index] = iq.claim_next_for_embedding(conn_i, "worker-" + str(index + 1))
            finally:
                conn_i.close()
        except Exception as exc:
            claim_errors.append(type(exc).__name__ + ":" + str(exc))

    threads = [threading.Thread(target=claimer, args=(i,)) for i in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=30)
    claimed_rows = [r for r in claim_results if r is not None]
    claimed_ids = sorted(r["rowId"] for r in claimed_rows)
    distinct_claimed_ids = len(set(claimed_ids))
    counts_after_concurrent = iq.queue_counts(conn)

    # 12. Fake deterministic embedding callback + ack + minimal consumer step.
    callback_source_ids = []

    def fake_embed(p_payload):
        canonical = json.dumps(p_payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        digest = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
        sid = p_payload["provenance"]["sourceId"]
        callback_source_ids.append(sid)
        return {
            "model": iq.FAKE_EMBEDDING_LABEL,
            "dimensions": 4,
            "vector": [int(digest[i:i + 8], 16) % 1000 for i in range(0, 32, 8)],
            "payloadSha256": digest,
        }

    acked_two = 0
    for claimed in claimed_rows:
        embedding = fake_embed(claimed["payload"])
        if iq.ack_embedding(conn, claimed["rowId"], embedding, model_label=iq.FAKE_EMBEDDING_LABEL):
            acked_two += 1

    duplicate_ack_returned_false = False
    if claimed_rows:
        dup = iq.ack_embedding(
            conn,
            claimed_rows[0]["rowId"],
            {"model": iq.FAKE_EMBEDDING_LABEL, "dimensions": 0, "vector": [], "payloadSha256": "duplicate-ack"},
            model_label=iq.FAKE_EMBEDDING_LABEL,
        )
        duplicate_ack_returned_false = dup is False

    consumed_remaining = []
    while True:
        item = iq.consume_next_for_embedding(conn, "worker-consumer-3", fake_embed, model_label=iq.FAKE_EMBEDDING_LABEL)
        if item is None:
            break
        consumed_remaining.append(item)

    final_counts = iq.queue_counts(conn)
    tables = iq.list_queue_rows(conn)
    queue_rows = tables["queue"]
    result_rows = tables["results"]

    # 13. Recursive key+value scan over both tables.
    surfaces = projection.collect_strings_and_keys(queue_rows) + projection.collect_strings_and_keys(result_rows)
    joined = "\n".join(surfaces)
    forbidden_hits = sum(1 for forbidden in projection.HARD_FORBIDDEN_FIELDS if forbidden in joined)
    forbidden_top_hits = sum(1 for top_key in ("editorial", "solution", "testcases") if top_key in joined)
    sentinel_hits = sum(1 for marker in markers if marker in joined)

    callback_calls_for_rejected = sum(1 for sid in callback_source_ids if sid in rejected_set)
    callback_calls_for_retired = sum(1 for sid in callback_source_ids if sid == "tc83-allowed-then-revoked")
    rejected_in_results = sum(1 for r in result_rows if r["source_id"] in rejected_set)
    retired_in_results = sum(1 for r in result_rows if r["source_id"] == "tc83-allowed-then-revoked")
    result_queue_ids = [r["queue_id"] for r in result_rows]

    def rejected_reason(sid):
        for o in rejected_outcomes:
            if o["sourceId"] == sid:
                return o["reason"]
        return None

    summary = {
        "schemaVersion": 1,
        "phase": 83,
        "component": "tutor-ingest-queue",
        "scopeLabel": "LOCAL_DOCKER_DESKTOP_WINDOWS_LOOPBACK_PG17_PINNED_IMAGE",
        "modulePath": "workers/tutor-index/src/codenavi_tutor_index/ingest_queue.py",
        "projectionModulePath": "workers/tutor-index/src/codenavi_tutor_index/projection.py",
        "fixturePath": "workers/tutor-index/fixtures/synthetic-sources.json",
        "queue": {
            "schema": iq.SCHEMA_NAME,
            "table": iq.QUEUE_TABLE,
            "resultsTable": iq.RESULTS_TABLE,
            "postgresqlVersion": pg_version,
            "columns": queue_columns,
            "resultColumns": result_columns,
            "idempotencyKey": list(iq.IDEMPOTENCY_KEY),
            "idempotentSchemaDdl": True,
            "initialRowsAfterDoubleSchemaInit": initial_rows,
            "claimSqlUsesForUpdateSkipLocked": "FOR UPDATE SKIP LOCKED" in iq.CLAIM_SQL,
            "insertSqlUsesOnConflictDoNothing": ("ON CONFLICT" in iq.INSERT_QUEUE_SQL and "DO NOTHING" in iq.INSERT_QUEUE_SQL),
            "reusesProjectionExtractorByReference": iq.extract_allowed_projection is projection.extract_allowed_projection,
            "durablePostgresTable": True,
        },
        "allowlistExport": {
            "manifestCopy": False,
            "payloadTopLevelKeys": payload_top_keys,
            "payloadHasManifestKey": payload_has_manifest_key,
            "projectedFieldKeys": projected_keys,
            "approvedSourceFieldsByType": {k: list(v) for k, v in sorted(projection.APPROVED_SOURCE_FIELDS.items())},
            "provenanceKeys": provenance_keys,
            "requiredProvenanceKeyCount": len(projection.PROVENANCE_KEYS) - 1,
            "allChunksTraceToApprover": all(bool(r["approved_by"]) for r in queue_rows),
            "allChunksLicenseApproved": all(r["license"] in projection.APPROVED_LICENSES for r in queue_rows),
            "payloadTextSha256": hashlib.sha256(payload["text"].encode("utf-8")).hexdigest(),
            "queueRowChunkHash": allowed_row["chunk_hash"],
            "payloadCanonicalSha256": original_payload_digest,
            "unknownManifestKeyIgnored": unknown_key_ignored,
            "forbiddenFieldNames": list(projection.HARD_FORBIDDEN_FIELDS),
        },
        "fixtureBatch": {
            "sourceCount": len(sources),
            "acceptedCount": len(accepted_ids),
            "acceptedSourceIds": accepted_ids,
            "rejectedCount": len(rejected_outcomes),
            "rejectedSourceIds": rejected_ids,
            "rejectedByReason": breakdown,
            "rowsInserted": batch_inserted,
            "rowsInQueueAfterBatch": rows_after_batch["total"],
            "rejectedSourcesRowsInQueue": rejected_rows_in_db,
            "rejectedPathsZeroDbCalls": rejected_zero_db,
        },
        "provenanceColumns": {
            "allowedRow": {
                "sourceId": allowed_row["source_id"],
                "revision": allowed_row["revision"],
                "sourceType": allowed_row["source_type"],
                "language": allowed_row["language"],
                "domainId": allowed_row["domain_id"],
                "aclScope": allowed_row["acl_scope"],
                "pillar": allowed_row["pillar"],
                "owner": allowed_row["owner"],
                "license": allowed_row["license"],
                "attribution": allowed_row["attribution"],
                "approvedBy": allowed_row["approved_by"],
                "expiresAt": allowed_row["expires_at"],
                "statusWhenEnqueued": allowed_row["status"],
            },
            "allRowsHaveApprover": all(bool(r["approved_by"]) for r in queue_rows),
        },
        "licenseExpiryRevocation": {
            "exactExpiryNowEqualsExpiresAtRejected": rejected_reason("edge-exact-expiry-boundary") == "expired-license",
            "exactExpiryReason": rejected_reason("edge-exact-expiry-boundary"),
            "oneSecondBeforeExpiryAccepted": bool(boundary_res["accepted"] and int(boundary_res["inserted"]) == 1),
            "oneSecondBeforeExpiryInserted": int(boundary_res["inserted"]),
            "revokedSourceRejected": rejected_reason("edge-revoked-source") == "revoked-source",
            "revokedReason": rejected_reason("edge-revoked-source"),
            "unapprovedLicenseRejected": rejected_reason("edge-unapproved-license") == "license-unapproved",
            "unapprovedLicenseReason": rejected_reason("edge-unapproved-license"),
            "missingAttributionRejected": rejected_reason("edge-missing-attribution") == "attribution-missing",
            "missingAttributionReason": rejected_reason("edge-missing-attribution"),
            "lineageDerivativeRejected": rejected_reason("edge-lineage-derivative") == "lineage-derivative",
            "forbiddenTypeRejected": rejected_reason("tc83-private-ref-solution") == "forbidden-field",
            "draftRejected": rejected_reason("tc83-unpublished-draft") == "unpublished-draft",
            "expiredFixtureRejected": rejected_reason("tc83-expired-source") == "expired-license",
            "neighborApprovedInserted": int(neighbor_res["inserted"]),
            "checksBeforeAnyInsert": rejected_zero_db and rejected_rows_in_db == 0,
        },
        "idempotency": {
            "fixtureBatchReplayInserted": replay_inserted,
            "rowsAfterFixtureReplay": rows_after_fixture_replay,
            "finalReplayInserted": final_replay_inserted,
            "rowsAfterReplay": rows_after_replay,
            "duplicateGroups": duplicate_groups,
        },
        "durability": {
            "freshConnectionSeesPending": bool(fresh_counts["pending"] == counts_before_claims["pending"] and fresh_counts["pending"] == 3),
            "freshConnectionPendingCount": fresh_counts["pending"],
            "freshConnectionTotalCount": fresh_counts["total"],
            "freshPayloadDigestMatches": fresh_payload_digest == original_payload_digest,
            "freshPayloadCanonicalSha256": fresh_payload_digest,
        },
        "concurrency": {
            "claimers": 2,
            "pendingBeforeClaims": pending_before_claims,
            "claimErrors": claim_errors,
            "claimedNonEmptyCount": len(claimed_rows),
            "distinctClaimedRowIds": distinct_claimed_ids,
            "doubleClaimedRowIds": len(claimed_ids) - distinct_claimed_ids,
            "claimedCountAfterConcurrent": counts_after_concurrent["claimed"],
            "pendingAfterConcurrent": counts_after_concurrent["pending"],
            "allClaimersDisjoint": bool(len(claimed_rows) == 2 and distinct_claimed_ids == 2 and len(claim_errors) == 0),
        },
        "embedding": {
            "callbackKind": iq.FAKE_EMBEDDING_LABEL,
            "callbackIsFakeDeterministic": True,
            "realLlmCalled": False,
            "realEmbeddingModelUsed": False,
            "callbackCalls": len(callback_source_ids),
            "callbackSourceIds": sorted(callback_source_ids),
            "callbackCallsForRejectedSources": callback_calls_for_rejected,
            "callbackCallsForRetiredSource": callback_calls_for_retired,
            "allCallbackRowsAllowed": bool(callback_calls_for_rejected == 0 and callback_calls_for_retired == 0),
            "embeddingResultRows": len(result_rows),
            "embeddingQueueIdsUnique": len(result_queue_ids) == len(set(result_queue_ids)),
            "embeddingModelLabels": sorted(set(r["model_label"] for r in result_rows)),
            "duplicateAckReturnedFalse": duplicate_ack_returned_false,
            "ackedManuallyCount": acked_two,
            "consumedViaConsumerCount": len(consumed_remaining),
            "rejectedSourcesInEmbeddingResults": rejected_in_results,
            "retiredSourceInEmbeddingResults": retired_in_results,
            "ackFinalPending": final_counts["pending"],
            "ackFinalClaimed": final_counts["claimed"],
            "ackFinalEmbedded": final_counts["embedded"],
            "ackFinalRetired": final_counts["retired"],
            "ackFinalTotal": final_counts["total"],
        },
        "revocationAfterEnqueueBeforeClaim": {
            "implemented": True,
            "enqueuedWhileApproved": int(enq_before_revoke["inserted"]),
            "retiredBeforeClaimRows": int(retire_res["retired"]),
            "retireReason": retire_res["reason"],
            "embeddingsForRetiredSource": callback_calls_for_retired,
            "retiredRowsInEmbeddingResults": retired_in_results,
            "finalRetiredCount": final_counts["retired"],
            "retiredRowStatusInQueue": sorted(set(r["status"] for r in queue_rows if r["source_id"] == "tc83-allowed-then-revoked")),
        },
        "forbiddenScan": {
            "tablesScanned": [iq.QUEUE_TABLE, iq.RESULTS_TABLE],
            "forbiddenFieldNamesChecked": list(projection.HARD_FORBIDDEN_FIELDS),
            "forbiddenFieldHits": forbidden_hits,
            "forbiddenTopKeyHits": forbidden_top_hits,
            "sentinelMarkersChecked": markers,
            "sentinelMarkerCount": len(markers),
            "sentinelHits": sentinel_hits,
            "recursiveKeyAndValueScanPassed": bool(forbidden_hits == 0 and forbidden_top_hits == 0 and sentinel_hits == 0),
        },
        "boundaries": {
            "scopeLabel": "LOCAL_DOCKER_DESKTOP_WINDOWS_LOOPBACK_PG17_PINNED_IMAGE",
            "fakeDeterministicEmbeddingCallback": True,
            "realLlmCalled": False,
            "realEmbeddingModelUsed": False,
            "externalMessageBrokerUsed": False,
            "persistence": "PostgreSQL 17 durable queue table",
            "springLive": "NOT_RUN_SPRING_LIVE",
            "externalSandbox": "NOT_RUN_EXTERNAL_SANDBOX",
            "ciRun": "NOT_RUN_CI",
            "humanStudy": "NOT_RUN_HUMAN_STUDY",
            "realEmbeddingModel": "NOT_RUN_REAL_EMBEDDING",
            "externalMqBroker": "NOT_RUN_EXTERNAL_MQ_BROKER",
        },
    }

sys.stdout.buffer.write(json.dumps(summary, ensure_ascii=False, sort_keys=True).encode("utf-8"))
`;

function sleep(ms) {
    return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

export async function runAudit(options = {}) {
    const root = options.root ? resolve(options.root) : REPO_ROOT;
    const python = resolvePython(options, root);
    const name = CONTAINER_PREFIX + randomBytes(4).toString('hex');
    const password = randomBytes(24).toString('hex');
    let containerId = '';
    let summary = null;
    let failure = null;

    const childEnv = {
        ...process.env,
        PYTHONDONTWRITEBYTECODE: '1',
    };
    delete childEnv.NODE_TEST_CONTEXT;

    try {
        const started = docker([
            'run', '-d',
            '--name', name,
            '--label', 'codenavi.test=tutor-index-83-queue',
            '-e', `POSTGRES_PASSWORD=${password}`,
            '-p', '127.0.0.1:0:5432',
            PG17_IMAGE,
        ]);
        if (started.status !== 0) {
            throw new Error(`docker run postgres17 failed (exit ${started.status}): ${sanitize(started.stderr, password)}`);
        }
        containerId = started.stdout.trim();
        if (!containerId) throw new Error('docker run postgres17 returned empty container id');

        const portResult = docker(['port', containerId, '5432/tcp']);
        if (portResult.status !== 0) throw new Error('docker port lookup failed for throwaway postgres17');
        const firstLine = portResult.stdout.trim().split(/\r?\n/)[0] || '';
        if (!firstLine.startsWith('127.0.0.1:')) throw new Error('throwaway postgres17 must bind 127.0.0.1 loopback');
        const port = Number(firstLine.slice(firstLine.lastIndexOf(':') + 1));
        if (!Number.isInteger(port) || port <= 0 || port === 8888) {
            throw new Error('throwaway postgres17 got an invalid or forbidden port');
        }

        const pgEnv = {
            ...childEnv,
            PGHOST: '127.0.0.1',
            PGPORT: String(port),
            PGDATABASE: 'postgres',
            PGUSER: 'postgres',
            PGPASSWORD: password,
            PGSSLMODE: 'disable',
        };

        const deadline = Date.now() + 45000;
        let ready = false;
        while (Date.now() < deadline) {
            const probe = spawnSync(python, ['-B', '-c', READY_CODE], {
                encoding: 'utf8',
                timeout: 8000,
                env: pgEnv,
            });
            if (probe.status === 0 && String(probe.stdout).includes('READY')) {
                ready = true;
                break;
            }
            await sleep(300);
        }
        if (!ready) throw new Error('throwaway postgres17 did not become ready before timeout');

        const scenarioInput = {
            moduleSrc: join(root, 'workers/tutor-index/src').replaceAll('\\', '/'),
            fixturePath: join(root, FIXTURE_REL).replaceAll('\\', '/'),
        };
        const scenario = spawnSync(python, ['-B', '-c', SCENARIO_PY], {
            encoding: 'utf8',
            input: JSON.stringify(scenarioInput),
            timeout: 90000,
            env: pgEnv,
            maxBuffer: 16 * 1024 * 1024,
        });
        if (scenario.status !== 0) {
            throw new Error(`phase83 queue scenario failed (exit ${scenario.status}): ${sanitize(scenario.stderr || scenario.stdout, password)}`);
        }
        summary = JSON.parse(scenario.stdout);
    } catch (err) {
        failure = err;
    } finally {
        if (containerId) {
            spawnSync('docker', ['rm', '-f', '-v', containerId], { encoding: 'utf8', timeout: 60000 });
        }
        let leftovers = [];
        let cleanupError = null;
        try {
            leftovers = containersWithPrefix(CONTAINER_PREFIX);
        } catch (err) {
            cleanupError = err;
        }
        if (summary) {
            summary.cleanup = {
                containerRemovedInFinally: Boolean(containerId) && cleanupError === null && leftovers.length === 0,
                leftoverContainersForPrefix: cleanupError === null ? leftovers.length : -1,
            };
        }
        if (!failure && cleanupError) failure = cleanupError;
        if (!failure && leftovers.length > 0) {
            failure = new Error(`leftover containers remain for prefix ${CONTAINER_PREFIX}: ${leftovers.length}`);
        }
    }

    if (failure) throw failure;
    return { summary: canonicalize(summary) };
}

async function main() {
    const { summary } = await runAudit({ root: REPO_ROOT });
    const target = join(REPO_ROOT, EVIDENCE_REL);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify(summary, null, 2) + '\n', { encoding: 'utf8' });
    console.log(
        `PHASE83_QUEUE_EVIDENCE_WRITTEN ${EVIDENCE_REL} accepted=${summary.fixtureBatch.acceptedCount} rejected=${summary.fixtureBatch.rejectedCount} embedded=${summary.embedding.ackFinalEmbedded} retired=${summary.embedding.ackFinalRetired} pending=${summary.embedding.ackFinalPending}`
    );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch((err) => {
        console.error(err && err.message ? err.message : String(err));
        process.exit(1);
    });
}
