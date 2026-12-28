dependencies {
    api(project(":platform"))
    api(project(":modules:audit"))
    implementation("org.springframework:spring-jdbc")
    implementation("org.springframework:spring-tx")
}
