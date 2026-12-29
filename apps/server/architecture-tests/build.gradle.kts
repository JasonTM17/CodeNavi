val archUnitVersion: String by rootProject.extra

dependencies {
    testImplementation(project(":platform"))
    testImplementation(project(":modules:audit"))
    testImplementation(project(":modules:identity"))
    testImplementation(project(":modules:catalog"))
    testImplementation(project(":modules:authoring"))
    testImplementation(project(":modules:submission"))
    testImplementation(project(":modules:judging"))
    testImplementation(project(":modules:game"))
    testImplementation(project(":modules:contest"))
    testImplementation(project(":modules:leaderboard"))
    testImplementation(project(":modules:learning"))
    testImplementation(project(":modules:support"))
    testImplementation(project(":modules:tutor"))
    testImplementation(project(":app"))
    testImplementation("com.tngtech.archunit:archunit-junit5:$archUnitVersion")
}
