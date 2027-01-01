"""Single Python reader for ``infra/docker/images.lock.json``.

Python twin of ``infra/release/lib/image-pins.mjs``: the lock is the one place the container
images this project ships are pinned, so no Python test may carry its own
``repo:tag@sha256:...`` literal. Those literals drifted from the lock without anything failing:
the SQL and tutor suites booted ``postgres:17@sha256:00bac32e...`` and
``mysql:8.4@sha256:40cbe63f...`` while the lock (and compose.yaml) ship
``postgres:17-bookworm@sha256:1eff563f...`` and ``mysql:8.4@sha256:8c233bad...``. Resolve every
pin through this module instead, and let ``tests/infra/docker-image-pins.test.mjs`` fail on a
literal pin that reappears.

Fail-closed by design: a missing lock, a missing key, a non-string value or a reference whose
digest is not a 64-hex (or ``sha256:``-prefixed) value raises here instead of silently falling
back to a mutable tag. No network, no Docker, no cwd assumptions - the lock is resolved from this
module's location unless ``root`` is given.
"""

from __future__ import annotations

import json
from pathlib import Path
import re

DEFAULT_ROOT = Path(__file__).resolve().parents[2]
LOCK_RELATIVE_PARTS = ("infra", "docker", "images.lock.json")
LOCK_RELATIVE_PATH = Path(*LOCK_RELATIVE_PARTS)

_DIGEST = re.compile(r"^(?:[0-9a-f]{64}|sha256:[0-9a-f]{64})$")

_CACHE: dict[Path, dict[str, object]] = {}


class ImageLockError(RuntimeError):
    """The lock cannot answer a pin request; never substitute a mutable tag."""


def _images(root: Path | None = None) -> dict[str, object]:
    resolved = (DEFAULT_ROOT if root is None else Path(root)).resolve()
    cached = _CACHE.get(resolved)
    if cached is not None:
        return cached
    lock_path = resolved.joinpath(*LOCK_RELATIVE_PARTS)
    try:
        text = lock_path.read_text(encoding="utf-8")
    except OSError as error:
        raise ImageLockError(f"Cannot read {LOCK_RELATIVE_PATH.as_posix()}: {error}") from error
    try:
        lock = json.loads(text)
    except json.JSONDecodeError as error:
        raise ImageLockError(f"{LOCK_RELATIVE_PATH.as_posix()} must parse as JSON: {error}") from error
    images = lock.get("images") if isinstance(lock, dict) else None
    if not isinstance(images, dict) or not images:
        raise ImageLockError(f'{LOCK_RELATIVE_PATH.as_posix()} must expose a non-empty "images" object')
    _CACHE[resolved] = images
    return images


def locked_image_ref(key: str, root: Path | None = None) -> str:
    """Full pinned reference (``repo:tag@sha256:<64 hex>``) for a lock key, e.g. ``POSTGRES_IMAGE``."""
    ref = _images(root).get(key)
    if not isinstance(ref, str) or not ref.strip():
        raise ImageLockError(f'Missing lock entry "{key}" in {LOCK_RELATIVE_PATH.as_posix()}')
    trimmed = ref.strip()
    name, separator, digest = trimmed.rpartition("@")
    if not name or separator != "@" or not _DIGEST.match(digest):
        raise ImageLockError(f'Lock entry "{key}" is not digest-pinned: {trimmed}')
    return trimmed


def locked_image_digest(key: str, root: Path | None = None) -> str:
    """Digest only (``sha256:<64 hex>``) for a lock key."""
    ref = locked_image_ref(key, root)
    return ref[ref.rindex("@") + 1:]


def locked_image_name(key: str, root: Path | None = None) -> str:
    """Repository and tag without the digest (``repo:tag``) for a lock key."""
    ref = locked_image_ref(key, root)
    return ref[: ref.rindex("@")]


def locked_image_keys(root: Path | None = None) -> list[str]:
    """Every key the lock declares, sorted - lets a gate name what it is allowed to pin."""
    return sorted(_images(root).keys())
