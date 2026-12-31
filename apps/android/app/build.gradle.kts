plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
    id("com.google.devtools.ksp")
}

/**
 * Canonical API origin for this build. Override with `-PcodenaviApiBaseUrl=https://<origin>` (CI/release)
 * or keep the default emulator loopback origin that reaches a Spring instance on the host port 8080.
 * The same origin drives the verified App Link host, so a build can never claim a placeholder domain.
 */
val codenaviApiBaseUrl: String =
    (providers.gradleProperty("codenaviApiBaseUrl").orNull ?: "http://10.0.2.2:8080").trimEnd('/')
val codenaviAppLinkHost: String =
    codenaviApiBaseUrl.substringAfter("://").substringBefore('/').substringBefore(':')

android {
    namespace = "dev.codenavi.app"
    compileSdk = 37
    buildToolsVersion = "36.0.0"

    defaultConfig {
        applicationId = "dev.codenavi.app"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0"

        buildConfigField("String", "API_BASE_URL", "\"$codenaviApiBaseUrl\"")
        buildConfigField("String", "APP_LINK_HOST", "\"$codenaviAppLinkHost\"")
        manifestPlaceholders["appLinkHost"] = codenaviAppLinkHost
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    testOptions {
        unitTests {
            isIncludeAndroidResources = true
            isReturnDefaultValues = true
        }
    }

    packaging {
        resources {
            excludes += setOf(
                "META-INF/DEPENDENCIES",
                "META-INF/LICENSE",
                "META-INF/LICENSE.txt",
                "META-INF/NOTICE",
                "META-INF/NOTICE.txt",
            )
        }
    }

    // Expose exported Room schema JSON files as unit-test assets for MigrationTestHelper on Robolectric.
    sourceSets {
        getByName("debug") {
            assets.directories += "$projectDir/schemas"
        }
    }
}

ksp {
    arg("room.schemaLocation", "$projectDir/schemas")
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2026.09.00"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-core")
    implementation("androidx.compose.ui:ui-tooling-preview")
    debugImplementation("androidx.compose.ui:ui-tooling")
    implementation("androidx.activity:activity-compose:1.12.4")
    implementation("androidx.core:core-ktx:1.17.0")

    val lifecycleVersion = "2.10.0"
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:$lifecycleVersion")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:$lifecycleVersion")
    implementation("androidx.lifecycle:lifecycle-viewmodel-savedstate:$lifecycleVersion")

    implementation("androidx.navigation:navigation-compose:2.10.2")

    val roomVersion = "2.8.5"
    implementation("androidx.room:room-runtime:$roomVersion")
    implementation("androidx.room:room-ktx:$roomVersion")
    ksp("androidx.room:room-compiler:$roomVersion")
    kspTest("androidx.room:room-compiler:$roomVersion")
    testImplementation("androidx.room:room-testing:$roomVersion")

    implementation("androidx.work:work-runtime-ktx:2.12.0")
    implementation("androidx.datastore:datastore-preferences:1.3.0")

    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.8.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.10.2")
    testImplementation("org.robolectric:robolectric:4.18.1")
    testImplementation("androidx.test:core:1.6.1")
    // Canonical Learning/Tutor HTTP transport tests (plan Phase 5 Step A).
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
}

// PROF-03 / V3-P6-T01: production sources must never carry test doubles or host-file-system probes.
// The scan is deterministic and independent from compilation: it reads every Kotlin/Java source file
// under src/main and fails on a `Fake*` declaration, the `core.testing` package, `findRepoFile`, or a
// `user.dir` host-path probe. Test scaffolding belongs in src/test only.
val mainSourcePurityRules: List<Pair<Regex, String>> = listOf(
    Regex("""\b(class|object|interface|typealias)\s+Fake\w*""") to "Fake* test-double declaration",
    Regex("""\bcore\.testing\b""") to "core.testing test package",
    Regex("""\bfindRepoFile\b""") to "findRepoFile host-repository walker",
    Regex("""\buser\.dir\b""") to "System.getProperty(\"user.dir\") host-path probe",
    Regex("""\bclass\s+InMemoryTokenStore\b""") to "InMemoryTokenStore test double",
    Regex("""\babstract\s+class\s+MigrationDrillDatabase\b""") to "MigrationDrillDatabase test database",
    Regex("""\babstract\s+class\s+DraftRecoveryDatabase\b""") to "DraftRecoveryDatabase test database",
    Regex("""\bfun\s+injectServerReceiptIntoStoreForTest\b""") to "injectServerReceiptIntoStoreForTest test helper",
)

val mainSourcePurityScan = fileTree("src/main") { include("**/*.kt", "**/*.java") }

tasks.register("verifyMainSourcePurity") {
    group = "verification"
    description = "Fails when app/src/main carries Fake* test doubles, core.testing, findRepoFile or user.dir probes (PROF-03)."
    inputs.files(mainSourcePurityScan).withPathSensitivity(PathSensitivity.RELATIVE).withPropertyName("mainSources")
    outputs.upToDateWhen { false }
    doLast {
        val violations = mutableListOf<String>()
        mainSourcePurityScan.files.sortedBy { it.path }.forEach { source ->
            val relative = source.relativeTo(projectDir).invariantSeparatorsPath
            source.readLines().forEachIndexed { index, line ->
                mainSourcePurityRules.forEach { (pattern, reason) ->
                    if (pattern.containsMatchIn(line)) {
                        violations += "$relative:${index + 1}: $reason -> ${line.trim()}"
                    }
                }
            }
        }
        if (violations.isNotEmpty()) {
            throw GradleException(
                buildString {
                    append("verifyMainSourcePurity FAILED: ${violations.size} violation(s) in app/src/main\n")
                    violations.forEach { append("  ").append(it).append('\n') }
                },
            )
        }
        logger.lifecycle(
            "verifyMainSourcePurity PASS: ${mainSourcePurityScan.files.size} src/main sources carry " +
                "no Fake*/core.testing/findRepoFile/user.dir",
        )
    }
}
