#!/usr/bin/env python3
"""Import legacy SQLite tickets to a local PocketBase, skipping existing IDs."""

import argparse
import collections
import getpass
import json
import mimetypes
from pathlib import Path
import sqlite3
import sys
import urllib.error
import urllib.parse
import urllib.request
import uuid

MAX_FILES = 20
MAX_FILE_BYTES = 30 * 1024 * 1024
ALLOWED_MIME = {"image/jpeg", "image/png", "image/webp", "image/gif", "video/mp4"}


def request_json(url, token="", data=None, content_type="application/json"):
    headers = {"Accept": "application/json"}
    if token:
        headers["Authorization"] = token
    if data is not None:
        headers["Content-Type"] = content_type
    req = urllib.request.Request(url, data=data, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=60) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        detail = error.read(2048).decode("utf-8", errors="replace")
        raise RuntimeError(f"PocketBase HTTP {error.code}: {detail}") from error


def existing_ids(base, token):
    ids = set()
    page = 1
    while True:
        query = urllib.parse.urlencode({"page": page, "perPage": 200, "fields": "ticket_id"})
        data = request_json(f"{base}/api/collections/bot_tickets/records?{query}", token)
        ids.update(str(item.get("ticket_id") or "").strip().casefold() for item in data["items"])
        if page >= data["totalPages"]:
            return ids
        page += 1


def media_items(row, attachments, data_root):
    items = []
    seen = set()
    for source in [row, *attachments]:
        path = str(source["media_path"] or "").strip()
        if not path or path in seen:
            continue
        seen.add(path)
        target = (data_root / path).resolve()
        if not target.is_relative_to(data_root) or not target.is_file():
            raise ValueError(f"File media tidak tersedia atau di luar folder data: {path}")
        mime = str(source["media_mimetype"] or "").split(";")[0].strip().lower()
        if mime == "image/jpg":
            mime = "image/jpeg"
        if not mime:
            mime = mimetypes.guess_type(target.name)[0] or ""
        if mime not in ALLOWED_MIME or target.stat().st_size > MAX_FILE_BYTES:
            raise ValueError(f"Format atau ukuran media tidak didukung: {path}")
        items.append((target, mime))
    if len(items) > MAX_FILES:
        raise ValueError(f"Jumlah media melebihi {MAX_FILES}")
    return items


def ticket_fields(row, attachments):
    title = str(row["title"] or "").strip()
    detail = str(row["detail"] or "").strip()
    content = "\n".join(part for part in (title, detail if detail != title else "") if part)
    captions = list(dict.fromkeys(str(item["media_caption"] or "").strip()
                                  for item in [row, *attachments] if str(item["media_caption"] or "").strip()))
    if captions:
        content += "\n\nKeterangan media:\n" + "\n".join(captions)
    fields = {
        "ticket_id": str(row["ticket_id"] or "").strip(),
        "type": row["ticket_type"] or "",
        "content": content,
    }
    for key in ("status", "priority", "reporter", "reporter_phone", "group_id", "group_name",
                "pic", "resolution", "created_at", "updated_at", "closed_at"):
        fields[key] = str(row[key] or "")
    return fields


def multipart(fields, media):
    boundary = "migration-" + uuid.uuid4().hex
    parts = []
    for key, value in fields.items():
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"\r\n\r\n'.encode()
                     + value.encode("utf-8") + b"\r\n")
    for index, (path, mime) in enumerate(media):
        extension = mimetypes.guess_extension(mime) or ".bin"
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="photos"; filename="media-{index}{extension}"\r\nContent-Type: {mime}\r\n\r\n'.encode()
                     + path.read_bytes() + b"\r\n")
    parts.append(f"--{boundary}--\r\n".encode())
    return b"".join(parts), f"multipart/form-data; boundary={boundary}"


def run(database, data_root, base, token, apply=False):
    connection = sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True)
    connection.row_factory = sqlite3.Row
    try:
        tickets = connection.execute("SELECT * FROM tickets ORDER BY id").fetchall()
        by_ticket = collections.defaultdict(list)
        for item in connection.execute("SELECT * FROM ticket_media ORDER BY id"):
            by_ticket[item["ticket_id"]].append(item)
        ids = existing_ids(base, token)
        counts = collections.Counter()
        for row in tickets:
            identifier = str(row["ticket_id"] or "").strip()
            normalized = identifier.casefold()
            if not identifier:
                print("ERROR: tiket tanpa ID; dilewati", file=sys.stderr)
                counts["error"] += 1
                continue
            if normalized in ids:
                counts["duplicate"] += 1
                continue
            try:
                attachments = by_ticket[row["id"]]
                media = media_items(row, attachments, data_root.resolve())
                fields = ticket_fields(row, attachments)
                if apply:
                    body, content_type = multipart(fields, media)
                    result = request_json(base + "/api/collections/bot_tickets/records", token, body, content_type)
                    if result.get("ticket_id") != identifier or len(result.get("photos") or []) != len(media):
                        raise RuntimeError("Hasil penyimpanan tidak sesuai; hentikan dan periksa PocketBase.")
                    counts["imported"] += 1
                else:
                    counts["ready"] += 1
                ids.add(normalized)
            except (ValueError, OSError) as error:
                print(f"ERROR {identifier}: {error}", file=sys.stderr)
                counts["error"] += 1
            except RuntimeError as error:
                raise RuntimeError(f"Tiket {identifier}: {error}. Hentikan dan periksa sebelum mengulang.") from error
        print(f"Total sumber: {len(tickets)}; duplikat dilewati: {counts['duplicate']}; "
              f"siap: {counts['ready']}; diimpor: {counts['imported']}; bermasalah: {counts['error']}")
        return counts["error"] == 0
    finally:
        connection.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", required=True, type=Path)
    parser.add_argument("--data-dir", required=True, type=Path)
    parser.add_argument("--apply", action="store_true", help="Simpan ke PocketBase; default hanya pemeriksaan.")
    args = parser.parse_args()
    if not args.db.is_file() or not args.data_dir.is_dir():
        parser.error("Database atau folder data sumber tidak ditemukan.")
    base = "http://127.0.0.1:8090"
    email = input("Email superuser PocketBase: ").strip()
    password = getpass.getpass("Password superuser PocketBase: ")
    auth = request_json(base + "/api/collections/_superusers/auth-with-password", data=json.dumps({
        "identity": email, "password": password,
    }).encode())
    if not run(args.db, args.data_dir, base, auth["token"], args.apply):
        return 2
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (RuntimeError, OSError, sqlite3.Error, KeyError) as error:
        print(f"Migrasi gagal: {error}", file=sys.stderr)
        sys.exit(1)
