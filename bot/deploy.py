"""Install just the Discord bot over SSH, without a local archive or root privileges."""
import argparse
import io
import re
import subprocess
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
FILES = ("index.js", "locale.js", "events.js", "rooms.js", "site.js", "submit.js", "test.js",
         "contract.test.js", "package.json", "package-lock.json", "cw-trainings-bot.service",
         "install.sh", ".env")


def bundle():
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as archive:
        for name in FILES:
            path = ROOT / name
            if path.is_symlink() or not path.is_file():
                raise SystemExit(f"Missing bot file or symlink: {name}")
            data = path.read_bytes().replace(b"\r\n", b"\n")
            if name == ".env":
                keys = set(re.findall(rb"(?m)^\s*([A-Za-z_][A-Za-z_0-9]*)\s*=", data))
                allowed = {b"BOT_LANG", b"CLIENT_ID", b"TOKEN", b"SITE_URL", b"CW_BOT_SECRET", b"CW_REQUESTS_CHANNEL_ID",
                           b"CW_FEED_CHANNEL_ID", b"CW_ROLE_ID", b"GUILD_ID"}
                if keys - allowed or not {b"TOKEN", b"CLIENT_ID", b"CW_BOT_SECRET"} <= keys:
                    raise SystemExit("Check bot/.env. Only bot settings may be transferred.")
            info = tarfile.TarInfo(name)
            info.size, info.mode = len(data), 0o600
            archive.addfile(info, io.BytesIO(data))
    return buf.getvalue()


REMOTE = """set -eu
umask 077
base="$HOME/.local/share/blitzscrim-bot"
test ! -L "$base"
mkdir -p "$base"
chmod 700 "$base"
cd "$base"
stage=$(mktemp -d release.XXXXXXXX)
trap 'if [ ! -e "$stage/.installed" ]; then rm -f -- "$stage/.env"; fi' EXIT
tar -xzf - -C "$stage"
bash -n "$stage/install.sh"
bash "$stage/install.sh" "$stage"
"""


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("target", help="SSH user@host")
    parser.add_argument("--port", type=int, default=22)
    parser.add_argument("--check", action="store_true", help="Check packaging locally without SSH")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-z_][a-z0-9_-]*@[a-zA-Z0-9][a-zA-Z0-9.-]*", args.target):
        parser.error("Expected user@host")
    payload = bundle()
    if args.check:
        with tarfile.open(fileobj=io.BytesIO(payload)) as archive:
            assert tuple(archive.getnames()) == FILES
            assert all(f.mode == 0o600 for f in archive)
        print("PASS bot-only package. No files sent.")
    else:
        result = subprocess.run(["ssh", "-T", "-o", "ConnectTimeout=12", "-p", str(args.port),
                                 args.target, REMOTE], input=payload)
        raise SystemExit(result.returncode)
