"""Lease TTL and attempt caps for the durable ``tutor.embedding_queue`` (A25).

A worker that claims a row and then dies (deploy, OOM, host loss) used to leave
the row in ``status = 'claimed'`` forever: only ``pending`` rows were selectable,
so the ``FOR UPDATE SKIP LOCKED`` claim silently skipped it and the source was
never embedded.

The published queue schema is frozen (``infra/release/tutor-ingest-queue-
phase83-evidence-v1.json`` pins the exact column set), so the lease reuses the
columns that already exist instead of adding one:

* ``claimed_at`` is the lease start. A claim is reclaimable once
  ``claimed_at <= now() - lease`` for the deployment-wide lease TTL.
* ``attempts`` is the retry budget already incremented by every claim. A row is
  handed to a new worker only while ``attempts < max_attempts``; once the budget
  is spent the row is retired instead of cycling between workers forever.

Both bounds come from one deployment-wide configuration so every claimer agrees
on when a lease has expired. The defaults are conservative (2 minutes, 3 claims)
and clamped to a sane range; the values never come from a job payload or a
learner.
"""
from __future__ import annotations

import os

DEFAULT_LEASE_SECONDS = 120
MIN_LEASE_SECONDS = 10
MAX_LEASE_SECONDS = 3600

DEFAULT_MAX_ATTEMPTS = 3
MIN_MAX_ATTEMPTS = 1
MAX_MAX_ATTEMPTS = 10

LEASE_ENV = "CODENAVI_TUTOR_QUEUE_LEASE_SECONDS"
ATTEMPTS_ENV = "CODENAVI_TUTOR_QUEUE_MAX_ATTEMPTS"


def _env_int(name: str, default: int, minimum: int, maximum: int) -> int:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError:
        return default
    return max(minimum, min(maximum, value))


def lease_seconds() -> int:
    """Deployment-wide lease TTL; every claimer must use the same value."""
    return _env_int(LEASE_ENV, DEFAULT_LEASE_SECONDS, MIN_LEASE_SECONDS, MAX_LEASE_SECONDS)


def max_attempts() -> int:
    """How many claims a queue row may receive before it is retired."""
    return _env_int(ATTEMPTS_ENV, DEFAULT_MAX_ATTEMPTS, MIN_MAX_ATTEMPTS, MAX_MAX_ATTEMPTS)


# Bind order: (max_attempts, lease_seconds). A row is claimable while it has
# attempts left and is either pending or a claim whose lease has expired.
CLAIM_SQL = """
    SELECT id, source_id, revision, chunk_hash, source_type, language, domain_id,
           acl_scope, pillar, owner, license, attribution, approved_by, expires_at,
           payload, attempts
    FROM tutor.embedding_queue
    WHERE expires_at > now()
      AND attempts < %s
      AND (
          status = 'pending'
          OR (
              status = 'claimed'
              AND claimed_at IS NOT NULL
              AND claimed_at <= now() - make_interval(secs => %s)
          )
      )
    ORDER BY id ASC
    FOR UPDATE SKIP LOCKED
    LIMIT 1
"""

# Bind order: (worker_id, row_id). The selected row is re-leased to this claimer
# and its attempt budget is charged in the same statement under the row lock.
CLAIM_UPDATE_SQL = """
    UPDATE tutor.embedding_queue
    SET status = 'claimed', claimed_at = now(), claimed_by = %s, attempts = attempts + 1
    WHERE id = %s
    RETURNING attempts
"""

# Bind order: (row_id, worker_id, worker_id). Releasing keeps the attempt that
# was already charged: a failed embed is retried under the attempt budget rather
# than being counted as fresh work.
RELEASE_CLAIM_SQL = """
    UPDATE tutor.embedding_queue
    SET status = 'pending', claimed_by = NULL, claimed_at = NULL
    WHERE id = %s AND status = 'claimed'
      AND (%s::text IS NULL OR claimed_by = %s::text)
    RETURNING id
"""

# Bind order: (row_id, worker_id, worker_id, lease_seconds). Only the claim that
# still owns a live lease may finalize the row, so a worker that lost its lease
# cannot overwrite the result of the worker that reclaimed it.
ACK_EMBEDDED_SQL = """
    UPDATE tutor.embedding_queue
    SET status = 'embedded', embedded_at = now()
    WHERE id = %s AND status = 'claimed'
      AND (%s::text IS NULL OR claimed_by = %s::text)
      AND claimed_at IS NOT NULL
      AND claimed_at > now() - make_interval(secs => %s)
    RETURNING source_id, revision, chunk_hash
"""

# Bind order: (max_attempts, lease_seconds). An expired claim that already spent
# its attempt budget must leave the claim state; otherwise 'claimed' rows
# accumulate invisibly forever.
RETIRE_EXHAUSTED_SQL = """
    UPDATE tutor.embedding_queue
    SET status = 'retired', claimed_by = NULL, claimed_at = NULL
    WHERE status = 'claimed'
      AND attempts >= %s
      AND claimed_at IS NOT NULL
      AND claimed_at <= now() - make_interval(secs => %s)
    RETURNING id
"""
