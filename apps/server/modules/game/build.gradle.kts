dependencies {
    api(project(":platform"))
    api(project(":modules:catalog"))
    api(project(":modules:submission"))
    implementation("org.springframework:spring-jdbc")
    implementation("org.springframework:spring-tx")
    implementation("org.springframework:spring-webmvc")
    compileOnly("jakarta.servlet:jakarta.servlet-api")
}
