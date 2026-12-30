/**
 * Command sources, recent-problem storage, icon lookup, and query ranking for
 * the command palette (split from ./palette.mjs).
 */
import { storage, toast } from '../ui/dom.mjs';
import { icon } from '../ui/icons.mjs';
import { t, getLocale, setLocale, MODE_LABELS, errorMessage } from '../i18n/i18n.mjs';
import { fetchAllProblems } from '../http/catalog-cache.mjs';
import { recommendNextProblem } from '../../domain/recommendations.mjs';
import { openShortcutHelp } from './shortcuts.mjs';
import { parsePaletteQuery, scoreCommandQuery } from './command-search.mjs';

const RECENTS_KEY = 'codenavi.recents';
const RECENTS_MAX = 8;
export const VISIBLE_MAX = 12;

export function readRecents() {
    try {
        const raw = storage.get(RECENTS_KEY);
        const arr = raw ? JSON.parse(raw) : [];
        if (!Array.isArray(arr)) return [];
        return arr
            .filter((x) => x && x.kind === 'problem' && x.id !== undefined && x.id !== null)
            .slice(0, RECENTS_MAX);
    } catch {
        return [];
    }
}

/** Most-recent-first, deduped by problem id, capped at RECENTS_MAX. */
export function recordRecent(problemId, title) {
    const id = Number(problemId);
    const list = readRecents().filter((r) => String(r.id) !== String(id));
    const entry = { kind: 'problem', id: Number.isSafeInteger(id) ? id : String(problemId) };
    if (title) entry.title = String(title);
    list.unshift(entry);
    storage.set(RECENTS_KEY, JSON.stringify(list.slice(0, RECENTS_MAX)));
}

const NAV_KEYS = {
    '': ['G', 'P'],
    contests: ['G', 'C'],
    leaderboard: ['G', 'L'],
    history: ['G', 'H'],
    author: ['G', 'A'],
};

export function problemToCommand(p, navigate, { recent = false } = {}) {
    const id = p.problemId ?? p.id;
    return {
        kind: 'problem',
        recent,
        problemId: id,
        mode: p.mode || '',
        title: p.title,
        label: `#${id}${p.title ? ` ${p.title}` : ''}`,
        keywords: [p.mode, p.difficulty, ...(Array.isArray(p.tags) ? p.tags : [])].filter(Boolean).join(' '),
        hint: MODE_LABELS[p.mode] || p.mode || '',
        run: () => {
            recordRecent(id, p.title);
            navigate(`problems/${id}`);
        },
    };
}

export function buildRecentCommands(navigate) {
    return readRecents().map((r) =>
        problemToCommand({ problemId: r.id, title: r.title, mode: '' }, navigate, { recent: true }),
    );
}

export function buildStaticCommands({ navigate, toggleTheme, getProblemCmds }) {
    const cmds = [];
    const navs = [
        ['', t('Luyện tập — kho bài tập', 'Practice — problem catalog'), 'practice catalog problems kho bài'],
        ['game', t('Chiến dịch Game', 'Game campaign'), 'game campaign map bản đồ chiến dịch'],
        ['contests', t('Contest', 'Contests'), 'contest cuộc thi'],
        ['leaderboard', t('Xếp hạng', 'Leaderboard'), 'leaderboard rank bảng xếp hạng'],
        ['history', t('Bài nộp', 'Submissions'), 'history submissions lịch sử bài nộp'],
        ['author', t('Biên soạn đề', 'Authoring'), 'author biên soạn đề soạn đề'],
        ['account', t('Tài khoản', 'Account'), 'account tài khoản đăng nhập login email mật khẩu'],
    ];
    for (const [path, label, keywords] of navs) {
        cmds.push({
            kind: 'nav',
            id: `nav-${path || 'practice'}`,
            label,
            keywords,
            keys: NAV_KEYS[path] || null,
            run: () => navigate(path),
        });
    }
    cmds.push({
        kind: 'action',
        id: 'recommended-problem',
        label: t('Mở bài tập được đề xuất', 'Open recommended problem'),
        keywords: 'recommend suggestion đề xuất gợi ý next tiếp theo',
        run: async () => {
            try {
                let currentProblemId = null;
                if (typeof location !== 'undefined') {
                    const match = /\/problems\/(\d+)/.exec(location.pathname || '');
                    if (match) currentProblemId = Number(match[1]);
                }
                const items = await fetchAllProblems();
                const rec = recommendNextProblem(items, currentProblemId);
                if (rec && rec.problemId !== undefined && rec.problemId !== null) {
                    recordRecent(rec.problemId, rec.title);
                    navigate(`problems/${rec.problemId}`);
                } else {
                    toast(t('Chưa có đề xuất mới.', 'No new recommendation yet.'));
                }
            } catch (e) {
                toast(errorMessage(e), { kind: 'error' });
            }
        },
    });
    cmds.push({
        kind: 'action',
        id: 'random-problem',
        label: t('Chọn bài ngẫu nhiên', 'Pick a random problem'),
        keywords: 'random pick one ngẫu nhiên',
        run: async () => {
            try {
                const cached = getProblemCmds?.() || [];
                const list = cached.length
                    ? cached
                    : (await fetchAllProblems()).map((p) => problemToCommand(p, navigate));
                if (!list.length) return;
                const pick = list[Math.floor(Math.random() * list.length)];
                pick.run();
            } catch (e) {
                toast(errorMessage(e), { kind: 'error' });
            }
        },
    });
    cmds.push({
        kind: 'action',
        id: 'shortcut-help',
        label: t('Mở bảng phím tắt', 'Open the keyboard shortcut map'),
        keywords: 'shortcut keyboard help phím tắt trợ giúp ?',
        keys: ['?'],
        run: () => openShortcutHelp(),
    });
    cmds.push({
        kind: 'action',
        id: 'toggle-theme',
        label: t('Đổi giao diện sáng / tối', 'Toggle light / dark theme'),
        keywords: 'theme dark light giao diện sáng tối',
        run: () => toggleTheme?.(),
    });
    cmds.push({
        kind: 'action',
        id: 'switch-locale',
        label: t('Chuyển ngôn ngữ VI ⇄ EN', 'Switch language VI ⇄ EN'),
        keywords: 'locale language ngôn ngữ vi en english',
        run: () => setLocale(getLocale() === 'vi' ? 'en' : 'vi'),
    });
    // Workspace actions only exist while the workspace view is mounted; the
    // registry is read at open time so the palette stays loosely coupled.
    const ws = window.__codenavi?.workspace;
    if (ws) {
        cmds.push({
            kind: 'ws',
            id: 'ws-run',
            label: t('Chạy bài hiện tại', 'Run current problem'),
            keywords: 'run chạy mẫu samples ctrl enter',
            run: () => ws.run?.(),
        });
        cmds.push({
            kind: 'ws',
            id: 'ws-submit',
            label: t('Nộp bài hiện tại', 'Submit current problem'),
            keywords: 'submit nộp bài ctrl shift enter',
            run: () => ws.submit?.(),
        });
        cmds.push({
            kind: 'ws',
            id: 'ws-reset',
            label: t('Đặt lại bản nháp về đề bài', 'Reset draft to the statement'),
            keywords: 'reset draft đặt lại',
            run: () => ws.reset?.(),
        });
        const tabs = [
            ['problem', t('Chuyển sang tab Đề bài', 'Switch to Problem tab')],
            ['arch', t('Chuyển sang tab Kiến trúc / UML', 'Switch to Architecture / UML tab')],
            ['editorial', t('Chuyển sang tab Lời giải', 'Switch to Editorial tab')],
            ['history', t('Chuyển sang tab Lịch sử', 'Switch to History tab')],
        ];
        const tabKeys = { problem: ['1'], arch: ['2'], editorial: ['3'], history: ['4'] };
        for (const [tabId, label] of tabs) {
            cmds.push({
                kind: 'ws',
                id: `ws-tab-${tabId}`,
                label,
                keywords: `tab ${tabId} workspace left`,
                keys: tabKeys[tabId] || null,
                run: () => ws.switchLeftTab?.(tabId),
            });
        }
    }
    return cmds;
}

function rankedEntries(pool, term) {
    return pool
        .map((cmd) => {
            const match = scoreCommandQuery(cmd, term);
            return match ? { cmd, ...match } : null;
        })
        .filter(Boolean)
        .sort((a, b) => b.score - a.score)
        .slice(0, VISIBLE_MAX);
}

function entriesOf(cmds, term) {
    return cmds.map((cmd) => {
        const match = term ? scoreCommandQuery(cmd, term) : null;
        return { cmd, labelIndices: match?.labelIndices || [] };
    });
}

export function resolvePaletteState(raw, { staticCmds, problemCmds, recentCmds }) {
    const { scope, term } = parsePaletteQuery(raw);
    const sectionTitles = {
        recent: t('Gần đây', 'Recent'),
        actions: t('Thao tác', 'Actions'),
        nav: t('Điều hướng', 'Navigation'),
        problems: t('Kho bài tập', 'Problem bank'),
    };
    if (term) {
        const pools = {
            commands: staticCmds,
            problems: problemCmds,
            recent: recentCmds,
            all: [...recentCmds, ...staticCmds, ...problemCmds],
        };
        const items = rankedEntries(pools[scope] || pools.all, term);
        return { scope, term, groups: [{ key: 'results', title: null, items }] };
    }
    if (scope === 'commands') {
        const actions = staticCmds.filter((cmd) => cmd.kind !== 'nav');
        const nav = staticCmds.filter((cmd) => cmd.kind === 'nav');
        return {
            scope,
            term,
            groups: [
                { key: 'actions', title: sectionTitles.actions, items: entriesOf(actions, term) },
                { key: 'nav', title: sectionTitles.nav, items: entriesOf(nav, term) },
            ],
        };
    }
    if (scope === 'problems') {
        return {
            scope,
            term,
            groups: [{ key: 'problems', title: sectionTitles.problems, items: entriesOf(problemCmds.slice(0, VISIBLE_MAX), term) }],
        };
    }
    if (scope === 'recent') {
        return {
            scope,
            term,
            groups: [{ key: 'recent', title: sectionTitles.recent, items: entriesOf(recentCmds.slice(0, VISIBLE_MAX), term) }],
        };
    }
    const recents = recentCmds.slice(0, 4);
    const actions = staticCmds.filter((cmd) => cmd.kind !== 'nav');
    const nav = staticCmds.filter((cmd) => cmd.kind === 'nav');
    const groups = [];
    if (recents.length) groups.push({ key: 'recent', title: sectionTitles.recent, items: entriesOf(recents, term) });
    groups.push(
        { key: 'actions', title: sectionTitles.actions, items: entriesOf(actions, term) },
        { key: 'nav', title: sectionTitles.nav, items: entriesOf(nav, term) },
    );
    return { scope, term, groups };
}

const CMD_ICONS = Object.freeze({
    'nav-practice': 'code',
    'nav-game': 'gamepad',
    'nav-contests': 'trophy',
    'nav-leaderboard': 'barChart',
    'nav-history': 'history',
    'nav-author': 'edit',
    'nav-account': 'user',
    'recommended-problem': 'sparkles',
    'random-problem': 'shuffle',
    'shortcut-help': 'keyboard',
    'switch-locale': 'globe',
    'ws-run': 'play',
    'ws-submit': 'send',
    'ws-reset': 'rotateCcw',
    'ws-tab-problem': 'fileText',
    'ws-tab-arch': 'layers',
    'ws-tab-editorial': 'bookOpen',
    'ws-tab-history': 'history',
});

const MODE_ICONS = Object.freeze({
    algo: 'code',
    algorithm: 'code',
    sql: 'database',
    sysdesign: 'layers',
    system_design: 'layers',
    'system-design': 'layers',
    design_pattern: 'shield',
    'design-pattern': 'shield',
    pattern: 'shield',
});

export function commandIconNode(cmd) {
    if (cmd.id === 'toggle-theme') {
        const isDark = typeof document !== 'undefined' && document.documentElement?.dataset?.theme === 'dark';
        return icon(isDark ? 'sun' : 'moon', { size: 15 });
    }
    if (cmd.id && CMD_ICONS[cmd.id]) return icon(CMD_ICONS[cmd.id], { size: 15 });
    if (cmd.kind === 'problem') {
        const modeKey = String(cmd.mode || '').toLowerCase();
        return icon(MODE_ICONS[modeKey] || (cmd.recent ? 'clock' : 'list'), { size: 15 });
    }
    if (cmd.kind === 'action') return icon('sliders', { size: 15 });
    if (cmd.kind === 'nav') return icon('grid', { size: 15 });
    if (cmd.kind === 'ws') return icon('code', { size: 15 });
    return icon('search', { size: 15 });
}
