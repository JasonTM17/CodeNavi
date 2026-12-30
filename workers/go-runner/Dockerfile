# syntax=docker/dockerfile:1
# Production Go judge runner: slot scheduler + Spring /internal/judging/* bridge.
# Built WITHOUT `-tags audit`, so `internal/audit/...` and `internal/schedaudit/...`
# (all guarded by `//go:build audit`) never enter the shipped binary.
#
# Pinned images (verified with `docker buildx imagetools inspect`, 2026-12-30):
#   golang:1.26-bookworm            sha256:d82c8c8dab5c865232fec0667bc1d1e7796800739ec1cac0c9ba88dd744adeb0
#   debian:bookworm-slim           sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c
# Limitation (see Phase 7 report R1): the runtime ships the approved language
# toolchains from internal/sandbox/profiles.go (python3, node, g++/gcc,
# javac/java). Kernel-level containment drills (cgroups v2 + seccomp-bpf on a
# real Linux host) remain BLOCKED_EXTERNAL until certified on a disposable VM.
ARG GO_IMAGE=golang:1.26-bookworm@sha256:d82c8c8dab5c865232fec0667bc1d1e7796800739ec1cac0c9ba88dd744adeb0
ARG RUNTIME_IMAGE=debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c

FROM ${GO_IMAGE} AS builder
ENV CGO_ENABLED=0 GOOS=linux GOFLAGS=-mod=mod GOPROXY=off GOTOOLCHAIN=local
WORKDIR /src
COPY workers/go-runner/go.mod ./
COPY workers/go-runner/cmd/ ./cmd/
COPY workers/go-runner/internal/ ./internal/
RUN go build -buildvcs=false -trimpath -ldflags="-s -w" -o /out/go-runner ./cmd/go-runner \
    && test -x /out/go-runner

FROM ${RUNTIME_IMAGE} AS runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        default-jdk-headless \
        g++ \
        gcc \
        nodejs \
        python3 \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 runner \
    && useradd --uid 10001 --gid 10001 --no-create-home --shell /usr/sbin/nologin runner \
    && mkdir -p /app/content/problems /tmp/ws \
    && chown -R 10001:10001 /tmp/ws /app
COPY --from=builder --chown=10001:10001 /out/go-runner /usr/local/bin/go-runner
ENV CODENAVI_CONTENT_ROOT=/app/content/problems \
    CODENAVI_WORKSPACE_ROOT=/tmp/ws
WORKDIR /app
USER 10001:10001
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD ["sh", "-c", "test -x /usr/local/bin/go-runner && test -f /app/content/problems/algorithms/catalog.json"]
ENTRYPOINT ["/usr/local/bin/go-runner"]
