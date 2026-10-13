#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SOURCE_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
INSTALL_DIR="/opt/engineeringtus"
COMPOSE_FILE="$INSTALL_DIR/docker-compose.yml"
ENV_FILE="$INSTALL_DIR/.env"
BACKEND_ENV_FILE="$INSTALL_DIR/backend.env"
NGINX_SNIPPET="$INSTALL_DIR/nginx-website-location.conf"

if [[ "$SOURCE_ROOT" == "$INSTALL_DIR" ]]; then
  echo "Clone repository di direktori selain $INSTALL_DIR agar file deployment tidak menimpa source." >&2
  exit 1
fi

if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
  echo "Docker Engine dan plugin Docker Compose harus sudah terpasang." >&2
  exit 1
fi

if ! docker info >/dev/null 2>&1; then
  echo "Tidak dapat mengakses Docker. Jalankan dengan sudo atau tambahkan user ke grup docker." >&2
  exit 1
fi

if [[ -e "$ENV_FILE" || -e "$BACKEND_ENV_FILE" || -e "$COMPOSE_FILE" ||
      -e "$INSTALL_DIR/backend-data" || -e "$NGINX_SNIPPET" ]]; then
  echo "File/folder deployment sudah ada; installer tidak akan menimpa data atau secret." >&2
  echo "Periksa direktori: $INSTALL_DIR" >&2
  exit 1
fi

mapfile -t networks < <(docker network ls --format '{{.Name}}')
if [[ ${#networks[@]} -eq 0 ]]; then
  echo "Tidak ada Docker network yang ditemukan." >&2
  exit 1
fi

echo "Pilih Docker network yang digunakan container Nginx, PocketBase, dan Mosquitto:"
for i in "${!networks[@]}"; do
  printf '  %d) %s\n' "$((i + 1))" "${networks[$i]}"
done

read -r -p "Nomor network: " network_choice
if [[ ! "$network_choice" =~ ^[0-9]+$ ]] ||
   (( network_choice < 1 || network_choice > ${#networks[@]} )); then
  echo "Pilihan network tidak valid." >&2
  exit 1
fi
network="${networks[$((network_choice - 1))]}"

mapfile -t containers < <(docker network inspect --format '{{range .Containers}}{{println .Name}}{{end}}' "$network" | sort)
if [[ ${#containers[@]} -eq 0 ]]; then
  echo "Network '$network' belum memiliki container. Pilih network aplikasi yang sedang aktif." >&2
  exit 1
fi

select_container() {
  local label="$1"
  local choice
  echo >&2
  echo "$label (harus berada di network '$network'):" >&2
  for i in "${!containers[@]}"; do
    printf '  %d) %s\n' "$((i + 1))" "${containers[$i]}" >&2
  done
  read -r -p "Nomor container: " choice >&2
  if [[ ! "$choice" =~ ^[0-9]+$ ]] ||
     (( choice < 1 || choice > ${#containers[@]} )); then
    echo "Pilihan container tidak valid." >&2
    return 1
  fi
  printf '%s' "${containers[$((choice - 1))]}"
}

pocketbase_container="$(select_container 'Pilih container PocketBase')"
mqtt_container="$(select_container 'Pilih container Mosquitto/MQTT')"

default_pb_url="http://${pocketbase_container}:8090"
read -r -p "URL internal PocketBase [${default_pb_url}]: " pocketbase_url
pocketbase_url="${pocketbase_url:-$default_pb_url}"
if [[ ! "$pocketbase_url" =~ ^https?:// ]]; then
  echo "URL PocketBase harus diawali http:// atau https://." >&2
  exit 1
fi

read -r -p "URL PocketBase yang dapat diakses browser (domain publik) [${pocketbase_url}]: " pocketbase_public_url
pocketbase_public_url="${pocketbase_public_url:-$pocketbase_url}"
if [[ ! "$pocketbase_public_url" =~ ^https?:// ]]; then
  echo "URL publik PocketBase harus diawali http:// atau https://." >&2
  exit 1
fi

default_mqtt_url="mqtt://${mqtt_container}:1883"
read -r -p "URL MQTT internal [${default_mqtt_url}]: " mqtt_url
mqtt_url="${mqtt_url:-$default_mqtt_url}"
if [[ ! "$mqtt_url" =~ ^mqtts?:// ]]; then
  echo "URL MQTT harus diawali mqtt:// atau mqtts://." >&2
  exit 1
fi

read -r -p "Email superuser PocketBase: " pocketbase_email
if [[ -z "$pocketbase_email" ]]; then
  echo "Email superuser PocketBase tidak boleh kosong." >&2
  exit 1
fi
read -r -s -p "Password superuser PocketBase: " pocketbase_password
echo
if [[ -z "$pocketbase_password" ]]; then
  echo "Password superuser PocketBase tidak boleh kosong." >&2
  exit 1
fi

if ! command -v openssl >/dev/null 2>&1; then
  echo "openssl diperlukan untuk membuat JWT_SECRET secara aman." >&2
  exit 1
fi
jwt_secret="$(openssl rand -hex 32)"

quote_env_value() {
  local value="$1"
  value="${value//\\/\\\\}"
  value="${value//\"/\\\"}"
  value="${value//\$/\$\$}"
  printf '"%s"' "$value"
}

umask 077
mkdir -p "$INSTALL_DIR"
{
  printf 'DOCKER_NETWORK=%s\n' "$(quote_env_value "$network")"
  printf 'SOURCE_ROOT=%s\n' "$(quote_env_value "$SOURCE_ROOT")"
} > "$ENV_FILE"

{
  printf 'BACKEND_PORT=3001\n'
  printf 'JWT_SECRET=%s\n' "$(quote_env_value "$jwt_secret")"
  printf 'POCKETBASE_URL=%s\n' "$(quote_env_value "$pocketbase_url")"
  printf 'POCKETBASE_PUBLIC_URL=%s\n' "$(quote_env_value "$pocketbase_public_url")"
  printf 'POCKETBASE_EMAIL=%s\n' "$(quote_env_value "$pocketbase_email")"
  printf 'POCKETBASE_PASSWORD=%s\n' "$(quote_env_value "$pocketbase_password")"
  printf 'MQTT_BROKER_URL=%s\n' "$(quote_env_value "$mqtt_url")"
} > "$BACKEND_ENV_FILE"
chmod 600 "$ENV_FILE" "$BACKEND_ENV_FILE"
cp "$SCRIPT_DIR/docker-compose.backend.yml" "$COMPOSE_FILE"

cat > "$NGINX_SNIPPET" <<'NGINX'
location / {
    resolver 127.0.0.11 valid=10s ipv6=off;
    set $website_upstream engineeringtus-web:80;
    proxy_pass http://$website_upstream;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    client_max_body_size 200m;
}
NGINX

echo
echo "Membuat frontend+backend; container Nginx, Mosquitto, dan PocketBase yang ada tidak akan diubah."
docker compose --project-directory "$INSTALL_DIR" --env-file "$ENV_FILE" -f "$COMPOSE_FILE" up -d --build

echo
echo "Backend aktif. Tes backend internal:"
echo "  docker exec engineeringtus-backend node -e \"fetch('http://127.0.0.1:3001/api/health').then(r=>r.text()).then(console.log)\""
echo
echo "Pada server block Nginx yang ada, ganti location / lama dengan konfigurasi ini:"
cat "$NGINX_SNIPPET"
echo
echo "Container Nginx yang ada perlu bergabung ke network '$network' agar hostname engineeringtus-web dapat di-resolve."
echo "File deployment, config, dan data berada di: $INSTALL_DIR"
echo "Log aplikasi: docker compose --env-file $ENV_FILE -f $COMPOSE_FILE logs -f"
