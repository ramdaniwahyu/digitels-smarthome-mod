#!/usr/bin/env python3
"""Pulihkan tiket dari database PocketBase hasil `.recover` ke PocketBase yang aktif.

Tiket yang ID-nya sudah ada dilewati. File foto/video dibaca dari folder storage
database lama (pb_data/storage/<collectionId>/<recordId>/<file>).
"""

import argparse
import getpass
import json
import mimetypes
from pathlib import Path
import sqlite3
import sys
import uuid

import importlib.util

_spec = importlib.util.spec_from_file_location("migrate_legacy", Path(__file__).with_name("migrate-legacy-tickets.py"))
migrate = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(migrate)

TEXT_FIELDS = [
    "ticket_id", "type", "status", "priority", "content", "reporter", "reporter_phone",
    "group_id", "group_name", "pic", "created_at", "updated_at", "resolution", "updates",
    "progress_updates", "closed_at", "updated_by", "message_id", "schedule_run_id",
]
FILE_FIELDS = ["photo", "photos"]


def file_names(value):
    text = str(value or "").strip()
    if not text:
        return []
    if text.startswith("["):
        try:
            return [str(item) for item in json.loads(text) if item]
        except ValueError:
            return []
    return [text]


def multipart(fields, files):
    boundary = "restore-" + uuid.uuid4().hex
    parts = []
    for key, value in fields.items():
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"\r\n\r\n'.encode()
                     + value.encode("utf-8") + b"\r\n")
    for field, path in files:
        mime = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{field}"; filename="{path.name}"\r\nContent-Type: {mime}\r\n\r\n'.encode()
                     + path.read_bytes() + b"\r\n")
    parts.append(f"--{boundary}--\r\n".encode())
    return b"".join(parts), f"multipart/form-data; boundary={boundary}"


def run(database, storage, base, token, apply):
    connection = sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True)
    connection.row_factory = sqlite3.Row
    try:
        collection = connection.execute("SELECT id FROM _collections WHERE name = 'bot_tickets'").fetchone()
        collection_id = collection["id"] if collection else ""
        columns = {row["name"] for row in connection.execute("PRAGMA table_info(bot_tickets)")}
        rows = connection.execute("SELECT * FROM bot_tickets ORDER BY created_at").fetchall()
        ids = migrate.existing_ids(base, token)
        done = skipped = missing_files = 0
        for row in rows:
            identifier = str(row["ticket_id"] or "").strip()
            if not identifier or identifier.casefold() in ids:
                skipped += 1
                continue
            fields = {key: str(row[key] or "") for key in TEXT_FIELDS if key in columns}
            files = []
            for field in FILE_FIELDS:
                if field not in columns:
                    continue
                for name in file_names(row[field]):
                    path = storage / collection_id / row["id"] / name
                    if path.is_file():
                        if ("photos", path) not in files:
                            files.append(("photos", path))
                    else:
                        missing_files += 1
                        print(f"PERINGATAN {identifier}: file tidak ada: {name}", file=sys.stderr)
            if apply:
                body, content_type = multipart(fields, files)
                migrate.request_json(base + "/api/collections/bot_tickets/records", token, body, content_type)
            done += 1
            ids.add(identifier.casefold())
        label = "dipulihkan" if apply else "siap dipulihkan"
        print(f"Total sumber: {len(rows)}; {label}: {done}; dilewati: {skipped}; file hilang: {missing_files}")
    finally:
        connection.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", required=True, type=Path, help="data_pulih.db")
    parser.add_argument("--storage", required=True, type=Path, help="pb_data/storage dari database lama")
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    if not args.db.is_file() or not args.storage.is_dir():
        parser.error("Database atau folder storage tidak ditemukan.")
    base = "http://127.0.0.1:8090"
    email = input("Email superuser PocketBase: ").strip()
    password = getpass.getpass("Password superuser PocketBase: ")
    auth = migrate.request_json(base + "/api/collections/_superusers/auth-with-password", data=json.dumps({
        "identity": email, "password": password,
    }).encode())
    run(args.db, args.storage, base, auth["token"], args.apply)


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, OSError, sqlite3.Error, KeyError) as error:
        print(f"Pemulihan gagal: {error}", file=sys.stderr)
        sys.exit(1)
