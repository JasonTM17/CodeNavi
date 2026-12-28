rootProject.name = "codenavi-server"

include(
    "platform",
    "modules:audit",
    "modules:identity",
    "modules:catalog",
    "modules:authoring",
    "modules:submission",
    "modules:judging",
    "modules:game",
    "modules:contest",
    "modules:leaderboard",
    "modules:tutor",
    "app",
    "architecture-tests",
    "contract-tests",
)
