#!/usr/bin/env bash
set -euo pipefail
DEPLOY_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(dirname "$DEPLOY_DIR")"
NODE="$(command -v node)"
CLAUDE="$(command -v claude || true)"
[ -n "$CLAUDE" ] || echo "Aviso: claude não encontrado no PATH; os jobs que usam o Claude vão falhar."
UNIT_PATH="$(dirname "$NODE")${CLAUDE:+:$(dirname "$CLAUDE")}:/usr/local/bin:/usr/bin:/bin"
DEST="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"

mkdir -p "$DEST"
for f in "$DEPLOY_DIR"/wa-*.service "$DEPLOY_DIR"/wa-*.timer; do
  sed -e "s|@ROOT@|$ROOT|g" -e "s|@NODE@|$NODE|g" -e "s|@PATH@|$UNIT_PATH|g" "$f" > "$DEST/$(basename "$f")"
done
systemctl --user daemon-reload
systemctl --user enable --now wa-collector.service wa-anuncios.timer wa-profissional.timer
systemctl --user restart wa-collector.service
loginctl show-user "$USER" -p Linger | grep -q yes || echo "Aviso: linger desligado; os serviços só rodam com sua sessão aberta (sudo loginctl enable-linger $USER)."
systemctl --user --no-pager status wa-collector.service wa-anuncios.timer wa-profissional.timer | head -20
