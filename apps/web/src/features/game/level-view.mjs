import { el } from '../../core/dom.mjs';
import { api } from '../../core/api.mjs';
import { t, getLocale, LOCALE_EVENT } from '../../core/i18n.mjs';
import { createSysDesignWorkbench } from '../../components/sd-board.mjs';
import { draftKey } from '../../core/state.mjs';
import { hintTierNotice, SOLUTION_HINT_TIER } from '../../domain/progression.mjs';

/**
 * A single campaign level. The board is the shared component, not a copy: the only game-specific
 * parts are the star ladder, the daily-budget line, the rescue loop and the hint panel. Everything
 * a player sees as a result is what the engine recorded, including the numeric crash reason the
 * verdict panel now renders from `preview.nodeLoad`.
 */

const HINT_TIERS = ['nudge', 'diagram', 'solution'];
const TIER_LABELS = {
    nudge: ['Gợi ý nhỏ', 'Nudge'],
    diagram: ['Sơ đồ', 'Diagram'],
    solution: ['Lời giải', 'Solution'],
};

export async function renderGameLevelView(main, levelId) {
    const [problem, map] = await Promise.all([api(`/problems/${levelId}`), api('/game/map')]);
    const level = map.levels.find((entry) => entry.levelId === String(levelId)) || { levelId: String(levelId), stars: 0 };
    const runtime = (problem.runtimes && problem.runtimes[0]) || 'sysdesign_sim';

    const status = el('p', { class: 'cn-game-status', role: 'status', 'aria-live': 'polite' });
    const quota = el('p', { class: 'cn-game-quota-line' });
    const boardHost = el('div', { class: 'cn-game-board' });
    const resultHost = el('div', { class: 'cn-game-result' });

    let profile = null;
    try {
        profile = await api('/game/profile');
    } catch {
        profile = null;
    }

    function paintQuota() {
        if (!profile) {
            quota.textContent = t('Chưa đăng nhập — chỉ xem được đề.', 'Signed out — statements only.');
            return;
        }
        quota.textContent = t(
            `Lượt hôm nay ${profile.runsUsed}/${profile.runLimit} · Chạy lại thiết kế đã chạy hôm nay: miễn phí`,
            `Runs today ${profile.runsUsed}/${profile.runLimit} · Re-running a design from today is free`,
        );
    }
    paintQuota();

    // Same idempotency discipline as the practice workspace: replaying the identical design
    // reuses the key, so a retry cannot reserve a second run of the daily budget.
    let pendingOperation = null;

    function operationKey(purpose, body) {
        const fingerprint = `${purpose}:${JSON.stringify(body)}`;
        if (!pendingOperation || pendingOperation.fingerprint !== fingerprint) {
            pendingOperation = { fingerprint, key: crypto.randomUUID() };
        }
        return pendingOperation.key;
    }

    async function submit(purpose) {
        const topology = workbench.getValue();
        status.textContent = t('Đang chạy mô phỏng…', 'Simulating…');
        try {
            const request = {
                problemId: Number(levelId),
                revisionId: problem.revisionId,
                runtimeId: runtime,
                source: topology,
            };
            const started =
                purpose === 'submit'
                    ? await api('/game/runs', {
                          levelId: Number(levelId),
                          topology,
                          runtimeId: runtime,
                          revisionId: problem.revisionId,
                          idempotencyKey: operationKey('submit', request),
                      })
                    : await api('/runs', { ...request, idempotencyKey: operationKey('run', request) });
            pendingOperation = null;
            const record = await poll(started.recordId || started._id || started.id);
            workbench.renderSimulationResult(resultHost, record);
            level.stars = record?.stars ?? level.stars;
            stars.textContent = `${'★'.repeat(record?.stars ?? 0)}${'☆'.repeat(3 - (record?.stars ?? 0))}`;
            status.textContent =
                record?.verdict === 'AC'
                    ? t('Hệ thống trụ vững.', 'The system held.')
                    : t('Có node gục — xem lý do bên dưới.', 'A node collapsed — see the reason below.');
            profile = await api('/game/profile');
            paintQuota();
        } catch (error) {
            status.textContent =
                error?.code === 'GAME_DAILY_RUN_QUOTA'
                    ? t('Hết lượt chạy hôm nay. Thử lại thiết kế đã chạy trước đó thì miễn phí.', 'Out of runs today. Re-running a design you already ran today stays free.')
                    : error?.code === 'EMAIL_VERIFICATION_REQUIRED'
                      ? t('Xác minh email để chạy level.', 'Verify your email to run levels.')
                      : t('Chạy thất bại.', 'Run failed.');
        }
    }

    async function poll(recordId) {
        for (let attempt = 0; attempt < 60; attempt += 1) {
            const record = await api(`/submissions/${recordId}`);
            if (record?.lifecycle === 'finished') return record;
            await new Promise((resolve) => setTimeout(resolve, 500));
        }
        throw new Error('RUN_TIMEOUT');
    }

    const stars = el('span', { class: 'cn-game-stars', text: `${'★'.repeat(level.stars)}${'☆'.repeat(3 - level.stars)}` });

    const controls = el('div', { class: 'cn-game-controls' }, [
        el('button', {
            type: 'button',
            class: 'cn-button primary',
            'data-action': 'game-run',
            text: t('Chạy', 'Run'),
            onclick: () => submit('run'),
        }),
        el('button', {
            type: 'button',
            class: 'cn-button',
            'data-action': 'game-submit',
            text: t('Nộp bài', 'Submit'),
            onclick: () => submit('submit'),
        }),
    ]);

    const hintButtons = HINT_TIERS.map((tier) =>
        el('button', {
            class: 'cn-game-hint',
            type: 'button',
            text: t(...TIER_LABELS[tier]),
            onclick: async () => {
                const warning = hintTierNotice(tier, 3);
                if (tier === SOLUTION_HINT_TIER && !window.confirm(warning)) return;
                try {
                    await api('/game/hints', { levelId: Number(levelId), tier });
                    status.textContent = warning;
                } catch {
                    status.textContent = t('Chưa thể mở gợi ý này.', 'This hint is not available yet.');
                }
            },
        }),
    );

    const workbench = createSysDesignWorkbench({
        problem,
        getLocale,
        onChange: () => {},
        onRun: () => submit('run'),
        onSubmit: () => submit('submit'),
        storageKey: `game:${levelId}`,
    });
    boardHost.append(workbench.root);

    const node = el('section', { class: 'cn-game cn-game-level', 'aria-label': problem.title }, [
        el('header', { class: 'cn-game-level-head' }, [
            el('h1', { class: 'cn-game-level-title', text: problem.title }),
            stars,
            el('a', { class: 'cn-game-back', href: '/codenavi/game', text: t('← Bản đồ', '← Map') }),
        ]),
        quota,
        status,
        boardHost,
        controls,
        resultHost,
        el('div', { class: 'cn-game-hints' }, hintButtons),
        el('p', {
            class: 'cn-game-note',
            text: t('Giá và sức tải là số của game, không phải bảng giá nhà cung cấp.', 'Prices and capacities are game numbers, not vendor pricing.'),
        }),
    ]);

    const rerender = () => {
        if (!node.isConnected) {
            window.removeEventListener(LOCALE_EVENT, rerender);
            return;
        }
        paintQuota();
    };
    window.addEventListener(LOCALE_EVENT, rerender);

    main.replaceChildren(node);
    return { dispose: () => { workbench.dispose?.(); window.removeEventListener(LOCALE_EVENT, rerender); } };
}
