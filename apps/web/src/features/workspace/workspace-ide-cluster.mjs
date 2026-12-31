/**
 * Workspace IDE preferences + history cluster (Phase 2 last-mile wiring).
 *
 * `workspace-view.mjs` is at the 600-LOC ceiling, so this glue lives here: it
 * builds the settings popover (`workspace-prefs-panel.mjs`) and the history
 * popover (`workspace-history-panel.mjs`), mounts both on the editor toolbar
 * row (never inside `.cn-editor-toolgroup`, which clips absolute panels), and
 * exposes the three hooks the view actually needs: `noteEdit` after a debounced
 * draft save, `noteSubmitted` after a judged submission, and `setScope` when the
 * runtime (and therefore the draft scope) changes.
 *
 * The view stays the owner of confirmation and of writing the editor: restoring
 * a snapshot goes through `confirmRestore()` and then the injected
 * `applyRestore(source)`; this module never reports success or mutates a draft.
 */
import { createWorkspacePrefsPanel } from './workspace-prefs-panel.mjs';
import { createWorkspaceHistoryPanel } from './workspace-history-panel.mjs';

export function createWorkspaceIdeCluster({
    isSysDesign = false,
    problem,
    ownerKey = 'guest',
    getRuntime = () => null,
    getSource = () => '',
    getDraftStatus = () => 'unknown',
    getMonacoRef = () => null,
    getEditorGutter = () => null,
    getTextarea = () => null,
    confirmRestore = async () => false,
    applyRestore = () => {},
    live = () => true,
    onRelabel = null,
    attrTx = null,
    tx = null,
}) {
    const scope = () => ({
        problemId: Number(problem?.problemId) || 1,
        revisionId: String(problem?.revisionId ?? problem?.revision?.id ?? 'r1'),
        runtimeId: getRuntime(),
    });
    const prefs = isSysDesign
        ? null
        : createWorkspacePrefsPanel({
              ownerKey,
              settings: null,
              getMonacoRef,
              getEditorGutter,
              getTextarea,
              onRelabel,
              attrTx,
              tx,
          });
    const historyPanel = createWorkspaceHistoryPanel({
        owner: ownerKey,
        scope: scope(),
        getSource,
        getStatus: getDraftStatus,
        onRestore: async (source) => {
            if (!live()) return;
            if (!(await confirmRestore())) return;
            if (!live()) return;
            applyRestore(source);
        },
        onRelabel,
        attrTx,
        tx,
    });

    return {
        prefs,
        historyPanel,
        trigger: () => historyPanel?.trigger,
        elements: () => [prefs?.element, historyPanel?.element].filter(Boolean),
        mount: (toolbar) => {
            if (toolbar) toolbar.append(...[prefs?.element, historyPanel?.element].filter(Boolean));
        },
        setScope: () => historyPanel?.setScope(scope()),
        noteEdit: () => historyPanel?.noteEdit({ source: getSource() }),
        noteSubmitted: (record) => historyPanel?.noteSubmitted({
            source: getSource(),
            recordId: record?.recordId ?? null,
            generation: Number.isSafeInteger(record?.generation) ? record.generation : 0,
            customTestsDigest: record?.customTestsDigest ?? null,
        }),
        refresh: () => historyPanel?.refresh(),
        dispose: () => {
            prefs?.dispose();
            historyPanel?.dispose();
        },
    };
}
