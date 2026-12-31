import { el, markdown, uid } from '../../core/ui/dom.mjs';
import { readStorageValue, writeStorageValue } from '../../core/state/draft-store.mjs';
import { getLocale, t } from '../../core/i18n/i18n.mjs';
import { tg, tgFor } from '../../core/i18n/strings/game.mjs';
import { CATALOG_BY_TYPE } from '../../domain/sysdesign/catalog.mjs';

export const HINT_TIERS = Object.freeze(['nudge', 'diagram', 'solution']);

/** Pure presentation rule: the authoritative star cap remains in domain/progression. */
export function hintWarning(tier, engineStars = 0) {
    if (tier !== 'solution') return tg('game.hint.free');
    return Number(engineStars) > 1 ? tg('game.hint.solutionCost') : tg('game.hint.solutionFree');
}

function localeOf(locale) {
    return locale === 'en' ? 'en' : 'vi';
}

function localizedText(value, locale) {
    if (typeof value === 'string') return value.trim();
    if (!value || typeof value !== 'object') return '';
    const loc = localeOf(locale);
    return String(value[loc] ?? value.vi ?? value.en ?? '').trim();
}

function summarize(text, maxLength = 420) {
    const value = String(text || '').trim();
    if (value.length <= maxLength) return value;
    const cut = value.slice(0, maxLength);
    const boundary = cut.lastIndexOf(' ');
    return `${(boundary > maxLength * 0.6 ? cut.slice(0, boundary) : cut).trim()}…`;
}

function formatNumber(value, locale) {
    const n = Number(value);
    if (!Number.isFinite(n)) return String(value ?? '');
    try {
        return n.toLocaleString(localeOf(locale) === 'en' ? 'en-US' : 'vi-VN');
    } catch {
        return String(n);
    }
}

function percentOf(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '';
    return String(Math.round(n * 1000) / 10);
}

function money(value, locale) {
    const n = Number(value);
    return Number.isFinite(n) ? `$${formatNumber(n, locale)}` : '—';
}

function componentTitle(type, locale) {
    const entry = CATALOG_BY_TYPE[type];
    if (!entry) return String(type);
    return (localeOf(locale) === 'en' ? entry.title : (entry.viTitle || entry.title)) || String(type);
}

function allowedComponentsGuidance(sd, locale, lines) {
    const allowed = Array.isArray(sd.allowedComponents) ? sd.allowedComponents.filter((type) => typeof type === 'string') : [];
    if (!allowed.length) return;
    lines.push(tgFor(locale, 'game.hint.componentsGuidance'), '');
    for (const type of allowed) lines.push(`- ${componentTitle(type, locale)} (\`${type}\`)`);
    lines.push('');
}

function patternLines(dp, locale, detailed, lines) {
    const phases = dp.phases && typeof dp.phases === 'object' ? Object.entries(dp.phases) : [];
    if (detailed && phases.length) {
        lines.push(`### ${tgFor(locale, 'game.hint.phases')}`, '');
        for (const [key, phase] of phases) {
            if (!phase || typeof phase !== 'object' || phase.hidden === true) continue;
            const title = localizedText(phase.title, locale) || key;
            const description = localizedText(phase.description, locale);
            lines.push(`- **${title}**${description ? ` — ${description}` : ''}`);
        }
        lines.push('');
    } else if (phases.length) {
        lines.push(`### ${tgFor(locale, 'game.hint.phases')}`, '');
        for (const [key, phase] of phases) {
            if (!phase || typeof phase !== 'object' || phase.hidden === true) continue;
            lines.push(`- **${localizedText(phase.title, locale) || key}**`);
        }
        lines.push('');
    } else if (detailed) {
        lines.push(`### ${tgFor(locale, 'game.hint.phases')}`, '', `- ${tgFor(locale, 'game.hint.noPhases')}`, '');
    }

    const steps = Array.isArray(dp.sequenceSteps) ? dp.sequenceSteps : [];
    if (steps.length) {
        lines.push(`### ${tgFor(locale, 'game.hint.sequence')}`, '');
        lines.push(`- ${tgFor(locale, 'game.hint.sequenceCount', { count: steps.length })}`);
        if (detailed) {
            steps.forEach((step, index) => {
                if (!step || typeof step !== 'object') return;
                const no = step.step ?? index + 1;
                const from = String(step.from ?? '?');
                const to = String(step.to ?? '?');
                const message = step.message ? `: \`${String(step.message)}\`` : '';
                lines.push(`- ${no}. \`${from}\` → \`${to}\`${message}`);
            });
        }
        lines.push('');
    }

    const rules = Array.isArray(dp.structuralRules) ? dp.structuralRules : [];
    if (rules.length) {
        lines.push(`### ${tgFor(locale, 'game.hint.patternRules')}`, '');
        for (const rule of rules) {
            if (!rule || typeof rule !== 'object') continue;
            const id = String(rule.id || rule.kind || 'rule');
            const kind = rule.kind ? ` (${rule.kind})` : '';
            lines.push(`- \`${id}\`${kind}`);
        }
        lines.push('');
    } else if (detailed) {
        lines.push(`### ${tgFor(locale, 'game.hint.patternRules')}`, '', `- ${tgFor(locale, 'game.hint.noRules')}`, '');
    }
}

function systemDesignHints(problem, locale) {
    const sd = problem.systemDesign && typeof problem.systemDesign === 'object' ? problem.systemDesign : {};
    const statement = localizedText(problem.statement, locale);
    const briefValue = sd.scenarioBrief;
    const brief = typeof briefValue === 'string'
        ? (localeOf(locale) === 'en' ? briefValue.trim() : '')
        : localizedText(briefValue, locale);
    const summary = summarize(brief || statement) || tgFor(locale, 'game.hint.noStatement');

    const nudge = [`## ${tgFor(locale, 'game.hint.nudgeHeading')}`, '', summary, ''];
    allowedComponentsGuidance(sd, locale, nudge);

    const diagram = [`## ${tgFor(locale, 'game.hint.diagramHeading')}`, ''];
    const allowed = Array.isArray(sd.allowedComponents) ? sd.allowedComponents.filter((type) => typeof type === 'string') : [];
    if (allowed.length) {
        diagram.push(`### ${tgFor(locale, 'game.hint.allowedComponents')}`, '');
        diagram.push(`| ${tgFor(locale, 'game.hint.colComponent')} | ${tgFor(locale, 'game.hint.colId')} |`);
        diagram.push('| --- | --- |');
        for (const type of allowed) diagram.push(`| ${componentTitle(type, locale)} | \`${type}\` |`);
        diagram.push('');
    }

    diagram.push(`### ${tgFor(locale, 'game.hint.publicWaves')}`, '');
    const waves = Array.isArray(sd.publicWaves)
        ? sd.publicWaves.filter((wave) => wave && typeof wave === 'object' && wave.visibility !== 'hidden')
        : [];
    if (!waves.length) {
        diagram.push(`- ${tgFor(locale, 'game.hint.noWaves')}`, '');
    } else {
        for (const wave of waves) {
            const title = String(wave.title || wave.id || tgFor(locale, 'game.hint.publicWaves'));
            const parts = [];
            if (Number.isFinite(Number(wave.rps))) parts.push(`${formatNumber(wave.rps, locale)} RPS`);
            if (wave.readRatio != null && Number.isFinite(Number(wave.readRatio))) {
                parts.push(tgFor(locale, 'game.hint.waveRead', { pct: percentOf(wave.readRatio) }));
            }
            if (wave.staticRatio != null && Number.isFinite(Number(wave.staticRatio))) {
                parts.push(tgFor(locale, 'game.hint.waveStatic', { pct: percentOf(wave.staticRatio) }));
            }
            if (wave.aiRatio != null && Number.isFinite(Number(wave.aiRatio))) {
                parts.push(tgFor(locale, 'game.hint.waveAi', { pct: percentOf(wave.aiRatio) }));
            }
            if (wave.botRatio != null && Number.isFinite(Number(wave.botRatio))) {
                parts.push(tgFor(locale, 'game.hint.waveBot', { pct: percentOf(wave.botRatio) }));
            }
            if (wave.avgTokensPerReq != null && Number.isFinite(Number(wave.avgTokensPerReq))) {
                parts.push(tgFor(locale, 'game.hint.waveTokens', { tokens: formatNumber(wave.avgTokensPerReq, locale) }));
            }
            diagram.push(`- **${title}**${parts.length ? `: ${parts.join(' · ')}` : ''}`);
        }
        diagram.push('');
    }

    const sla = sd.sla && typeof sd.sla === 'object' ? sd.sla : {};
    diagram.push(`### ${tgFor(locale, 'game.hint.slaBudget')}`, '');
    const slaFields = [sla.maxP95Ms, sla.maxP99Ms, sla.maxErrorRate, sla.minAvailability];
    if (slaFields.some((value) => value != null && Number.isFinite(Number(value)))) {
        diagram.push(`- ${tgFor(locale, 'game.hint.slaLine', {
            p95: sla.maxP95Ms != null ? formatNumber(sla.maxP95Ms, locale) : '—',
            p99: sla.maxP99Ms != null ? formatNumber(sla.maxP99Ms, locale) : '—',
            error: sla.maxErrorRate != null ? percentOf(sla.maxErrorRate) : '—',
            availability: sla.minAvailability != null ? percentOf(sla.minAvailability) : '—',
        })}`);
    }
    const budgets = [sla.hardBudgetUsd, sla.silverBudgetUsd, sla.goldBudgetUsd];
    if (budgets.some((value) => value != null && Number.isFinite(Number(value)))) {
        diagram.push(`- ${tgFor(locale, 'game.hint.budgetLine', {
            hard: money(sla.hardBudgetUsd, locale),
            silver: money(sla.silverBudgetUsd, locale),
            gold: money(sla.goldBudgetUsd, locale),
        })}`);
    }
    diagram.push('');

    return {
        nudge: nudge.join('\n').trim(),
        diagram: diagram.join('\n').trim(),
    };
}

function designPatternHints(problem, locale) {
    const dp = problem.designPattern && typeof problem.designPattern === 'object' ? problem.designPattern : {};
    const summary = summarize(localizedText(problem.statement, locale)) || tgFor(locale, 'game.hint.noStatement');
    const nudge = [`## ${tgFor(locale, 'game.hint.nudgeHeading')}`, '', summary, '', tgFor(locale, 'game.hint.patternGuidance'), ''];
    patternLines(dp, locale, false, nudge);
    const diagram = [`## ${tgFor(locale, 'game.hint.diagramHeading')}`, ''];
    patternLines(dp, locale, true, diagram);
    return {
        nudge: nudge.join('\n').trim(),
        diagram: diagram.join('\n').trim(),
    };
}

/**
 * Pure derivation of the three hint-tier markdown bodies from a fetched problem
 * detail. Kept independent of DOM and network so it can be unit tested directly.
 */
export function buildHintContent(problem, locale = getLocale()) {
    const source = problem && typeof problem === 'object' ? problem : {};
    const hints = source.mode === 'design_pattern'
        ? designPatternHints(source, locale)
        : systemDesignHints(source, locale);
    const editorial = localizedText(source.editorial, locale);
    let solution = editorial;
    if (!solution) {
        const statement = localizedText(source.statement, locale);
        const unavailable = tgFor(locale, 'game.hint.solutionUnavailable');
        solution = statement ? `${unavailable}\n\n${statement}` : unavailable;
    }
    return { ...hints, solution };
}

/**
 * Hint presentation adapter. It owns no progression authority: `onOpen` is the
 * only write path and the parent supplies the server-returned tiers.
 */
export function createHintPanel({ initialTiers = [], engineStars = 0, onOpen, onError, onChange, hints = {}, storageKey } = {}) {
    const initialOpened = Array.isArray(initialTiers)
        ? initialTiers.filter((tier) => HINT_TIERS.includes(tier))
        : [];
    let opened = new Set(initialOpened);
    const resolvedStorageKey = storageKey
        ?? (() => {
            try {
                return typeof location !== 'undefined' && location.pathname
                    ? `codenavi:game:hints:${location.pathname}`
                    : null;
            } catch {
                return null;
            }
        })();
    const readExpanded = () => {
        try {
            if (!resolvedStorageKey) return null;
            const raw = readStorageValue(resolvedStorageKey);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed)) return null;
            return new Set(parsed.filter((tier) => opened.has(tier) && HINT_TIERS.includes(tier)));
        } catch {
            return null;
        }
    };
    let expanded = readExpanded() ?? new Set(initialOpened);
    const persistExpanded = () => {
        if (resolvedStorageKey) writeStorageValue(resolvedStorageKey, JSON.stringify([...expanded]));
    };
    let stars = Number.isSafeInteger(engineStars) ? engineStars : 0;
    let pending = false;
    let loadingTier = null;
    let errorTier = null;
    let disposed = false;
    let warningTier = opened.has('solution') ? 'solution' : null;
    let warningError = '';
    let content = hints && typeof hints === 'object' ? { ...hints } : {};
    const copyFeedback = new Map();
    const copyTimers = new Map();

    const panelId = uid('cn-hint');
    const titleId = `${panelId}-title`;
    const warning = el('p', {
        class: 'cn-game-hint-warning',
        'data-testid': 'hint-cap-warning',
        role: 'status',
        'aria-live': 'polite',
    });
    const list = el('div', { class: 'cn-game-hint-list' });
    const panels = el('div', { class: 'cn-game-hint-panels' });
    const buttons = new Map();
    const regions = new Map();

    const titleNode = el('h2', { class: 'cn-game-hints-title', id: titleId, text: tg('game.hintsTitle') });
    const subtitleNode = el('p', { class: 'cn-game-hints-subtitle', text: tg('game.hintsSubtitle') });
    const progressCount = el('span', { class: 'cn-game-hints-count', text: '0/3' });
    const progressFill = el('span', { class: 'cn-game-hints-bar-fill' });
    const progressBar = el('span', {
        class: 'cn-game-hints-bar',
        role: 'progressbar',
        'aria-valuemin': '0',
        'aria-valuemax': String(HINT_TIERS.length),
        'aria-valuenow': '0',
    }, [progressFill]);
    const progress = el('div', { class: 'cn-game-hints-progress' }, [progressCount, progressBar]);
    const root = el('section', { class: 'cn-game-hints', id: 'cn-game-hints', 'aria-labelledby': titleId }, [
        el('div', { class: 'cn-game-hints-head' }, [
            el('div', { class: 'cn-game-hints-heading' }, [titleNode, subtitleNode]),
            progress,
        ]),
        list,
        warning,
        panels,
    ]);

    function copyHintText(tier) {
        const text = typeof content[tier] === 'string' ? content[tier].trim() : '';
        if (!text) return;
        const flash = (message) => {
            copyFeedback.set(tier, message);
            paint();
            clearTimeout(copyTimers.get(tier));
            copyTimers.set(tier, setTimeout(() => {
                copyFeedback.delete(tier);
                copyTimers.delete(tier);
                if (!disposed) paint();
            }, 1800));
        };
        const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : null;
        if (!clipboard || typeof clipboard.writeText !== 'function') {
            flash(t('Không thể sao chép', 'Copy failed'));
            return;
        }
        clipboard.writeText(text).then(
            () => flash(t('Đã sao chép', 'Copied')),
            () => flash(t('Không thể sao chép', 'Copy failed')),
        );
    }

    function nextTierLabel(tier) {
        if (tier === 'diagram') return t('Mở sơ đồ →', 'Open diagram →');
        if (tier === 'solution') return t('Mở lời giải (tối đa 1★) →', 'Open solution (max 1★) →');
        return t('Mở gợi ý tiếp theo →', 'Open next hint →');
    }

    function paintRegion(tier, region) {
        const isExpanded = expanded.has(tier);
        region.hidden = !isExpanded;
        if (!isExpanded) {
            region.replaceChildren();
            return;
        }
        if (loadingTier === tier) {
            region.replaceChildren(el('p', {
                class: 'cn-game-hint-state is-loading',
                role: 'status',
                'aria-live': 'polite',
                text: tg('game.hint.loading'),
            }));
            return;
        }
        if (errorTier === tier) {
            region.replaceChildren(el('p', {
                class: 'cn-game-hint-state is-error',
                role: 'alert',
                text: tg('game.hint.openError'),
            }));
            return;
        }
        const text = typeof content[tier] === 'string' ? content[tier].trim() : '';
        if (!text) {
            region.replaceChildren(el('p', {
                class: 'cn-game-hint-state',
                text: tg('game.hint.unavailable'),
            }));
            return;
        }
        const body = markdown(text);
        body.classList.add('cn-game-hint-markdown');
        const actions = el('div', { class: 'cn-game-hint-actions' });
        const copyButton = el('button', {
            type: 'button',
            class: 'cn-button small cn-game-hint-copy-btn',
            text: copyFeedback.get(tier) || t('Sao chép gợi ý', 'Copy hint'),
            onclick: () => copyHintText(tier),
        });
        actions.append(copyButton);
        const nextIndex = HINT_TIERS.indexOf(tier) + 1;
        const nextTier = HINT_TIERS[nextIndex];
        if (nextTier) {
            actions.append(el('button', {
                type: 'button',
                class: `cn-button small cn-game-hint-next${nextTier === 'solution' ? '' : ' primary'}`,
                text: nextTierLabel(nextTier),
                onclick: () => activate(nextTier, { fromNext: true }),
            }));
        }
        region.replaceChildren(body, actions);
    }

    function paint() {
        if (disposed) return;
        titleNode.textContent = tg('game.hintsTitle');
        subtitleNode.textContent = tg('game.hintsSubtitle');
        const inlineErrorVisible = Boolean(errorTier && expanded.has(errorTier));
        const bannerError = inlineErrorVisible ? '' : warningError;
        warning.textContent = bannerError || (warningTier ? hintWarning(warningTier, stars) : '');
        warning.classList.toggle('is-info', !bannerError && warningTier !== null && warningTier !== 'solution');
        const openedCount = [...opened].filter((tier) => HINT_TIERS.includes(tier)).length;
        const percent = Math.round((openedCount / HINT_TIERS.length) * 100);
        progressCount.textContent = `${openedCount}/${HINT_TIERS.length}`;
        progressBar.setAttribute('aria-valuenow', String(openedCount));
        progressBar.setAttribute('aria-label', t('Tiến độ mở gợi ý', 'Hint progress'));
        progressFill.style.width = `${percent}%`;
        for (const tier of HINT_TIERS) {
            const button = buttons.get(tier);
            const region = regions.get(tier);
            if (!button) continue;
            const isOpen = opened.has(tier);
            const isExpanded = expanded.has(tier);
            const isLoading = loadingTier === tier;
            button.setAttribute('aria-pressed', String(isOpen));
            button.setAttribute('aria-expanded', String(isExpanded));
            button.disabled = pending;
            if (isLoading) button.setAttribute('aria-busy', 'true');
            else button.removeAttribute('aria-busy');
            button.querySelector('.cn-game-hint-title').textContent = tg(`game.hint.${tier}`);
            button.querySelector('.cn-game-hint-meta').textContent = isLoading
                ? tg('game.hint.loading')
                : isOpen
                  ? tg('game.hint.opened')
                  : tg('game.hint.available');
            const cost = button.querySelector('.cn-game-hint-cost');
            if (cost) {
                cost.textContent = tier === 'solution'
                    ? t('Tối đa 1★', 'Max 1★')
                    : t('Miễn phí', 'Free');
                cost.classList.toggle('is-cost', tier === 'solution');
                cost.classList.toggle('is-free', tier !== 'solution');
            }
            if (region) paintRegion(tier, region);
        }
    }

    async function activate(tier, { fromNext = false } = {}) {
        if (disposed || pending || !HINT_TIERS.includes(tier)) return;
        if (opened.has(tier)) {
            if (fromNext) expanded.add(tier);
            else if (expanded.has(tier)) expanded.delete(tier);
            else expanded.add(tier);
            persistExpanded();
            paint();
            onChange?.({ opened: [...opened], expanded: [...expanded] });
            if (fromNext) {
                const region = regions.get(tier);
                region?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
                region?.focus?.({ preventScroll: true });
            }
            return;
        }
        warningTier = tier;
        warningError = '';
        paint();
        // The older solution confirmation is retained for compatibility. The
        // warning is also visible in the DOM before this native confirmation.
        if (tier === 'solution' && typeof window !== 'undefined' && typeof window.confirm === 'function') {
            if (!window.confirm(tg('game.hint.confirm'))) return;
        }
        pending = true;
        loadingTier = tier;
        errorTier = null;
        expanded.add(tier);
        paint();
        try {
            const result = await onOpen?.(tier);
            if (disposed) return;
            const nextTiers = Array.isArray(result?.tiers) ? result.tiers : [...opened, tier];
            opened = new Set(nextTiers.filter((entry) => HINT_TIERS.includes(entry)));
            expanded.add(tier);
            persistExpanded();
            warningTier = tier;
            warningError = '';
            onChange?.({ opened: [...opened], expanded: [...expanded] });
        } catch (error) {
            if (disposed) return;
            warningError = tg('game.hint.openError');
            warningTier = null;
            errorTier = tier;
            onError?.(error);
        } finally {
            loadingTier = null;
            pending = false;
            if (!disposed) {
                paint();
                if (fromNext && !errorTier) {
                    const region = regions.get(tier);
                    region?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
                    region?.focus?.({ preventScroll: true });
                }
            }
        }
    }

    for (const tier of HINT_TIERS) {
        const buttonId = `${panelId}-${tier}-button`;
        const contentId = `${panelId}-${tier}-content`;
        const button = el('button', {
            id: buttonId,
            class: 'cn-game-hint',
            type: 'button',
            'data-tier': tier,
            'data-testid': `hint-tier-${tier}`,
            'aria-pressed': 'false',
            'aria-expanded': 'false',
            'aria-controls': contentId,
            onclick: () => activate(tier),
        }, [
            el('span', { class: 'cn-game-hint-step', 'aria-hidden': 'true', text: String(HINT_TIERS.indexOf(tier) + 1) }),
            el('span', { class: 'cn-game-hint-copy' }, [
                el('span', { class: 'cn-game-hint-top' }, [
                    el('span', { class: 'cn-game-hint-title', text: tg(`game.hint.${tier}`) }),
                    el('span', {
                        class: `cn-game-hint-cost ${tier === 'solution' ? 'is-cost' : 'is-free'}`,
                        text: tier === 'solution' ? t('Tối đa 1★', 'Max 1★') : t('Miễn phí', 'Free'),
                    }),
                ]),
                el('span', { class: 'cn-game-hint-meta', text: tg('game.hint.available') }),
            ]),
            el('span', { class: 'cn-game-hint-chevron', 'aria-hidden': 'true', text: '▸' }),
        ]);
        button.addEventListener('keydown', (event) => {
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const current = HINT_TIERS.indexOf(tier);
            let target = current;
            if (event.key === 'ArrowDown') target = (current + 1) % HINT_TIERS.length;
            else if (event.key === 'ArrowUp') target = (current - 1 + HINT_TIERS.length) % HINT_TIERS.length;
            else if (event.key === 'Home') target = 0;
            else target = HINT_TIERS.length - 1;
            buttons.get(HINT_TIERS[target])?.focus();
        });
        const region = el('div', {
            id: contentId,
            class: 'cn-game-hint-content',
            role: 'region',
            'aria-labelledby': buttonId,
            tabindex: '-1',
            hidden: true,
        });
        buttons.set(tier, button);
        regions.set(tier, region);
        list.append(button);
        panels.append(region);
    }
    paint();

    return {
        root,
        refresh: paint,
        setEngineStars(next) {
            stars = Number.isSafeInteger(next) ? next : 0;
            paint();
        },
        setHints(next) {
            content = next && typeof next === 'object' ? { ...next } : {};
            paint();
        },
        getOpenedTiers: () => [...opened],
        collapseAll() {
            if (!expanded.size) return false;
            expanded = new Set();
            persistExpanded();
            paint();
            onChange?.({ opened: [...opened], expanded: [] });
            return true;
        },
        dispose() {
            disposed = true;
            for (const timer of copyTimers.values()) clearTimeout(timer);
            copyTimers.clear();
            copyFeedback.clear();
            opened = new Set();
            expanded = new Set();
        },
    };
}
