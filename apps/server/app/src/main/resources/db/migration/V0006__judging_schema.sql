-- Single-owner lease on judging.tasks + append-only task_attempts + 4-tier OJ priority
CREATE TABLE judging.tasks (
    id                  UUID PRIMARY KEY,
    domain_id           TEXT NOT NULL,
    record_id           UUID NOT NULL,
    generation          INT NOT NULL CHECK (generation >= 1),
    attempt             INT NOT NULL DEFAULT 0 CHECK (attempt >= 0),
    status              TEXT NOT NULL CHECK (status IN ('pending', 'leased', 'completed', 'cancelled', 'dead_letter')),
    priority            SMALLINT NOT NULL DEFAULT 5 CHECK (priority IN (1, 5, 10, 50)),
    capability_key      TEXT NOT NULL,
    executor_version    TEXT NOT NULL,
    runtime_digest      TEXT NOT NULL,
    job_payload         JSONB NOT NULL,
    lease_owner         TEXT,
    lease_hash          CHAR(64),
    lease_until         TIMESTAMPTZ,
    max_attempts        INT NOT NULL DEFAULT 3,
    last_infra_error    TEXT,
    available_at        TIMESTAMPTZ NOT NULL,
    created_at          TIMESTAMPTZ NOT NULL,
    updated_at          TIMESTAMPTZ NOT NULL,
    UNIQUE (record_id, generation),
    CHECK (jsonb_typeof(job_payload) = 'object' AND pg_column_size(job_payload) <= 524288)
) WITH (fillfactor = 75);

CREATE INDEX idx_tasks_claim
    ON judging.tasks (capability_key, executor_version, runtime_digest, priority ASC, available_at ASC, created_at ASC, id ASC)
    WHERE status = 'pending';
CREATE INDEX idx_tasks_lease_expiry
    ON judging.tasks (lease_until ASC)
    WHERE status = 'leased';

CREATE TABLE judging.task_attempts (
    id                  UUID PRIMARY KEY,
    task_id             UUID NOT NULL REFERENCES judging.tasks(id),
    attempt_no          INT NOT NULL CHECK (attempt_no >= 1),
    worker_id           TEXT NOT NULL,
    lease_hash          CHAR(64) NOT NULL,
    started_at          TIMESTAMPTZ NOT NULL,
    finished_at         TIMESTAMPTZ,
    outcome             TEXT CHECK (outcome IN ('completed', 'cancelled', 'lease_expired', 'infra_error', 'stale_rejected')),
    compile_ms          INT,
    run_ms              INT,
    check_ms            INT,
    cleanup_ms          INT,
    peak_mem_kb         INT,
    infra_error_code    TEXT,
    UNIQUE (task_id, attempt_no)
);

CREATE TABLE judging.executor_capabilities (
    capability_key      TEXT NOT NULL,
    instance_id         TEXT NOT NULL,
    worker_id           TEXT NOT NULL,
    executor_version    TEXT NOT NULL,
    runtime_digest      TEXT NOT NULL,
    profile_digest      TEXT NOT NULL,
    free_slots          INT NOT NULL DEFAULT 0 CHECK (free_slots >= 0),
    total_slots         INT NOT NULL DEFAULT 0 CHECK (total_slots >= 0),
    heartbeat_at        TIMESTAMPTZ NOT NULL,
    expires_at          TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (capability_key, instance_id)
);
CREATE INDEX idx_capabilities_live ON judging.executor_capabilities (capability_key, expires_at);
