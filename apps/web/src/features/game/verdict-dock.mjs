import { el } from '../../core/ui/dom.mjs';
import { tg } from '../../core/i18n/strings/game.mjs';

/**
 * Dockable bottom verdict drawer for System Design game levels.
 * Supports three states:
 * - collapsed: slim header bar, 100% of canvas stays visible
 * - compact (default): non-blocking bottom drawer so crashed nodes stay visible
 * - expanded: taller drawer for deep tick playback and remediation guidance
 */
export function createVerdictDock(resultHost) {
    let collapsed = false;
    let expanded = false;

    const toggleBtn = el('button', {
        type: 'button',
        class: 'cn-game-result-dock-toggle',
        text: tg('game.runSummary.details'),
        'aria-expanded': 'true',
        onclick: () => setCollapsed(!collapsed),
    });

    const sizeBtn = el('button', {
        type: 'button',
        class: 'cn-game-result-dock-size',
        text: tg('game.runSummary.expand'),
        'aria-pressed': 'false',
        onclick: () => {
            if (collapsed) setCollapsed(false);
            setExpanded(!expanded);
        },
    });

    const closeBtn = el('button', {
        type: 'button',
        class: 'cn-game-result-dock-close',
        'aria-label': tg('game.runSummary.close'),
        text: '×',
        onclick: () => setCollapsed(true),
    });

    const actions = el('div', { class: 'cn-game-result-dock-actions' }, [sizeBtn, closeBtn]);
    const bar = el('div', { class: 'cn-game-result-dock-bar' }, [toggleBtn, actions]);
    const root = el('div', {
        class: 'cn-game-result-dock',
        'data-dock-size': 'compact',
        hidden: true,
    }, [bar, resultHost]);

    function setCollapsed(next) {
        collapsed = Boolean(next);
        root.classList.toggle('is-collapsed', collapsed);
        toggleBtn.setAttribute('aria-expanded', String(!collapsed));
    }

    function setExpanded(next) {
        expanded = Boolean(next);
        root.dataset.dockSize = expanded ? 'expanded' : 'compact';
        root.classList.toggle('is-expanded', expanded);
        sizeBtn.setAttribute('aria-pressed', String(expanded));
        sizeBtn.textContent = tg(expanded ? 'game.runSummary.compact' : 'game.runSummary.expand');
    }

    function show() {
        root.hidden = false;
        setCollapsed(false);
        setExpanded(false);
    }

    function hide() {
        root.hidden = true;
    }

    function refresh() {
        toggleBtn.textContent = tg('game.runSummary.details');
        sizeBtn.textContent = tg(expanded ? 'game.runSummary.compact' : 'game.runSummary.expand');
        closeBtn.setAttribute('aria-label', tg('game.runSummary.close'));
    }

    return {
        root,
        toggleBtn,
        closeBtn,
        sizeBtn,
        setCollapsed,
        setExpanded,
        show,
        hide,
        refresh,
    };
}
