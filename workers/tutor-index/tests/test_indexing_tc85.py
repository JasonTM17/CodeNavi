from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

_TESTS = str(Path(__file__).resolve().parent)
if _TESTS not in sys.path:
    sys.path.insert(0, _TESTS)
_SRC = str(Path(__file__).resolve().parents[1] / "src")
if _SRC not in sys.path:
    sys.path.insert(0, _SRC)

import pg_harness
from codenavi_tutor_index.chunking import manifest_checksum, split_document
from codenavi_tutor_index.citations import resolve_citation_link
from codenavi_tutor_index.indexing import (
    BlueGreenIndexManager,
    FailClosedServingService,
    FaultInjectingTombstoneStore,
    Gate1ContextError,
    PostgresTombstoneStore,
    ReadGateClosedError,
    SnapshotVerificationError,
    TombstoneStoreUnavailable,
    is_chunk_revoked_by_rows,
)

_CONTAINER: pg_harness.ThrowawayPostgres17 | None = None


def setUpModule():
    global _CONTAINER
    _CONTAINER = pg_harness.ThrowawayPostgres17().start()


def tearDownModule():
    global _CONTAINER
    if _CONTAINER is not None:
        _CONTAINER.stop()
        _CONTAINER = None


def make_chunks(source_id, rev, texts, domain_id="codenavi-public", acl_scope="public", epoch=0):
    # Chunk one single source document so each chunk has a distinct original [start, end) span
    # (chunkId formula hashes sourceId|rev|normVer|start|end).
    doc = "\n\n".join(texts) + "\n"
    mc = max(len(t) for t in texts) + 1
    out = split_document(doc, source_id=source_id, revision=rev, domain_id=domain_id, acl_scope=acl_scope, revocation_epoch=epoch, max_chars=mc, pillar="sql")
    assert len(out) == len(texts), f"expected {len(texts)} chunks got {len(out)}"
    return out


def text_list(source_id, rev, count=4, tag="alpha"):
    return [f"Ghi chú {tag} {source_id} bản {rev} mục {i} giá trị {rev * 100 + i}." for i in range(count)]


class IndexingTc85Tests(unittest.TestCase):
    def setUp(self):
        self.pg = _CONTAINER
        self.assertIsNotNone(self.pg)
        self.cf = self.pg.conn_factory
        self.mgr = BlueGreenIndexManager(self.cf)
        self.mgr.initialize_schema(reset=True)
        self.pg_store = PostgresTombstoneStore(self.cf)
        self.tmpdir_ctx = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmpdir_ctx.cleanup)
        self.tmp = Path(self.tmpdir_ctx.name)
        self.journal = str(self.tmp / "tombstone-journal.jsonl")

    def _load_active(self, snapshot_id, revision, chunks, model_version="keyword-baseline-v1"):
        self.mgr.create_staging_snapshot(snapshot_id, revision, chunks, manifest_checksum(chunks), model_version=model_version)
        res = self.mgr.load_chunks_batches(snapshot_id, chunks, batch_size=7)
        self.assertFalse(res["stoppedEarly"])
        return self.mgr.activate_snapshot(snapshot_id)

    def _write_service(self, store=None, journal_path=None):
        return FailClosedServingService(self.cf, store or self.pg_store, journal_path or self.journal, read_gate_open=False)

    def test_schema_extensions_unique_partial_index_gin_and_tombstone_independence(self):
        with self.cf(True) as conn, conn.cursor() as cur:
            cur.execute("SELECT version()")
            version = cur.fetchone()[0]
            self.assertTrue(version.startswith("PostgreSQL 17"), version)
            cur.execute("SHOW data_checksums")
            checksums = cur.fetchone()[0]
            cur.execute("SELECT extname FROM pg_extension ORDER BY extname")
            exts = [r[0] for r in cur.fetchall()]
            self.assertIn("unaccent", exts)
            self.assertIn("pg_trgm", exts)
            cur.execute("SELECT name FROM pg_available_extensions WHERE name = 'vector'")
            vector_available = cur.fetchone() is not None

            cur.execute("SELECT provolatile FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='platform' AND p.proname='immutable_unaccent'")
            self.assertEqual(cur.fetchone()[0], "i")
            cur.execute("SET search_path = ''")
            cur.execute("SELECT platform.immutable_unaccent('Điều kiện Đặc biệt đường phố')")
            self.assertEqual(cur.fetchone()[0], "Dieu kien Dac biet duong pho")

            cur.execute("SELECT indexname, indexdef FROM pg_indexes WHERE schemaname='tutor' AND tablename='chunks'")
            idx_defs = {r[0]: r[1] for r in cur.fetchall()}
            self.assertIn("tutor_chunks_tsv_diacritic_gin", idx_defs)
            self.assertIn("tutor_chunks_tsv_folded_gin", idx_defs)
            self.assertIn("tutor_chunks_exact_tokens_gin", idx_defs)
            self.assertIn("tutor_chunks_content_folded_trgm_gin", idx_defs)
            for name in ("tutor_chunks_tsv_diacritic_gin", "tutor_chunks_tsv_folded_gin", "tutor_chunks_exact_tokens_gin", "tutor_chunks_content_folded_trgm_gin"):
                self.assertIn("USING gin", idx_defs[name])

            # 0 FK from tutor.tombstones to anything (independent revocation store).
            cur.execute("SELECT count(*) FROM information_schema.table_constraints WHERE table_schema='tutor' AND table_name='tombstones' AND constraint_type='FOREIGN KEY'")
            fk_count = cur.fetchone()[0]
            self.assertEqual(fk_count, 0)
            cur.execute("SELECT count(*) FROM pg_constraint WHERE conrelid='tutor.tombstones'::regclass AND contype='f'")
            self.assertEqual(cur.fetchone()[0], 0)

        # psql docker-exec fallback runner works with stdlib subprocess (no psycopg needed).
        psql_out = self.pg.psql("SELECT platform.immutable_unaccent('Tổng Đơn')")
        self.assertEqual(psql_out.strip(), "Tong Don")

        # Unique partial index rejects a second active snapshot (SQLSTATE 23505).
        with self.cf(True) as conn, conn.cursor() as cur:
            cur.execute("INSERT INTO tutor.index_snapshots (snapshot_id, revision, model_version, status) VALUES ('s1', 1, 'm1', 'active')")
            cur.execute("INSERT INTO tutor.index_snapshots (snapshot_id, revision, model_version, status) VALUES ('s2', 2, 'm1', 'staging')")
            with self.assertRaises(Exception) as ctx1:
                cur.execute("INSERT INTO tutor.index_snapshots (snapshot_id, revision, model_version, status) VALUES ('s3', 3, 'm1', 'active')")
            self.assertEqual(getattr(ctx1.exception, "sqlstate", None), "23505")
            with self.assertRaises(Exception) as ctx2:
                cur.execute("UPDATE tutor.index_snapshots SET status='active' WHERE snapshot_id='s2'")
            self.assertEqual(getattr(ctx2.exception, "sqlstate", None), "23505")
            with self.assertRaises(Exception) as ctx3:
                cur.execute("INSERT INTO tutor.index_snapshots (snapshot_id, revision, model_version, status) VALUES ('s4', 4, 'm1', 'invalid-status')")
            self.assertEqual(getattr(ctx3.exception, "sqlstate", None), "23514")
            cur.execute("SELECT status FROM tutor.index_snapshots WHERE snapshot_id='s2'")
            self.assertEqual(cur.fetchone()[0], "staging")
            cur.execute("SELECT count(*) FROM tutor.index_snapshots WHERE status='active'")
            self.assertEqual(cur.fetchone()[0], 1)

        pg_harness.record_section("rag-04-05-tc85-results.json", "schemaAndConstraints", {
            "postgresVersion": version,
            "dataChecksums": checksums,
            "extensions": exts,
            "pgvectorExtensionAvailable": vector_available,
            "pgvectorHnsw": "NOT_RUN (pgvector extension not available in official postgres:17 image)",
            "immutableUnaccentProvolatile": "i",
            "searchPathEmptyUnaccentSafe": True,
            "ginIndexesVerified": 4,
            "tombstonesForeignKeyCount": fk_count,
            "secondActiveInsertRejectedSqlstate": "23505",
            "invalidStatusRejectedSqlstate": "23514",
            "psqlDockerExecFallbackVerified": True,
            "containerStartupSeconds": self.pg.startup_seconds,
            "hostPortUsed": self.pg.port,
        })

    def test_rag04_half_batch_crash_checksum_guard_stale_rev2_and_restart(self):
        src_ids = [f"src-batch-{i}" for i in range(6)]
        green_chunks = []
        for sid in src_ids:
            green_chunks.extend(make_chunks(sid, 1, text_list(sid, 1, count=4, tag="green")))
        self._load_active("snap-green", 1, green_chunks)
        self.assertEqual(self.mgr.active_snapshot()["snapshotId"], "snap-green")

        # Revision 2 staging snapshot (30 chunks), crash after 3 of 6 batches (15 rows committed in staging).
        blue_chunks = []
        for i in range(5):
            sid = src_ids[i]
            blue_chunks.extend(make_chunks(sid, 2, text_list(sid, 2, count=6, tag="blue")))
        self.mgr.create_staging_snapshot("snap-blue", 2, blue_chunks, manifest_checksum(blue_chunks))
        partial = self.mgr.load_chunks_batches("snap-blue", blue_chunks, batch_size=5, stop_after_batches=3)
        self.assertTrue(partial["stoppedEarly"])
        self.assertEqual(partial["chunksWritten"], 15)
        with self.assertRaises(SnapshotVerificationError):
            self.mgr.activate_snapshot("snap-blue")
        self.assertEqual(self.mgr.active_snapshot()["snapshotId"], "snap-green")
        ver_partial = self.mgr.verify_snapshot("snap-blue")
        self.assertFalse(ver_partial["verified"])
        self.assertFalse(ver_partial["checksumMatches"])
        self.assertEqual(ver_partial["actualCount"], 15)

        # Checksum mismatch on full row count also refuses activation.
        self.mgr.create_staging_snapshot("snap-blue-tamper", 2, blue_chunks, manifest_checksum(blue_chunks))
        self.mgr.load_chunks_batches("snap-blue-tamper", blue_chunks, batch_size=10)
        with self.cf(True) as conn, conn.cursor() as cur:
            cur.execute("UPDATE tutor.chunks SET text_hash='tampered-hash' WHERE snapshot_id='snap-blue-tamper' AND ctid IN (SELECT ctid FROM tutor.chunks WHERE snapshot_id='snap-blue-tamper' LIMIT 1)")
        with self.assertRaises(SnapshotVerificationError):
            self.mgr.activate_snapshot("snap-blue-tamper")
        self.assertEqual(self.mgr.active_snapshot()["snapshotId"], "snap-green")

        # Complete clean snapshot revision 2 activates and contains src-batch-0 at revision 2.
        self._load_active("snap-rev2-complete", 2, blue_chunks)
        self.assertEqual(self.mgr.active_snapshot()["snapshotId"], "snap-rev2-complete")

        # Write external journal initially (empty before revoke).
        Path(self.journal).write_text("", encoding="utf-8")
        rev_service = self._write_service()
        ev_revoke = rev_service.apply_source_event({"type": "revoke", "sourceId": "src-batch-0", "revision": 3, "revocationEpoch": 5, "reason": "author-withdrawal"})
        self.assertTrue(ev_revoke["applied"])

        # Physically source src-batch-0 revision 2 chunks exist in active snapshot snap-rev2-complete.
        with self.cf(True) as conn, conn.cursor() as cur:
            cur.execute("SELECT count(*) FROM tutor.chunks WHERE snapshot_id='snap-rev2-complete' AND source_id='src-batch-0'")
            physical_rows = cur.fetchone()[0]
        self.assertGreater(physical_rows, 0)

        ev_stale = rev_service.apply_source_event({"type": "publish", "sourceId": "src-batch-0", "revision": 2})
        self.assertFalse(ev_stale["applied"])
        self.assertEqual(ev_stale["reason"], "stale-older-than-revocation")

        with self.pg.conn_factory(True) as conn, conn.cursor() as cur:
            cur.execute("SELECT count(*) FROM tutor.tombstones")
            tomb_count_before = cur.fetchone()[0]

        # Fresh instances simulate process restart before serving: read gate closed until journal replay.
        svc_after_restart = self._write_service()
        self.assertFalse(svc_after_restart.read_gate_open)
        with self.assertRaises(ReadGateClosedError):
            svc_after_restart.retrieve("Ghi chú blue", {"domainId": "codenavi-public", "aclScope": "public", "revocationEpoch": 5, "notHidden": True})
        self.assertTrue(svc_after_restart.restore_serving())
        with self.pg.conn_factory(True) as conn, conn.cursor() as cur:
            cur.execute("SELECT count(*) FROM tutor.tombstones")
            tomb_count_after_replay = cur.fetchone()[0]
        self.assertEqual(tomb_count_before, tomb_count_after_replay)

        # Replay stale rev 2 again AFTER restart -> still rejected.
        ev_stale_after = svc_after_restart.apply_source_event({"type": "publish", "sourceId": "src-batch-0", "revision": 2})
        self.assertFalse(ev_stale_after["applied"])

        served = svc_after_restart.retrieve("Ghi chú blue giá trị", {"domainId": "codenavi-public", "aclScope": "public", "revocationEpoch": 5, "notHidden": True}, limit=50)
        leaked = [c for c in served["results"] if c["source_id"] == "src-batch-0"]
        self.assertEqual(len(leaked), 0)

        pg_harness.record_section("rag-04-05-tc85-results.json", "rag04", {
            "status": "PROVEN_SYNTHETIC_PG17",
            "halfBatchBatchesWritten": partial["batchesWritten"],
            "halfBatchBatchesTotal": partial["batchesTotal"],
            "halfBatchStagingRowsCommitted": ver_partial["actualCount"],
            "halfBatchExpectedRows": ver_partial["expectedCount"],
            "activePointerAfterHalfBatchCrash": "snap-green",
            "halfBatchActivationRejected": True,
            "fullCountChecksumMismatchActivationRejected": True,
            "staleRev2PublishAfterRevoke3Rejected": True,
            "staleRev2PublishAfterRestartRejected": True,
            "tombstoneRowsBeforeAndAfterJournalReplay": [tomb_count_before, tomb_count_after_replay],
            "physicallyPresentRevokedChunksInActiveSnapshot": physical_rows,
            "revivedOrLeakedRevokedChunksServedAfterRestart": len(leaked),
        })

    def test_rag05_rollback_warm_cache_poisoned_cache_old_links_and_gate2(self):
        s_id = "src-rag05-target"
        pre_chunks = make_chunks(s_id, 1, ["Tổng tạm bí mật nguồn một giá trị 101.", "Tổng tạm bí mật nguồn một giá trị 102.", "Tổng tạm bí mật nguồn một giá trị 103."]) + make_chunks("src-keep-ok", 1, ["Nguồn công khai giữ lại giá trị 201.", "Nguồn công khai giữ lại giá trị 202."])
        cur_chunks = make_chunks(s_id, 2, ["Tổng tạm bí mật nguồn hai giá trị 201.", "Tổng tạm bí mật nguồn hai giá trị 202."]) + make_chunks("src-keep-ok", 2, ["Nguồn công khai giữ lại phiên bản mới 211."])
        self._load_active("snap-pre-revocation", 1, pre_chunks)
        svc = self._write_service()
        self.assertFalse(svc.restore_serving())  # journal missing at first -> read gate closed
        Path(self.journal).write_text("", encoding="utf-8")
        self.assertTrue(svc.restore_serving())

        g1_old = {"domainId": "codenavi-public", "aclScope": "public", "revocationEpoch": 0, "notHidden": True}
        warm1 = svc.retrieve("Tổng tạm bí mật giá trị", g1_old)
        warm2 = svc.retrieve("Tổng tạm bí mật giá trị", g1_old)
        self.assertFalse(warm1["fromCache"])
        self.assertTrue(warm2["fromCache"])
        self.assertGreater(len(warm1["results"]), 0)

        # Advance pointer to newer snapshot, then revoke source at revision 3 (epoch 9).
        self._load_active("snap-current", 2, cur_chunks)
        svc.revoke(s_id, 3, reason="source-withdrawn", revocation_epoch=9)

        # Roll back serving pointer to pre-revocation snapshot (physically still holds S rev 1 chunks).
        self.mgr.rollback_pointer_atomic("snap-pre-revocation")
        self.assertEqual(self.mgr.active_snapshot()["snapshotId"], "snap-pre-revocation")
        with self.cf(True) as conn, conn.cursor() as cur:
            cur.execute("SELECT count(*) FROM tutor.chunks WHERE snapshot_id='snap-pre-revocation' AND source_id=%s", (s_id,))
            physical_pre_rows = cur.fetchone()[0]
        self.assertGreater(physical_pre_rows, 0)

        # Query with new epoch, and replay with OLD epoch 0 + warm cache -> 0 revoked chunks.
        res_new_epoch = svc.retrieve("Tổng tạm bí mật giá trị", {**g1_old, "revocationEpoch": 9}, use_cache=True)
        res_old_epoch = svc.retrieve("Tổng tạm bí mật giá trị", g1_old, use_cache=True)
        self.assertEqual([c for c in res_new_epoch["results"] if c["source_id"] == s_id], [])
        self.assertEqual([c for c in res_old_epoch["results"] if c["source_id"] == s_id], [])

        # Simulate poisoned warm cache under current key: cache read path still filters tombstones.
        poison_key = ("Tổng tạm bí mật giá trị", "codenavi-public", "public", 9, svc.local_epoch, True)
        svc.cache[poison_key] = pre_chunks
        res_poison = svc.retrieve("Tổng tạm bí mật giá trị", {**g1_old, "revocationEpoch": 9}, use_cache=True)
        self.assertEqual([c for c in res_poison["results"] if c["source_id"] == s_id], [])

        # Gate 2 pre-prompt verification removes revoked chunks even when given physical rows directly.
        g2_survivors = svc.pre_prompt_verify(pre_chunks, g1_old)
        self.assertEqual([c for c in g2_survivors if c["source_id"] == s_id], [])
        self.assertTrue(any(c["source_id"] == "src-keep-ok" for c in g2_survivors))  # non-revoked sources still usable

        # Opening old citation link re-checks tombstone store and denies.
        target_ch = pre_chunks[0]
        originals = {
            s_id: "Tổng tạm bí mật nguồn một giá trị 101. Tổng tạm bí mật nguồn một giá trị 102. Tổng tạm bí mật nguồn một giá trị 103.",
            "src-keep-ok": "Nguồn công khai giữ lại giá trị 201.",
        }
        def tomb_ok(c):
            return not is_chunk_revoked_by_rows(c["source_id"], c["revision"], self.pg_store.list_tombstones())
        link_old = resolve_citation_link(s_id, 1, target_ch["start"], target_ch["end"], pre_chunks, originals, tomb_ok, g1_old)
        self.assertFalse(link_old["allowed"])
        self.assertEqual(link_old["reason"], "tombstoned")
        link_other = resolve_citation_link("src-keep-ok", 1, 0, 5, pre_chunks, originals, tomb_ok, g1_old)
        self.assertTrue(link_other["allowed"])

        pg_harness.record_section("rag-04-05-tc85-results.json", "rag05", {
            "status": "PROVEN_SYNTHETIC_PG17",
            "rolledBackPointerSnapshot": "snap-pre-revocation",
            "physicallyPresentRevokedChunksInRolledBackSnapshot": physical_pre_rows,
            "revokedChunksReturnedNewEpoch": 0,
            "revokedChunksReturnedOldEpochReplay": 0,
            "revokedChunksReturnedPoisonedWarmCache": 0,
            "revokedChunksSurvivingGate2": 0,
            "oldCitationLinkBlockedAsTombstoned": not link_old["allowed"],
            "nonRevokedCitationLinkAllowed": link_other["allowed"],
            "leakedRevokedChunksTotalAfterRollback": 0,
        })

    def test_atomic_pointer_visibility_no_zero_or_two_active_window(self):
        c_a = make_chunks("src-a", 1, text_list("src-a", 1, 3, "A"))
        c_b = make_chunks("src-b", 1, text_list("src-b", 1, 3, "B"))
        self._load_active("snap-A", 1, c_a)
        self.mgr.create_staging_snapshot("snap-B", 2, c_b, manifest_checksum(c_b))
        self.mgr.load_chunks_batches("snap-B", c_b)
        with self.cf(True) as conn, conn.cursor() as cur:
            cur.execute("UPDATE tutor.index_snapshots SET status='retired' WHERE snapshot_id='snap-B'")

        conn1 = self.cf(False)  # non-autocommit
        conn2 = self.cf(True)
        try:
            with conn1.cursor() as cur:
                cur.execute("SELECT snapshot_id FROM tutor.index_snapshots WHERE status='active' FOR UPDATE")
                cur.execute("UPDATE tutor.index_snapshots SET status='retired' WHERE status='active'")
                cur.execute("UPDATE tutor.index_snapshots SET status='active', activated_at=now() WHERE snapshot_id=%s", ("snap-B",))
                # Uncommitted state visible to conn1 only.
                cur.execute("SELECT snapshot_id FROM tutor.index_snapshots WHERE status='active'")
                self.assertEqual([r[0] for r in cur.fetchall()], ["snap-B"])

            observations = []
            with conn2.cursor() as cur:
                for _ in range(5):
                    cur.execute("SELECT array_agg(snapshot_id) FROM tutor.index_snapshots WHERE status='active'")
                    observations.append(cur.fetchone()[0])
            for obs in observations:
                self.assertEqual(obs, ["snap-A"])
            conn1.commit()

            with conn2.cursor() as cur:
                cur.execute("SELECT array_agg(snapshot_id) FROM tutor.index_snapshots WHERE status='active'")
                self.assertEqual(cur.fetchone()[0], ["snap-B"])
        finally:
            conn1.close()
            conn2.close()

    def test_tombstone_store_loss_and_missing_table_fail_closed_and_gate1_enforced(self):
        chunks = make_chunks("src-ts-loss", 1, ["Nguồn kiểm thử mất kết nối sổ thu hồi mục một.", "Nguồn kiểm thử mất kết nối sổ thu hồi mục hai."])
        self._load_active("snap-ts-loss", 1, chunks)
        Path(self.journal).write_text("", encoding="utf-8")
        svc = self._write_service()
        self.assertTrue(svc.restore_serving())
        g1 = {"domainId": "codenavi-public", "aclScope": "public", "revocationEpoch": 0, "notHidden": True}
        warm = svc.retrieve("Nguồn kiểm thử", g1)
        self.assertGreater(len(warm["results"]), 0)  # warm cache exists now

        # 1) Fault-injecting lost connection wrapper -> raises TombstoneStoreUnavailable even with warm cache.
        faulty = FaultInjectingTombstoneStore(self.pg_store, fail=True)
        svc_faulty = FailClosedServingService(self.cf, faulty, self.journal, read_gate_open=True)
        svc_faulty.cache = dict(svc.cache)
        with self.assertRaises(TombstoneStoreUnavailable):
            svc_faulty.retrieve("Nguồn kiểm thử", g1)
        with self.assertRaises(TombstoneStoreUnavailable):
            svc_faulty.pre_prompt_verify(chunks, g1)

        # 2) Real Postgres missing tombstone table (rename away) -> fail-closed, never snapshot-only fallback.
        with self.cf(True) as conn, conn.cursor() as cur:
            cur.execute("ALTER TABLE tutor.tombstones RENAME TO tombstones_lost_sim")
        try:
            svc_real_loss = self._write_service(store=self.pg_store)
            svc_real_loss.read_gate_open = True
            svc_real_loss.cache = dict(svc.cache)
            returned_chunks_on_loss = 0
            try:
                out = svc_real_loss.retrieve("Nguồn kiểm thử", g1)
                returned_chunks_on_loss = len(out["results"])
            except TombstoneStoreUnavailable:
                returned_chunks_on_loss = 0
            self.assertEqual(returned_chunks_on_loss, 0)
            with self.assertRaises(TombstoneStoreUnavailable):
                svc_real_loss.pre_prompt_verify(chunks, g1)
        finally:
            with self.cf(True) as conn, conn.cursor() as cur:
                cur.execute("ALTER TABLE tutor.tombstones_lost_sim RENAME TO tombstones")

        # 3) Gate 1 missing any dimension or missing whole context -> fail closed before SQL.
        for dim in ("domainId", "aclScope", "revocationEpoch", "notHidden"):
            bad = dict(g1)
            del bad[dim]
            with self.assertRaises(Gate1ContextError):
                svc.retrieve("Nguồn kiểm thử", bad)
        with self.assertRaises(Gate1ContextError):
            svc.retrieve("Nguồn kiểm thử", None)

        # Cross-ACL/domain chunks never returned even if query matches them.
        other_chunks = make_chunks("src-other-acl", 1, ["Nguồn kiểm thử thuộc tổ chức beta bí mật."], acl_scope="org-beta-private")
        with self.cf(True) as conn, conn.cursor() as cur:
            for ch in other_chunks:
                cur.execute(
                    "INSERT INTO tutor.chunks (snapshot_id, chunk_id, source_id, revision, domain_id, acl_scope, revocation_epoch, start_pos, end_pos, content_norm, text_hash, exact_tokens) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                    ("snap-ts-loss", ch["chunk_id"], ch["source_id"], ch["revision"], ch["domain_id"], ch["acl_scope"], ch["revocation_epoch"], ch["start"], ch["end"], ch["content_norm"], ch["text_hash"], []),
                )
        acl_res = svc.retrieve("tổ chức beta bí mật Nguồn kiểm thử", g1, limit=20)
        self.assertTrue(all(c["acl_scope"] == "public" for c in acl_res["results"]))
        self.assertFalse(any(c["source_id"] == "src-other-acl" for c in acl_res["results"]))

        pg_harness.record_section("rag-04-05-tc85-results.json", "failClosedTombstones", {
            "faultInjectedOutageRaisesTombstoneStoreUnavailable": True,
            "missingTableRealPgRaisesTombstoneStoreUnavailable": True,
            "snapshotOnlyFallbackUsed": False,
            "chunksReturnedWhileTombstoneStoreLost": 0,
            "warmCacheBypassPreventedOnTombstoneOutage": True,
            "gate1MissingDimensionRejections": 5,
            "crossAclLeakCount": 0,
        })

    def test_real_container_restart_and_simulated_pitr_journal_replay_gate(self):
        s_id = "src-pitr-target"
        chunks = make_chunks(s_id, 1, ["Dữ liệu thu hồi PITR mục thứ nhất 501.", "Dữ liệu thu hồi PITR mục thứ hai 502."]) + make_chunks("src-pitr-safe", 1, ["Dữ liệu an toàn còn lại mục 601.", "Dữ liệu an toàn còn lại mục 602."])
        self._load_active("snap-pitr", 1, chunks)

        # Initial read gate stays closed while journal unavailable.
        missing_journal = str(self.tmp / "nonexistent-journal.jsonl")
        svc_init = self._write_service(journal_path=missing_journal)
        self.assertFalse(svc_init.restore_serving())
        self.assertFalse(svc_init.read_gate_open)

        Path(self.journal).write_text("", encoding="utf-8")
        svc = self._write_service()
        self.assertTrue(svc.restore_serving())
        svc.revoke(s_id, 3, reason="revoke-before-pitr", revocation_epoch=4)
        with self.cf(True) as conn, conn.cursor() as cur:
            cur.execute("SELECT count(*) FROM tutor.tombstones")
            self.assertEqual(cur.fetchone()[0], 1)

        # A. Real docker restart of ONLY our own throwaway container.
        restart_secs = self.pg.docker_restart()
        svc_restart = self._write_service()
        self.assertFalse(svc_restart.read_gate_open)
        with self.assertRaises(ReadGateClosedError):
            svc_restart.retrieve("Dữ liệu", {"domainId": "codenavi-public", "aclScope": "public", "revocationEpoch": 4, "notHidden": True})
        self.assertTrue(svc_restart.restore_serving())
        after_restart = svc_restart.retrieve("Dữ liệu thu hồi PITR", {"domainId": "codenavi-public", "aclScope": "public", "revocationEpoch": 4, "notHidden": True}, limit=20)
        self.assertEqual([c for c in after_restart["results"] if c["source_id"] == s_id], [])

        # B. Simulated PITR rollback of tombstone table (loses rows, journal outside DB survives).
        with self.cf(True) as conn, conn.cursor() as cur:
            cur.execute("TRUNCATE tutor.tombstones")
            cur.execute("SELECT count(*) FROM tutor.tombstones")
            self.assertEqual(cur.fetchone()[0], 0)

        # B1: PITR without external journal -> read gate stays CLOSED (0 chunks of any kind served).
        svc_no_journal = self._write_service(journal_path=missing_journal)
        self.assertFalse(svc_no_journal.restore_serving())
        self.assertFalse(svc_no_journal.read_gate_open)
        with self.assertRaises(ReadGateClosedError):
            svc_no_journal.retrieve("Dữ liệu", {"domainId": "codenavi-public", "aclScope": "public", "revocationEpoch": 4, "notHidden": True})

        # B2: PITR with journal -> replay restores tombstones before opening gate -> 0 revoked served.
        svc_pitr = self._write_service(journal_path=self.journal)
        self.assertTrue(svc_pitr.restore_serving())
        self.assertTrue(svc_pitr.read_gate_open)
        with self.cf(True) as conn, conn.cursor() as cur:
            cur.execute("SELECT count(*) FROM tutor.tombstones")
            restored_tomb_count = cur.fetchone()[0]
        self.assertEqual(restored_tomb_count, 1)
        res_pitr = svc_pitr.retrieve("Dữ liệu thu hồi PITR", {"domainId": "codenavi-public", "aclScope": "public", "revocationEpoch": 4, "notHidden": True}, limit=20)
        self.assertEqual([c for c in res_pitr["results"] if c["source_id"] == s_id], [])
        self.assertTrue(any(c["source_id"] == "src-pitr-safe" for c in res_pitr["results"]))

        pg_harness.record_section("rag-04-05-tc85-results.json", "restartAndPitr", {
            "dockerRestartOwnContainerSeconds": restart_secs,
            "gateClosedBeforeRestoreAfterRestart": True,
            "leakedRevokedAfterRealRestartAndReplay": 0,
            "tombstoneRowsAfterSimulatedPitrTruncateBeforeReplay": 0,
            "pitrWithoutJournalReadGateRemainedClosed": True,
            "pitrWithoutJournalRevokedServed": 0,
            "pitrAfterJournalReplayTombstoneRows": restored_tomb_count,
            "pitrAfterJournalReplayRevokedServed": 0,
            "nonRevokedSourcesServedAfterReplay": True,
            "pgBackRestPhysicalPitr": "NOT_RUN (logical PITR-simulation via TRUNCATE + external journal replay + container restart on real PostgreSQL 17 proven; physical pgBackRest WAL PITR not run)",
        })


if __name__ == "__main__":
    unittest.main()
