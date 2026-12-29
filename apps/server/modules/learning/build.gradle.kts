plugins {
    kotlin("plugin.spring")
}

dependencies {
    implementation(project(":platform"))
    implementation("org.springframework:spring-jdbc")
    implementation("org.springframework:spring-tx")
}
