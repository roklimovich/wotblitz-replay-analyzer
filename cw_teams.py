"""Clan Wars identities, approval workflow and training calendar."""
import os
import re
import secrets
from urllib.parse import urlencode

import requests
from flask import g, redirect, request
from werkzeug.exceptions import abort

from cw_rules import tag

import cw_rooms as rooms
from wg_regions import REGIONS, endpoint


def admin():
    return bool(g.uid and g.uid in os.getenv("CW_ADMIN_IDS", "").replace(",", " ").split())


def require_admin():
    if not admin():
        abort(403, "Administrator access required.")


def oauth_settings():
    return {k: os.getenv("CW_DISCORD_" + k.upper(), "") for k in ("client_id", "client_secret", "redirect_uri")}


def discord_login(callback, issue_code):
    config = oauth_settings()
    if not all(config.values()):
        abort(503, "Discord OAuth is not configured. Use /blitzscrim.")
    uri = config["redirect_uri"]
    if not callback:
        state = secrets.token_urlsafe(32)
        response = redirect("https://discord.com/oauth2/authorize?" + urlencode(dict(
            client_id=config["client_id"], redirect_uri=uri, scope="identify", response_type="code", state=state)))
        response.set_cookie("cw_state", g.signer.dumps({"state": state}), max_age=300, httponly=True,
                            samesite="Lax", secure=uri.startswith("https:"), path="/api/clan-wars/discord")
        return response
    from itsdangerous import BadData
    try:
        stored = g.signer.loads(request.cookies.get("cw_state", ""), max_age=300)
    except BadData:
        abort(400, "Expired login. Please start again.")
    if not isinstance(stored, dict) or stored.get("state") != request.args.get("state") or not request.args.get("code"):
        abort(400, "Invalid Discord login.")
    try:
        token = requests.post("https://discord.com/api/oauth2/token", timeout=8,
                              data={**config, "grant_type": "authorization_code", "code": request.args["code"]})
        token.raise_for_status()
        profile = requests.get("https://discord.com/api/users/@me", timeout=8,
                               headers={"Authorization": "Bearer " + token.json()["access_token"]})
        profile.raise_for_status()
        uid = profile.json()["id"]
    except (requests.RequestException, ValueError, KeyError, TypeError):
        abort(502, "Discord sign-in failed. Please retry.")
    if not isinstance(uid,str) or not re.fullmatch(r"[0-9]{15,20}", uid):
        abort(502)
    response = redirect("/clan-wars/my#code=" + issue_code(uid))
    response.delete_cookie("cw_state", path="/api/clan-wars/discord")
    return response


def text(key, limit, required=True):
    s = g.body.get(key, "")
    if not isinstance(s, str) or len(s) > limit or (required and not s.strip()) or "\x00" in s:
        abort(400, f"Invalid {key}.")
    return " ".join(s.split())


def number(value, low=1, high=9999999999):
    if not re.fullmatch("[0-9]{1,10}", str(value)) or not low <= int(value) <= high:
        abort(400, f"Expected a number from {low} to {high}.")
    return int(value)


def region():
    value = text("region", 4)
    if value not in REGIONS:
        abort(400, "Unknown region.")
    return value


def lookup():
    key = os.getenv("WG_APP_ID", "")
    if not key or key.startswith("your "):
        abort(503, "Nickname search unavailable. Enter the numeric account ID.")
    server = region()
    try:
        res = requests.get(endpoint(server, "account/list"),
                           params=dict(application_id=key, search=text("nickname", 32), limit=10), timeout=6)
        res.raise_for_status()
        payload = res.json()
        if payload["status"] != "ok":
            abort(502, "Wargaming lookup unavailable.")
        return dict(players=[dict(account=p["account_id"], nickname=p["nickname"]) for p in payload["data"]])
    except (requests.RequestException, ValueError, KeyError, TypeError):
        abort(502, "Wargaming lookup failed.")


def members(sql, code):
    return [r["account"] for r in sql("SELECT account FROM cw_members WHERE squad=%s ORDER BY position", (code,))]


def dashboard(sql):
    me = sql("SELECT * FROM cw_links WHERE uid=%s", (g.uid,)).fetchone()
    claim = sql("SELECT * FROM cw_claims WHERE uid=%s", (g.uid,)).fetchone()
    teams = sql("""SELECT s.*, array_agg(m.account ORDER BY position) AS accounts,
                array_agg(m.confirmed ORDER BY position) AS confirmations
                FROM cw_squads s JOIN cw_members m ON m.squad=s.code
                WHERE s.status='verified' OR %s OR s.captain=%s OR EXISTS (
                SELECT 1 FROM cw_members x JOIN cw_links l ON l.account=x.account
                WHERE x.squad=s.code AND l.uid=%s AND l.region=s.region)
                GROUP BY s.code ORDER BY s.name,s.code""", (admin(), g.uid, g.uid)).fetchall()
    for s in teams:
        s["mine"] = s["captain"] == g.uid
        if not admin() and not s["mine"]:
            s.pop("reason")
        if not g.uid:
            s.pop("captain")
    result = dict(teams=teams, me=me, claim=claim, admin=admin(), oauth=all(oauth_settings().values()))
    if admin():
        result["claims"] = sql("SELECT * FROM cw_claims ORDER BY uid").fetchall()
        result["reviews"] = sql("""SELECT id,a,b,wins,losses,review FROM cw_matches
                             WHERE NOT rated AND NOT withdrawn ORDER BY created DESC""").fetchall()
    return result


def edit_team(sql, me, notify):
    reg = me["region"]
    suffix = text("squad", 12).upper()
    if not re.fullmatch("[A-Z0-9_-]+", suffix):
        abort(400, "Use only letters, digits, - and _ for the squad.")
    code = f"{tag(text('tag', 7))}.{suffix}.{reg}"
    ids = [number(x) for x in re.split(r"[,\s]+", text("accounts", 200))]
    if not 7 <= len(ids) <= 12 or len(set(ids)) != len(ids) or me["account"] not in ids:
        abort(400, "List 7 starters and up to 5 substitutes. Include yourself and remove duplicates.")
    name, level = text("name", 50), text("level", 30)
    old = sql("SELECT * FROM cw_squads WHERE code=%s FOR UPDATE", (code,)).fetchone()
    if old:
        if old["captain"] != g.uid:
            abort(403, "This squad belongs to another captain.")
        check_revision(old)
        if sql("""SELECT 1 FROM cw_requests WHERE NOT closed AND ends>%s
                  AND (tag=%s OR opponent=%s)""", (g.now, code, code)).fetchone():
            abort(409, "Close open requests and finish scheduled training before editing.")
        sql("DELETE FROM cw_interest WHERE tag=%s", (code,))
        sql("""UPDATE cw_squads SET name=%s,level=%s,status='pending',reason='',revision=revision+1
               WHERE code=%s""", (name, level, code))
        sql("DELETE FROM cw_members WHERE squad=%s", (code,))
    else:
        if sql("SELECT count(*) AS n FROM cw_squads WHERE captain=%s", (g.uid,)).fetchone()["n"] >= 10:
            abort(429, "Too many squads.")
        if g.body.get("revision"):
            abort(409)
        sql("""INSERT INTO cw_squads(code,captain,name,region,level,status)
               VALUES (%s,%s,%s,%s,%s,'pending')""", (code,g.uid,name,reg,level))
    for pos, aid in enumerate(ids):
        sql("INSERT INTO cw_members VALUES (%s,%s,%s,%s)", (code,aid,pos,aid==me["account"]))
    for player in sql("SELECT uid FROM cw_links WHERE region=%s AND account=ANY(%s) AND uid<>%s", (reg,ids,g.uid)):
        notify(sql, "cw_invite", user=player["uid"], team=code)


def check_revision(row):
    if row["revision"] != number(g.body.get("revision")):
        abort(409, "This roster changed. Refresh and review it again.")


def manage(sql, notify):
    action = text("action", 20)
    # Serialize roster revisions, approvals and bookings against the same snapshot.
    sql("SELECT pg_advisory_xact_lock(931157)")
    me = sql("SELECT * FROM cw_links WHERE uid=%s", (g.uid,)).fetchone()
    if action == "claim":
        if me:
            abort(409, "Already linked.")
        sql("""INSERT INTO cw_claims VALUES (%s,%s,%s,%s) ON CONFLICT(uid) DO UPDATE SET
               account=excluded.account,region=excluded.region,nickname=excluded.nickname""",
            (g.uid,number(g.body.get("account")),region(),text("nickname",32)))
    elif action in ("link","deny"):
        require_admin()
        row = sql("DELETE FROM cw_claims WHERE uid=%s AND account=%s AND region=%s RETURNING *",
                  (text("uid",20),number(g.body.get("account")),region())).fetchone()
        if not row:
            abort(409, "Claim changed or already handled.")
        if action == "link" and not sql("INSERT INTO cw_links VALUES (%s,%s,%s) ON CONFLICT DO NOTHING",
                                        (row["uid"],row["account"],row["region"])).rowcount:
            abort(409, "Account already linked.")
    elif action == "save":
        if not me:
            abort(403, "Link your game account first.")
        edit_team(sql, me, notify)
    elif action in ("approve","reject","inactive","join","decline"):
        code = text("code", 30)
        squad = sql("SELECT * FROM cw_squads WHERE code=%s FOR UPDATE", (code,)).fetchone()
        if not squad:
            abort(404)
        check_revision(squad)
        if action == "inactive":
            require_admin()
            sql("UPDATE cw_requests SET closed=true WHERE tag=%s OR opponent=%s", (code,code))
            sql("DELETE FROM cw_interest WHERE tag=%s", (code,))
        elif squad["status"] != "pending":
            abort(409, "This roster is no longer pending.")
        if action in ("join","decline"):
            if not me or me["region"] != squad["region"] or not sql(
                "UPDATE cw_members SET confirmed=%s WHERE squad=%s AND account=%s",
                (action=="join",code,me["account"])).rowcount:
                abort(403)
            if action == "join":
                return
            status, reason = "rejected", "A player declined the invitation."
        else:
            require_admin()
            if action == "approve" and sql("SELECT 1 FROM cw_members WHERE squad=%s AND NOT confirmed", (code,)).fetchone():
                abort(409, "All players must confirm first.")
            status = {"approve":"verified","reject":"rejected","inactive":"inactive"}[action]
            reason = text("reason",200,False)
        sql("UPDATE cw_squads SET status=%s,reason=%s WHERE code=%s", (status,reason,code))
        notify(sql,"cw_status",user=squad["captain"],team=code,status=status)
    elif action in ("rate","void"):
        require_admin()
        key = text("matchId",24)
        if not sql("""UPDATE cw_matches SET rated=%s,withdrawn=%s WHERE id=%s AND NOT withdrawn
                      AND (NOT rated OR %s)""", (action=="rate",action=="void",key,action=="void")).rowcount:
            abort(409)
        if action == "void":
            sql("DELETE FROM cw_games WHERE match_id=%s", (key,))
            sql("DELETE FROM cw_events WHERE payload->>'matchId'=%s", (key,))
    else:
        abort(400)


def verified(sql, code, captain):
    squad = sql("SELECT * FROM cw_squads WHERE code=%s AND captain=%s AND status='verified'",
                (code,captain)).fetchone()
    if not squad:
        abort(403, "Use a verified squad you captain.")
    return squad


def available(sql, code, start, end, exclude=''):
    if sql("""SELECT 1 FROM cw_requests WHERE NOT closed AND opponent IS NOT NULL
              AND id<>%s AND (tag=%s OR opponent=%s) AND starts<%s AND ends>%s""",
           (exclude,code,code,end,start)).fetchone():
        abort(409, "A squad already has training at this time.")


def calendar(sql):
    rows = sql("""SELECT r.*, s.name,s.region,i.tag AS interested FROM cw_requests r
                JOIN cw_squads s ON s.code=r.tag LEFT JOIN cw_interest i ON i.request_id=r.id AND i.uid=%s
                WHERE NOT closed AND ((opponent IS NULL AND starts>%s AND s.status='verified') OR
                (expires>%s AND (r.uid=%s OR r.opponent_uid=%s OR
                EXISTS (SELECT 1 FROM cw_trials t WHERE t.request_id=r.id AND t.uid=%s) OR
                EXISTS (SELECT 1 FROM cw_links l WHERE l.uid=%s AND
                ((lineups->r.tag) @> jsonb_build_array(l.account) OR
                 (lineups->r.opponent) @> jsonb_build_array(l.account)))))) ORDER BY starts""",
               (g.uid,g.now,g.now,g.uid,g.uid,g.uid,g.uid)).fetchall()
    for r in rows:
        r["captain"] = bool(g.uid and g.uid in (r["uid"],r["opponent_uid"]))
        if r["opponent"]:
            invited = rooms.trials(sql,r["id"])
            mine = next((t for t in invited if t["uid"]==g.uid),None)
            r["trial"] = mine
            r["trials"] = [t for t in invited if r["captain"] or t["confirmed"]]
            if mine and not mine["confirmed"]:
                r["room_id"] = r["server_id"] = None
        r.pop("lineups")
        r["mine"] = r["uid"] == g.uid
        if not g.uid:
            r.pop("uid")
        if r["mine"] and not r["opponent"]:
            r["offers"] = sql("SELECT uid,tag FROM cw_interest WHERE request_id=%s", (r["id"],)).fetchall()
    return dict(requests=rows, signedIn=bool(g.uid))


def schedule(sql, notify):
    from psycopg.types.json import Jsonb
    sql("SELECT pg_advisory_xact_lock(931157)")
    action = text("action", 20)
    if action == "create":
        code = text("code",30)
        squad = verified(sql,code,g.uid)
        start = number(g.body.get("starts"),g.now+1,g.now+14*86400)
        end = number(g.body.get("ends"),start+900,start+21600)
        available(sql,code,start,end)
        games = number(g.body.get("games"),1,40)
        fmt, notes = text("format",40),text("notes",300,False)
        if sql("""SELECT count(*) AS n FROM cw_requests WHERE tag=%s AND NOT closed
                  AND opponent IS NULL AND starts>%s""", (code,g.now)).fetchone()["n"] >= 3:
            abort(429, "Limit of three open requests.")
        counts = sql("""SELECT count(*) AS n,bool_or(ping) AS pinged FROM cw_requests
                      WHERE uid=%s AND created>%s""",(g.uid,g.now-21600)).fetchone()
        if counts["n"] >= 20:
            abort(429, "Request limit reached.")
        ping = not counts["pinged"]
        label = f"<t:{start}:F> – <t:{end}:t>"
        sql("""INSERT INTO cw_requests(id,uid,tag,availability,level,format,notes,created,expires,ping,starts,ends,games)
               VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
            (secrets.token_hex(12),g.uid,code,label,squad["level"],fmt,notes,g.now,end+172800,ping,start,end,games))
        notify(sql,"cw_request_posted",clan=code,ping=ping,availability=label,level=squad["level"],format=fmt)
        return
    key = text("requestId",24)
    row = sql("SELECT * FROM cw_requests WHERE id=%s AND NOT closed FOR UPDATE", (key,)).fetchone()
    if not row:
        abort(409, "Request closed.")
    mine = row["uid"] == g.uid
    if action in ("trialInvite","trialAccept","trialLeave","trialRemove"):
        aid = number(g.body.get("account")) if action in ("trialInvite","trialRemove") else None
        return rooms.trial(sql,notify,row,action,aid)
    if action in ("propose","acceptTime","declineTime"):
        return rooms.reschedule(sql,notify,row,action,available,number,text)
    if action == "remove":
        if not mine and row["opponent_uid"] != g.uid:
            abort(403)
        if row["opponent"]:
            if row["starts"] <= g.now:
                abort(409, "Training already started.")
            notify(sql,"cw_cancel",user=row["opponent_uid"] if mine else row["uid"],availability=row["availability"])
        sql("UPDATE cw_requests SET closed=true WHERE id=%s", (key,))
        sql("DELETE FROM cw_events WHERE payload->>'requestId'=%s", (key,))
        return
    if row["opponent"] or not row["starts"] or row["starts"] <= g.now:
        abort(409, "Request already booked or expired.")
    host = verified(sql,row["tag"],row["uid"])
    if action == "interested":
        code = text("code",30)
        squad = verified(sql,code,g.uid)
        if mine or squad["region"] != host["region"]:
            abort(400, "Choose another squad in the same region.")
        available(sql,code,row["starts"],row["ends"])
        if not sql("INSERT INTO cw_interest VALUES (%s,%s,%s) ON CONFLICT DO NOTHING",(key,g.uid,code)).rowcount:
            abort(409, "Already interested.")
        notify(sql,"cw_interest",requesterDiscordId=row["uid"],interestedTeam=code,
               interestedCaptainDiscordId=g.uid,availability=row["availability"])
        return
    if not mine or action not in ("accept","reject"):
        abort(403)
    offer = sql("DELETE FROM cw_interest WHERE request_id=%s AND tag=%s RETURNING *", (key,text("code",30))).fetchone()
    if not offer:
        abort(409, "Offer no longer available.")
    if action == "reject":
        notify(sql,"cw_rejected",user=offer["uid"],availability=row["availability"])
        return
    other = verified(sql,offer["tag"],offer["uid"])
    lineups = {}
    for code in (host["code"],other["code"]):
        available(sql,code,row["starts"],row["ends"])
        lineups[code] = members(sql,code)
    if set(lineups[host["code"]]) & set(lineups[other["code"]]):
        abort(409, "These squads share players.")
    sql("""UPDATE cw_requests SET opponent=%s,opponent_uid=%s,lineups=%s WHERE id=%s""",
        (offer["tag"],offer["uid"],Jsonb(lineups),key))
    sql("DELETE FROM cw_interest WHERE request_id=%s", (key,))
    rooms.queue(sql,notify,key,"booked")
    for uid, contact in ((row["uid"],offer["uid"]),(offer["uid"],row["uid"])):
        notify(sql,"cw_booked",user=uid,contact=contact,availability=row["availability"],requestId=key)


def reminders(sql, notify):
    rooms.finish(sql,notify)
    for row in sql("""UPDATE cw_requests SET reminded=true WHERE NOT closed AND NOT reminded
                     AND starts>%s AND starts<=%s AND opponent IS NOT NULL RETURNING *""",(g.now,g.now+1800)):
        rooms.queue(sql,notify,row["id"],"reminder")
        for uid in (row["uid"],row["opponent_uid"]):
            notify(sql,"cw_reminder",user=uid,availability=row["availability"],requestId=row["id"])


def review(preview, unique, booking, a, b):
    if not booking:
        return "Unscheduled result. Check both teams."
    for game in preview["analysis"]["games"]:
        data = unique[game["arenaId"]]["result"]
        if not booking["starts"]-900 <= game["timestampSecs"] <= booking["ends"]+900:
            return "Battle outside the booked time."
        active = {p["info"]["account_id"] for p in data["player_results"]}
        for code,side in ((a,game["sideOfA"]),(b,3-game["sideOfA"])):
            lineup = {p["account_id"] for p in data["players"]
                      if p["info"]["team"] == side and p["account_id"] in active}
            roster = set(booking["lineups"][code])
            trials = {t["account"] for t in booking.get("trials",[]) if t["squad"]==code and t["confirmed"]}
            if lineup - roster - trials:
                return f"{code} fielded a guest without a confirmed trial invitation."
            if len(lineup & roster) < 5 or len(lineup-roster) > 2:
                return f"{code} has {len(lineup & roster)} roster players and {len(lineup-roster)} guests."
    return ""
