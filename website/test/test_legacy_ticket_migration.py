import contextlib
import importlib.util
import io
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch


path = Path(__file__).resolve().parents[1] / "scripts" / "migrate-legacy-tickets.py"
spec = importlib.util.spec_from_file_location("legacy_migration", path)
migration = importlib.util.module_from_spec(spec)
spec.loader.exec_module(migration)


class LegacyMigrationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.database = self.root / "bot.db"
        with sqlite3.connect(self.database) as db:
            db.execute("""CREATE TABLE tickets (
                id INTEGER, ticket_id TEXT, title TEXT, detail TEXT, ticket_type TEXT,
                status TEXT, priority TEXT, reporter TEXT, reporter_phone TEXT, group_id TEXT,
                group_name TEXT, pic TEXT, resolution TEXT, created_at TEXT, updated_at TEXT,
                closed_at TEXT, media_path TEXT, media_mimetype TEXT, media_caption TEXT)""")
            db.execute("""CREATE TABLE ticket_media (
                ticket_id INTEGER, id INTEGER, media_path TEXT, media_mimetype TEXT, media_caption TEXT)""")
            db.execute("""INSERT INTO tickets VALUES
                (1, 'TKT1', 'Judul', 'Detail', 'TASK', 'BARU', 'NORMAL', '', '', '', '',
                '', '', '2026-01-01', '2026-01-01', '', 'media/a.jpg', 'image/jpeg', '')""")
            db.execute("INSERT INTO ticket_media VALUES (1, 1, 'media/a.jpg', 'image/jpeg', 'foto')")
        db.close()
        (self.root / "media").mkdir()
        (self.root / "media" / "a.jpg").write_bytes(b"fake photo")

    def test_import_media_once_and_skip_existing(self):
        requests = []
        def fake_request(url, token="", data=None, content_type="application/json"):
            requests.append((url, data))
            if data is None:
                return {"items": [], "totalPages": 1}
            self.assertEqual(data.count(b'name="photos"'), 1)
            self.assertIn(b"Judul\nDetail", data)
            return {"ticket_id": "TKT1", "photos": ["stored.jpg"]}
        with patch.object(migration, "request_json", side_effect=fake_request), contextlib.redirect_stdout(io.StringIO()):
            self.assertTrue(migration.run(self.database, self.root, "http://test", "token", True))
        self.assertEqual(len(requests), 2)

        with patch.object(migration, "request_json", return_value={"items": [{"ticket_id": "tkt1"}], "totalPages": 1}) as req, contextlib.redirect_stdout(io.StringIO()):
            self.assertTrue(migration.run(self.database, self.root, "http://test", "token", True))
        self.assertEqual(req.call_count, 1)

    def test_missing_media_does_not_create_ticket(self):
        (self.root / "media" / "a.jpg").unlink()
        with patch.object(migration, "request_json", return_value={"items": [], "totalPages": 1}) as req, contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            self.assertFalse(migration.run(self.database, self.root, "http://test", "token", True))
        self.assertEqual(req.call_count, 1)


if __name__ == "__main__":
    unittest.main()
