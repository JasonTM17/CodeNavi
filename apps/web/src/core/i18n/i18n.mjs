import { readStorageValue, writeStorageValue } from '../state/draft-store.mjs';
import { ERROR_MESSAGES } from './error-messages.mjs';

function readStoredLocale() {
    return readStorageValue('codenavi.locale') || 'vi';
}

let currentLocale = readStoredLocale();

export function getLocale() {
    return currentLocale;
}

export const LOCALE_EVENT = 'codenavi:locale';

export function setLocale(next) {
    currentLocale = next === 'en' ? 'en' : 'vi';
    writeStorageValue('codenavi.locale', currentLocale);
    // R4/A8: switch in place — update <html lang> and notify the shell instead of reloading.
    if (typeof document !== 'undefined') {
        document.documentElement.lang = currentLocale;
    }
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(LOCALE_EVENT, { detail: { locale: currentLocale } }));
    }
}

export const t = (vi, en) => (currentLocale === 'en' ? en : vi);

/**
 * Bind localized text/attribute updaters to a view-owned registry array so
 * switching locales updates only live views (zero global listener list).
 */
export function createLocaleBinder(registry = []) {
    const tx = (node, vi, en) => {
        const apply = () => {
            node.textContent = t(vi, en);
        };
        apply();
        registry.push(apply);
        return node;
    };
    const attrTx = (node, name, vi, en) => {
        const apply = () => {
            node.setAttribute(name, t(vi, en));
        };
        apply();
        registry.push(apply);
        return node;
    };
    return { tx, attrTx };
}

/** Static shell strings rendered by index.html (consumed via data-i18n / data-i18n-aria). */
export const SHELL_STRINGS = Object.freeze({
    'shell.skip': ['Bỏ qua nội dung chính', 'Skip to main content'],
    'nav.practice': ['Luyện tập', 'Practice'],
    'nav.game': ['Game', 'Game'],
    'nav.contests': ['Contest', 'Contests'],
    'nav.leaderboard': ['Xếp hạng', 'Leaderboard'],
    'nav.history': ['Bài nộp', 'Submissions'],
    'nav.author': ['Biên soạn đề', 'Authoring'],
    'shell.locale': ['Ngôn ngữ', 'Language'],
    'shell.skin': ['Kiểu giao diện', 'Interface skin'],
    'shell.theme': ['Đổi giao diện sáng tối', 'Toggle light/dark theme'],
    'shell.searchHint': ['Tìm kiếm...', 'Search...'],
    'shell.menu': ['Mở menu điều hướng', 'Open navigation menu'],
    'shell.account': ['Đăng nhập', 'Sign in'],
    'shell.loading': ['Đang tải CodeNavi…', 'Loading CodeNavi…'],
    'shell.footerTagline': [
        'CodeNavi · Thuật toán, SQL, System Design & Design Patterns',
        'CodeNavi · Algorithms, SQL, System Design & Design Patterns',
    ],
    'shell.footerSource': ['Mã nguồn và giấy phép', 'Source code and license'],
});

/** Translate every [data-i18n] (text) and [data-i18n-aria] (aria-label) node under root. */
export function applyShellStrings(root) {
    const scope = root || (typeof document !== 'undefined' ? document : null);
    if (!scope || typeof scope.querySelectorAll !== 'function') return;
    for (const node of scope.querySelectorAll('[data-i18n]')) {
        const pair = SHELL_STRINGS[node.getAttribute('data-i18n')];
        if (pair) node.textContent = t(pair[0], pair[1]);
    }
    for (const node of scope.querySelectorAll('[data-i18n-aria]')) {
        const pair = SHELL_STRINGS[node.getAttribute('data-i18n-aria')];
        if (pair) node.setAttribute('aria-label', t(pair[0], pair[1]));
    }
}

export const RUNTIME_LABELS = Object.freeze({
    cpp: 'C++',
    python: 'Python',
    java: 'Java',
    javascript: 'JavaScript',
    postgresql: 'PostgreSQL',
    mysql: 'MySQL',
    sysdesign_sim: 'SysDesign Sim',
});

export const MODE_LABELS = Object.freeze({
    stdin_stdout: 'Standard I/O',
    function: 'Function',
    class_sequence: 'Class sequence',
    sql_query: 'SQL',
    system_design: 'System Design',
    design_pattern: 'Design Pattern',
});

export function errorMessage(e) {
    if (/^HTTP_\d+$/.test(e?.code || '')) {
        const status = String(e.code).slice(5);
        return t(`Máy chủ đang gặp sự cố (HTTP ${status}).`, `The server had a problem (HTTP ${status}).`);
    }
    const pair = ERROR_MESSAGES[e?.code];
    return pair ? t(pair[0], pair[1]) : t('Không thể hoàn tất thao tác.', 'The operation could not be completed.');
}
