dependencies {
    testImplementation(project(":app"))
    testImplementation(project(":platform"))
    testImplementation(project(":modules:identity"))
    testImplementation(project(":modules:catalog"))
    testImplementation(project(":modules:submission"))
    testImplementation(project(":modules:judging"))
    testImplementation("org.springframework.boot:spring-boot-starter-test")
    testImplementation("org.springframework.boot:spring-boot-starter-web")
    testImplementation("org.springframework.boot:spring-boot-starter-security")
    testImplementation("org.springframework.boot:spring-boot-starter-jdbc")
    testImplementation("org.mockito.kotlin:mockito-kotlin:5.4.0")
}
