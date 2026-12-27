import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CodeNaviAntdProvider } from './theme-provider';
import {
    CatalogQuickControls,
    CatalogSidebar,
    StudyPlansWidget,
    TrackPrepKit,
} from './CatalogWidgets';
import {
    HistoryQuickFilters,
    HistorySidebarPanel,
    LeaderboardPodiumWidget,
    ProfileStripWidget,
} from './EngagementWidgets';

const REGISTRY: Record<string, React.ComponentType<any>> = {
    StudyPlansWidget,
    TrackPrepKit,
    CatalogQuickControls,
    CatalogSidebar,
    HistoryQuickFilters,
    HistorySidebarPanel,
    ProfileStripWidget,
    LeaderboardPodiumWidget,
};

export interface MountedWidgetHandle {
    update: (nextProps: Record<string, any>) => void;
    unmount: () => void;
}

export function mountWidget(
    container: HTMLElement,
    widgetName: string,
    initialProps: Record<string, any> = {},
): MountedWidgetHandle {
    const Component = REGISTRY[widgetName];
    if (!Component) {
        throw new Error(`Unknown Ant Design widget: ${widgetName}`);
    }
    let root: Root | null = createRoot(container);
    let currentProps = initialProps;

    const render = (props: Record<string, any>) => {
        if (!root) return;
        const locale = props.locale === 'en' ? 'en' : 'vi';
        root.render(
            <CodeNaviAntdProvider locale={locale}>
                <Component {...props} />
            </CodeNaviAntdProvider>,
        );
    };

    render(currentProps);

    return {
        update(nextProps) {
            currentProps = nextProps;
            render(currentProps);
        },
        unmount() {
            if (!root) return;
            const dead = root;
            root = null;
            dead.unmount();
        },
    };
}