import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    kotlin("jvm") version "2.4.21"
}

group = "vn.codenavi.contracts"
version = "1.0.0"

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}

repositories {
    mavenCentral()
}

dependencies {
    implementation(kotlin("stdlib", "2.4.21"))
    implementation(kotlin("reflect", "2.4.21"))
    implementation("tools.jackson.core:jackson-databind:3.1.9")
    // Explicit module-kotlin dependency: spring-boot-starter-jackson / jackson-databind does not pull it.
    implementation("tools.jackson.module:jackson-module-kotlin:3.1.9")
    // Jackson 3 uses Jackson 2.21+ annotations line (com.fasterxml.jackson.core).
    implementation("com.fasterxml.jackson.core:jackson-annotations:2.21")
}

configurations.all {
    resolutionStrategy {
        force(
            "org.jetbrains.kotlin:kotlin-stdlib:2.4.21",
            "org.jetbrains.kotlin:kotlin-reflect:2.4.21",
        )
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

tasks.register("exportRuntimeClasspath") {
    val outFile = layout.buildDirectory.file("runtime-classpath.txt")
    doLast {
        outFile.get().asFile.writeText(sourceSets.main.get().runtimeClasspath.asPath, Charsets.UTF_8)
    }
}
