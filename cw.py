import base64
import os
import re
import secrets
import time
import zipfile
from contextlib import contextmanager
from pathlib import Path

import cw_db
import cw_teams as teams
import cw_rooms as rooms
import psycopg
from flask import Blueprint, current_app, g, request
from itsdangerous import BadData, URLSafeTimedSerializer
from werkzeug.exceptions import HTTPException, abort

from cw_rules import analyze, archive_info, player_stats, tag
from replay_parser import temporary_upload

cw = Blueprint("cw", __name__)


@contextmanager
def database():
    from psycopg.rows import dict_row
    dsn = current_app.config["CW_DATABASE_URL"]
    with cw_db.connect(dsn, row_factory=dict_row) as conn:
        yield conn.execute


@cw.cli.command("init")
def init():
    with database() as sql:
        sql(Path(__file__).with_name("cw.sql").read_text(encoding="utf8"))


def event(sql, name, **payload):
    from psycopg.types.json import Jsonb
    sql("INSERT INTO cw_events(event,payload) VALUES (%s,%s)", (name, Jsonb(payload)))


@cw.errorhandler(HTTPException)
def http_error(e):
    return dict(success=False, error=e.description), e.code


@cw.errorhandler(ValueError)
def bad_input(e):
    return dict(success=False, error=str(e)), 400


@cw.errorhandler(Exception)
def api_failure(e):
    # Keep database credentials, tokens and debug HTML out of API responses.
    code = "INTERNAL"
    message = "Clan Wars could not complete this request."
    status = 500
    if isinstance(e, psycopg.Error):
        if e.sqlstate in ("42P01", "42703"):
            code, message = "DB_SCHEMA", "Clan Wars needs a database update."
        elif e.sqlstate == "42501":
            code, message = "DB_ACCESS", "Clan Wars cannot access its database."
        elif isinstance(e, psycopg.OperationalError):
            code, message = "DB_CONNECTION", "The Clan Wars database is temporarily unavailable."
            status = 503
            issue = cw_db.connection_issue(e)
            current_app.logger.error("PostgreSQL: %s", issue)
            if current_app.config.get("CW_LOCAL"):
                message = issue
        else:
            code = "DB_QUERY"
    current_app.logger.error("Clan Wars %s: %s (%s, SQLSTATE %s)",
                             request.endpoint, code, type(e).__name__, getattr(e, "sqlstate", None))
    return dict(success=False, code=code, error=message), status


@cw.before_request
def guard():
    if not request.path.startswith("/api/"):
        return
    secret = current_app.config.get("CW_BOT_SECRET", "")
    if not current_app.config.get("CW_DATABASE_URL") or not secret or len(secret) < 32:
        abort(503, "Clan Wars is not configured.")
    bot = request.path.startswith("/api/cw-bot/")
    if bot and not secrets.compare_digest(request.headers.get("x-cw-bot-secret", "").encode(), secret.encode()):
        abort(401, "Bot authentication required.")
    g.now = int(time.time())
    g.signer = URLSafeTimedSerializer(secret, salt="cw-web-session")
    g.uid = None
    g.username = None
    if request.endpoint == "cw.replay":
        request.max_content_length = 51 * 1024 * 1024
        g.body = request.form
    else:
        request.max_content_length = 16384
        g.body = request.get_json(silent=True) or {}
        if not isinstance(g.body, dict):
            abort(400)
    if bot and not request.path.startswith("/api/cw-bot/events"):
        g.uid = g.body.get("discordId")
        if not isinstance(g.uid, str) or not re.fullmatch("[0-9]{15,20}", g.uid):
            abort(400, "Invalid Discord ID.")
    if not bot:
        token = request.headers.get("Authorization", "").removeprefix("Bearer ")
        if token:
            try:
                identity = g.signer.loads(token, max_age=86400)
                if isinstance(identity, dict):
                    g.username = identity.get("username")
                    g.uid = identity.get("uid")
                else:
                    g.uid = identity  # Sessions issued before Discord names were included.
                if not isinstance(g.uid, str) or not re.fullmatch('[0-9]{15,20}',g.uid):
                    abort(401)
            except BadData:
                abort(401, "Session expired. Run /blitzscrim in Discord.")
        if request.method == "POST" and not g.uid and request.endpoint != "cw.login":
            abort(401, "Sign in with /blitzscrim first.")


@cw.after_request
def no_cache(response):
    response.headers["Cache-Control"] = "no-store"
    return response


@cw.get("/clan-wars/teams")
@cw.get("/clan-wars/my")
@cw.get("/clan-wars/admin")
@cw.get("/clan-wars")
@cw.get("/clan-wars/training")
@cw.get("/clan-wars/leaderboard")
@cw.get("/clan-wars/submit")
@cw.get("/clan-wars/team/<team>")
@cw.get("/clan-wars/match/<team>")
def page(team=None):
    return current_app.send_static_file("cw.html")


@cw.post("/api/cw-bot/code")
def code():
    return dict(success=True, code=issue_code(g.uid, g.body.get("username")))


def issue_code(uid, username=None):
    value = secrets.token_urlsafe(24)
    # Bind the display name to the exact one-use code without persisting a profile.
    if isinstance(username, str) and username.strip():
        value += "." + base64.urlsafe_b64encode(username.strip()[:32].encode()).decode()
    with database() as sql:
        sql("DELETE FROM cw_codes WHERE expires<=%s OR uid=%s", (g.now, uid))
        sql("INSERT INTO cw_codes VALUES (%s,%s,%s)", (value, uid, g.now+300))
    return value


@cw.post("/api/clan-wars/login")
def login():
    code = str(g.body.get("code"))
    with database() as sql:
        row = sql("DELETE FROM cw_codes WHERE code=%s AND expires>%s RETURNING uid",
                  (code, g.now)).fetchone()
        if not row:
            abort(401, "Invalid or expired link.")
        username = base64.urlsafe_b64decode(code.partition(".")[2]).decode() or None
        return dict(token=g.signer.dumps(dict(uid=row["uid"], username=username)))


def account(sql):
    row = sql("SELECT account FROM cw_links WHERE uid=%s", (g.uid,)).fetchone()
    return row and row["account"]


@cw.post("/api/cw-bot/whoami")
def whoami():
    with database() as sql:
        return dict(success=True, open=True, linked=bool(account(sql)))


@cw.get("/api/cw-bot/events")
def events():
    with database() as sql:
        teams.reminders(sql, event)
        sql("DELETE FROM cw_pending WHERE expires<=%s", (g.now,))
        sql("DELETE FROM cw_codes WHERE expires<=%s", (g.now,))
        sql("""DELETE FROM cw_events WHERE event='cw_result_posted' OR
               (event='cw_training_result' AND (payload->>'expiresAt')::bigint<=%s)""", (g.now,))
        rows = sql("SELECT * FROM cw_events WHERE retry_after<=%s ORDER BY id LIMIT 30",(g.now,)).fetchall()
        for row in rows:
            row["created_at"] = row["created_at"].isoformat()
            if row["event"] == "cw_room":
                rooms.payload(sql,row)
            elif row["event"] == "cw_training_result":
                target = sql("""SELECT room_id,server_id FROM cw_requests WHERE id=%s""",
                             (row["payload"]["requestId"],)).fetchone()
                row["payload"].update(roomId=target["room_id"],serverId=target["server_id"])
        return dict(success=True, events=rows)


@cw.post("/api/cw-bot/events/<int:key>/ack")
def ack(key):
    with database() as sql:
        if g.body.get("retry"):
            sql("UPDATE cw_events SET retry_after=%s WHERE id=%s", (g.now+60,key))
            return dict(success=True)
        if g.body.get("messageId"):
            ids = {k:g.body.get(k) for k in ("roomId","serverId","messageId")}
            if not all(isinstance(v,str) and re.fullmatch("[0-9]{15,20}",v) for v in ids.values()):
                abort(400)
            from psycopg.types.json import Jsonb
            sql("""UPDATE cw_events SET event='cw_result_delete', payload=payload || %s,
                   retry_after=(payload->>'expiresAt')::bigint WHERE id=%s AND event='cw_training_result'""",
                (Jsonb(ids),key))
            return dict(success=True)
        sent = sql("DELETE FROM cw_events WHERE id=%s RETURNING *", (key,)).fetchone()
        if sent and sent["event"]=="cw_room" and g.body.get("roomId"):
            ids = [g.body.get(k) for k in ("roomId","serverId")]
            if not all(isinstance(v,str) and re.fullmatch("[0-9]{15,20}",v) for v in ids):
                abort(400)
            sql("UPDATE cw_requests SET room_id=%s,server_id=%s WHERE id=%s",
                (*ids,sent["payload"]["requestId"]))
    return dict(success=True)


@cw.get("/api/clan-wars/discord")
@cw.get("/api/clan-wars/discord/callback")
def discord():
    return teams.discord_login(request.path.endswith("/callback"),issue_code)


@cw.get("/api/clan-wars/discord/local")
def discord_local():
    if not teams.local_oauth_request():
        abort(403, "Open http://127.0.0.1:5000/clan-wars/my directly for local sign-in.")
    return teams.discord_login(False, issue_code)


@cw.get("/api/clan-wars/session")
def session_info():
    return dict(oauth=all(teams.oauth_settings().values()), admin=teams.admin(), signedIn=bool(g.uid), username=g.username)


@cw.get("/clan-wars/wg/<nonce>")
def wg_return(nonce):
    return current_app.send_static_file("cw.html")


@cw.post("/api/clan-wars/wg/start")
def wg_start():
    return teams.wg_start()


@cw.post("/api/clan-wars/wg/verify")
def wg_verify():
    server, account, nickname = teams.wg_verify()
    with database() as sql:
        sql("SELECT pg_advisory_xact_lock(931157)")
        teams.bind_account(sql, g.uid, account, server)
    return dict(nickname=nickname, account=account, region=server)


@cw.get("/api/clan-wars/links")
def account_links():
    teams.require_admin()
    query = request.args.get("q", "").strip()
    if query and not re.fullmatch("[0-9]{1,20}", query):
        abort(400, "Enter a Discord or game account ID.")
    with database() as sql:
        rows = sql("""SELECT uid,account,region FROM cw_links
                      WHERE uid LIKE %s OR account::text LIKE %s ORDER BY uid LIMIT 51""",
                   (query+"%", query+"%")).fetchall()
        return dict(links=rows[:50], more=len(rows)>50)


@cw.post("/api/clan-wars/players")
def player_names():
    return teams.player_names()


@cw.post("/api/clan-wars/lookup")
def lookup():
    return teams.lookup()


@cw.route("/api/clan-wars/squads", methods=["GET","POST"])
def squads():
    with database() as sql:
        if request.method == "GET":
            return teams.dashboard(sql)
        teams.manage(sql,event)
        return dict(success=True)


@cw.route("/api/clan-wars/training", methods=["GET","POST"])
def training():
    with database() as sql:
        if request.method == "GET":
            return teams.calendar(sql)
        teams.schedule(sql,event)
        return dict(success=True)


def booking_sides(row, aid):
    a,b = row["tag"],row["opponent"]
    if aid in row["lineups"][a]:
        return a,b
    if aid in row["lineups"][b]:
        return b,a
    abort(403,"Only confirmed roster members can report this booking.")


@cw.post("/api/cw-bot/trainings")
def trainings():
    with database() as sql:
        aid = account(sql)
        if not aid:
            abort(403)
        results = []
        rows = sql("""SELECT * FROM cw_requests WHERE NOT closed AND opponent IS NOT NULL AND expires>%s
                   AND starts<=%s AND ((lineups->tag) @> to_jsonb(ARRAY[%s::bigint]) OR
                   (lineups->opponent) @> to_jsonb(ARRAY[%s::bigint])) ORDER BY starts DESC LIMIT 24""",
                   (g.now,g.now+900,aid,aid))
        for row in rows:
            a,b = booking_sides(row,aid)
            results.append(dict(requestId=row["id"],role="interested",
                                availability=time.strftime("%d %b %H:%M UTC",time.gmtime(row["starts"])),
                                own=dict(teamId=a,label=a), opponents=[dict(teamId=b,label=b)]))
        return dict(success=True,trainings=results)


@cw.post("/api/cw-bot/replay")
def replay():
    from psycopg.types.json import Jsonb
    file = request.files.get("replay")
    if not file or not file.filename.lower().endswith(".wotbreplay"):
        abort(400, "Send one .wotbreplay file.")
    with database() as sql:
        if not account(sql):
            abort(403, "Link your game account first.")
        if sql("SELECT count(*) AS n FROM cw_pending WHERE uid=%s AND expires>%s",
               (g.uid, g.now+10800-60)).fetchone()["n"] >= 60:
            abort(429, "Wait a minute before sending more files.")
    parser = current_app.config["CW_PARSER"]
    if not parser.available():
        abort(503, "Replay parser unavailable.")
    try:
        with temporary_upload(file, current_app.config["CW_UPLOAD_ROOT"]) as path:
            if os.path.getsize(path) > 50*1024*1024:
                abort(413)
            arena, duration = archive_info(path)
            data, error = parser.battle_results(path)
    except (ValueError, KeyError, TypeError, IndexError, zipfile.BadZipFile, RuntimeError):
        abort(422, "Damaged or incomplete replay.")
    if error or not data or not data.get("players") or not data.get("player_results"):
        abort(422, "No usable battle results.")
    if data.get("room_type") != 2:
        abort(422, "Only training room battles are accepted.")
    token = secrets.token_urlsafe(24)
    with database() as sql:
        sql("INSERT INTO cw_pending VALUES (%s,%s,%s,%s,%s,%s)",
            (token, g.uid, g.now+10800, arena, duration, Jsonb(data)))
    return dict(success=True, token=token, arenaId=arena, decisive=data.get("winner_team_number") in (1, 2))


@cw.post("/api/cw-bot/report")
def report():
    tokens = g.body.get("tokens")
    action = g.body.get("action")
    if action not in ("submit", "preview") or not isinstance(tokens, list) or not 1 <= len(tokens) <= 40:
        abort(400, "Preview or submit 1–40 files.")
    if not all(isinstance(t, str) for t in tokens):
        abort(400)
    with database() as sql:
        uid = account(sql)
        if not uid:
            abort(403)
        if action == "submit":
            sql("SELECT pg_advisory_xact_lock(931158)")
        booking = None
        if g.body.get("requestId"):
            booking = sql("""SELECT * FROM cw_requests WHERE id=%s AND NOT closed AND opponent IS NOT NULL
                         AND starts<=%s AND expires>%s FOR UPDATE""",
                         (teams.text("requestId",24),g.now+900,g.now)).fetchone()
            if not booking:
                abort(409,"This booking is unavailable.")
            a,b = booking_sides(booking,uid)
            booking["trials"] = rooms.trials(sql,booking["id"])
        else:
            a,b = tag(g.body.get("ownClan")),tag(g.body.get("opponentClan"))
        if a == b:
            abort(400, "Choose two different clans.")
        rows = sql("SELECT * FROM cw_pending WHERE uid=%s AND token=ANY(%s) AND expires>%s ORDER BY token FOR UPDATE",
                   (g.uid, tokens, g.now)).fetchall()
        unique = {row["arena"]: row for row in rows}
        preview = analyze(unique.values(), uid, a, b, g.body.get("firstGameTeamOfA"), g.now,
                          booking["lineups"] if booking else None)
        preview["review"] = teams.review(preview, unique, booking, a, b)
        reported = [r["arena"] for r in sql("SELECT arena FROM cw_games WHERE arena=ANY(%s)", (list(unique),))]
        invalid = len(set(tokens))-len(rows)
        preview.update(invalidTokens=invalid, alreadyReported=reported, repeatedTokens=len(tokens)-invalid-len(unique))
        preview["ok"] = preview["ok"] and not reported and not invalid
        if action == "preview" or not preview["ok"]:
            return dict(success=action == "preview", preview=preview), 200 if action == "preview" else 409
        key = secrets.token_hex(12)
        analysis = preview["analysis"]
        games = analysis["games"]
        wins, losses = analysis["scoreA"], analysis["scoreB"]
        sql("""INSERT INTO cw_matches(id,uid,request_id,a,b,wins,losses,played,created,rated,review)
               VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
            (key, g.uid, g.body.get("requestId") or None, a, b, wins, losses, games[0]["timestampSecs"], g.now, not preview["review"], preview["review"]))
        for game in games:
            row = unique[game["arenaId"]]
            sql("""INSERT INTO cw_games SELECT arena,%s,%s,%s,duration,%s,%s,result
                   FROM cw_pending WHERE token=%s""",
                (key, game["timestampSecs"], game["mapId"], game["sideOfA"],
                 row["result"]["winner_team_number"], row["token"]))
        sql("DELETE FROM cw_pending WHERE token=ANY(%s) AND uid=%s", (tokens, g.uid))
        if g.body.get("requestId"):
            sql("UPDATE cw_requests SET closed=true WHERE id=%s", (g.body["requestId"],))
            event(sql, "cw_training_result", requestId=booking["id"], expiresAt=g.now+86400,
                  teamA=f"[{a}]", teamB=f"[{b}]", scoreA=wins, scoreB=losses,
                  games=len(games), matchId=key, pending=bool(preview["review"]))
        return dict(success=True, matchId=key, preview=preview)


def recent(sql, clan=None, mine=False):
    return sql("""SELECT id,a,b,wins,losses,played,rated, created+86400 AS expires_at, (uid=%s AND created>%s) AS withdraw
        FROM cw_matches WHERE NOT withdrawn AND (%s OR a=%s OR b=%s) AND (%s OR uid=%s)
        ORDER BY played DESC LIMIT 50""", (g.uid, g.now-86400, not clan, clan, clan, not mine, g.uid)).fetchall()


@cw.route("/api/clan-wars/matches", methods=["GET", "POST"])
def matches():
    with database() as sql:
        if request.method == "GET":
            return dict(matches=recent(sql, mine=request.args.get("mine") == "1"))
        key = str(g.body.get("matchId"))
        if not sql("""UPDATE cw_matches SET withdrawn=true WHERE id=%s AND uid=%s
                      AND NOT withdrawn AND created>%s""", (key, g.uid, g.now-86400)).rowcount:
            abort(409, "Only your own results can be withdrawn within 24 hours.")
        sql("DELETE FROM cw_games WHERE match_id=%s", (key,))
        rooms.withdraw_result(sql,key)
        return dict(success=True)


@cw.get("/api/clan-wars/leaderboard")
@cw.get("/api/clan-wars/pulse")
def board():
    with database() as sql:
        rows = sql("""WITH series AS (
            SELECT a AS clan,wins AS w,losses AS l FROM cw_matches WHERE NOT withdrawn AND rated UNION ALL
            SELECT b,losses,wins FROM cw_matches WHERE NOT withdrawn AND rated)
            SELECT clan,count(*) AS series,count(*) FILTER (WHERE w>l) AS won,
            count(*) FILTER (WHERE w=l) AS drawn,count(*) FILTER (WHERE w<l) AS lost,
            sum(w) AS wins,sum(l) AS losses FROM series GROUP BY clan
            ORDER BY won DESC, sum(w-l) DESC,clan""").fetchall()
        return dict(teams=rows, matches=recent(sql))


@cw.get("/api/clan-wars/teams/<clan>")
def profile(clan):
    if not re.fullmatch(r"[A-Z0-9_-]{2,5}(?:[.][A-Z0-9_-]{1,12}[.](?:EU|NA|ASIA))?", clan):
        abort(400)
    with database() as sql:
        games = sql("""SELECT jsonb_build_object('players',g.result->'players',
                    'player_results',g.result->'player_results') AS result,
                    CASE WHEN m.a=%s THEN g.side_a ELSE 3-g.side_a END AS side
                    FROM cw_games g JOIN cw_matches m ON m.id=g.match_id
                    WHERE NOT withdrawn AND rated AND (m.a=%s OR m.b=%s) ORDER BY g.played""", (clan, clan, clan))
        stats = player_stats(games, current_app.config["CW_TANKS"])
        maps = sql("""SELECT map_id,count(*) AS games,
                    count(*) FILTER (WHERE winner=CASE WHEN a=%s THEN side_a ELSE 3-side_a END) AS wins
                    FROM cw_games JOIN cw_matches ON match_id=id
                    WHERE NOT withdrawn AND rated AND (a=%s OR b=%s) GROUP BY map_id ORDER BY games DESC""", (clan, clan, clan)).fetchall()
        return dict(clan=clan, players=stats, maps=maps, matches=recent(sql, clan))


@cw.get("/api/clan-wars/matches/<key>")
def match_detail(key):
    with database() as sql:
        row = sql("SELECT a,b,wins,losses,played,rated,review,created+86400 AS expires_at FROM cw_matches WHERE id=%s AND NOT withdrawn", (key,)).fetchone()
        if not row:
            abort(404, "Match unavailable.")
        if row["expires_at"] <= g.now:
            abort(410, "This report expired. Detailed statistics are available for 24 hours.")
        games = sql("""SELECT played,map_id,duration,side_a,winner,result
                       FROM cw_games WHERE match_id=%s ORDER BY played,arena::numeric""", (key,)).fetchall()
        def lineup(side):
            return player_stats((dict(result=r["result"], side=side(r["side_a"])) for r in games),
                                current_app.config["CW_TANKS"])
        row["playersA"] = lineup(lambda side: side)
        row["playersB"] = lineup(lambda side: 3-side)
        row["games"] = [dict(played=r["played"], map=r["map_id"], duration=r["duration"],
                             winner="Draw" if not r["winner"] else row["a"] if r["side_a"] == r["winner"] else row["b"]) for r in games]
        return row
