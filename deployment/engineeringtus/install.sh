#!/usr/bin/env bash
#
# Installer one-shot untuk engineeringTus.
#
#   sudo bash deployment/engineeringtus/install.sh
#
# Fungsi:
#   1. Memastikan Docker + Compose tersedia.
#   2. Membuat file .env di root repository (dengan secret acak) bila belum ada.
#   3. Membuat folder data persisten.
#   4. Build & menjalankan seluruh stack (frontend, backend, bot, PocketBase, Mosquitto).
#
# Installer TIDAK menimpa .env yang sudah ada supaya secret & konfigurasi
# tidak hilang saat dijalankan ulang.
#
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SOURCE_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
ENV_FILE="$SOURCE_ROOT/.env"
ENV_EXAMPLE="$SOURCE_ROOT/.env.example"
DATA_DIR="$SCRIPT_DIR/data"

cd "$SOURCE_ROOT"

echo "==> engineeringTus installer"
echo "    source : $SOURCE_ROOT"
echo

# ---------------------------------------------------------------------------
# 1. Cek prasyarat
# ---------------------------------------------------------------------------
if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
  echo "Docker Engine dan plugin Docker Compose harus sudah terpasang." >&2
  exit 1
fi

if ! docker info >/dev/null 2>&1; then
  echo "Tidak dapat mengakses Docker. Jalankan dengan sudo atau tambahkan user ke grup docker." >&2
  exit 1
fi

if [[ ! -f "$ENV_EXAMPLE" ]]; then
  echo "File .env.example tidak ditemukan di $SOURCE_ROOT." >&2
  exit 1
fi

# ---------------------------------------------------------------------------
# 2. Folder data persisten
# ---------------------------------------------------------------------------
echo "==> Menyiapkan folder data"
mkdir -p \
  "$DATA_DIR/pocketbase/pb_data" \
  "$DATA_DIR/pocketbase/pb_migrations" \
  "$DATA_DIR/pocketbase/pb_hooks" \
  "$DATA_DIR/mosquitto/data" \
  "$DATA_DIR/mosquitto/log" \
  "$DATA_DIR/bot" \
  "$DATA_DIR/n8n/data" \
  "$DATA_DIR/n8n/postgres"

# ---------------------------------------------------------------------------
# 3. File .env
# ---------------------------------------------------------------------------
random_secret() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
  else
    head -c 48 /dev/urandom | od -An -tx1 | tr -d ' \n'
  fi
}

write_env_value() {
  local key="$1"
  local value="$2"
  local escaped="$value"
  escaped="${escaped//\\/\\\\}"
  escaped="${escaped//&/\\&}"
  escaped="${escaped//|/\\|}"

  if grep -q "^${key}=" "$ENV_FILE"; then
    sed -i "s|^${key}=.*|${key}=${escaped}|" "$ENV_FILE"
  else
    printf '%s=%s\n' "$key" "$value" >>"$ENV_FILE"
  fi
}

if [[ -f "$ENV_FILE" ]]; then
  echo "==> File .env sudah ada, tidak ditimpa"
else
  echo "==> Membuat .env"
  cp "$ENV_EXAMPLE" "$ENV_FILE"

  jwt_secret="$(random_secret)"
  bot_token="$(random_secret)"

  # Ganti placeholder secret dengan nilai acak.
  sed -i "s|^JWT_SECRET=.*|JWT_SECRET=${jwt_secret}|" "$ENV_FILE"
  sed -i "s|^BOT_SERVICE_TOKEN=.*|BOT_SERVICE_TOKEN=${bot_token}|" "$ENV_FILE"

  chmod 600 "$ENV_FILE"
  echo "    JWT_SECRET & BOT_SERVICE_TOKEN dibuat otomatis"
fi

# ---------------------------------------------------------------------------
# 4. Kredensial PocketBase
# ---------------------------------------------------------------------------
echo
echo "==> Konfigurasi kredensial PocketBase (database)"
current_pb_email="$(grep -E '^POCKETBASE_EMAIL=' "$ENV_FILE" | cut -d= -f2- || true)"
current_pb_password="$(grep -E '^POCKETBASE_PASSWORD=' "$ENV_FILE" | cut -d= -f2- || true)"

read -r -p "Email superuser PocketBase [${current_pb_email}]: " pb_email
pb_email="${pb_email:-$current_pb_email}"
read -r -s -p "Password superuser PocketBase: " pb_password
echo
pb_password="${pb_password:-$current_pb_password}"

if [[ -z "$pb_email" || "$pb_email" == "admin@example.com" ]]; then
  echo "Email superuser PocketBase wajib diisi (dipakai backend membuat collection & login admin)." >&2
  exit 1
fi

if [[ -z "$pb_password" || "$pb_password" == "ganti-dengan-password-kuat" ]]; then
  echo "Password superuser PocketBase wajib diisi." >&2
  exit 1
fi

write_env_value "POCKETBASE_EMAIL" "$pb_email"
write_env_value "POCKETBASE_PASSWORD" "$pb_password"

current_pb_public_url="$(grep -E '^POCKETBASE_PUBLIC_URL=' "$ENV_FILE" | cut -d= -f2- || true)"
read -r -p "URL publik PocketBase, mis. https://domain-anda.com/pb [${current_pb_public_url}]: " pb_public_url
pb_public_url="${pb_public_url:-$current_pb_public_url}"
if [[ -n "$pb_public_url" ]]; then
  write_env_value "POCKETBASE_PUBLIC_URL" "$pb_public_url"
fi
if [[ "$pb_public_url" == *localhost* || "$pb_public_url" == *127.0.0.1* ]]; then
  echo "PERINGATAN: POCKETBASE_PUBLIC_URL masih mengarah ke localhost."
  echo "  Atur URL ini ke domain HTTPS Cloudflare di .env root sebelum memakai file PocketBase dari browser."
fi

# ---------------------------------------------------------------------------
# 5. Build & jalankan
# ---------------------------------------------------------------------------
echo
echo "==> Build image & menjalankan seluruh stack (bisa memakan waktu beberapa menit)"
docker compose up -d --build

echo
echo "==> Menunggu service siap"
for _ in $(seq 1 30); do
  if docker compose exec -T backend wget --no-verbose --tries=1 --spider http://127.0.0.1:3001/api/health >/dev/null 2>&1; then
    break
  fi
  sleep 2
done

echo
echo "==> Status service"
docker compose ps
echo
echo "==> Health check"
docker compose exec -T backend wget --no-verbose --tries=1 --spider http://127.0.0.1:3001/api/health && echo "backend OK" || echo "backend belum merespon"
docker compose exec -T bot wget --no-verbose --tries=1 --spider http://127.0.0.1:3002/health && echo "bot OK" || echo "bot belum merespon"
docker compose exec -T web wget --no-verbose --tries=1 --spider http://127.0.0.1/health && echo "website OK" || echo "website belum merespon"
web_port="$(grep -E '^WEB_PORT=' "$ENV_FILE" | cut -d= -f2- || true)"
web_port="${web_port:-8080}"
echo
echo "Website domain: atur Cloudflare Tunnel ke http://127.0.0.1:${web_port}"
echo "Origin lokal website: http://127.0.0.1:${web_port}"
echo "Health API: http://127.0.0.1:${web_port}/api/health"
echo "PocketBase (localhost server) : http://127.0.0.1:8090/_/"
echo
echo "Langkah berikutnya:"
echo "  1. Buka dashboard website -> menu 'Bot Engineering' -> klik Start -> pindai QR WhatsApp."
echo "  2. Login admin website memakai kredensial PocketBase di atas."
echo "  3. Landing page -> 'Data Masuk' menampilkan ticket yang masuk."
echo
echo "Log     : docker compose logs -f"
echo "Update  : git pull && docker compose up -d --build"
echo "Stop    : docker compose stop"
