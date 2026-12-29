# syntax=docker/dockerfile:1.7
FROM eclipse-temurin:21-jdk-jammy AS builder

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

FROM eclipse-temurin:21-jre-jammy AS runtime

RUN groupadd --gid 1000 codenavi \
    && useradd --uid 1000 --gid 1000 --create-home --shell /usr/sbin/nologin codenavi \
    && apt-get update \
    && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=builder /workspace/apps/server/app/build/libs/*.jar /app/app.jar

USER 1000:1000

EXPOSE 8080

ENTRYPOINT ["java", "-XX:+UseContainerSupport", "-XX:MaxRAMPercentage=75.0", "-Djava.security.egd=file:/dev/./urandom", "-jar", "/app/app.jar"]
