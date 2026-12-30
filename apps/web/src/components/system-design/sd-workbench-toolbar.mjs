/**
 * System Design workbench toolbar, JSON editor drawer, and mobile phone sheets.
 * Split from ./workbench.mjs (P10 / OVL-07).
 */
import { stringifyJson } from '../../core/state/state.mjs';
import { el } from '../../core/ui/dom.mjs';
import { icon } from '../../core/ui/icons.mjs';
import { CATALOG_BY_TYPE } from '../../domain/sysdesign/catalog.mjs';
import { EDGE_KINDS, EDGE_KIND_META } from '../../domain/sysdesign/labels.mjs';
import { edgeKeyOf, nodeMonthlyCost } from '../../domain/sysdesign/topology.mjs';
import { createPhoneSheet } from './phone-sheet.mjs';
import { renderGuidePopoverContent } from './sd-workbench-rag.mjs';

export function createWorkbenchToolbar({
    t,
    isGameLayout,
    getTopology,
    getActiveWireKind,
    setActiveWireKind,
    onToolModeChange,
    onUndo,
    onRedo,
    onAutoLayout,
    onResetStarter,
    onApplyRawJson,
    onRenderCanvas,
}) {
    let jsonOpen = false;
    let guideOpen = false;

    const jsonEditor = el('textarea', {
        class: 'cn-sd-json-area',
        spellcheck: false,
        'aria-label': t('Topology JSON', 'Topology JSON'),
        'aria-describedby': 'cn-sd-json-err',
    });
    const jsonError = el('p', { class: 'cn-sd-json-err', hidden: true, role: 'alert', id: 'cn-sd-json-err' });
    const jsonApplyBtn = el('button', {
        type: 'button',
        class: 'cn-button small primary',
        text: t('Áp dụng JSON', 'Apply JSON'),
        onclick: () => onApplyRawJson(jsonEditor.value),
    });
    const jsonWrap = el('div', { class: 'cn-sd-json-wrap', hidden: true }, [
        jsonEditor,
        el('div', { class: 'cn-sd-json-actions' }, [jsonApplyBtn, jsonError]),
    ]);

    const selectToolBtn = el('button', {
        type: 'button',
        class: 'cn-sd-tool-btn active',
        'data-tool': 'select',
        'aria-pressed': 'true',
        text: t('↖ Chọn', '↖ Select'),
        onclick: () => onToolModeChange('select'),
    });
    const wireToolBtn = el('button', {
        type: 'button',
        class: 'cn-sd-tool-btn',
        'data-tool': 'wire',
        'aria-pressed': 'false',
        text: t('⟿ Nối dây', '⟿ Wire'),
        onclick: () => onToolModeChange('wire'),
    });
    const toolGroup = el('div', {
        class: 'cn-sd-tool-group',
        role: 'group',
        'aria-label': t('Công cụ vẽ sơ đồ', 'Canvas tool'),
    }, [selectToolBtn, wireToolBtn]);

    const wireKindSelect = el('select', {
        class: 'cn-select cn-sd-wire-select',
        'data-action': 'wire-kind',
        'aria-label': t('Loại đường dây', 'Wire type'),
        onchange: (ev) => {
            setActiveWireKind(ev.target.value);
            onRenderCanvas();
        },
    });
    function populateWireKindOptions() {
        const activeWireKind = getActiveWireKind();
        wireKindSelect.replaceChildren(
            el('option', { value: 'auto', text: t('Dây: Tự động', 'Wire: Auto'), selected: activeWireKind === 'auto' }),
            ...EDGE_KINDS.map((k) => {
                const m = EDGE_KIND_META[k];
                const label = t(m.vi, m.en);
                const text = label.toLowerCase().includes(m.shortEn.toLowerCase()) ? label : `${label} (${m.shortEn})`;
                return el('option', { value: k, text, selected: activeWireKind === k });
            }),
        );
    }
    populateWireKindOptions();
    const wirePicker = el('div', { class: 'cn-sd-wire-picker' }, [wireKindSelect]);

    const undoBtn = el('button', {
        type: 'button',
        class: 'cn-button small',
        'data-action': 'undo',
        text: '↶',
        disabled: true,
        title: t('Hoàn tác (Ctrl+Z)', 'Undo (Ctrl+Z)'),
        'aria-label': t('Hoàn tác (Ctrl+Z)', 'Undo (Ctrl+Z)'),
        onclick: onUndo,
    });
    const redoBtn = el('button', {
        type: 'button',
        class: 'cn-button small',
        'data-action': 'redo',
        text: '↷',
        disabled: true,
        title: t('Làm lại (Ctrl+Y)', 'Redo (Ctrl+Y)'),
        'aria-label': t('Làm lại (Ctrl+Y)', 'Redo (Ctrl+Y)'),
        onclick: onRedo,
    });
    const autoLayoutBtn = el('button', {
        type: 'button',
        class: 'cn-button small',
        'aria-label': t('Sắp xếp tự động', 'Auto layout'),
        title: t('Sắp xếp tự động các khối trên sơ đồ', 'Auto-arrange blocks on the canvas'),
        text: isGameLayout ? t('Sắp xếp', 'Layout') : t('Sắp xếp tự động', 'Auto layout'),
        onclick: onAutoLayout,
    });
    const resetStarterBtn = el('button', {
        type: 'button',
        class: 'cn-button small',
        'aria-label': t('Khôi phục mẫu đầu', 'Reset starter'),
        title: t('Khôi phục sơ đồ mẫu ban đầu', 'Reset to starter topology'),
        text: isGameLayout ? t('Mẫu đầu', 'Reset') : t('Khôi phục mẫu đầu', 'Reset starter'),
        onclick: onResetStarter,
    });
    const jsonToggleBtn = el('button', {
        type: 'button',
        class: 'cn-button small',
        'data-action': 'toggle-json',
        text: isGameLayout ? 'JSON' : t('Xem Topology JSON', 'View Topology JSON'),
        'aria-label': t('Xem Topology JSON', 'View Topology JSON'),
        title: t('Mở khung JSON để chỉnh topology bằng bàn phím', 'Open the JSON editor to edit the topology by keyboard'),
        onclick: () => {
            jsonOpen = !jsonOpen;
            jsonWrap.hidden = !jsonOpen;
            if (jsonOpen) jsonEditor.value = stringifyJson(getTopology(), 2);
        },
    });
    const guidePopover = el('div', {
        class: 'cn-sd-guide-popover',
        role: 'region',
        'aria-label': t('Hướng dẫn nhanh & phím tắt', 'Quick guide & shortcuts'),
        hidden: true,
    });
    const closeGuide = () => {
        guideOpen = false;
        guidePopover.hidden = true;
        guideBtn.setAttribute('aria-expanded', 'false');
    };
    const renderGuide = () => renderGuidePopoverContent({ guidePopover, isGameLayout, t, onClose: closeGuide });
    const guideBtn = el('button', {
        type: 'button',
        class: 'cn-button small cn-sd-guide-btn',
        'data-action': 'toggle-guide',
        'aria-expanded': 'false',
        'aria-label': t('Hướng dẫn & phím tắt', 'Guide & shortcuts'),
        title: t('Hướng dẫn nhanh & phím tắt', 'Quick guide & shortcuts'),
        text: '?',
        onclick: () => {
            guideOpen = !guideOpen;
            if (guideOpen) renderGuide();
            guidePopover.hidden = !guideOpen;
            guideBtn.setAttribute('aria-expanded', String(guideOpen));
        },
    });

    const canvasToolbar = el('div', { class: 'cn-sd-toolbar' }, [
        toolGroup,
        wirePicker,
        el('div', { class: 'cn-sd-history-group' }, [undoBtn, redoBtn]),
        autoLayoutBtn,
        resetStarterBtn,
        jsonToggleBtn,
        isGameLayout ? guideBtn : null,
    ].filter(Boolean));

    return {
        canvasToolbar,
        jsonEditor,
        jsonWrap,
        guidePopover,
        setToolButtons(mode) {
            selectToolBtn.classList.toggle('active', mode === 'select');
            selectToolBtn.setAttribute('aria-pressed', String(mode === 'select'));
            wireToolBtn.classList.toggle('active', mode === 'wire');
            wireToolBtn.setAttribute('aria-pressed', String(mode === 'wire'));
        },
        syncHistoryButtons(undoLen, redoLen) {
            undoBtn.disabled = undoLen === 0;
            redoBtn.disabled = redoLen === 0;
        },
        syncJsonValue() {
            if (jsonOpen) jsonEditor.value = stringifyJson(getTopology(), 2);
        },
        showJsonError(message) {
            jsonError.hidden = false;
            jsonError.textContent = message;
            jsonEditor.setAttribute('aria-invalid', 'true');
        },
        clearJsonError() {
            jsonError.hidden = true;
            jsonEditor.removeAttribute('aria-invalid');
        },
        refreshLabels() {
            selectToolBtn.textContent = t('↖ Chọn', '↖ Select');
            wireToolBtn.textContent = t('⟿ Nối dây', '⟿ Wire');
            toolGroup.setAttribute('aria-label', t('Công cụ vẽ sơ đồ', 'Canvas tool'));
            wireKindSelect.setAttribute('aria-label', t('Loại đường dây', 'Wire type'));
            populateWireKindOptions();
            undoBtn.title = t('Hoàn tác (Ctrl+Z)', 'Undo (Ctrl+Z)');
            undoBtn.setAttribute('aria-label', t('Hoàn tác (Ctrl+Z)', 'Undo (Ctrl+Z)'));
            redoBtn.title = t('Làm lại (Ctrl+Y)', 'Redo (Ctrl+Y)');
            redoBtn.setAttribute('aria-label', t('Làm lại (Ctrl+Y)', 'Redo (Ctrl+Y)'));
            autoLayoutBtn.textContent = isGameLayout ? t('Sắp xếp', 'Layout') : t('Sắp xếp tự động', 'Auto layout');
            autoLayoutBtn.setAttribute('aria-label', t('Sắp xếp tự động', 'Auto layout'));
            resetStarterBtn.textContent = isGameLayout ? t('Mẫu đầu', 'Reset') : t('Khôi phục mẫu đầu', 'Reset starter');
            resetStarterBtn.setAttribute('aria-label', t('Khôi phục mẫu đầu', 'Reset starter'));
            jsonToggleBtn.textContent = isGameLayout ? 'JSON' : t('Xem Topology JSON', 'View Topology JSON');
            jsonToggleBtn.setAttribute('aria-label', t('Xem Topology JSON', 'View Topology JSON'));
            jsonToggleBtn.title = t('Mở khung JSON để chỉnh topology bằng bàn phím', 'Open the JSON editor to edit the topology by keyboard');
            guideBtn.setAttribute('aria-label', t('Hướng dẫn & phím tắt', 'Guide & shortcuts'));
            guideBtn.title = t('Hướng dẫn nhanh & phím tắt', 'Quick guide & shortcuts');
            if (guideOpen) renderGuide();
            jsonEditor.setAttribute('aria-label', t('Topology JSON', 'Topology JSON'));
            jsonApplyBtn.textContent = t('Áp dụng JSON', 'Apply JSON');
        },
    };
}

export function createWorkbenchPhoneSheets({
    isGameLayout,
    isPhoneLayout,
    phoneQuery,
    t,
    rightRail,
    getPaletteSection,
    inspector,
    getTopology,
    getSelectedNodeId,
    getSelectedEdgeKey,
    onPhonePanelChange,
}) {
    let phonePanel = null;
    let paletteSheet = null;
    let inspectorSheet = null;
    let phoneSheets = null;
    let phoneSelectedBtn = null;
    let phoneSelectedName = null;
    let phoneSelectedMeta = null;

    function syncPhoneTriggers() {
        if (phoneSelectedBtn) phoneSelectedBtn.setAttribute('aria-expanded', String(phonePanel === 'inspector'));
        onPhonePanelChange?.(phonePanel);
    }

    function syncPhoneSelected() {
        if (!isGameLayout || !phoneSelectedBtn) return;
        const topology = getTopology();
        const selectedEdgeKey = getSelectedEdgeKey();
        const selectedNodeId = getSelectedNodeId();
        let name = '';
        let meta = '';
        if (selectedEdgeKey) {
            const edge = topology.edges.find((e) => edgeKeyOf(e) === selectedEdgeKey);
            if (edge) {
                name = `${edge.from} → ${edge.to}`;
                meta = t('Đường dây', 'Wire');
            }
        } else if (selectedNodeId) {
            const node = topology.nodes.find((n) => n.id === selectedNodeId);
            if (node) {
                const def = CATALOG_BY_TYPE[node.type];
                name = def ? t(def.viTitle, def.title) : node.id;
                const cost = nodeMonthlyCost(node);
                meta = cost > 0 ? `$${cost}/${t('tháng', 'mo')}` : t('Miễn phí', 'Free');
            }
        }
        if (!name) {
            phoneSelectedBtn.hidden = true;
            return;
        }
        phoneSelectedName.textContent = name;
        phoneSelectedMeta.textContent = meta;
        phoneSelectedBtn.setAttribute('aria-label', `${name} — ${meta}, ${t('mở cấu hình', 'open settings')}`);
        phoneSelectedBtn.hidden = false;
    }

    function openPhonePanel(panel, { opener = null } = {}) {
        if (!isGameLayout || !isPhoneLayout() || (panel !== 'palette' && panel !== 'inspector')) return false;
        if (phonePanel === panel) return true;
        if (phonePanel === 'palette') paletteSheet.close({ restoreFocus: false });
        if (phonePanel === 'inspector') inspectorSheet.close({ restoreFocus: false });
        const paletteSection = getPaletteSection();
        if (panel === 'palette') {
            phonePanel = 'palette';
            paletteSheet.body.replaceChildren(paletteSection);
            paletteSheet.body.scrollTop = 0;
            syncPhoneTriggers();
            paletteSheet.open({
                opener: opener || paletteSection.querySelector('.cn-sd-palette-search') || null,
                focus: paletteSection.querySelector('.cn-sd-palette-search'),
            });
        } else {
            phonePanel = 'inspector';
            inspectorSheet.body.replaceChildren(inspector);
            inspectorSheet.body.scrollTop = 0;
            syncPhoneTriggers();
            inspectorSheet.open({ opener: opener || phoneSelectedBtn, focus: inspectorSheet.dialog });
        }
        return true;
    }

    function closePhonePanel(options = {}) {
        if (!isGameLayout || !phonePanel) return false;
        if (phonePanel === 'palette') paletteSheet.close(options);
        else if (phonePanel === 'inspector') inspectorSheet.close(options);
        return true;
    }

    function onPhoneQueryChange() {
        if (!isGameLayout) return;
        if (!isPhoneLayout()) closePhonePanel({ restoreFocus: false });
        syncPhoneSelected();
        syncPhoneTriggers();
    }

    let unsubscribePhoneQuery = () => {};
    if (phoneQuery) {
        if (typeof phoneQuery.addEventListener === 'function') {
            phoneQuery.addEventListener('change', onPhoneQueryChange);
            unsubscribePhoneQuery = () => phoneQuery.removeEventListener('change', onPhoneQueryChange);
        } else if (typeof phoneQuery.addListener === 'function') {
            phoneQuery.addListener(onPhoneQueryChange);
            unsubscribePhoneQuery = () => phoneQuery.removeListener(onPhoneQueryChange);
        }
    }

    if (isGameLayout) {
        paletteSheet = createPhoneSheet({
            id: 'cn-sd-phone-palette',
            title: t('Linh kiện', 'Components'),
            closeLabel: t('Đóng bảng', 'Close panel'),
            onClose: () => {
                const paletteSection = getPaletteSection();
                if (paletteSection.parentElement === paletteSheet.body) paletteSheet.body.replaceChildren();
                if (rightRail && paletteSection.parentElement !== rightRail) {
                    rightRail.insertBefore(paletteSection, rightRail.firstChild);
                }
                if (phonePanel === 'palette') {
                    phonePanel = null;
                    syncPhoneTriggers();
                }
            },
        });
        inspectorSheet = createPhoneSheet({
            id: 'cn-sd-phone-inspector',
            title: t('Cấu hình', 'Inspector'),
            closeLabel: t('Đóng bảng', 'Close panel'),
            onClose: () => {
                if (inspector.parentElement === inspectorSheet.body) inspectorSheet.body.replaceChildren();
                if (rightRail && inspector.parentElement !== rightRail) rightRail.append(inspector);
                if (phonePanel === 'inspector') {
                    phonePanel = null;
                    syncPhoneTriggers();
                }
            },
        });
        phoneSheets = el('div', { class: 'cn-sd-phone-sheets' }, [paletteSheet.root, inspectorSheet.root]);
        phoneSelectedName = el('span', { class: 'cn-sd-phone-selected-name' });
        phoneSelectedMeta = el('span', { class: 'cn-sd-phone-selected-meta' });
        phoneSelectedBtn = el('button', {
            type: 'button',
            class: 'cn-sd-phone-selected',
            hidden: true,
            'aria-haspopup': 'dialog',
            'aria-controls': 'cn-sd-phone-inspector',
            'aria-expanded': 'false',
            onclick: () => openPhonePanel('inspector', { opener: phoneSelectedBtn }),
        }, [
            phoneSelectedName,
            phoneSelectedMeta,
            el('span', { class: 'cn-sd-phone-selected-chevron', 'aria-hidden': 'true' }, [
                icon('chevronRight', { size: 18 }),
            ]),
        ]);
    }

    return {
        phoneSheets,
        phoneSelectedBtn,
        getPhonePanel: () => phonePanel,
        openPhonePanel,
        closePhonePanel,
        syncPhoneSelected,
        syncPhoneTriggers,
        refreshLabels() {
            paletteSheet?.setTitle(t('Linh kiện', 'Components'));
            paletteSheet?.setCloseLabel(t('Đóng bảng', 'Close panel'));
            inspectorSheet?.setTitle(t('Cấu hình', 'Inspector'));
            inspectorSheet?.setCloseLabel(t('Đóng bảng', 'Close panel'));
        },
        dispose() {
            unsubscribePhoneQuery();
            unsubscribePhoneQuery = () => {};
            closePhonePanel({ restoreFocus: false });
            paletteSheet?.dispose();
            inspectorSheet?.dispose();
        },
    };
}
