#!/usr/bin/env bash
set -euo pipefail
umask 077
stage="$1"
[[ "$stage" =~ ^release\.[a-zA-Z0-9]+$ ]]
[[ "$PWD" == "$HOME/.local/share/blitzscrim-bot" && "$UID" != 0 ]]
exec 9>.deploy.lock
flock -n 9 || { echo "Another deployment is in progress."; exit 1; }
unit=blitzscrim-bot.service
units="$HOME/.config/systemd/user"
mkdir -p "$units"
if ! systemctl --user show-environment >/dev/null; then
  echo "User systemd unavailable. Ask the administrator to enable a user session and lingering for $USER."
  exit 1
fi
if [[ -s "$HOME/.nvm/nvm.sh" ]]; then
  set +u
  source "$HOME/.nvm/nvm.sh"
  set -u
fi
if ! command -v npm >/dev/null || ! node -e 'const [major,minor]=process.versions.node.split(".").map(Number); process.exit(major>22 || major===22 && minor>=12 ? 0 : 1)' ; then
  echo "Node.js 22.12+ and npm required in your SSH session. No system packages changed."
  exit 1
fi
(
  cd "$stage"
  chmod 600 .env
  ln -s "$(node -p 'process.execPath')" node-bin
  npm ci --omit=dev --ignore-scripts --no-audit --no-fund
  npm test
  node -e 'const e=require("dotenv").parse(require("fs").readFileSync(".env")); if(e.SITE_URL?.replace(/\/$/,"")!=="https://blitzscrim.sneeko.fr" || !["TOKEN","CLIENT_ID","CW_BOT_SECRET","CW_REQUESTS_CHANNEL_ID","CW_FEED_CHANNEL_ID"].every(k=>e[k]))process.exit(1)'
)
if [[ -e "$units/$unit" ]] && ! grep -Fq '/.local/share/blitzscrim-bot/current/' "$units/$unit"; then
  echo "Service name already in use. Stopping."
  exit 1
fi
old=$(readlink current || true)
install -m 600 "$stage/cw-trainings-bot.service" "$units/$unit"
systemctl --user daemon-reload
systemctl --user enable "$unit"
touch "$stage/.installed"
ln -s "$stage" "$stage.next"
mv -Tf "$stage.next" current
systemctl --user restart "$unit"
sleep 4
systemctl --user is-active "$unit"
if [[ "$old" =~ ^release\.[a-zA-Z0-9]+$ && ! -L "$old" && -f "$old/.installed" ]]; then
  rm -f -- "$old/.env"
fi
journalctl --user -u "$unit" -n 8 --no-pager || true
loginctl show-user "$USER" -p Linger || true
