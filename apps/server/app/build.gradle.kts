import org.gradle.api.tasks.bundling.Jar
import org.springframework.boot.gradle.tasks.bundling.BootJar

plugins {
    kotlin("plugin.spring")
    id("org.springframework.boot")
    id("io.spring.dependency-management")
}

// The release ships only the executable Boot fat jar. The plain `jar` stays available
// under an explicit `-plain` classifier for in-repo consumers (architecture-tests,
// contract-tests) that need `project(":app")` on a clean checkout, and the image
// copies the fat jar by its exact name so a wildcard can never pick the wrong artifact.
tasks.named<Jar>("jar") {
    archiveClassifier.set("plain")
}

tasks.named<BootJar>("bootJar") {
    archiveFileName.set("app.jar")
}

val integrationTestSourceSet = sourceSets.create("integrationTest") {
    java.srcDir("src/integrationTest/kotlin")
    resources.srcDir("src/integrationTest/resources")
    compileClasspath += sourceSets["main"].output + configurations["testRuntimeClasspath"]
    runtimeClasspath += output + compileClasspath
}

configurations["integrationTestImplementation"].extendsFrom(configurations["testImplementation"])
configurations["integrationTestRuntimeOnly"].extendsFrom(configurations["testRuntimeOnly"])

dependencies {
    implementation(project(":platform"))
    implementation(project(":modules:audit"))
    implementation(project(":modules:identity"))
    implementation(project(":modules:catalog"))
    implementation(project(":modules:authoring"))
    implementation(project(":modules:submission"))
    implementation(project(":modules:judging"))
    implementation(project(":modules:game"))
    implementation(project(":modules:contest"))
    implementation(project(":modules:leaderboard"))
    implementation(project(":modules:learning"))
    implementation(project(":modules:support"))
    implementation(project(":modules:tutor"))

    implementation("org.springframework.boot:spring-boot-starter-web")
    implementation("org.springframework.boot:spring-boot-starter-security")
    implementation("org.springframework.boot:spring-boot-starter-jdbc")
    implementation("org.springframework.boot:spring-boot-starter-actuator")
    // C22: Prometheus text exposition via PrometheusMeterRegistry.scrape().
    implementation("io.micrometer:micrometer-registry-prometheus")
    implementation("org.springframework.boot:spring-boot-starter-validation")
    implementation("org.flywaydb:flyway-core")
    implementation("org.flywaydb:flyway-database-postgresql")
    implementation("org.postgresql:postgresql")

    testImplementation("org.springframework.boot:spring-boot-starter-test")
    testImplementation("org.testcontainers:junit-jupiter")
    testImplementation("org.testcontainers:postgresql")
}

tasks.register<Test>("integrationTest") {
    description = "Runs PostgreSQL 17 Testcontainers integration tests."
    group = "verification"
    testClassesDirs = integrationTestSourceSet.output.classesDirs
    classpath = integrationTestSourceSet.runtimeClasspath
    shouldRunAfter(tasks.test)
    useJUnitPlatform()
    systemProperty("codenavi.repo.root", rootProject.projectDir.parentFile.parentFile.absolutePath)
    systemProperty("api.version", "1.44")
    testLogging {
        events("passed", "skipped", "failed")
        showStandardStreams = true
    }
}
