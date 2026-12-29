dependencies {
    api(project(":platform"))
    implementation(project(":modules:catalog"))
    implementation(project(":modules:identity"))
    implementation(project(":modules:leaderboard"))
    implementation(project(":modules:submission"))
    implementation("org.springframework:spring-jdbc")
    implementation("org.springframework:spring-tx")
    implementation("org.springframework:spring-webmvc")
    compileOnly("jakarta.servlet:jakarta.servlet-api")
}
