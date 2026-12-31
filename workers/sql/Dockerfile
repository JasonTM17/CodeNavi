# Supply the digest-pinned Python runtime from the runtime lock. The worker runs
# pull-mode only: no Docker CLI, no published port, no host socket (ARCH-02).
ARG PYTHON_IMAGE
FROM ${PYTHON_IMAGE}
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY workers/sql/requirements.lock /app/requirements.lock
RUN python -m pip install --no-cache-dir --require-hashes -r /app/requirements.lock
COPY packages/contracts/schema/protocol-v1.schema.json /app/packages/contracts/schema/protocol-v1.schema.json
COPY workers/sql/src /app/workers/sql/src
RUN mkdir -p /var/lib/codenavi-sql/slots && chown -R 1000:1000 /var/lib/codenavi-sql
# The judging worker never needs root: every slot is a per-attempt database on
# the internal sandbox container, and the slot root belongs to this UID.
USER 1000:1000
ENV PYTHONPATH=/app/workers/sql/src \
    CODENAVI_CONTRACT_SCHEMA=/app/packages/contracts/schema/protocol-v1.schema.json \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1
ENTRYPOINT ["python", "-m", "codenavi_sql.cli"]
CMD ["pull-worker"]
