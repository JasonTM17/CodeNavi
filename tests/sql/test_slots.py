import tempfile
import unittest
from pathlib import Path

from codenavi_sql.slots import Slot, SlotConfig


class SlotMountTests(unittest.TestCase):
    def test_named_volume_uses_per_slot_volume_subpath(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = SlotConfig(Path(tmp), {"postgresql": "", "mysql": ""}, slot_volume="codenavi_sql_slots")
            slot = Slot(config, "postgresql", "a" * 32)
            self.assertEqual(
                slot._socket_mount(),
                f"type=volume,src=codenavi_sql_slots,dst=/run/codenavi,volume-subpath={slot.id}/sockets",
            )

    def test_bind_mount_remains_available_outside_compose(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = SlotConfig(Path(tmp), {"postgresql": "", "mysql": ""})
            slot = Slot(config, "postgresql", "a" * 32)
            self.assertEqual(
                slot._socket_mount(),
                f"type=bind,src={slot.socket_path},dst=/run/codenavi",
            )


if __name__ == "__main__":
    unittest.main()
