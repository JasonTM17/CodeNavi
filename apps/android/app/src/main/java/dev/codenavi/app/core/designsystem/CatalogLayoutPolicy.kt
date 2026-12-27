package dev.codenavi.app.core.designsystem

enum class WindowWidthClass {
    Compact,
    Medium,
    Expanded;

    companion object {
        fun fromWidthDp(widthDp: Int): WindowWidthClass = when {
            widthDp < 600 -> Compact
            widthDp < 840 -> Medium
            else -> Expanded
        }
    }
}

enum class CatalogPaneLayout {
    SingleColumn,
    ListDetailTwoPane,
}

object CatalogLayoutPolicy {
    fun paneLayout(widthClass: WindowWidthClass): CatalogPaneLayout = when (widthClass) {
        WindowWidthClass.Compact -> CatalogPaneLayout.SingleColumn
        WindowWidthClass.Medium -> CatalogPaneLayout.ListDetailTwoPane
        WindowWidthClass.Expanded -> CatalogPaneLayout.ListDetailTwoPane
    }

    fun gridColumns(widthClass: WindowWidthClass): Int = when (paneLayout(widthClass)) {
        CatalogPaneLayout.SingleColumn -> 1
        CatalogPaneLayout.ListDetailTwoPane -> 2
    }
}
