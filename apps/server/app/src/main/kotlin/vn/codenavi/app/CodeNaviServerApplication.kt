package vn.codenavi.app

import org.springframework.boot.autoconfigure.SpringBootApplication
import org.springframework.boot.runApplication

@SpringBootApplication(scanBasePackages = ["vn.codenavi"])
class CodeNaviServerApplication

fun main(args: Array<String>) {
    runApplication<CodeNaviServerApplication>(*args)
}
