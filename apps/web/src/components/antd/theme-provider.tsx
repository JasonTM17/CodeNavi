import React, { useEffect, useMemo, useState } from 'react';
import { ConfigProvider, theme as antdTheme } from 'antd';
import viVN from 'antd/locale/vi_VN';
import enUS from 'antd/locale/en_US';

export type ThemeMode = 'light' | 'dark';
export type SkinMode = 'soft' | 'sketch';

function readDomTheme(): ThemeMode {
    const app = document.querySelector('#codenavi') as HTMLElement | null;
    if (app?.dataset.theme === 'dark') return 'dark';
    if (document.documentElement.dataset.theme === 'dark') return 'dark';
    return 'light';
}

function readDomSkin(): SkinMode {
    const app = document.querySelector('#codenavi') as HTMLElement | null;
    if (app?.dataset.skin === 'sketch') return 'sketch';
    if (document.documentElement.dataset.skin === 'sketch') return 'sketch';
    return 'soft';
}

export function useCodeNaviAppearance(): { mode: ThemeMode; skin: SkinMode } {
    const [state, setState] = useState<{ mode: ThemeMode; skin: SkinMode }>(() => ({
        mode: readDomTheme(),
        skin: readDomSkin(),
    }));

    useEffect(() => {
        const sync = () => {
            const nextMode = readDomTheme();
            const nextSkin = readDomSkin();
            setState((prev) =>
                prev.mode === nextMode && prev.skin === nextSkin
                    ? prev
                    : { mode: nextMode, skin: nextSkin },
            );
        };
        const observer = new MutationObserver(sync);
        const app = document.querySelector('#codenavi');
        if (app) {
            observer.observe(app, { attributes: true, attributeFilter: ['data-theme', 'data-skin'] });
        }
        observer.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ['data-theme', 'data-skin'],
        });
        return () => observer.disconnect();
    }, []);

    return state;
}

export interface CodeNaviAntdProviderProps {
    locale?: 'vi' | 'en';
    children: React.ReactNode;
}

export function CodeNaviAntdProvider({ locale = 'vi', children }: CodeNaviAntdProviderProps) {
    const { mode, skin } = useCodeNaviAppearance();
    const isDark = mode === 'dark';
    const isSketch = skin === 'sketch';

    const themeConfig = useMemo(() => {
        // Ant derives palettes from concrete colors. Resolve the same semantic
        // tokens used by native controls after each appearance change.
        const rootEl = document.getElementById('codenavi') || document.documentElement;
        const styles = getComputedStyle(rootEl);
        const token = (key: string) => styles.getPropertyValue('--' + key).trim();
        const primary = token('accent');
        const success = token('ok');
        const warning = token('warn');
        const error = token('danger');
        const bgContainer = token('panel');
        const bgLayout = token('bg');
        const bgElevated = token('surface-hero-elev');
        const border = token('line');
        const borderSecondary = token('line');
        const text = token('text');
        const textSecondary = token('muted');
        const radius = isSketch ? 3 : 6;
        const radiusSM = isSketch ? 2 : 4;
        const radiusLG = isSketch ? 3 : 8;

        return {
            algorithm: isDark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
            hashed: false,
            token: {
                colorPrimary: primary,
                colorTextLightSolid: token('on-accent'),
                colorSuccess: success,
                colorWarning: warning,
                colorError: error,
                colorInfo: token('accent-2'),
                colorBgBase: bgLayout,
                colorBgContainer: bgContainer,
                colorBgLayout: bgLayout,
                colorBgElevated: bgElevated,
                colorBorder: border,
                colorBorderSecondary: borderSecondary,
                colorText: text,
                colorTextSecondary: textSecondary,
                borderRadius: radius,
                borderRadiusSM: radiusSM,
                borderRadiusLG: radiusLG,
                controlHeight: 34,
                fontFamily: token('font-ui'),
                fontFamilyCode: token('font-mono'),
                wireframe: false,
            },
            components: {
                Button: {
                    defaultShadow: 'none',
                    primaryShadow: 'none',
                    dangerShadow: 'none',
                    borderRadius: radius,
                    borderRadiusSM: radiusSM,
                    fontWeight: 600,
                },
                Card: {
                    headerFontSize: 14,
                    headerHeight: 40,
                    paddingLG: 16,
                    borderRadiusLG: radiusLG,
                },
                Segmented: {
                    borderRadius: radius,
                    borderRadiusSM: radiusSM,
                    trackBg: token('code'),
                    itemSelectedBg: token('track-active-bg'),
                    itemSelectedColor: token('track-active-ink'),
                    itemColor: textSecondary,
                    itemHoverColor: text,
                    itemHoverBg: token('soft'),
                },
                Tag: {
                    borderRadiusSM: radiusSM,
                    defaultBg: token('code'),
                    defaultColor: textSecondary,
                },
                Progress: {
                    remainingColor: border,
                    circleTextFontSize: '15px',
                },
                Avatar: {
                    borderRadius: radius,
                },
            },
        };
    }, [isDark, isSketch]);

    const getPopupContainer = () =>
        (document.querySelector('#cn-overlay-root') as HTMLElement | null) ||
        (document.querySelector('#codenavi') as HTMLElement | null) ||
        document.body;

    return (
        <ConfigProvider
            locale={locale === 'en' ? enUS : viVN}
            theme={themeConfig}
            getPopupContainer={getPopupContainer}
            wave={{ disabled: true }}
        >
            {children}
        </ConfigProvider>
    );
}