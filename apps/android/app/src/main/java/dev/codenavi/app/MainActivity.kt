package dev.codenavi.app

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.lifecycle.viewmodel.compose.viewModel
import dev.codenavi.app.core.designsystem.CodeNaviTheme
import dev.codenavi.app.feature.catalog.CatalogScreen
import dev.codenavi.app.feature.catalog.CatalogViewModel

class MainActivity : ComponentActivity() {
    private lateinit var container: AppContainer

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        container = (application as CodeNaviApplication).container
        setContent {
            CodeNaviTheme {
                val catalogVm: CatalogViewModel = viewModel(factory = container.catalogViewModelFactory())
                CatalogScreen(viewModel = catalogVm)
            }
        }
    }
}
