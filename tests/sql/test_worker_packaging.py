"""A25 packaging guards: the SQL worker image must never run as root.

The runtime image ships the pull-mode judge only, so a root container would give
learner SQL (and any parser escape) full control of the host mount namespace.
These assertions pin the image contract statically; the live container proof is
Docker/Linux-only and stays NOT_RUN on a Windows host.
"""
from __future__ import annotations

from pathlib import Path
import unittest

DOCKERFILE = Path(__file__).resolve().parents[2] / "workers" / "sql" / "Dockerfile"


class SqlWorkerDockerfileTest(unittest.TestCase):
    def test_image_drops_root_and_owns_the_slot_directory(self):
        text = DOCKERFILE.read_text(encoding="utf-8")
        self.assertNotIn("USER root", text)
        self.assertNotIn("USER 0", text)
        self.assertIn("USER 1000:1000", text)
        self.assertIn("chown -R 1000:1000 /var/lib/codenavi-sql", text)
        # The unprivileged UID must be declared after the directory it owns.
        self.assertGreater(text.index("USER 1000:1000"), text.index("chown -R 1000:1000"))

    def test_image_only_ships_the_pull_worker_entrypoint(self):
        text = DOCKERFILE.read_text(encoding="utf-8")
        self.assertIn('ENTRYPOINT ["python", "-m", "codenavi_sql.cli"]', text)
        self.assertIn('CMD ["pull-worker"]', text)
        self.assertNotIn("/var/run/docker.sock", text)


if __name__ == "__main__":
    unittest.main()
