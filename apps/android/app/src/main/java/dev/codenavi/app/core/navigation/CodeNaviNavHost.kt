package dev.codenavi.app.core.navigation

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.List
import androidx.compose.material.icons.rounded.Home
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.NavHostController
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import dev.codenavi.app.AppContainer
import dev.codenavi.app.R
import dev.codenavi.app.core.designsystem.DesignTokens
import dev.codenavi.app.core.preferences.UserPreferences
import dev.codenavi.app.feature.auth.AuthScreen
import dev.codenavi.app.feature.auth.AuthViewModel
import dev.codenavi.app.feature.catalog.CatalogScreen
import dev.codenavi.app.feature.catalog.CatalogViewModel
import dev.codenavi.app.feature.catalog.DeepLinkUiEffect
import dev.codenavi.app.feature.catalog.DeepLinkViewModel
import dev.codenavi.app.feature.catalog.SafeFallbackDestination
import dev.codenavi.app.feature.history.SubmissionHistoryScreen
import dev.codenavi.app.feature.history.SubmissionHistoryViewModel
import dev.codenavi.app.feature.home.HomeScreen
import dev.codenavi.app.feature.home.HomeViewModel
import dev.codenavi.app.feature.problem.ProblemDetailScreen
import dev.codenavi.app.feature.problem.ProblemDetailViewModel
import dev.codenavi.app.feature.settings.SettingsScreen
import dev.codenavi.app.feature.settings.SettingsViewModel
import dev.codenavi.app.feature.workspace.WorkspaceScreen
import dev.codenavi.app.feature.workspace.WorkspaceViewModel
import kotlinx.coroutines.launch

@Composable
fun CodeNaviAppScaffold(
    container: AppContainer,
    preferences: UserPreferences,
    pendingDeepLink: String? = null,
    onDeepLinkConsumed: () -> Unit = {},
    navController: NavHostController = rememberNavController(),
) {
    val snackbarHostState = remember { SnackbarHostState() }
    val coroutineScope = rememberCoroutineScope()
    val deepLinkVm: DeepLinkViewModel = viewModel(factory = container.deepLinkViewModelFactory())

    LaunchedEffect(pendingDeepLink) {
        if (!pendingDeepLink.isNullOrBlank()) {
            deepLinkVm.openDeepLink(pendingDeepLink)
            onDeepLinkConsumed()
        }
    }

    LaunchedEffect(deepLinkVm, navController) {
        deepLinkVm.effects.collect { effect ->
            when (effect) {
                is DeepLinkUiEffect.NavigateToProblem -> {
                    navController.navigate(CodeNaviRoutes.problemDetail(effect.problemId)) {
                        launchSingleTop = true
                    }
                }
                is DeepLinkUiEffect.NavigateToFallback -> {
                    val targetRoute = when (effect.destination) {
                        SafeFallbackDestination.Home -> CodeNaviRoutes.HOME
                        SafeFallbackDestination.Catalog -> CodeNaviRoutes.CATALOG
                    }
                    navController.navigateTopLevel(targetRoute)
                }
            }
        }
    }

    val backStackEntry by navController.currentBackStackEntryAsState()
    val currentRoute = backStackEntry?.destination?.route
    val showBottomBar = currentRoute in CodeNaviRoutes.TOP_LEVEL_ROUTES

    val showSnackbar: (String) -> Unit = { message ->
        coroutineScope.launch {
            snackbarHostState.showSnackbar(message)
        }
    }

    Scaffold(
        snackbarHost = { SnackbarHost(hostState = snackbarHostState) },
        bottomBar = {
            if (showBottomBar) {
                val navColors = NavigationBarItemDefaults.colors(
                    selectedIconColor = MaterialTheme.colorScheme.primary,
                    selectedTextColor = MaterialTheme.colorScheme.primary,
                    indicatorColor = MaterialTheme.colorScheme.surfaceVariant,
                    unselectedIconColor = MaterialTheme.colorScheme.onSurfaceVariant,
                    unselectedTextColor = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Column {
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    NavigationBar(
                        containerColor = MaterialTheme.colorScheme.surface,
                        tonalElevation = 0.dp,
                        modifier = Modifier.testTag("main_bottom_bar"),
                    ) {
                        NavigationBarItem(
                            selected = currentRoute == CodeNaviRoutes.HOME,
                            onClick = { navController.navigateTopLevel(CodeNaviRoutes.HOME) },
                            icon = { Icon(Icons.Rounded.Home, contentDescription = null) },
                            label = { Text(stringResource(R.string.nav_home)) },
                            colors = navColors,
                            modifier = Modifier.testTag("nav_tab_home"),
                        )
                        NavigationBarItem(
                            selected = currentRoute == CodeNaviRoutes.CATALOG,
                            onClick = { navController.navigateTopLevel(CodeNaviRoutes.CATALOG) },
                            icon = { Icon(Icons.AutoMirrored.Rounded.List, contentDescription = null) },
                            label = { Text(stringResource(R.string.nav_catalog)) },
                            colors = navColors,
                            modifier = Modifier.testTag("nav_tab_catalog"),
                        )
                        NavigationBarItem(
                            selected = currentRoute == CodeNaviRoutes.SETTINGS,
                            onClick = { navController.navigateTopLevel(CodeNaviRoutes.SETTINGS) },
                            icon = { Icon(Icons.Rounded.Settings, contentDescription = null) },
                            label = { Text(stringResource(R.string.nav_settings)) },
                            colors = navColors,
                            modifier = Modifier.testTag("nav_tab_settings"),
                        )
                    }
                }
            }
        },
    ) { innerPadding ->
        CodeNaviNavHost(
            container = container,
            preferences = preferences,
            navController = navController,
            onShowSnackbar = showSnackbar,
            modifier = Modifier.padding(innerPadding),
        )
    }
}

@Composable
fun CodeNaviNavHost(
    container: AppContainer,
    preferences: UserPreferences,
    navController: NavHostController,
    onShowSnackbar: (String) -> Unit = {},
    startDestination: String = CodeNaviRoutes.CATALOG,
    modifier: Modifier = Modifier,
) {
    NavHost(
        navController = navController,
        startDestination = startDestination,
        modifier = modifier,
    ) {
        composable(CodeNaviRoutes.HOME) {
            val homeVm: HomeViewModel = viewModel(factory = container.homeViewModelFactory())
            HomeScreen(
                viewModel = homeVm,
                onOpenCatalog = { navController.navigateTopLevel(CodeNaviRoutes.CATALOG) },
                onOpenSettings = { navController.navigateTopLevel(CodeNaviRoutes.SETTINGS) },
                onContinueProblem = { pid ->
                    navController.navigate(CodeNaviRoutes.problemDetail(pid)) {
                        launchSingleTop = true
                    }
                },
            )
        }

        composable(CodeNaviRoutes.CATALOG) {
            val catalogVm: CatalogViewModel = viewModel(factory = container.catalogViewModelFactory())
            CatalogScreen(
                viewModel = catalogVm,
                onNavigateToProblem = { pid ->
                    navController.navigate(CodeNaviRoutes.problemDetail(pid)) {
                        launchSingleTop = true
                    }
                },
                onShowSnackbar = onShowSnackbar,
                compactLayout = preferences.compactCatalogLayout,
            )
        }

        composable(CodeNaviRoutes.SETTINGS) {
            val settingsVm: SettingsViewModel = viewModel(factory = container.settingsViewModelFactory())
            SettingsScreen(
                viewModel = settingsVm,
                onSignIn = { navController.navigate(CodeNaviRoutes.AUTH) { launchSingleTop = true } },
                onOpenHistory = { navController.navigate(CodeNaviRoutes.HISTORY_ALL) { launchSingleTop = true } },
            )
        }

        composable(CodeNaviRoutes.AUTH) {
            val authVm: AuthViewModel = viewModel(factory = container.authViewModelFactory())
            AuthScreen(
                viewModel = authVm,
                onSignedIn = { navController.navigateTopLevel(CodeNaviRoutes.CATALOG) },
                onShowMessage = onShowSnackbar,
            )
        }

        composable(
            route = CodeNaviRoutes.PROBLEM_DETAIL_PATTERN,
            arguments = listOf(navArgument(CodeNaviRoutes.ARG_PROBLEM_ID) { type = NavType.IntType }),
        ) { entry ->
            val problemId = entry.arguments?.getInt(CodeNaviRoutes.ARG_PROBLEM_ID) ?: 0
            val detailVm: ProblemDetailViewModel = viewModel(
                key = "problem_detail_$problemId",
                factory = container.problemDetailViewModelFactory(problemId),
            )
            ProblemDetailScreen(
                viewModel = detailVm,
                onBack = { navController.popBackStack() },
                onOpenWorkspace = { pid, revisionId, mode, title, statement ->
                    navController.navigate(CodeNaviRoutes.workspace(pid, revisionId, mode, title, statement)) {
                        launchSingleTop = true
                    }
                },
                onShowMessage = onShowSnackbar,
            )
        }

        composable(
            route = CodeNaviRoutes.WORKSPACE_PATTERN,
            arguments = listOf(
                navArgument(CodeNaviRoutes.ARG_PROBLEM_ID) { type = NavType.IntType },
                navArgument(CodeNaviRoutes.ARG_REVISION_ID) {
                    type = NavType.StringType
                    defaultValue = ""
                },
                navArgument(CodeNaviRoutes.ARG_MODE) {
                    type = NavType.StringType
                    defaultValue = ""
                },
                navArgument(CodeNaviRoutes.ARG_TITLE) {
                    type = NavType.StringType
                    defaultValue = ""
                },
                navArgument(CodeNaviRoutes.ARG_STATEMENT) {
                    type = NavType.StringType
                    defaultValue = ""
                },
            ),
        ) { entry ->
            val problemId = entry.arguments?.getInt(CodeNaviRoutes.ARG_PROBLEM_ID) ?: 0
            val revisionId = entry.arguments?.getString(CodeNaviRoutes.ARG_REVISION_ID).orEmpty()
                .ifBlank { "rev-$problemId" }
            val mode = entry.arguments?.getString(CodeNaviRoutes.ARG_MODE).orEmpty()
            val problemTitle = entry.arguments?.getString(CodeNaviRoutes.ARG_TITLE).orEmpty()
            val problemStatement = entry.arguments?.getString(CodeNaviRoutes.ARG_STATEMENT).orEmpty()
            val workspaceVm: WorkspaceViewModel = viewModel(
                key = "workspace_${problemId}_${revisionId}_$mode",
                factory = container.workspaceViewModelFactory(
                    problemId = problemId,
                    revisionId = revisionId,
                    mode = mode,
                    problemTitle = problemTitle,
                    problemStatement = problemStatement,
                ),
            )
            WorkspaceScreen(
                viewModel = workspaceVm,
                onNavigateToProblem = { pid ->
                    navController.navigate(CodeNaviRoutes.problemDetail(pid)) {
                        launchSingleTop = true
                    }
                },
                onNavigateToHistory = { pid ->
                    navController.navigate(CodeNaviRoutes.history(pid)) {
                        launchSingleTop = true
                    }
                },
                onShowMessage = onShowSnackbar,
            )
        }

        composable(
            route = CodeNaviRoutes.HISTORY_PATTERN,
            arguments = listOf(navArgument(CodeNaviRoutes.ARG_PROBLEM_ID) { type = NavType.IntType }),
        ) { entry ->
            val problemId = entry.arguments?.getInt(CodeNaviRoutes.ARG_PROBLEM_ID) ?: 0
            val historyVm: SubmissionHistoryViewModel = viewModel(
                key = "history_$problemId",
                factory = container.submissionHistoryViewModelFactory(problemId),
            )
            SubmissionHistoryScreen(
                viewModel = historyVm,
                problemId = problemId,
                onBack = { navController.popBackStack() },
            )
        }

        composable(CodeNaviRoutes.HISTORY_ALL) {
            val historyVm: SubmissionHistoryViewModel = viewModel(
                key = "history_all",
                factory = container.submissionHistoryViewModelFactory(null),
            )
            SubmissionHistoryScreen(
                viewModel = historyVm,
                problemId = null,
                onBack = { navController.popBackStack() },
            )
        }
    }
}

private fun NavHostController.navigateTopLevel(route: String) {
    navigate(route) {
        popUpTo(graph.findStartDestination().id) {
            saveState = true
        }
        launchSingleTop = true
        restoreState = true
    }
}
