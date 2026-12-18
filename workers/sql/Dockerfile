# Supply digest-pinned Python 3.12 and Docker CLI images from the runtime lock.
ARG DOCKER_CLI_IMAGE
ARG PYTHON_IMAGE
FROM ${DOCKER_CLI_IMAGE} AS docker_cli
FROM ${PYTHON_IMAGE}
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
COPY --from=docker_cli /usr/local/bin/docker /usr/local/bin/docker
WORKDIR /app
COPY workers/sql/requirements.lock /app/requirements.lock
RUN python -m pip install --no-cache-dir --require-hashes -r /app/requirements.lock
COPY packages/contracts/schema/protocol-v1.schema.json /app/packages/contracts/schema/protocol-v1.schema.json
COPY workers/sql/src /app/workers/sql/src
RUN mkdir -p /var/lib/codenavi-sql/slots && chown -R 1000:1000 /var/lib/codenavi-sql
ENV PYTHONPATH=/app/workers/sql/src \
    CODENAVI_CONTRACT_SCHEMA=/app/packages/contracts/schema/protocol-v1.schema.json \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1
EXPOSE 8110
ENTRYPOINT ["python", "-m", "codenavi_sql.cli"]
CMD ["serve", "--host", "0.0.0.0", "--port", "8110"]
