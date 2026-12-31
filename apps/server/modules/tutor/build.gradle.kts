plugins {
    kotlin("plugin.spring")
}

dependencies {
    api(project(":platform"))
    implementation("com.fasterxml.jackson.core:jackson-databind")
    implementation("org.springframework:spring-jdbc")
    implementation("org.springframework:spring-tx")
    implementation("org.springframework:spring-webmvc")
    compileOnly("jakarta.servlet:jakarta.servlet-api")
    testImplementation("org.springframework:spring-test")
    testImplementation("jakarta.servlet:jakarta.servlet-api")
}
