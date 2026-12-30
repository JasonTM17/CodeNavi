/**
 * Phase 32 — pure versioned editor diagnostics, Run/Submit descriptors and width layout.
 *
 * Boundaries:
 * - Pure client rules only: no DOM, no fetch, no clock reads, no Node built-ins.
 * - Reuses `digestSource` from `./ide-history.mjs` (clean HEAD module) so snapshots
 *   share the editor-history digest convention, and adds synchronous SHA-256 over
 *   UTF-8 bytes (`codeSha256`) for an explicit content hash per version.
 * - Every verdict and diagnostic is bound to the exact snapshot (`snapshotId`,
 *   `draftRevision`, `codeSha256`) captured on Run/Submit. Async results never move
 *   the caret and never relabel an old snapshot's verdict as belonging to the
 *   current edited draft. Only an explicit `jumpToDiagnostic` on a matching
 *   version produces a caret move.
 */

import { digestSource } from '../../../apps/web/src/domain/ide-history.mjs';

export const EDITOR_SESSION_VERSION = 1;

export const COORDINATE_KINDS = Object.freeze([
    'line-col-1',
    'line-col-0',
    'utf16-offset',
    'utf8-byte-offset',
    'lsp-line-char',
    'gcc-line-col',
    'python-traceback',
]);

export const COORDINATE_KIND_ALIASES = Object.freeze({
    'line-col-1based': 'line-col-1',
    'line-col-0based': 'line-col-0',
    'byte-offset': 'utf8-byte-offset',
});

export const COLUMN_SEMANTICS = Object.freeze({
    utf16: 'Cột đếm theo đơn vị mã UTF-16 (ký tự BMP = 1, emoji ngoài BMP như 🚀 = 2).',
    codepoint: 'Cột đếm theo điểm mã Unicode (code point: ký tự BMP = 1, emoji ngoài BMP = 1).',
    visualTab:
        'Cột hiển thị quy ước tab-stop: bắt đầu ở 0 (hoặc 1 nếu 1-based); ký tự tab nhảy tới bội số kế tiếp của tabSize, mỗi code point khác cộng 1. Cột trong phần mở rộng của tab được quy về đầu tab và gắn cờ snappedToTabBoundary.',
    eol: 'Tọa độ editor dùng văn bản đã chuẩn hóa LF (khớp .value và selectionStart của thẻ textarea HTML); snapshot giữ bản đồ xuống dòng CRLF/LF gốc.',
});

const REGION_ORDER = Object.freeze(['statement', 'code', 'stdin', 'diagnostics', 'history']);

export const REGION_LABELS_VI = Object.freeze({
    statement: 'Đề bài',
    code: 'Trình soạn thảo code',
    stdin: 'Dữ liệu thử (stdin)',
    diagnostics: 'Chẩn đoán',
    history: 'Lịch sử',
});

const utf8Encoder = new TextEncoder();

function utf8ByteLength(text) {
    return utf8Encoder.encode(text).length;
}

function codePointUtf8Bytes(cp) {
    if (cp <= 0x7f) return 1;
    if (cp <= 0x7ff) return 2;
    if (cp <= 0xffff) return 3;
    return 4;
}

function plain(value) {
    return (
        value !== null &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        [Object.prototype, null].includes(Object.getPrototypeOf(value))
    );
}

function deepFreeze(value) {
    if (Array.isArray(value)) {
        for (const item of value) deepFreeze(item);
        return Object.freeze(value);
    }
    if (plain(value)) {
        for (const child of Object.values(value)) deepFreeze(child);
        return Object.freeze(value);
    }
    return value;
}

// --- Synchronous SHA-256 (FIPS 180-4) over UTF-8 bytes ---

const SHA256_K = Object.freeze([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr32(x, n) {
    return (x >>> n) | (x << (32 - n));
}

/** Pure SHA-256 hex digest over UTF-8 bytes of `text` (no async crypto.subtle). */
export function sha256Hex(text) {
    const bytes = utf8Encoder.encode(String(text));
    const bitLen = bytes.length * 8;
    const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
    const buf = new Uint8Array(paddedLen);
    buf.set(bytes);
    buf[bytes.length] = 0x80;
    const view = new DataView(buf.buffer);
    view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
    view.setUint32(paddedLen - 4, bitLen >>> 0, false);

    const h = new Uint32Array([
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ]);
    const w = new Uint32Array(64);
    for (let offset = 0; offset < paddedLen; offset += 64) {
        for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
        for (let i = 16; i < 64; i++) {
            const s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >>> 3);
            const s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >>> 10);
            w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
        }
        let [a, b, c, d, e, f, g, hh] = h;
        for (let i = 0; i < 64; i++) {
            const s1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
            const ch = (e & f) ^ (~e & g);
            const temp1 = (hh + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
            const s0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
            const maj = (a & b) ^ (a & c) ^ (b & c);
            const temp2 = (s0 + maj) >>> 0;
            hh = g;
            g = f;
            f = e;
            e = (d + temp1) >>> 0;
            d = c;
            c = b;
            b = a;
            a = (temp1 + temp2) >>> 0;
        }
        h[0] = (h[0] + a) >>> 0;
        h[1] = (h[1] + b) >>> 0;
        h[2] = (h[2] + c) >>> 0;
        h[3] = (h[3] + d) >>> 0;
        h[4] = (h[4] + e) >>> 0;
        h[5] = (h[5] + f) >>> 0;
        h[6] = (h[6] + g) >>> 0;
        h[7] = (h[7] + hh) >>> 0;
    }
    return [...h].map((x) => x.toString(16).padStart(8, '0')).join('');
}

export function codeSha256Of(text) {
    return `sha256:${sha256Hex(text)}`;
}

/** Normalize line endings exactly like HTMLTextAreaElement value sanitization. */
export function normalizeEditorEol(source) {
    return String(source ?? '').replace(/\r\n|\r/g, '\n');
}

/**
 * Build line tables for BOTH the raw source (with original CRLF/LF terminators)
 * and the LF-normalized editor buffer (`textarea.value` / `selectionStart` space).
 */
export function buildSourceMap(source) {
    const raw = String(source ?? '');
    const editorText = normalizeEditorEol(raw);
    const editorLines = editorText.split('\n');
    const lineCount = editorLines.length;
    const editorLineStartUtf16 = [];
    const rawLineStartUtf16 = [];
    const editorLineByteStartUtf8 = [];
    const rawLineByteStartUtf8 = [];
    const lines = [];
    let ePos = 0;
    let rPos = 0;
    let eByte = 0;
    let rByte = 0;
    let crlfCount = 0;
    let lfOnlyCount = 0;

    // Split raw preserving terminator info per line.
    const rawLines = [];
    let cursor = 0;
    for (let i = 0; i < raw.length; i++) {
        if (raw[i] === '\n') {
            const hasCr = raw[i - 1] === '\r' && cursor <= i - 1;
            const text = hasCr ? raw.slice(cursor, i - 1) : raw.slice(cursor, i);
            const eol = hasCr ? '\r\n' : '\n';
            rawLines.push({ text, eol });
            if (hasCr) crlfCount++;
            else lfOnlyCount++;
            cursor = i + 1;
        }
    }
    if (cursor <= raw.length) rawLines.push({ text: raw.slice(cursor), eol: '' });
    // A trailing newline produces an extra empty final line in editorLines; align them.
    while (rawLines.length < editorLines.length) rawLines.push({ text: '', eol: '' });

    for (let i = 0; i < lineCount; i++) {
        const text = editorLines[i];
        const eol = i < lineCount - 1 ? (rawLines[i]?.eol || '\n') : '';
        editorLineStartUtf16.push(ePos);
        rawLineStartUtf16.push(rPos);
        editorLineByteStartUtf8.push(eByte);
        rawLineByteStartUtf8.push(rByte);
        lines.push({
            line1: i + 1,
            text,
            lengthUtf16: text.length,
            byteLengthUtf8: utf8ByteLength(text),
            eol,
            editorStartUtf16: ePos,
            editorEndUtf16: ePos + text.length,
            rawStartUtf16: rPos,
            rawEndUtf16: rPos + text.length,
        });
        ePos += text.length + (i < lineCount - 1 ? 1 : 0);
        rPos += text.length + eol.length;
        eByte += utf8ByteLength(text) + (i < lineCount - 1 ? 1 : 0);
        rByte += utf8ByteLength(text) + utf8ByteLength(eol);
    }

    const lineEnding = crlfCount > 0 && lfOnlyCount === 0 ? 'CRLF' : crlfCount === 0 && lfOnlyCount > 0 ? 'LF' : crlfCount > 0 && lfOnlyCount > 0 ? 'mixed' : 'none';

    return deepFreeze({
        rawSource: raw,
        editorText,
        rawUtf16Length: raw.length,
        editorUtf16Length: editorText.length,
        rawUtf8Bytes: utf8ByteLength(raw),
        editorUtf8Bytes: utf8ByteLength(editorText),
        lineEnding,
        crlfCount,
        lfOnlyCount,
        lineCount,
        lines,
        editorLineStartUtf16,
        rawLineStartUtf16,
        editorLineByteStartUtf8,
        rawLineByteStartUtf8,
    });
}

/** Visual 0-based column with tab-stop expansion: tab jumps to next multiple of tabSize. */
export function visualColumnOfPrefix(lineText, utf16OffsetInLine, tabSize = 8) {
    const size = Number.isSafeInteger(tabSize) && tabSize >= 1 ? tabSize : 8;
    const limit = Math.max(0, Math.min(lineText.length, utf16OffsetInLine));
    let vis = 0;
    let u = 0;
    while (u < limit) {
        const cp = lineText.codePointAt(u);
        const ch = String.fromCodePoint(cp);
        if (ch === '\t') vis += size - (vis % size);
        else vis += 1;
        u += ch.length;
    }
    return vis;
}

/** Convert 0-based visual column to UTF-16 index within a line (snapping tab interior to tab start). */
export function utf16OffsetForVisualColumn(lineText, visualCol0, tabSize = 8) {
    const size = Number.isSafeInteger(tabSize) && tabSize >= 1 ? tabSize : 8;
    if (!Number.isSafeInteger(visualCol0) || visualCol0 < 0) return { ok: false, reason: 'COLUMN_OUT_OF_RANGE' };
    let vis = 0;
    let u = 0;
    while (u < lineText.length) {
        if (vis === visualCol0) return { ok: true, offset: u, snappedToTabBoundary: false };
        const cp = lineText.codePointAt(u);
        const ch = String.fromCodePoint(cp);
        if (ch === '\t') {
            const nextVis = vis + (size - (vis % size));
            if (visualCol0 > vis && visualCol0 < nextVis) {
                return { ok: true, offset: u, snappedToTabBoundary: true };
            }
            vis = nextVis;
        } else {
            vis += 1;
        }
        u += ch.length;
    }
    if (vis === visualCol0) return { ok: true, offset: lineText.length, snappedToTabBoundary: false };
    return { ok: false, reason: 'COLUMN_OUT_OF_RANGE' };
}

/** Convert a code-point column (0-based index into code points) to UTF-16 offset in line. */
function utf16OffsetForCodePointColumn(lineText, cpCol0) {
    if (!Number.isSafeInteger(cpCol0) || cpCol0 < 0) return { ok: false, reason: 'COLUMN_OUT_OF_RANGE' };
    let u = 0;
    let cp = 0;
    while (u < lineText.length) {
        if (cp === cpCol0) return { ok: true, offset: u };
        u += lineText.codePointAt(u) > 0xffff ? 2 : 1;
        cp += 1;
    }
    if (cp === cpCol0) return { ok: true, offset: lineText.length };
    return { ok: false, reason: 'COLUMN_OUT_OF_RANGE' };
}

function lineIndexOfEditorOffset(sourceMap, offset) {
    let idx = 0;
    for (let i = 0; i < sourceMap.editorLineStartUtf16.length; i++) {
        if (sourceMap.editorLineStartUtf16[i] <= offset) idx = i;
        else break;
    }
    return idx;
}

function utf16OffsetForByteOffset(editorText, byteOffset) {
    if (!Number.isSafeInteger(byteOffset) || byteOffset < 0) return { ok: false, reason: 'OFFSET_OUT_OF_RANGE' };
    let bytePos = 0;
    let u16Pos = 0;
    while (u16Pos < editorText.length) {
        if (bytePos === byteOffset) return { ok: true, offset: u16Pos };
        const cp = editorText.codePointAt(u16Pos);
        bytePos += codePointUtf8Bytes(cp);
        u16Pos += cp > 0xffff ? 2 : 1;
        if (bytePos > byteOffset) {
            return { ok: false, reason: 'MID_CODEPOINT_BYTE_OFFSET', nearestBeforeOffset: u16Pos - (cp > 0xffff ? 2 : 1) };
        }
    }
    if (bytePos === byteOffset) return { ok: true, offset: u16Pos };
    return { ok: false, reason: 'OFFSET_OUT_OF_RANGE' };
}

export function canonicalCoordinateKind(kind) {
    const raw = String(kind ?? '').trim();
    const mapped = COORDINATE_KIND_ALIASES[raw] || raw;
    return COORDINATE_KINDS.includes(mapped) ? mapped : null;
}

/**
 * Parse adapter-emitted plain text formats into structured coordinates.
 * Pure structured adapter parsing (only called explicitly for the chosen adapter format).
 */
export function parseAdapterText(adapterKind, text) {
    const src = String(text ?? '');
    if (adapterKind === 'gcc-line-col') {
        const m = /([^\s:()]+):(\d+):(\d+):/.exec(src);
        if (!m) return { ok: false, reason: 'ADAPTER_TEXT_UNPARSEABLE' };
        return { ok: true, coordinate: { kind: 'gcc-line-col', file: m[1], line: Number(m[2]), column: Number(m[3]) } };
    }
    if (adapterKind === 'python-traceback') {
        const m = /File\s+"([^"]+)"\s*,\s*line\s+(\d+)/.exec(src) || /\bline\s+(\d+)\b/.exec(src);
        if (!m) return { ok: false, reason: 'ADAPTER_TEXT_UNPARSEABLE' };
        return {
            ok: true,
            coordinate:
                m.length === 3
                    ? { kind: 'python-traceback', file: m[1], line: Number(m[2]) }
                    : { kind: 'python-traceback', line: Number(m[1]) },
        };
    }
    return { ok: false, reason: 'UNKNOWN_ADAPTER_KIND' };
}

/**
 * Convert one coordinate in any supported kind to an exact UTF-16 offset in the
 * LF-normalized editor buffer (`editorText`, matching `<textarea>.selectionStart`).
 *
 * `coordinate` shapes:
 * - line-col-1:      { line (1-based), column (1-based UTF-16 units) }
 * - line-col-0:      { line (0-based), column (0-based UTF-16 units) }
 * - utf16-offset:    { offset }  (absolute UTF-16 index in editorText)
 * - utf8-byte-offset:{ byteOffset } (UTF-8 byte index from start of editorText)
 * - lsp-line-char:   { line (0-based), character (UTF-16 units) } or { start: {...} } or { range: { start } }
 * - gcc-line-col:    { line (1-based), column (1-based), columnUnit?: 'utf16'|'codepoint'|'visual-tab', tabSize?: 8 }
 * - python-traceback:{ line (1-based), lineOnlyColumnPolicy?: 'first-nonws'|'line-start' }
 */
export function convertCoordinate(coordinate, sourceOrMap, options = {}) {
    const map = typeof sourceOrMap === 'string' ? buildSourceMap(sourceOrMap) : sourceOrMap;
    if (!map || typeof map.editorText !== 'string' || !Array.isArray(map.lines)) {
        return deepFreeze({ ok: false, reason: 'INVALID_SOURCE', editorOffset: null });
    }
    const kind = canonicalCoordinateKind(coordinate?.kind);
    if (!kind || !plain(coordinate)) {
        return deepFreeze({ ok: false, kind: kind || null, reason: 'UNKNOWN_COORDINATE_KIND', editorOffset: null });
    }

    let lineIndex0 = null; // 0-based line index
    let colUtf16 = null; // 0-based UTF-16 offset within line
    let editorOffset = null;
    let columnPolicy = 'explicit';
    let confidence = 'exact';
    let columnUnit = 'utf16';
    let tabSize = Number.isSafeInteger(options.tabSize) && options.tabSize >= 1 ? options.tabSize : (Number.isSafeInteger(coordinate.tabSize) ? coordinate.tabSize : 8);
    let snappedToTabBoundary = false;

    const finishFailure = (reason, extra = {}) =>
        deepFreeze({
            ok: false,
            kind,
            adapter: coordinate.adapter || null,
            reason,
            editorOffset: null,
            rawOffset: null,
            line1: lineIndex0 !== null ? lineIndex0 + 1 : (Number.isSafeInteger(coordinate.line) ? (kind === 'line-col-0' || kind === 'lsp-line-char' ? coordinate.line + 1 : coordinate.line) : null),
            column1Utf16: null,
            ...extra,
        });

    if (kind === 'utf16-offset') {
        const off = coordinate.offset ?? coordinate.utf16Offset;
        if (!Number.isSafeInteger(off) || off < 0 || off > map.editorUtf16Length) {
            return finishFailure('OFFSET_OUT_OF_RANGE');
        }
        editorOffset = off;
        lineIndex0 = lineIndexOfEditorOffset(map, off);
        const lineInfo = map.lines[lineIndex0];
        colUtf16 = off - lineInfo.editorStartUtf16;
    } else if (kind === 'utf8-byte-offset') {
        const bOff = coordinate.byteOffset ?? coordinate.offset;
        const r = utf16OffsetForByteOffset(map.editorText, bOff);
        if (!r.ok) return finishFailure(r.reason, r.nearestBeforeOffset !== undefined ? { nearestBeforeOffset: r.nearestBeforeOffset } : {});
        editorOffset = r.offset;
        lineIndex0 = lineIndexOfEditorOffset(map, editorOffset);
        const lineInfo = map.lines[lineIndex0];
        colUtf16 = editorOffset - lineInfo.editorStartUtf16;
    } else {
        if (kind === 'lsp-line-char') {
            const pos = coordinate.range?.start || coordinate.start || coordinate.position || coordinate;
            lineIndex0 = pos.line;
            colUtf16 = pos.character;
            columnPolicy = 'explicit-utf16';
        } else {
            lineIndex0 = kind === 'line-col-0' ? coordinate.line : Number.isSafeInteger(coordinate.line) ? coordinate.line - 1 : coordinate.line;
            if (kind === 'line-col-1') {
                colUtf16 = Number.isSafeInteger(coordinate.column) ? coordinate.column - 1 : coordinate.column;
            } else if (kind === 'line-col-0') {
                colUtf16 = coordinate.column;
            } else if (kind === 'gcc-line-col') {
                const unit = coordinate.columnUnit || options.columnUnit || 'utf16';
                columnUnit = unit;
                const rawCol = coordinate.column;
                const baseCol0 = Number.isSafeInteger(rawCol) ? rawCol - 1 : rawCol;
                const lineText = map.lines[lineIndex0]?.text ?? '';
                if (unit === 'utf16') {
                    colUtf16 = baseCol0;
                } else if (unit === 'codepoint') {
                    const r = utf16OffsetForCodePointColumn(lineText, baseCol0);
                    if (!r.ok) return finishFailure(r.reason);
                    colUtf16 = r.offset;
                } else if (unit === 'visual-tab') {
                    const r = utf16OffsetForVisualColumn(lineText, baseCol0, tabSize);
                    if (!r.ok) return finishFailure(r.reason);
                    colUtf16 = r.offset;
                    snappedToTabBoundary = r.snappedToTabBoundary;
                } else {
                    return finishFailure('UNKNOWN_COLUMN_UNIT');
                }
            } else if (kind === 'python-traceback') {
                const policy = coordinate.lineOnlyColumnPolicy || options.lineOnlyColumnPolicy || 'first-nonws';
                columnPolicy = policy;
                confidence = 'line-only-policy';
                const lineText = map.lines[lineIndex0]?.text ?? '';
                if (policy === 'line-start') {
                    colUtf16 = 0;
                } else if (policy === 'first-nonws') {
                    const m = /\S/.exec(lineText);
                    colUtf16 = m ? m.index : 0;
                } else {
                    return finishFailure('UNKNOWN_LINE_ONLY_COLUMN_POLICY');
                }
            }
        }

        if (!Number.isSafeInteger(lineIndex0) || lineIndex0 < 0 || lineIndex0 >= map.lineCount) {
            return finishFailure('LINE_OUT_OF_RANGE');
        }
        const lineInfo = map.lines[lineIndex0];
        if (!Number.isSafeInteger(colUtf16) || colUtf16 < 0 || colUtf16 > lineInfo.lengthUtf16) {
            return finishFailure('COLUMN_OUT_OF_RANGE', { line1: lineIndex0 + 1 });
        }
        // Never allow landing inside a CRLF terminator: colUtf16 is bounded by line content length.
        editorOffset = lineInfo.editorStartUtf16 + colUtf16;
    }

    const lineInfo = map.lines[lineIndex0];
    const rawOffset = lineInfo.rawStartUtf16 + colUtf16;
    const codepointColumn0 = [...lineInfo.text.slice(0, colUtf16)].length;
    const visualColumn0 = visualColumnOfPrefix(lineInfo.text, colUtf16, tabSize);

    return deepFreeze({
        ok: true,
        kind,
        adapter: coordinate.adapter || null,
        reason: null,
        line1: lineIndex0 + 1,
        column0Utf16: colUtf16,
        column1Utf16: colUtf16 + 1,
        codepointColumn1: codepointColumn0 + 1,
        visualColumn1: visualColumn0 + 1,
        editorOffset,
        rawOffset,
        lineStartEditorOffset: lineInfo.editorStartUtf16,
        lineStartRawOffset: lineInfo.rawStartUtf16,
        columnUnit,
        tabSize,
        columnPolicy,
        confidence,
        snappedToTabBoundary,
        sourceEditorLength: map.editorUtf16Length,
        lineCount: map.lineCount,
    });
}

/** Build a version-bound diagnostic record from a raw diagnostic + coordinate. */
export function mapVersionedDiagnostic(raw, { snapshot, sourceMap } = {}) {
    const item = plain(raw) ? raw : {};
    const map = sourceMap || (snapshot ? buildSourceMap(snapshot.source) : buildSourceMap(''));
    const coordinateInput = plain(item.coordinate)
        ? item.coordinate
        : { kind: item.coordinateKind || item.kind, ...item };
    const conv = convertCoordinate(coordinateInput, map, item.options || {});
    const provenance = item.provenance || 'user';
    const isUserProvenance = provenance === 'user';
    const jumpable = conv.ok && isUserProvenance;
    const reason = jumpable ? null : !isUserProvenance ? 'NON_USER_PROVENANCE' : conv.reason;
    const id = item.id || `diag-${snapshot?.snapshotId || 'none'}-${Math.abs((item.line || 0) + (item.column || 0))}`;
    return deepFreeze({
        id: String(id),
        snapshotId: snapshot?.snapshotId || null,
        targetRevision: snapshot?.draftRevision ?? null,
        codeSha256: snapshot?.codeSha256 || null,
        sourceDigest: snapshot?.sourceDigest || null,
        severity: item.severity || 'error',
        code: item.code || 'COMPILE_ERROR',
        message: String(item.message || ''),
        provenance,
        coordinateKind: conv.kind || canonicalCoordinateKind(coordinateInput.kind),
        coordinateInput,
        position: conv.ok
            ? {
                  line1: conv.line1,
                  column0Utf16: conv.column0Utf16,
                  column1Utf16: conv.column1Utf16,
                  codepointColumn1: conv.codepointColumn1,
                  visualColumn1: conv.visualColumn1,
                  editorOffset: conv.editorOffset,
                  rawOffset: conv.rawOffset,
                  columnPolicy: conv.columnPolicy,
                  confidence: conv.confidence,
                  columnUnit: conv.columnUnit,
                  tabSize: conv.tabSize,
                  snappedToTabBoundary: conv.snappedToTabBoundary,
              }
            : null,
        jumpable,
        reason,
        messageOnly: !jumpable,
    });
}

// --- Run vs Submit descriptors & width region layout ---

/**
 * Run ("Chạy thử") vs Submit ("Nộp bài") descriptors.
 * Shortcuts verified against clean HEAD `shortcuts.mjs` help rows AND
 * `workspace-view.mjs` textarea keydown (`e.shiftKey ? 'submit' : 'run'`).
 */
export function runSubmitActionsModel() {
    return deepFreeze([
        {
            id: 'run',
            label: 'Chạy thử',
            shortcut: 'Ctrl+Enter',
            shortcutMac: 'Cmd+Enter',
            ariaKeyshortcuts: 'Control+Enter',
            keySpec: { key: 'Enter', ctrlKey: true, shiftKey: false, altKey: false },
            scope: 'editor-textarea-and-stdin-input',
            usesSampleOrCustomInput: true,
            usesFullHiddenSuite: false,
            givesScore: false,
            consumesQuota: false,
            explanation:
                'Chạy thử chỉ chạy trên dữ liệu mẫu hoặc stdin bạn tự nhập, không tính điểm và không trừ quota nộp bài.',
            explanationId: 'run-action-explain',
        },
        {
            id: 'submit',
            label: 'Nộp bài',
            shortcut: 'Ctrl+Shift+Enter',
            shortcutMac: 'Cmd+Shift+Enter',
            ariaKeyshortcuts: 'Control+Shift+Enter',
            keySpec: { key: 'Enter', ctrlKey: true, shiftKey: true, altKey: false },
            scope: 'editor-textarea-and-stdin-input',
            usesSampleOrCustomInput: false,
            usesFullHiddenSuite: true,
            givesScore: true,
            consumesQuota: true,
            explanation:
                'Nộp bài gửi mã lên máy chấm để chấm bộ test ẩn đầy đủ, tính điểm và tiêu tốn quota nộp bài.',
            explanationId: 'submit-action-explain',
        },
    ]);
}

/** Pure keydown intent mapper: Ctrl/Cmd+Enter -> run, Ctrl/Cmd+Shift+Enter -> submit, else null. */
export function actionForKeyEvent(event) {
    if (!event || typeof event !== 'object') return null;
    if (event.key !== 'Enter' || event.isComposing) return null;
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return null;
    return event.shiftKey ? 'submit' : 'run';
}

/**
 * Region layout by container width (5 regions in fixed logical/tab order).
 * Returns ordered region ids, simultaneous visible regions, tabbed regions and grid template.
 */
export function layoutRegionsForWidth(widthPx) {
    const w = Number(widthPx);
    const width = Number.isFinite(w) && w >= 0 ? Math.round(w) : 0;
    const base = {
        widthPx: width,
        orderedRegions: [...REGION_ORDER],
        regionLabels: REGION_LABELS_VI,
    };
    if (width >= 1440) {
        return deepFreeze({
            ...base,
            mode: 'wide-3col-all-visible',
            columns: 3,
            gridTemplateAreas: [
                'statement code diagnostics',
                'stdin code history',
                'stdin code history',
            ],
            simultaneousVisible: [...REGION_ORDER],
            tabbedRegions: [],
            defaultActiveTab: null,
        });
    }
    if (width >= 1024) {
        return deepFreeze({
            ...base,
            mode: 'medium-2col-all-visible',
            columns: 2,
            gridTemplateAreas: [
                'statement code',
                'stdin code',
                'diagnostics history',
            ],
            simultaneousVisible: [...REGION_ORDER],
            tabbedRegions: [],
            defaultActiveTab: null,
        });
    }
    if (width >= 768) {
        return deepFreeze({
            ...base,
            mode: 'compact-code-plus-tabbed-sidepane',
            columns: 2,
            gridTemplateAreas: ['code active-tab'],
            simultaneousVisible: ['code'],
            tabbedRegions: ['statement', 'stdin', 'diagnostics', 'history'],
            defaultActiveTab: 'statement',
        });
    }
    return deepFreeze({
        ...base,
        mode: 'narrow-single-pane-tabs',
        columns: 1,
        gridTemplateAreas: ['active-pane'],
        simultaneousVisible: ['code'],
        tabbedRegions: ['statement', 'stdin', 'diagnostics', 'history'],
        defaultActiveTab: 'code',
    });
}

// --- Pure versioned session state machine ---

function nextEventMs(state, tMs) {
    const proposed = Number.isSafeInteger(tMs) && tMs >= 0 ? tMs : state.lastEventMs;
    return Math.max(state.lastEventMs, proposed);
}

function makeDraftFields(source) {
    const map = buildSourceMap(source);
    return {
        draftSource: source,
        draftEditorText: map.editorText,
        draftCodeSha256: codeSha256Of(source),
        draftSourceDigest: digestSource(source),
        draftLineCount: map.lineCount,
        draftLineEnding: map.lineEnding,
    };
}

export function createEditorSession({ source = '' } = {}) {
    const text = String(source ?? '');
    return deepFreeze({
        v: EDITOR_SESSION_VERSION,
        ...makeDraftFields(text),
        draftRevision: 1,
        editorFocus: { isTyping: false, caretOffset: 0, selectionEnd: 0 },
        snapshots: [],
        diagnostics: [],
        selectedSnapshotId: null,
        lastIntent: null,
        lastEventMs: 0,
        seq: 0,
        eventLog: [],
    });
}

function logEvent(state, type, tMs, extra = {}) {
    const ms = nextEventMs(state, tMs);
    return {
        lastEventMs: ms,
        eventLog: [...state.eventLog, { tMs: ms, type, ...extra }],
    };
}

/** Pure edit transition: increments draftRevision when source text actually changes. */
export function applyDraftEdit(state, { source, caretOffset, selectionEnd, tMs = 0, typing = true } = {}) {
    const text = String(source ?? '');
    const changed = text !== state.draftSource;
    const caret = Number.isSafeInteger(caretOffset) ? Math.max(0, Math.min(normalizeEditorEol(text).length, caretOffset)) : state.editorFocus.caretOffset;
    const selEnd = Number.isSafeInteger(selectionEnd) ? Math.max(0, Math.min(normalizeEditorEol(text).length, selectionEnd)) : caret;
    if (!changed) {
        return deepFreeze({
            state: deepFreeze({ ...state, editorFocus: { isTyping: Boolean(typing), caretOffset: caret, selectionEnd: selEnd } }),
            changed: false,
            draftRevision: state.draftRevision,
        });
    }
    const draftRevision = state.draftRevision + 1;
    const log = logEvent(state, 'draft-edit', tMs, { draftRevision });
    const next = deepFreeze({
        ...state,
        ...makeDraftFields(text),
        draftRevision,
        editorFocus: { isTyping: Boolean(typing), caretOffset: caret, selectionEnd: selEnd },
        ...log,
    });
    return deepFreeze({ state: next, changed: true, draftRevision });
}

/** Pure focus/typing metadata update (no source change, no revision bump). */
export function setEditorFocusState(state, { isTyping, caretOffset, selectionEnd, tMs = 0 } = {}) {
    const len = state.draftEditorText.length;
    const caret = Number.isSafeInteger(caretOffset) ? Math.max(0, Math.min(len, caretOffset)) : state.editorFocus.caretOffset;
    const selEnd = Number.isSafeInteger(selectionEnd) ? Math.max(0, Math.min(len, selectionEnd)) : caret;
    return deepFreeze({
        ...state,
        editorFocus: {
            isTyping: isTyping === undefined ? state.editorFocus.isTyping : Boolean(isTyping),
            caretOffset: caret,
            selectionEnd: selEnd,
        },
        ...logEvent(state, 'focus-state', tMs),
    });
}

/**
 * Capture an immutable snapshot of the current draft on Run or Submit.
 * Snapshot records draftRevision, codeSha256, digestSource, line-ending map and source text.
 */
export function snapshotOnAction(state, { kind = 'run', stdin = '', tMs = 0, snapshotId = null } = {}) {
    if (kind !== 'run' && kind !== 'submit') {
        throw new Error(`INVALID_ACTION_KIND: ${kind}`);
    }
    const seq = state.seq + 1;
    const id = snapshotId || `${kind}-${seq}`;
    const map = buildSourceMap(state.draftSource);
    const actions = runSubmitActionsModel();
    const descriptor = kind === 'run' ? actions[0] : actions[1];
    const snapshot = deepFreeze({
        snapshotId: id,
        seq,
        kind,
        actionLabel: descriptor.label,
        draftRevision: state.draftRevision,
        codeSha256: state.draftCodeSha256,
        sourceDigest: state.draftSourceDigest,
        source: state.draftSource,
        editorText: map.editorText,
        lineEnding: map.lineEnding,
        lineCount: map.lineCount,
        lineEndingMap: map.lines.map((l) => ({
            line1: l.line1,
            eol: l.eol,
            editorStartUtf16: l.editorStartUtf16,
            rawStartUtf16: l.rawStartUtf16,
        })),
        stdin: kind === 'run' ? String(stdin ?? '') : null,
        usesSampleOrCustomInput: descriptor.usesSampleOrCustomInput,
        usesFullHiddenSuite: descriptor.usesFullHiddenSuite,
        givesScore: descriptor.givesScore,
        consumesQuota: descriptor.consumesQuota,
        status: 'pending',
        verdict: null,
        createdAtMs: nextEventMs(state, tMs),
        completedAtMs: null,
        diagnosticsCount: 0,
    });
    const next = deepFreeze({
        ...state,
        seq,
        snapshots: [...state.snapshots, snapshot],
        selectedSnapshotId: id,
        lastIntent: kind,
        ...logEvent(state, kind === 'run' ? 'run-intent' : 'submit-intent', tMs, { snapshotId: id, draftRevision: state.draftRevision, codeSha256: snapshot.codeSha256 }),
    });
    return deepFreeze({ state: next, snapshot });
}

/**
 * Apply a (possibly late) result to the EXACT snapshot it belongs to.
 * Never moves the caret, never steals focus, never rewrites another snapshot's verdict.
 */
export function applyLateResult(
    state,
    { snapshotId, status = 'finished', verdict = null, diagnostics = [], tMs = 0, userIsTyping = undefined } = {},
) {
    const index = state.snapshots.findIndex((s) => s.snapshotId === snapshotId);
    if (index === -1) {
        return deepFreeze({
            ok: false,
            state,
            reason: 'UNKNOWN_SNAPSHOT',
            movedCaret: false,
            jumpRequested: false,
            explanation: `Không tìm thấy snapshot ${snapshotId}; kết quả bị từ chối để tránh gắn nhầm bản.`,
        });
    }
    const snapshot = state.snapshots[index];
    const map = buildSourceMap(snapshot.source);
    const mappedDiags = (Array.isArray(diagnostics) ? diagnostics : []).map((raw, i) =>
        mapVersionedDiagnostic({ id: raw?.id || `${snapshotId}-d${i + 1}`, ...raw }, { snapshot, sourceMap: map }),
    );
    const updatedSnapshot = deepFreeze({
        ...snapshot,
        status: status === 'pending' ? 'pending' : 'finished',
        verdict: status === 'pending' ? null : verdict,
        completedAtMs: status === 'pending' ? null : nextEventMs(state, tMs),
        diagnosticsCount: mappedDiags.length,
    });
    const snapshots = state.snapshots.map((s, i) => (i === index ? updatedSnapshot : s));
    const keptDiags = state.diagnostics.filter((d) => d.snapshotId !== snapshotId);
    const nextDraftMatches = updatedSnapshot.codeSha256 === state.draftCodeSha256 && updatedSnapshot.draftRevision === state.draftRevision;
    const typing = userIsTyping === undefined ? Boolean(state.editorFocus.isTyping) : Boolean(userIsTyping);

    let explanation = '';
    if (status === 'pending') {
        explanation = `Bản ${snapshotId} (phiên bản ${snapshot.draftRevision}) đang chờ chấm: chưa có phán quyết, không hiển thị verdict mới và không di chuyển con trỏ.`;
    } else if (!nextDraftMatches) {
        explanation =
            `Bạn đã sửa mã sau khi tạo bản chạy này (mã đã sửa: bản chấm ở phiên bản ${snapshot.draftRevision}, mã hiện tại phiên bản ${state.draftRevision}). ` +
            `Kết quả ${updatedSnapshot.verdict || status} chỉ gắn với snapshot ${snapshotId} (hash ${updatedSnapshot.codeSha256.slice(0, 19)}…), không phải kết quả của mã hiện tại; không di chuyển con trỏ.`;
    } else if (typing) {
        explanation = `Kết quả ${updatedSnapshot.verdict || status} của bản ${snapshotId} đã về và khớp phiên bản ${snapshot.draftRevision}, nhưng bạn đang gõ nên giữ nguyên focus và vị trí con trỏ. Bấm "Đến dòng lỗi" nếu muốn mở lỗi.`;
    } else {
        explanation = `Kết quả ${updatedSnapshot.verdict || status} khớp phiên bản mã hiện tại (${snapshot.draftRevision}), gắn với snapshot ${snapshotId}. Con trỏ chỉ nhảy khi bạn chủ động bấm "Đến dòng lỗi".`;
    }

    const next = deepFreeze({
        ...state,
        snapshots,
        diagnostics: [...keptDiags, ...mappedDiags],
        ...logEvent(state, 'result-applied', tMs, {
            snapshotId,
            status: updatedSnapshot.status,
            verdict: updatedSnapshot.verdict,
            matchesCurrentDraft: nextDraftMatches,
        }),
    });

    return deepFreeze({
        ok: true,
        state: next,
        snapshotId,
        status: updatedSnapshot.status,
        verdict: updatedSnapshot.verdict,
        matchesCurrentDraft: nextDraftMatches,
        diagnosticsCount: mappedDiags.length,
        jumpRequested: false,
        movedCaret: false,
        focusEffect: 'none',
        explanation,
    });
}

/** View of an explicitly selected historical graded/run snapshot. */
export function gradedSnapshotView(state, snapshotId = state.selectedSnapshotId) {
    const snapshot = state.snapshots.find((s) => s.snapshotId === snapshotId) || null;
    if (!snapshot) {
        return deepFreeze({ found: false, snapshotId: snapshotId || null });
    }
    const matches = snapshot.codeSha256 === state.draftCodeSha256 && snapshot.draftRevision === state.draftRevision;
    const diags = state.diagnostics.filter((d) => d.snapshotId === snapshot.snapshotId);
    const bannerText = matches
        ? `${snapshot.actionLabel} (${snapshot.snapshotId}) đang khớp mã hiện tại — phiên bản ${snapshot.draftRevision}, kết quả ${snapshot.status === 'pending' ? 'đang chờ chấm' : snapshot.verdict || 'chưa có'}.`
        : `Đang xem kết quả của ${snapshot.actionLabel} (${snapshot.snapshotId}) ở phiên bản ${snapshot.draftRevision} (hash ${snapshot.codeSha256.slice(0, 19)}…), KHÔNG phải mã hiện tại phiên bản ${state.draftRevision}. Kết quả này không áp cho mã đã sửa.`;

    return deepFreeze({
        found: true,
        snapshotId: snapshot.snapshotId,
        kind: snapshot.kind,
        actionLabel: snapshot.actionLabel,
        draftRevision: snapshot.draftRevision,
        currentDraftRevision: state.draftRevision,
        codeSha256: snapshot.codeSha256,
        sourceDigest: snapshot.sourceDigest,
        verdict: snapshot.verdict,
        status: snapshot.status,
        matchesCurrentDraft: matches,
        isStaleForDraft: !matches,
        diagnostics: diags,
        bannerText,
        badgeData: {
            'data-snapshot-id': snapshot.snapshotId,
            'data-version': String(snapshot.draftRevision),
            'data-code-sha256': snapshot.codeSha256,
            'data-verdict': String(snapshot.verdict || ''),
            'data-status': snapshot.status,
            'data-matches-current': String(matches),
            'data-stale': String(!matches),
        },
        unsubmittedEdits: unrunEditsView(state),
    });
}

/** Select one exact historical snapshot by ID. */
export function selectGradedSnapshot(state, snapshotId) {
    const view = gradedSnapshotView(state, snapshotId);
    if (!view.found) {
        return deepFreeze({ ok: false, state, selection: view, reason: 'UNKNOWN_SNAPSHOT' });
    }
    const next = deepFreeze({ ...state, selectedSnapshotId: snapshotId });
    return deepFreeze({ ok: true, state: next, selection: gradedSnapshotView(next, snapshotId) });
}

/**
 * Explanation banner shown when learner has edited code after the latest run/submit.
 */
export function unrunEditsView(state) {
    if (!state.snapshots.length) {
        return deepFreeze({ show: false, reason: 'NO_SNAPSHOT_YET', bannerText: '' });
    }
    const latest = state.snapshots[state.snapshots.length - 1];
    const differs = latest.codeSha256 !== state.draftCodeSha256 || latest.draftRevision !== state.draftRevision;
    return deepFreeze({
        show: differs,
        reason: differs ? 'EDITED_AFTER_SNAPSHOT' : null,
        snapshotId: latest.snapshotId,
        snapshotRevision: latest.draftRevision,
        currentRevision: state.draftRevision,
        bannerText: differs
            ? `Bạn đã sửa tiếp mã sau bản ${latest.actionLabel} gần nhất (${latest.snapshotId}, phiên bản ${latest.draftRevision} → hiện tại phiên bản ${state.draftRevision}). Thay đổi chưa chạy/nộp; kết quả cũ không phản ánh mã hiện tại.`
            : '',
    });
}

/** Latest verdict that genuinely belongs to the CURRENT draft version (never an old version's verdict). */
export function currentDraftVerdictView(state) {
    const matching = state.snapshots.filter((s) => s.codeSha256 === state.draftCodeSha256 && s.draftRevision === state.draftRevision);
    const latest = matching.length ? matching[matching.length - 1] : null;
    if (!latest || latest.status === 'pending' || !latest.verdict) {
        return deepFreeze({
            verdict: null,
            snapshotId: latest?.snapshotId || null,
            draftRevision: state.draftRevision,
            reason: latest ? 'CURRENT_SNAPSHOT_PENDING' : 'NO_SNAPSHOT_FOR_CURRENT_DRAFT',
            explanation: latest
                ? `Bản chạy cho phiên bản hiện tại (${latest.snapshotId}) đang chờ chấm.`
                : `Chưa có kết quả nào cho phiên bản mã hiện tại (${state.draftRevision}); không dùng verdict của mã cũ.`,
        });
    }
    return deepFreeze({
        verdict: latest.verdict,
        snapshotId: latest.snapshotId,
        draftRevision: state.draftRevision,
        reason: null,
        explanation: `Phán quyết ${latest.verdict} thuộc đúng phiên bản mã hiện tại (${latest.snapshotId}).`,
    });
}

/**
 * Explicit jump / return-to-error-line decision.
 * Moves ONLY if diagnostic's target version matches current draft version (both
 * `draftRevision` and `codeSha256`) and mapping is proven and in range.
 */
export function jumpToDiagnostic(state, { diagnosticId = null, snapshotId = null } = {}) {
    let diag = diagnosticId ? state.diagnostics.find((d) => d.id === diagnosticId) : null;
    if (!diag && snapshotId) {
        const list = state.diagnostics.filter((d) => d.snapshotId === snapshotId);
        diag = list.find((d) => d.jumpable) || list[0] || null;
    }
    if (!diag && !diagnosticId && !snapshotId && state.selectedSnapshotId) {
        const list = state.diagnostics.filter((d) => d.snapshotId === state.selectedSnapshotId);
        diag = list.find((d) => d.jumpable) || list[0] || null;
    }
    if (!diag) {
        return deepFreeze({
            moved: false,
            reason: 'NO_DIAGNOSTIC',
            selectionStart: null,
            selectionEnd: null,
            focusEditor: false,
            highlightLine: null,
            scrollToLine: null,
            explanation: 'Chưa có chẩn đoán nào để mở; không di chuyển con trỏ.',
        });
    }
    if (!diag.jumpable || !diag.position) {
        return deepFreeze({
            moved: false,
            diagnosticId: diag.id,
            snapshotId: diag.snapshotId,
            reason: diag.reason || 'UNMAPPABLE_LOCATION',
            selectionStart: null,
            selectionEnd: null,
            focusEditor: false,
            highlightLine: null,
            scrollToLine: null,
            explanation: `Vị trí lỗi không ánh xạ được chắc chắn (${diag.reason || 'UNMAPPABLE_LOCATION'}) hoặc không thuộc mã của bạn; chỉ hiện thông báo và liên kết snapshot ${diag.snapshotId}.`,
        });
    }
    const versionMatches = diag.codeSha256 === state.draftCodeSha256 && diag.targetRevision === state.draftRevision;
    if (!versionMatches) {
        return deepFreeze({
            moved: false,
            diagnosticId: diag.id,
            snapshotId: diag.snapshotId,
            reason: 'STALE_VERSION',
            targetRevision: diag.targetRevision,
            currentRevision: state.draftRevision,
            selectionStart: null,
            selectionEnd: null,
            focusEditor: false,
            highlightLine: null,
            scrollToLine: null,
            explanation: `Không nhảy tới dòng lỗi vì bạn đã sửa mã sau bản chẩn đoán: lỗi thuộc phiên bản ${diag.targetRevision} (snapshot ${diag.snapshotId}), mã hiện tại là phiên bản ${state.draftRevision}. Hãy chạy lại để có vị trí lỗi trên bản mới.`,
        });
    }
    const currentMap = buildSourceMap(state.draftSource);
    const freshPos = convertCoordinate(diag.coordinateInput, currentMap);
    if (!freshPos.ok) {
        return deepFreeze({
            moved: false,
            diagnosticId: diag.id,
            snapshotId: diag.snapshotId,
            reason: freshPos.reason || 'LINE_OUT_OF_RANGE',
            selectionStart: null,
            selectionEnd: null,
            focusEditor: false,
            highlightLine: null,
            scrollToLine: null,
            explanation: `Tọa độ lỗi nằm ngoài phạm vi dòng hiện tại (${freshPos.reason}); chỉ hiện thông báo và không di chuyển con trỏ.`,
        });
    }
    return deepFreeze({
        moved: true,
        diagnosticId: diag.id,
        snapshotId: diag.snapshotId,
        reason: null,
        selectionStart: freshPos.editorOffset,
        selectionEnd: freshPos.editorOffset,
        line: freshPos.line1,
        column: freshPos.column1Utf16,
        highlightLine: freshPos.line1,
        scrollToLine: freshPos.line1,
        focusEditor: true,
        keepFocusOnEditor: true,
        explanation: `Đã mở dòng ${freshPos.line1}, cột UTF-16 ${freshPos.column1Utf16} (offset ${freshPos.editorOffset}) trên phiên bản khớp ${state.draftRevision} và tô sáng dòng ${freshPos.line1}.`,
    });
}
