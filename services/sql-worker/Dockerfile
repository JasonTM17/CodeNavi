# Supply digest-pinned Python 3.12 and Docker CLI images from the runtime lock.
ARG DOCKER_CLI_IMAGE
ARG PYTHON_IMAGE
FROM ${DOCKER_CLI_IMAGE} AS docker_cli
FROM ${PYTHON_IMAGE}
COPY --from=docker_cli /usr/local/bin/docker /usr/local/bin/docker
WORKDIR /app
COPY services/sql-worker/requirements.lock /app/requirements.lock
RUN python -m pip install --no-cache-dir --require-hashes -r /app/requirements.lock
COPY packages/contracts/schema/protocol-v1.schema.json /app/packages/contracts/schema/protocol-v1.schema.json
COPY services/sql-worker/src /app/services/sql-worker/src
RUN mkdir -p /var/lib/codenavi-sql/slots && chown -R 1000:1000 /var/lib/codenavi-sql
ENV PYTHONPATH=/app/services/sql-worker/src \
    CODENAVI_CONTRACT_SCHEMA=/app/packages/contracts/schema/protocol-v1.schema.json \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1
EXPOSE 8110
ENTRYPOINT ["python", "-m", "codenavi_sql.cli"]
CMD ["serve", "--host", "0.0.0.0", "--port", "8110"]
