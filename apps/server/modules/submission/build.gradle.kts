plugins {
    kotlin("plugin.spring")
}

dependencies {
    api(project(":platform"))
    implementation(project(":modules:audit"))
    implementation(project(":modules:authoring"))
    implementation(project(":modules:catalog"))
    implementation("org.springframework:spring-jdbc")
    implementation("org.springframework:spring-tx")
    implementation("org.springframework:spring-webmvc")
    compileOnly("jakarta.servlet:jakarta.servlet-api")
}
