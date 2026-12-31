# syntax=docker/dockerfile:1.7
ARG JDK_IMAGE=eclipse-temurin:21-jdk-jammy@sha256:22f88be5b263ffcbe2e2d70eeea13478a6010736146194f0bfb7f68d91d5bbf1
ARG JRE_IMAGE=eclipse-temurin:21-jre-jammy@sha256:c49679030e6d840bd2ec87f6f0fe4bef44f788db4b80128c2b09f71563aa1a7f
FROM ${JDK_IMAGE} AS builder

WORKDIR /workspace/apps/server

COPY gradlew gradlew.bat settings.gradle.kts build.gradle.kts gradle.properties* ./
COPY gradle ./gradle

RUN sed -i 's/\r$//' gradlew && chmod +x gradlew

COPY platform ./platform
COPY modules ./modules
COPY app ./app
COPY architecture-tests ./architecture-tests
COPY contract-tests ./contract-tests

RUN ./gradlew :app:bootJar --no-daemon -x test

FROM ${JRE_IMAGE} AS runtime

RUN groupadd --gid 1000 codenavi \
    && useradd --uid 1000 --gid 1000 --create-home --shell /usr/sbin/nologin codenavi \
    && apt-get update \
    && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /app/content /app/web \
    && chown -R 1000:1000 /app

WORKDIR /app

COPY --from=builder --chown=1000:1000 /workspace/apps/server/app/build/libs/app.jar /app/app.jar
COPY --from=repo-content --chown=1000:1000 problems /app/content/problems
COPY --from=repo-content --chown=1000:1000 game /app/content/game
COPY --from=repo-web --chown=1000:1000 . /app/web

ENV CODENAVI_LOCAL_CONTENT_ROOT=/app
ENV CODENAVI_WEB_DIR=/app/web

USER 1000:1000

EXPOSE 8080

HEALTHCHECK --interval=15s --timeout=5s --start-period=45s --retries=6 CMD ["curl", "-fsS", "http://127.0.0.1:8080/healthz"]

# C10 resource math: 1.5g container * 55% ~= 825MB heap; -Xss256k keeps 64 Tomcat threads + JDK pools
# inside pids_limit 512 and the container memory budget.
ENTRYPOINT ["java", "-XX:+UseContainerSupport", "-XX:MaxRAMPercentage=55.0", "-Xss256k", "-Djava.security.egd=file:/dev/./urandom", "-jar", "/app/app.jar"]
