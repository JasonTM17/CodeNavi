dependencies {
    api(project(":platform"))
    api(project(":modules:catalog"))
    api(project(":modules:submission"))
    implementation("org.springframework:spring-jdbc")
    implementation("org.springframework:spring-tx")
}
