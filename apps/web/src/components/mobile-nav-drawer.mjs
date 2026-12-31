import { el, storage } from '../core/ui/dom.mjs';
import { icon } from '../core/ui/icons.mjs';
import { t, getLocale, setLocale, SHELL_STRINGS } from '../core/i18n/i18n.mjs';
import { getSkin, setSkin } from '../core/ui/skin.mjs';
import { THEME_STORAGE_KEY } from '../core/ui/theme.mjs';
import { base, clientState } from '../core/http/api.mjs';
import { createFocusTrap, lockBackgroundScroll, setBackgroundInert } from '../core/ui/overlay.mjs';
import { setModal } from '../core/interactions/shortcuts.mjs';

const NAV_ITEMS = Object.freeze([
    { nav: 'practice', href: () => base, key: 'nav.practice', iconName: 'code' },
    { nav: 'game', href: () => `${base}/game`, key: 'nav.game', iconName: 'gamepad' },
    { nav: 'contests', href: () => `${base}/contests`, key: 'nav.contests', iconName: 'trophy' },
    { nav: 'leaderboard', href: () => `${base}/leaderboard`, key: 'nav.leaderboard', iconName: 'barChart' },
    { nav: 'history', href: () => `${base}/history`, key: 'nav.history', iconName: 'history' },
    { nav: 'author', href: () => `${base}/author`, key: 'nav.author', iconName: 'edit' },
]);

function initialsOf(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return 'U';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return `${parts[0][0] || ''}${parts[parts.length - 1][0] || ''}`.toUpperCase();
}

function currentNavKey() {
    const active = document.querySelector('.cn-nav a[aria-current="page"]');
    return active?.getAttribute('data-nav') || null;
}

/**
 * Mobile slide-in navigation drawer triggered by #cn-nav-toggle (<= 740px).
 * Mounts inside #cn-overlay-root, traps focus, locks scroll, and syncs live
 * with navigation, locale, theme, skin, and session state.
 */
export function mountMobileNavDrawer({ app, toggleBtn, applyAppTheme, navigate, accountHref, signal } = {}) {
    if (!toggleBtn) return { sync() {}, close() {}, dispose() {} };
    const controller = new AbortController();
    const bindSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const overlayRoot = document.querySelector('#cn-overlay-root') || app;

    toggleBtn.replaceChildren(icon('list', { size: 19 }));

    let isOpen = false;
    let trap = null;
    let scrollLock = null;
    let inertGuard = null;

    const titleId = 'cn-mnav-title';
    const closeBtn = el('button', {
        type: 'button',
        class: 'cn-mnav-close',
        onclick: () => close({ restoreFocus: true }),
    }, [icon('x', { size: 18 })]);

    const navTitle = el('p', { class: 'cn-mnav-section-label' });
    const navLinks = NAV_ITEMS.map((item) => {
        const labelEl = el('span', { class: 'cn-mnav-link-text' });
        const link = el('a', {
            class: 'cn-mnav-link',
            'data-nav': item.nav,
            href: item.href(),
            onclick: (event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
                event.preventDefault();
                close({ restoreFocus: false });
                navigate?.(item.href());
            },
        }, [
            el('span', { class: 'cn-mnav-link-icon', 'aria-hidden': 'true' }, [icon(item.iconName, { size: 17 })]),
            labelEl,
            el('span', { class: 'cn-mnav-active-dot', 'aria-hidden': 'true' }),
        ]);
        return { item, link, labelEl };
    });

    const prefTitle = el('p', { class: 'cn-mnav-section-label' });
    const themeLabel = el('span', { class: 'cn-mnav-pref-label' });
    const themeDarkBtn = el('button', { type: 'button', class: 'cn-mnav-seg-btn', onclick: () => chooseTheme('dark') });
    const themeLightBtn = el('button', { type: 'button', class: 'cn-mnav-seg-btn', onclick: () => chooseTheme('light') });

    const skinLabel = el('span', { class: 'cn-mnav-pref-label' });
    const skinSoftBtn = el('button', { type: 'button', class: 'cn-mnav-seg-btn', text: 'Soft', onclick: () => chooseSkin('soft') });
    const skinSketchBtn = el('button', { type: 'button', class: 'cn-mnav-seg-btn', text: 'Sketch', onclick: () => chooseSkin('sketch') });

    const localeLabel = el('span', { class: 'cn-mnav-pref-label' });
    const localeViBtn = el('button', { type: 'button', class: 'cn-mnav-seg-btn', text: 'VI', onclick: () => chooseLocale('vi') });
    const localeEnBtn = el('button', { type: 'button', class: 'cn-mnav-seg-btn', text: 'EN', onclick: () => chooseLocale('en') });

    const accountAvatar = el('span', { class: 'cn-mnav-avatar', 'aria-hidden': 'true' });
    const accountName = el('span', { class: 'cn-mnav-account-name' });
    const accountSub = el('span', { class: 'cn-mnav-account-sub' });
    const accountLink = el('a', {
        class: 'cn-mnav-account',
        href: `${base}/account`,
        onclick: (event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
            event.preventDefault();
            const target = accountLink.getAttribute('href') || `${base}/account`;
            close({ restoreFocus: false });
            navigate?.(target);
        },
    }, [
        accountAvatar,
        el('span', { class: 'cn-mnav-account-copy' }, [accountName, accountSub]),
        el('span', { class: 'cn-mnav-account-chev', 'aria-hidden': 'true' }, [icon('chevronRight', { size: 16 })]),
    ]);

    const panel = el('aside', {
        id: 'cn-mobile-drawer',
        class: 'cn-mnav-panel',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': titleId,
        tabindex: '-1',
    }, [
        el('div', { class: 'cn-mnav-head' }, [
            el('span', { id: titleId, class: 'cn-mnav-brand' }, [
                el('img', { class: 'cn-mark', src: `${base}/src/assets/codenavi.svg`, width: 24, height: 24, alt: '' }),
                el('span', { text: 'CodeNavi' }),
            ]),
            closeBtn,
        ]),
        el('div', { class: 'cn-mnav-body' }, [
            navTitle,
            el('nav', { class: 'cn-mnav-list' }, navLinks.map((entry) => entry.link)),
            el('div', { class: 'cn-mnav-prefs' }, [
                prefTitle,
                el('div', { class: 'cn-mnav-pref-row' }, [themeLabel, el('div', { class: 'cn-mnav-seg', role: 'group' }, [themeDarkBtn, themeLightBtn])]),
                el('div', { class: 'cn-mnav-pref-row' }, [skinLabel, el('div', { class: 'cn-mnav-seg', role: 'group' }, [skinSoftBtn, skinSketchBtn])]),
                el('div', { class: 'cn-mnav-pref-row' }, [localeLabel, el('div', { class: 'cn-mnav-seg', role: 'group' }, [localeViBtn, localeEnBtn])]),
            ]),
        ]),
        el('div', { class: 'cn-mnav-foot' }, [accountLink]),
    ]);

    const backdrop = el('div', { class: 'cn-backdrop', onclick: () => close({ restoreFocus: true }) });
    const overlay = el('div', { class: 'cn-mnav-overlay', hidden: true }, [backdrop, panel]);
    overlayRoot?.append(overlay);

    function chooseTheme(next) {
        storage.set(THEME_STORAGE_KEY, next);
        applyAppTheme?.(next);
        sync();
    }

    function chooseSkin(next) {
        setSkin(next);
        const sel = document.querySelector('#cn-skin');
        if (sel) sel.value = next;
        sync();
    }

    function chooseLocale(next) {
        setLocale(next);
        const sel = document.querySelector('#cn-locale');
        if (sel) sel.value = next;
        sync();
    }

    function sync() {
        const activeNav = currentNavKey();
        toggleBtn.setAttribute('aria-label', isOpen ? t('Đóng menu điều hướng', 'Close navigation menu') : t('Mở menu điều hướng', 'Open navigation menu'));
        closeBtn.setAttribute('aria-label', t('Đóng menu', 'Close menu'));
        navTitle.textContent = t('Điều hướng', 'Navigation');
        prefTitle.textContent = t('Tùy chỉnh', 'Preferences');
        themeLabel.textContent = t('Giao diện', 'Theme');
        themeDarkBtn.textContent = t('Tối', 'Dark');
        themeLightBtn.textContent = t('Sáng', 'Light');
        skinLabel.textContent = t('Phong cách', 'Style');
        localeLabel.textContent = t('Ngôn ngữ', 'Language');

        for (const { item, link, labelEl } of navLinks) {
            const pair = SHELL_STRINGS[item.key];
            labelEl.textContent = pair ? t(pair[0], pair[1]) : item.nav;
            if (activeNav === item.nav) link.setAttribute('aria-current', 'page');
            else link.removeAttribute('aria-current');
        }

        const isDark = app?.dataset?.theme === 'dark';
        themeDarkBtn.setAttribute('aria-pressed', String(isDark));
        themeLightBtn.setAttribute('aria-pressed', String(!isDark));

        const skin = getSkin();
        skinSoftBtn.setAttribute('aria-pressed', String(skin === 'soft'));
        skinSketchBtn.setAttribute('aria-pressed', String(skin === 'sketch'));

        const locale = getLocale();
        localeViBtn.setAttribute('aria-pressed', String(locale === 'vi'));
        localeEnBtn.setAttribute('aria-pressed', String(locale === 'en'));

        const user = clientState.session?.user;
        if (user) {
            accountLink.href = `${base}/account`;
            accountAvatar.textContent = initialsOf(user.name);
            accountName.textContent = user.name;
            accountSub.textContent = t('Quản lý tài khoản', 'Manage account');
        } else {
            accountLink.href = typeof accountHref === 'function' ? accountHref() : `${base}/account`;
            accountAvatar.replaceChildren(icon('user', { size: 16 }));
            accountName.textContent = t('Đăng nhập', 'Sign in');
            accountSub.textContent = t('Lưu tiến độ & sao', 'Save progress & stars');
        }
    }

    function onKeydown(event) {
        if (!isOpen || event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        close({ restoreFocus: true });
    }

    function open() {
        if (isOpen) return;
        isOpen = true;
        sync();
        overlay.hidden = false;
        toggleBtn.setAttribute('aria-expanded', 'true');
        toggleBtn.replaceChildren(icon('x', { size: 19 }));
        setModal('mobile-nav', true);
        scrollLock = lockBackgroundScroll();
        inertGuard = setBackgroundInert(overlay);
        trap = createFocusTrap(panel, { scope: 'document', signal: bindSignal });
        trap.activate();
        document.addEventListener('keydown', onKeydown, { capture: true, signal: bindSignal });
        const focusTarget = panel.querySelector('.cn-mnav-link[aria-current="page"]') || panel.querySelector('.cn-mnav-link') || closeBtn;
        focusTarget?.focus?.({ preventScroll: true });
    }

    function close({ restoreFocus = false } = {}) {
        if (!isOpen) return;
        isOpen = false;
        overlay.hidden = true;
        toggleBtn.setAttribute('aria-expanded', 'false');
        toggleBtn.replaceChildren(icon('list', { size: 19 }));
        document.removeEventListener('keydown', onKeydown, true);
        trap?.deactivate();
        trap = null;
        inertGuard?.restore();
        inertGuard = null;
        scrollLock?.restore();
        scrollLock = null;
        setModal('mobile-nav', false);
        sync();
        if (restoreFocus) toggleBtn.focus?.({ preventScroll: true });
    }

    toggleBtn.addEventListener('click', () => {
        if (isOpen) close({ restoreFocus: true });
        else open();
    }, { signal: bindSignal });

    const desktopMedia = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(min-width: 741px)')
        : null;
    desktopMedia?.addEventListener?.('change', (ev) => {
        if (ev.matches && isOpen) close({ restoreFocus: false });
    }, { signal: bindSignal });

    sync();

    return {
        sync,
        open,
        close,
        dispose() {
            close({ restoreFocus: false });
            controller.abort();
            overlay.remove();
        },
    };
}
