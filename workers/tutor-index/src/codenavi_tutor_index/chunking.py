"""Phase 84 NFC chunking with original codepoint offset mapping and atomic blocks.

Offsets [start, end) are ALWAYS Python codepoint indices into the ORIGINAL
(unmodified) text, half-open (start inclusive, end exclusive), so
`original_text[start:end]` is the exact original slice (including CRLF pairs or
NFD combining sequences if the source used them).
Python len()/slice counts Unicode codepoints; JavaScript UTF-16 length/slice counts
code units (an astral emoji is 1 in Python, 2 in JS UTF-16) — documented in README.
"""

from __future__ import annotations

import hashlib
import re
import unicodedata
from typing import Any

NORM_VER = "nfc-v1"
SPLITTER_VERSION = "atomic-md-sentence-v1"
DEFAULT_MAX_CHARS = 520


def normalize_nfc_with_map(original: str) -> tuple[str, list[tuple[int, int]]]:
    """Return (NFC text, per-normalized-codepoint [orig_start, orig_end) spans).

    - CRLF pair (`\\r\\n`, 2 original codepoints) maps to a single normalized LF
      whose span covers BOTH original codepoints.
    - NFD decomposed base + combining marks merge into one NFC composed codepoint
      whose span covers the full original base+marks range.
    - Astral emoji (codepoint >= U+10000) are single Python codepoints -> span of 1.
    """
    units: list[tuple[str, int, int]] = []
    i = 0
    n = len(original)
    while i < n:
        ch = original[i]
        if ch == "\r" and i + 1 < n and original[i + 1] == "\n":
            units.append(("\n", i, i + 2))
            i += 2
        else:
            units.append((ch, i, i + 1))
            i += 1

    nfd: list[tuple[str, int, int]] = []
    for ch, s, e in units:
        for dc in unicodedata.normalize("NFD", ch):
            nfd.append((dc, s, e))

    norm_chars: list[str] = []
    spans: list[tuple[int, int]] = []
    j = 0
    m = len(nfd)
    while j < m:
        k = j + 1
        if unicodedata.combining(nfd[j][0]) != 0:
            # Leading combining run until first starter.
            while k < m and unicodedata.combining(nfd[k][0]) != 0:
                k += 1
        else:
            while k < m and unicodedata.combining(nfd[k][0]) != 0:
                k += 1
        cluster = "".join(ch for ch, _, _ in nfd[j:k])
        composed = unicodedata.normalize("NFC", cluster)
        c_start = nfd[j][1]
        c_end = max(e for _, _, e in nfd[j:k])
        if len(composed) == k - j:
            for idx in range(k - j):
                norm_chars.append(composed[idx])
                spans.append((nfd[j + idx][1], nfd[j + idx][2]))
        else:
            for ch in composed:
                norm_chars.append(ch)
                spans.append((c_start, c_end))
        j = k
    return "".join(norm_chars), spans


def extract_atomic_blocks(norm_text: str) -> list[dict[str, Any]]:
    """Segment normalized text into heading, code, table and sentence spans."""
    lines: list[tuple[int, int, int, str]] = []
    pos = 0
    for raw_line in norm_text.splitlines(keepends=True):
        content = raw_line.rstrip("\r\n")
        lines.append((pos, pos + len(content), pos + len(raw_line), content))
        pos += len(raw_line)
    if pos < len(norm_text):
        lines.append((pos, len(norm_text), len(norm_text), norm_text[pos:]))

    blocks: list[dict[str, Any]] = []
    i = 0
    nlines = len(lines)
    while i < nlines:
        ls, lce, lle, content = lines[i]
        stripped = content.strip()
        if not stripped:
            i += 1
            continue

        if stripped.startswith("```") or stripped.startswith("~~~"):
            fence = stripped[:3]
            j = i + 1
            while j < nlines:
                if lines[j][3].strip().startswith(fence):
                    j += 1
                    break
                j += 1
            end_norm = lines[j - 1][2]
            blocks.append({"kind": "code", "ns": ls, "ne": end_norm})
            i = j
            continue

        if stripped.startswith("|"):
            j = i
            while j < nlines and lines[j][3].strip().startswith("|"):
                j += 1
            end_norm = lines[j - 1][1]
            blocks.append({"kind": "table", "ns": ls, "ne": end_norm})
            i = j
            continue

        if stripped.startswith("#"):
            blocks.append({"kind": "heading", "ns": ls, "ne": lce})
            i += 1
            continue

        # Paragraph: contiguous non-blank lines not special blocks.
        j = i
        while j < nlines:
            s2 = lines[j][3].strip()
            if not s2 or s2.startswith("#") or s2.startswith("|") or s2.startswith("```") or s2.startswith("~~~"):
                break
            j += 1
        p_start = lines[i][0]
        p_end = lines[j - 1][1]
        p_text = norm_text[p_start:p_end]
        # Sentence boundaries after . ! ? followed by whitespace + non-space, or block end.
        sent_start = 0
        sent_spans: list[tuple[int, int]] = []
        for match in re.finditer(r"[.!?](?:\s+|$)", p_text):
            # Avoid splitting decimals like 3.5 or version numbers.
            before = p_text[match.start() - 1] if match.start() > 0 else ""
            after = p_text[match.end()] if match.end() < len(p_text) else ""
            if before.isdigit() and after.isdigit():
                continue
            sent_end = p_start + match.end()
            sent_spans.append((p_start + sent_start, sent_end))
            sent_start = match.end()
        if p_start + sent_start < p_end:
            sent_spans.append((p_start + sent_start, p_end))
        elif not sent_spans:
            sent_spans.append((p_start, p_end))

        for s0, s1 in sent_spans:
            while s0 < s1 and norm_text[s0].isspace():
                s0 += 1
            while s1 > s0 and norm_text[s1 - 1].isspace():
                s1 -= 1
            if s0 < s1:
                blocks.append({"kind": "sentence", "ns": s0, "ne": s1})
        i = j

    return blocks


def chunk_id(source_id: str, rev: int | str, start: int, end: int, norm_ver: str = NORM_VER) -> str:
    payload = f"{source_id}|{rev}|{norm_ver}|{start}|{end}".encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def split_document(
    original_text: str,
    *,
    source_id: str,
    revision: int = 1,
    domain_id: str = "codenavi-public",
    acl_scope: str = "public",
    revocation_epoch: int = 0,
    max_chars: int = DEFAULT_MAX_CHARS,
    pillar: str = "general",
    approved_by: str = "reviewer-synthetic-01",
) -> list[dict[str, Any]]:
    norm_text, spans = normalize_nfc_with_map(original_text)
    blocks = extract_atomic_blocks(norm_text)

    ranges: list[tuple[int, int]] = []
    cur_ns: int | None = None
    cur_ne: int | None = None

    def flush() -> None:
        nonlocal cur_ns, cur_ne
        if cur_ns is not None and cur_ne is not None and cur_ne > cur_ns:
            ranges.append((cur_ns, cur_ne))
        cur_ns = cur_ne = None

    for block in blocks:
        kind, ns, ne = block["kind"], block["ns"], block["ne"]
        if kind in ("heading", "code", "table"):
            flush()
            if kind == "heading":
                cur_ns, cur_ne = ns, ne
            else:
                # Atomic table/code block is its own contiguous chunk, never split.
                ranges.append((ns, ne))
            continue

        # Sentence block: can attach to heading or group with sibling sentences.
        if cur_ns is None:
            cur_ns, cur_ne = ns, ne
        elif (ne - cur_ns) <= max_chars:
            cur_ne = ne
        else:
            flush()
            cur_ns, cur_ne = ns, ne
    flush()

    chunks: list[dict[str, Any]] = []
    for ns, ne in ranges:
        while ns < ne and norm_text[ns].isspace():
            ns += 1
        while ne > ns and norm_text[ne - 1].isspace():
            ne -= 1
        if ns >= ne:
            continue
        orig_start = spans[ns][0]
        orig_end = spans[ne - 1][1]
        content_norm = unicodedata.normalize("NFC", original_text[orig_start:orig_end])
        cid = chunk_id(source_id, revision, orig_start, orig_end)
        chunks.append(
            {
                "chunk_id": cid,
                "source_id": source_id,
                "revision": int(revision),
                "domain_id": domain_id,
                "acl_scope": acl_scope,
                "revocation_epoch": int(revocation_epoch),
                "not_hidden": True,
                "start": orig_start,
                "end": orig_end,
                "norm_ver": NORM_VER,
                "splitter_version": SPLITTER_VERSION,
                "text_hash": hashlib.sha256(content_norm.encode("utf-8")).hexdigest(),
                "content_norm": content_norm,
                "pillar": pillar,
                "approved_by": approved_by,
            }
        )
    return chunks


def manifest_checksum(chunks: list[dict[str, Any]]) -> str:
    ordered = sorted(chunks, key=lambda c: c["chunk_id"])
    payload = "\n".join(f"{c['chunk_id']}:{c['text_hash']}" for c in ordered)
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def diff_chunk_ids(old_chunks: list[dict[str, Any]], new_chunks: list[dict[str, Any]]) -> dict[str, list[str]]:
    old_map = {c["chunk_id"]: c for c in old_chunks}
    new_map = {c["chunk_id"]: c for c in new_chunks}
    old_ids = set(old_map)
    new_ids = set(new_map)
    return {
        "unchanged_chunk_ids": sorted(old_ids & new_ids),
        "changed_or_removed_chunk_ids": sorted(old_ids - new_ids),
        "added_chunk_ids": sorted(new_ids - old_ids),
    }
