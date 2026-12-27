package dev.codenavi.app

import android.app.Application

class CodeNaviApplication : Application() {
    val container: AppContainer by lazy { AppContainer(this) }
}
