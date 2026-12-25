import { el } from '../../core/ui/dom.mjs';
import { tg } from '../../core/i18n/strings/game.mjs';

export const HINT_TIERS = Object.freeze(['nudge', 'diagram', 'solution']);

/** Pure presentation rule: the authoritative star cap remains in domain/progression. */
export function hintWarning(tier, engineStars = 0) {
    if (tier !== 'solution') return tg('game.hint.free');
    return Number(engineStars) > 1 ? tg('game.hint.solutionCost') : tg('game.hint.solutionFree');
}

/**
 * Hint presentation adapter. It owns no progression authority: `onOpen` is the
 * only write path and the parent supplies the server-returned tiers.
 */
export function createHintPanel({ initialTiers = [], engineStars = 0, onOpen, onError } = {}) {
    let opened = new Set(Array.isArray(initialTiers) ? initialTiers : []);
    let stars = Number.isSafeInteger(engineStars) ? engineStars : 0;
    let pending = false;
    let disposed = false;
    let warningText = '';

    const warning = el('p', {
        class: 'cn-game-hint-warning',
        'data-testid': 'hint-cap-warning',
        role: 'status',
        'aria-live': 'polite',
    });
    const list = el('div', { class: 'cn-game-hint-list' });
    const buttons = new Map();

    const root = el('section', { class: 'cn-game-hints', 'aria-labelledby': 'cn-game-hints-title' }, [
        el('div', { class: 'cn-game-hints-head' }, [
            el('div', {}, [
                el('h2', { class: 'cn-game-hints-title', id: 'cn-game-hints-title', text: tg('game.hintsTitle') }),
                el('p', { class: 'cn-game-hints-subtitle', text: tg('game.hintsSubtitle') }),
            ]),
        ]),
        list,
        warning,
    ]);

    function paint() {
        if (disposed) return;
        root.querySelector('.cn-game-hints-title').textContent = tg('game.hintsTitle');
        root.querySelector('.cn-game-hints-subtitle').textContent = tg('game.hintsSubtitle');
        warning.textContent = warningText;
        for (const tier of HINT_TIERS) {
            const button = buttons.get(tier);
            if (!button) continue;
            const isOpen = opened.has(tier);
            button.setAttribute('aria-pressed', String(isOpen));
            button.disabled = pending;
            button.querySelector('.cn-game-hint-title').textContent = tg(`game.hint.${tier}`);
            button.querySelector('.cn-game-hint-meta').textContent = isOpen
                ? tg('game.hint.opened')
                : tg('game.hint.available');
        }
    }

    async function open(tier) {
        if (disposed || pending || !HINT_TIERS.includes(tier)) return;
        warningText = hintWarning(tier, stars);
        paint();
        // The older solution confirmation is retained for compatibility. The
        // warning is also visible in the DOM before this native confirmation.
        if (tier === 'solution' && opened.has(tier)) return;
        if (tier === 'solution' && typeof window !== 'undefined' && typeof window.confirm === 'function') {
            if (!window.confirm(tg('game.hint.confirm'))) return;
        }
        if (opened.has(tier)) return;
        pending = true;
        paint();
        try {
            const result = await onOpen?.(tier);
            if (disposed) return;
            const nextTiers = Array.isArray(result?.tiers) ? result.tiers : [...opened, tier];
            opened = new Set(nextTiers);
            warningText = hintWarning(tier, stars);
        } catch (error) {
            if (disposed) return;
            warningText = tg('game.hint.openError');
            onError?.(error);
        } finally {
            pending = false;
            paint();
        }
    }

    for (const tier of HINT_TIERS) {
        const button = el('button', {
            class: 'cn-game-hint',
            type: 'button',
            'data-tier': tier,
            'data-testid': `hint-tier-${tier}`,
            'aria-pressed': 'false',
            onclick: () => open(tier),
        }, [
            el('span', { class: 'cn-game-hint-copy' }, [
                el('span', { class: 'cn-game-hint-title', text: tg(`game.hint.${tier}`) }),
                el('span', { class: 'cn-game-hint-meta', text: tg('game.hint.available') }),
            ]),
        ]);
        buttons.set(tier, button);
        list.append(button);
    }
    paint();

    return {
        root,
        refresh: paint,
        setEngineStars(next) {
            stars = Number.isSafeInteger(next) ? next : 0;
            paint();
        },
        getOpenedTiers: () => [...opened],
        dispose() {
            disposed = true;
            opened = new Set();
        },
    };
}
