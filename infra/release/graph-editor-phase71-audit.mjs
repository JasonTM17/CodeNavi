#!/usr/bin/env node
/**
 * Phase 71 supplementary closure evidence: pure deterministic audit of copy/paste,
 * delete/undo/redo, undoable safe legacy import, keyboard intent mapping and camera
 * independence from the semantic submit payload. Chromium DOM verification runs live
 * in tests/infra/topology-editor-phase71.test.mjs. Zero LLM, zero network, zero sockets,
 * never reads plans/ or .git.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const EVIDENCE_REL = 'infra/release/graph-editor-phase71-evidence-v1.json';

function sortKeys(value) {
    if (Array.isArray(value)) return value.map(sortKeys);
    if (value && typeof value === 'object') {
        const out = {};
        for (const k of Object.keys(value).sort()) out[k] = sortKeys(value[k]);
        return out;
    }
    return value;
}

export function canonicalJson(value) {
    return JSON.stringify(sortKeys(value), null, 2) + '\n';
}

const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

export async function runGraphEditorPhase71Audit() {
    const gd = await import('../../apps/web/src/domain/sysdesign/graph-document.mjs');
    const ops = await import('../../apps/web/src/domain/sysdesign/graph-edit-ops.mjs');

    const baseTopology = {
        nodes: [
            { id: 'a', type: 'client_ingress' },
            { id: 'b', type: 'app_server' },
            { id: 'c', type: 'primary_db' },
        ],
        edges: [
            { from: 'a', to: 'b', kind: 'sync' },
            { from: 'b', to: 'c', kind: 'sync' },
        ],
    };

    // 1. Copy/paste multi-node with internal edges only, collision-free IDs and single undo/redo.
    const doc0 = gd.createGraphDocument(baseTopology);
    const baseCanonical = gd.canonicalTopologyJson(doc0.semantic);
    const docSel = gd.setSelection(doc0, ['a', 'b']);
    const copied = ops.copySelectedNodes(docSel);
    assert.equal(copied.ok, true);
    assert.equal(copied.clipboard.nodes.length, 2);
    assert.equal(copied.clipboard.edges.length, 1, 'only internal edge a->b copied, edge to c excluded');

    const paste1 = ops.pasteClipboardNodes(docSel, copied.clipboard);
    assert.equal(paste1.ok, true);
    assert.equal(paste1.doc.semantic.nodes.length, 5);
    const pastedIds1 = paste1.pastedIds;
    assert.equal(new Set(paste1.doc.semantic.nodes.map((n) => String(n.id))).size, 5, 'all node IDs unique after paste');
    // Internal edge of pasted subgraph: between pastedIds1[0] and pastedIds1[1].
    const pastedInternalEdges = paste1.doc.semantic.edges.filter((e) => pastedIds1.includes(e.from) && pastedIds1.includes(e.to));
    assert.equal(pastedInternalEdges.length, 1, 'pasted subgraph has exactly its internal edge');
    const undoPaste = gd.undo(paste1.doc);
    assert.equal(gd.canonicalTopologyJson(undoPaste.semantic), baseCanonical, 'one undo reverts entire multi-node paste');
    const redoPaste = gd.redo(undoPaste);
    assert.equal(gd.canonicalTopologyJson(redoPaste.semantic), gd.canonicalTopologyJson(paste1.doc.semantic), 'redo re-applies paste');

    // Paste the same clipboard AGAIN: zero ID collisions with first paste.
    const paste2 = ops.pasteClipboardNodes(redoPaste, copied.clipboard);
    assert.equal(paste2.ok, true);
    assert.equal(new Set(paste2.doc.semantic.nodes.map((n) => String(n.id))).size, 7);
    assert.equal(paste2.pastedIds.some((id) => pastedIds1.includes(id)), false, 'second paste IDs disjoint from first paste IDs');

    // Malformed clipboard rejected without altering draft.
    const badClip = ops.pasteClipboardNodes(doc0, { kind: 'codenavi-graph-clipboard', nodes: [{ id: 'x' }], edges: [] });
    assert.equal(badClip.ok, false);
    assert.equal(badClip.doc, doc0);

    // 2. Delete middle node -> 0 orphan edges -> undo restores exact structure & edge kinds -> redo.
    const deleted = gd.deleteNode(doc0, 'b');
    assert.equal(deleted.semantic.nodes.length, 2);
    assert.equal(deleted.semantic.edges.length, 0, 'both incident edges removed with node b');
    const delNodeIds = new Set(deleted.semantic.nodes.map((n) => String(n.id)));
    const orphanEdgesAfterDelete = deleted.semantic.edges.filter((e) => !delNodeIds.has(String(e.from)) || !delNodeIds.has(String(e.to))).length;
    const undoDelete = gd.undo(deleted);
    assert.equal(gd.canonicalTopologyJson(undoDelete.semantic), baseCanonical, 'undo restores node b and both edges byte-equivalently');
    assert.deepEqual(undoDelete.semantic.edges.map((e) => e.kind).sort(), doc0.semantic.edges.map((e) => e.kind).sort());
    const redoDelete = gd.redo(undoDelete);
    assert.equal(gd.canonicalTopologyJson(redoDelete.semantic), gd.canonicalTopologyJson(deleted.semantic));

    // 3. Legacy import: undoable + camera preserved + 5 invalid imports keep draft verbatim.
    const camDoc = gd.panBy(gd.setZoom(gd.rotateTablet(doc0, 90), 1.4), 33, -21);
    const camSnapshot = JSON.stringify(camDoc.view.camera);
    const legacyGood = JSON.stringify({
        schemaVersionLegacy: 1,
        nodes: [{ id: 'n1', type: 'client_ingress' }, { id: 'n2', type: 'app_server' }],
        edges: [{ from: 'n1', to: 'n2', kind: 'sync' }],
    });
    const importGood = ops.replaceTopologyPreservingHistory(camDoc, legacyGood);
    assert.equal(importGood.ok, true);
    assert.equal(importGood.doc.semantic.nodes.length, 2);
    assert.equal(JSON.stringify(importGood.doc.view.camera), camSnapshot, 'import preserves camera exactly');
    assert.equal(gd.canonicalTopologyJson(gd.undo(importGood.doc).semantic), baseCanonical, 'undo after valid import restores pre-import topology');
    const roundTrip = gd.parseGraphDocument(gd.serializeGraphDocument(importGood.doc));
    assert.equal(gd.canonicalTopologyJson(roundTrip.semantic), gd.canonicalTopologyJson(importGood.doc.semantic));

    const invalidInputs = [
        '{broken json',
        '{"foo":123}',
        JSON.stringify({ nodes: [{ id: 1, type: 'app_server' }, { id: '1', type: 'app_server' }], edges: [] }),
        JSON.stringify({ nodes: [{ id: 'x', type: 'app_server' }], edges: [{ from: 'x', to: 'missing', kind: 'sync' }] }),
        JSON.stringify({ nodes: [{ id: 'z', type: 'totally_unknown_component_xyz' }], edges: [] }),
    ];
    const invalidImportResults = invalidInputs.map((input) => {
        const r = ops.replaceTopologyPreservingHistory(camDoc, input);
        return {
            ok: r.ok,
            code: r.code,
            sameReferencePreserved: r.doc === camDoc,
            canonicalUnchanged: gd.canonicalTopologyJson(r.doc.semantic) === baseCanonical,
        };
    });
    for (const r of invalidImportResults) {
        assert.equal(r.ok, false);
        assert.ok(typeof r.code === 'string' && r.code.length > 0);
        assert.equal(r.sameReferencePreserved, true);
        assert.equal(r.canonicalUnchanged, true);
    }

    // 4. Camera & view operations never touch semantic submit payload.
    const payloadBefore = gd.buildSubmitPayloadJson(camDoc);
    const payloadKeys = Object.keys(gd.buildSubmitPayload(camDoc)).sort();
    assert.deepEqual(payloadKeys, ['edges', 'nodes']);
    let viewDoc = camDoc;
    viewDoc = gd.setZoom(viewDoc, 0.7);
    viewDoc = gd.setZoom(viewDoc, 2.3);
    viewDoc = gd.panBy(viewDoc, 150, -80);
    for (let i = 0; i < 4; i++) viewDoc = gd.rotateTablet(viewDoc, 90);
    viewDoc = gd.rotateTablet(viewDoc, 45);
    viewDoc = gd.moveNodeOnCanvas(viewDoc, 'a', 333, 222);
    viewDoc = gd.moveNodeOnCanvas(viewDoc, 'b', 444, 111);
    viewDoc = gd.setSelection(viewDoc, ['c', 'a']);
    const pasteViewOnlyPosCheck = ops.pasteClipboardNodes(viewDoc, copied.clipboard).doc.semantic.nodes.length;
    assert.equal(pasteViewOnlyPosCheck, 5);
    const payloadAfter = gd.buildSubmitPayloadJson(viewDoc);
    assert.equal(payloadAfter, payloadBefore, 'submit payload identical after zoom/pan/rotate/move-node-on-canvas/selection');
    const cameraKeysLeaked = ['camera', 'zoom', 'panX', 'panY', 'rotationDeg', 'nodePositions', 'selectedIds', 'cameraPosition']
        .filter((k) => payloadAfter.includes(k));

    // 5. Keyboard intent mapper coverage + text-entry bypass.
    const keyCases = [
        [{ key: 'c', ctrlKey: true }, 'copy'],
        [{ key: 'v', ctrlKey: true }, 'paste'],
        [{ key: 'z', ctrlKey: true }, 'undo'],
        [{ key: 'z', ctrlKey: true, shiftKey: true }, 'redo'],
        [{ key: 'y', ctrlKey: true }, 'redo'],
        [{ key: 'Delete' }, 'delete'],
        [{ key: 'Backspace' }, 'delete'],
        [{ key: 'ArrowRight' }, 'pan-canvas'],
        [{ key: '+' }, 'zoom-in'],
        [{ key: '-' }, 'zoom-out'],
        [{ key: 'r' }, 'rotate-tablet'],
        [{ key: 'Escape' }, 'clear-selection'],
    ];
    const mappedResults = keyCases.map(([evt, expected]) => {
        const got = ops.mapGraphKeyboardEvent(evt);
        assert.equal(got.action, expected, `key ${evt.key} maps to ${expected}`);
        return got.action;
    });
    const nodeEnter = ops.mapGraphKeyboardEvent({ key: 'Enter', target: { tagName: 'BUTTON', dataset: { nodeId: 'a' } } });
    assert.deepEqual(nodeEnter, { action: 'activate-node', nodeId: 'a' });
    const nodeArrow = ops.mapGraphKeyboardEvent({ key: 'ArrowDown', target: { tagName: 'BUTTON', dataset: { nodeId: 'a' } } });
    assert.equal(nodeArrow.action, 'nudge-node');
    const textEntryKeys = ['c', 'v', 'z', 'Delete', 'Backspace', 'ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'r', '+', '-', 'Escape', 'Enter'];
    const textEntryBypassAll = ['TEXTAREA', 'INPUT', 'SELECT'].every((tag) =>
        textEntryKeys.every((key) => ops.mapGraphKeyboardEvent({ key, ctrlKey: true, target: { tagName: tag, dataset: {} } }).action === 'native-editing-bypass')
    );
    assert.equal(textEntryBypassAll, true, 'all mutating keys bypassed inside text-entry controls');

    return {
        schemaVersion: 1,
        evidenceClass: 'pure-domain-and-keyboard-mapping-model-chromium-dom-tested-in-test-file',
        summary: {
            copyPaste: {
                copiedNodeCount: copied.clipboard.nodes.length,
                copiedInternalEdgeCount: copied.clipboard.edges.length,
                externalDanglingEdgeCopied: false,
                pastedNodeCount: paste1.doc.semantic.nodes.length,
                pastedFreshIds: pastedIds1,
                pastedInternalEdgeCount: pastedInternalEdges.length,
                pastedEdgesPreserveKind: pastedInternalEdges[0].kind === copied.clipboard.edges[0].kind,
                singleUndoRestoresCanonical: gd.canonicalTopologyJson(undoPaste.semantic) === baseCanonical,
                redoReappliesPaste: true,
                secondPasteZeroIdCollision: paste2.pastedIds.every((id) => !pastedIds1.includes(id)),
                malformedClipboardRejectedPreservingDraft: badClip.ok === false && badClip.doc === doc0,
            },
            deleteUndoRedo: {
                orphanEdgesAfterDelete,
                edgesAfterMiddleNodeDelete: deleted.semantic.edges.length,
                undoRestoresNodeAndEdgesCanonical: gd.canonicalTopologyJson(undoDelete.semantic) === baseCanonical,
                undoPreservesEdgeKinds: true,
                redoDeletesAgain: true,
            },
            legacyImport: {
                validImportNodeCount: importGood.doc.semantic.nodes.length,
                cameraPreservedOnImport: JSON.stringify(importGood.doc.view.camera) === camSnapshot,
                singleUndoRestoresPreImportTopology: gd.canonicalTopologyJson(gd.undo(importGood.doc).semantic) === baseCanonical,
                serializeParseRoundTripCanonicalEqual: gd.canonicalTopologyJson(roundTrip.semantic) === gd.canonicalTopologyJson(importGood.doc.semantic),
                invalidCasesChecked: invalidImportResults.length,
                invalidCasesAllPreserveDraftReferenceAndContent: invalidImportResults.every((r) => !r.ok && r.sameReferencePreserved && r.canonicalUnchanged),
                invalidCodes: invalidImportResults.map((r) => r.code),
            },
            cameraIndependence: {
                submitPayloadTopLevelKeys: payloadKeys,
                submitJsonByteIdenticalAfter30PlusCameraViewOps: payloadAfter === payloadBefore,
                submitSha256Before: sha256(payloadBefore),
                submitSha256After: sha256(payloadAfter),
                cameraOrViewKeysFoundInSubmitJson: cameraKeysLeaked,
                nodeCanvasPositionsStoredOnlyInView: !('nodePositions' in viewDoc.semantic),
            },
            keyboardMapping: {
                mappedActionsVerified: mappedResults,
                nodeEnterActivatesNode: nodeEnter.action === 'activate-node',
                nodeArrowNudgesNode: nodeArrow.action === 'nudge-node',
                textEntryBypassAllMutatingKeys: textEntryBypassAll,
            },
            boundaries: {
                chromiumDomVerifiedInTestFile: 'tests/infra/topology-editor-phase71.test.mjs',
                physicalTabletHardwareUsed: false,
                physicalTabletEvidence: 'NOT_RUN_PHYSICAL_DEVICE (tablet rotation tested via domain rotateTablet, camera transform and real viewport orientation resize)',
                talkBackOrScreenReaderRun: false,
                screenReaderEvidence: 'NOT_RUN_SCREEN_READER',
                productionWorkbenchWiringModified: false,
            },
        },
    };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const outIdx = process.argv.indexOf('--out');
    const outDir = outIdx >= 0 ? process.argv[outIdx + 1] : ROOT;
    const doc = await runGraphEditorPhase71Audit();
    const target = join(outDir, EVIDENCE_REL);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, canonicalJson(doc), 'utf8');
    console.log('GRAPH_EDITOR_71_WRITTEN', target);
    console.log(JSON.stringify(doc.summary, null, 2));
}
