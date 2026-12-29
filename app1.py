import json
import logging
import os
import secrets
import shutil
import sys
import tempfile
import time
from pathlib import Path

from dotenv import dotenv_values, load_dotenv
from flask import Flask, jsonify, request, send_from_directory
from flask_cors import CORS

from excel_export import send_stats_workbook
from excel_import import parse_team_database
from cw import cw
from cw_teams import LOCAL_CALLBACK
from replay_parser import ReplayParser, temporary_upload
from stats import process_replay_folder, process_replays
from usage_stats import UsageStats


BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env")
TANK_DB_FILE = BASE_DIR / "tank_db.json"
MAX_UPLOAD_MB = int(os.getenv("MAX_UPLOAD_MB", "512"))
MAX_UPLOAD_FILES = int(os.getenv("MAX_UPLOAD_FILES", "200"))
MAX_TEMP_UPLOAD_DIRS = int(os.getenv("MAX_TEMP_UPLOAD_DIRS", "20"))
UPLOAD_TTL_SECONDS = int(os.getenv("UPLOAD_TTL_SECONDS", "1800"))
UPLOAD_TMP_ROOT = Path(os.getenv("UPLOAD_TMP_ROOT", tempfile.gettempdir())) / "blitzscrim_uploads"
USAGE_STATS_FILE = Path(os.getenv("USAGE_STATS_FILE", BASE_DIR / "data" / "usage_stats.json"))
SHARED_REPORTS_DIR = Path(os.getenv("SHARED_REPORTS_DIR", BASE_DIR / "data" / "shared_reports"))
SHARE_TTL_SECONDS = int(os.getenv("SHARE_TTL_SECONDS", "86400"))
SHARE_TTL_OPTIONS = {86400, 259200, 604800}
PUBLIC_MODE = os.getenv("PUBLIC_MODE", "0") == "1"

app = Flask(__name__, static_folder="static")
# Wargaming includes a temporary token in the redirect query string.
logging.getLogger("werkzeug").addFilter(lambda record: "/clan-wars/wg/" not in record.getMessage())
CORS(app)
app.config["MAX_CONTENT_LENGTH"] = MAX_UPLOAD_MB * 1024 * 1024

parser = ReplayParser(os.getenv("WOTBREPLAY_INSPECTOR_BIN", "wotbreplay-inspector"))
usage_stats = UsageStats(USAGE_STATS_FILE)
tank_db = {}

if TANK_DB_FILE.exists():
    with TANK_DB_FILE.open(encoding="utf-8") as tank_file:
        raw_tank_db = json.load(tank_file)
        if isinstance(raw_tank_db, list):
            tank_db = {
                int(tank["dev_id"]): tank
                for tank in raw_tank_db
                if tank.get("dev_id") is not None
            }
        else:
            tank_db = {int(key): value for key, value in raw_tank_db.items()}


app.config.update(CW_DATABASE_URL=os.getenv("CW_DATABASE_URL"), CW_BOT_SECRET=os.getenv("CW_BOT_SECRET"),
                  CW_PARSER=parser, CW_TANKS=tank_db, CW_UPLOAD_ROOT=UPLOAD_TMP_ROOT)
app.register_blueprint(cw)


@app.route("/")
def index():
    return send_from_directory("static", "index.html")


@app.route("/analyze")
def analyze():
    return send_from_directory("static", "index.html")


@app.route("/s/<share_id>")
def shared_report_page(share_id):
    return send_from_directory("static", "index.html")


@app.route("/privacy")
def privacy():
    return send_from_directory("static", "privacy.html")


@app.route("/bpr")
def bpr_guide():
    return send_from_directory("static", "bpr.html")


@app.route("/api/health")
def health():
    cleanup_shared_reports()
    parser_path = parser.path()
    checks = {
        "parser": bool(parser_path),
        "tank_db": bool(tank_db),
    }
    return jsonify({
        "ok": all(checks.values()),
        "checks": checks,
        "parser": parser_path,
        "tank_count": len(tank_db),
        "max_upload_mb": MAX_UPLOAD_MB,
        "max_upload_files": MAX_UPLOAD_FILES,
        "max_temp_upload_dirs": MAX_TEMP_UPLOAD_DIRS,
        "upload_ttl_seconds": UPLOAD_TTL_SECONDS,
        "share_ttl_seconds": SHARE_TTL_SECONDS,
        "share_ttl_options": sorted(SHARE_TTL_OPTIONS),
        "public_mode": PUBLIC_MODE,
    })


@app.route("/api/public-stats")
def public_stats():
    return jsonify(usage_stats.read())


@app.route("/api/process", methods=["POST"])
def process():
    if PUBLIC_MODE:
        return jsonify({"error": "Folder paths are disabled in public mode. Upload replay files instead."}), 403
    if not parser.available():
        return parser_missing_response()

    data = request.json or {}
    folder = data.get("folder", "").strip()
    if not folder or not os.path.isdir(folder):
        return jsonify({"error": "Invalid folder path"}), 400

    result = process_replay_folder(folder, parser, tank_db)
    usage_stats.add_session(result)
    return jsonify(result)


@app.route("/api/upload", methods=["POST"])
def upload():
    if not parser.available():
        return parser_missing_response()

    cleanup_upload_storage()
    if UPLOAD_TMP_ROOT.exists() and sum(1 for _ in UPLOAD_TMP_ROOT.glob("session_*")) >= MAX_TEMP_UPLOAD_DIRS:
        return jsonify(error="Upload capacity reached. Try again shortly."), 503
    files = request.files.getlist("files")
    if not files:
        return jsonify({"error": "No files uploaded"}), 400
    if len(files) > MAX_UPLOAD_FILES:
        return jsonify({"error": f"Too many files. Maximum is {MAX_UPLOAD_FILES} replays per upload."}), 413
    invalid_files = [file.filename for file in files if not is_replay_file(file.filename)]
    if invalid_files:
        return jsonify({"error": "Only .wotbreplay files are accepted."}), 400

    def read(file):
        with temporary_upload(file, UPLOAD_TMP_ROOT) as path:
            return parser.battle_results(path)

    result = process_replays(((file.filename, file) for file in files), read, tank_db)
    usage_stats.add_session(result)
    return jsonify(result)


@app.route("/api/session/close", methods=["POST"])
def close_session():
    cleanup_upload_storage()
    return ("", 204)


@app.route("/api/export", methods=["POST"])
def export():
    data = request.json or {}
    return send_stats_workbook(data.get("our_team", []), data.get("enemy_team", []))


@app.route("/api/team-db/import", methods=["POST"])
def import_team_db():
    uploaded_file = request.files.get("file")
    if not uploaded_file:
        return jsonify({"error": "No Excel file uploaded"}), 400
    if not uploaded_file.filename.lower().endswith(".xlsx"):
        return jsonify({"error": "Only .xlsx files are accepted."}), 400

    try:
        players = parse_team_database(uploaded_file)
    except Exception as exc:
        return jsonify({"error": f"Cannot read Excel file: {exc}"}), 400

    if not players:
        return jsonify({"error": "No players found. The file must include a nickname/player column."}), 400
    return jsonify({"players": players, "count": len(players)})


@app.route("/api/share", methods=["POST"])
def create_share():
    cleanup_shared_reports()
    data = request.json or {}
    if not data.get("our_team") and not data.get("enemy_team"):
        return jsonify({"error": "No report loaded to share"}), 400

    ttl_seconds = int(data.get("ttl_seconds") or SHARE_TTL_SECONDS)
    if ttl_seconds not in SHARE_TTL_OPTIONS:
        return jsonify({"error": "Invalid share expiration"}), 400

    share_id = secrets.token_urlsafe(8).replace("-", "").replace("_", "")[:12]
    now = int(time.time())
    payload = {
        "id": share_id,
        "created_at": now,
        "last_accessed_at": now,
        "ttl_seconds": ttl_seconds,
        "expires_at": now + ttl_seconds,
        "report": {
            "our_team": data.get("our_team", []),
            "enemy_team": data.get("enemy_team", []),
            "processed": int(data.get("processed") or 0),
            "discovered": int(data.get("discovered") or data.get("processed") or 0),
            "errors": data.get("errors", []),
            "mode": data.get("mode") or "scrim",
            "uploads": int(data.get("uploads") or 1),
        },
    }

    SHARED_REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    report_path = shared_report_path(share_id)
    tmp_path = report_path.with_suffix(".tmp")
    tmp_path.write_text(json.dumps(payload), encoding="utf-8")
    tmp_path.replace(report_path)
    return jsonify({
        "id": share_id,
        "url": request.host_url.rstrip("/") + f"/s/{share_id}",
        "expires_at": payload["expires_at"],
        "ttl_seconds": ttl_seconds,
    })


@app.route("/api/share/<share_id>")
def get_share(share_id):
    cleanup_shared_reports()
    if not valid_share_id(share_id):
        return jsonify({"error": "Invalid share link"}), 400
    report_path = shared_report_path(share_id)
    if not report_path.exists():
        return jsonify({"error": "Share link expired or not found"}), 404

    payload = json.loads(report_path.read_text(encoding="utf-8"))
    now = int(time.time())
    if payload.get("expires_at", 0) <= now:
        report_path.unlink(missing_ok=True)
        return jsonify({"error": "Share link expired"}), 410
    ttl_seconds = int(payload.get("ttl_seconds") or SHARE_TTL_SECONDS)
    if ttl_seconds not in SHARE_TTL_OPTIONS:
        ttl_seconds = SHARE_TTL_SECONDS
    payload["last_accessed_at"] = now
    payload["ttl_seconds"] = ttl_seconds
    payload["expires_at"] = now + ttl_seconds
    tmp_path = report_path.with_suffix(".tmp")
    tmp_path.write_text(json.dumps(payload), encoding="utf-8")
    tmp_path.replace(report_path)
    return jsonify(payload)


def is_replay_file(file_name):
    return file_name.lower().endswith(".wotbreplay")


def parser_missing_response():
    return jsonify({"error": "wotbreplay-inspector is not installed or not in PATH"}), 503


def cleanup_upload_storage(max_age_seconds=UPLOAD_TTL_SECONDS):
    if not UPLOAD_TMP_ROOT.exists():
        return

    now = time.time()
    for path in UPLOAD_TMP_ROOT.iterdir():
        if not path.is_dir():
            continue
        age = now - path.stat().st_mtime
        if age >= max_age_seconds:
            shutil.rmtree(path, ignore_errors=True)



def valid_share_id(share_id):
    return share_id.isalnum() and 8 <= len(share_id) <= 24


def shared_report_path(share_id):
    return SHARED_REPORTS_DIR / f"{share_id}.json"


def cleanup_shared_reports():
    if not SHARED_REPORTS_DIR.exists():
        return

    now = int(time.time())
    for path in SHARED_REPORTS_DIR.glob("*.json"):
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
            if payload.get("expires_at", 0) <= now:
                path.unlink(missing_ok=True)
        except (OSError, json.JSONDecodeError):
            path.unlink(missing_ok=True)


def configure_local():
    # Match the checked project file even if PowerShell inherited an old DSN.
    config = dotenv_values(BASE_DIR / ".env")
    for key in ("CW_DATABASE_URL", "CW_BOT_SECRET"):
        if config.get(key):
            app.config[key] = config[key]
    app.config["CW_LOCAL"] = True


if __name__ == "__main__":
    os.makedirs("output", exist_ok=True)
    if "--local" in sys.argv:
        import socket
        import errno
        with socket.socket() as probe:
            if os.name != "nt":
                probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                probe.bind(("127.0.0.1", 5000))
            except OSError as exc:
                if exc.errno != errno.EADDRINUSE:
                    raise
                sys.exit("Port 5000 is already in use. Stop the previous server first. "
                         "PowerShell: Get-NetTCPConnection -LocalPort 5000 -State Listen")
        PUBLIC_MODE = True
        configure_local()
        print("Discord callback:", LOCAL_CALLBACK)
        with app.test_client() as client:
            response = client.get("/api/clan-wars/training")
            print("Clan Wars training API:", response.status_code,
                  (response.get_json(silent=True) or {}).get("error", "OK"))
        app.run(host="127.0.0.1", port=5000, debug=False)
    else:
        app.run(
            host=os.getenv("HOST", "127.0.0.1"),
            port=int(os.getenv("PORT", "5000")),
            debug=os.getenv("FLASK_DEBUG", "0") == "1",
        )
