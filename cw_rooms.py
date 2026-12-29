"""Private training rooms, single-session trial players and agreed time changes."""
import secrets

from flask import g
from werkzeug.exceptions import abort


def queue(sql, notify, key, change):
    # Rebuild permissions from the current roster at delivery time, never from a stale invite.
    sql("DELETE FROM cw_events WHERE event='cw_room' AND payload->>'requestId'=%s", (key,))
    notify(sql, "cw_room", requestId=key, change=change)


def withdraw_result(sql, key):
    sql("DELETE FROM cw_events WHERE event='cw_training_result' AND payload->>'matchId'=%s", (key,))
    sql("UPDATE cw_events SET retry_after=0 WHERE event='cw_result_delete' AND payload->>'matchId'=%s", (key,))


def finish(sql, notify):
    for row in sql("""UPDATE cw_requests SET room_final=true
                      WHERE opponent IS NOT NULL AND NOT room_final AND (closed OR ends+7200<=%s)
                      RETURNING id""", (g.now,)):
        queue(sql, notify, row["id"], "finished")


def participants(sql, row):
    accounts = [aid for ids in row["lineups"].values() for aid in ids]
    return [p["uid"] for p in sql("""SELECT uid FROM cw_links WHERE account=ANY(%s)
          UNION SELECT uid FROM cw_trials WHERE request_id=%s AND confirmed ORDER BY uid""",
          (accounts,row["id"]))]


def payload(sql, entry):
    p = entry["payload"]
    r = sql("SELECT * FROM cw_requests WHERE id=%s", (p["requestId"],)).fetchone()
    if not r["room_id"] and r["closed"]:
        p["awaitingResult"] = bool(sql("""SELECT 1 FROM cw_events WHERE event='cw_training_result'
            AND payload->>'requestId'=%s AND (payload->>'expiresAt')::bigint>%s""",(r["id"],g.now)).fetchone())
    p.update(roomId=r["room_id"],serverId=r["server_id"],members=participants(sql,r),
             home=r["tag"],away=r["opponent"],start=r["starts"],end=r["ends"],
             final=r["room_final"] or r["closed"],proposal=r["proposal"])


def trials(sql, key):
    return sql("""SELECT t.uid,t.squad,t.confirmed,l.account FROM cw_trials t
                  JOIN cw_links l USING(uid) WHERE request_id=%s ORDER BY t.squad,l.account""",
               (key,)).fetchall()


def trial(sql, notify, r, action, account=None):
    if not r["opponent"] or g.now >= min(r["ends"],r["starts"]+900):
        abort(409, "Trial registration closes 15 minutes after the start.")
    key = r["id"]
    captain = {r["uid"]:r["tag"],r["opponent_uid"]:r["opponent"]}.get(g.uid)
    if action == "trialInvite":
        if not captain:
            abort(403)
        target = sql("SELECT uid FROM cw_links WHERE account=%s AND region=%s",
                     (account,captain.split(".")[-1])).fetchone()
        if not target:
            abort(400, "The player must link a verified account on this server first.")
        if target["uid"] in participants(sql,r):
            abort(409, "Player already participating.")
        if sum(t["squad"]==captain for t in trials(sql,key)) >= 2:
            abort(409, "Two trial slots per squad, including pending invitations.")
        if not sql("INSERT INTO cw_trials VALUES (%s,%s,%s,false) ON CONFLICT DO NOTHING",
                   (key,captain,target["uid"])).rowcount:
            abort(409, "Player already invited.")
        notify(sql,"cw_trial",user=target["uid"],team=captain,availability=r["availability"],requestId=key)
        return
    if action == "trialAccept":
        changed = sql("""UPDATE cw_trials SET confirmed=true WHERE request_id=%s AND uid=%s AND NOT confirmed
                         RETURNING uid""",(key,g.uid)).fetchone()
    elif action == "trialLeave":
        changed = sql("DELETE FROM cw_trials WHERE request_id=%s AND uid=%s RETURNING uid,confirmed",
                      (key,g.uid)).fetchone()
    else:
        if not captain:
            abort(403)
        changed = sql("""DELETE FROM cw_trials t USING cw_links l WHERE t.uid=l.uid AND t.request_id=%s
                        AND t.squad=%s AND l.account=%s RETURNING t.uid,t.confirmed""",
                      (key,captain,account)).fetchone()
    if not changed:
        abort(409,"This invitation is no longer available.")
    sql("""DELETE FROM cw_events WHERE event='cw_trial' AND payload->>'requestId'=%s
           AND payload->>'user'=%s""",(key,changed["uid"]))
    if changed.get("confirmed",True):
        queue(sql,notify,key,"lineup")


def reschedule(sql, notify, r, action, available, number, text):
    from psycopg.types.json import Jsonb
    if not r["opponent"] or g.uid not in (r["uid"],r["opponent_uid"]):
        abort(403)
    if r["starts"] <= g.now:
        abort(409,"Training has started.")
    key, p = r["id"], r["proposal"]
    if action == "propose":
        if p:
            abort(409, "Resolve the current proposal first.")
        start = number(g.body.get("starts"),g.now+1,g.now+14*86400)
        end = number(g.body.get("ends"),start+900,start+21600)
        if (start,end)==(r["starts"],r["ends"]):
            abort(400,"Choose a different time.")
        p = dict(uid=g.uid,id=secrets.token_hex(8),start=start,end=end)
    elif not p or text("proposal",16)!=p["id"]:
        abort(409,"Proposal changed. Refresh the page.")
    elif action == "declineTime":
        sql("UPDATE cw_requests SET proposal=NULL WHERE id=%s",(key,))
        queue(sql,notify,key,"declined")
        return
    elif p["uid"] == g.uid:
        abort(403,"The other captain must approve.")
    elif p["start"]<=g.now:
        abort(409,"This time is in the past. Dismiss this proposal.")
    for squad in r["lineups"]:
        available(sql,squad,p["start"],p["end"],key)
    if action == "propose":
        sql("UPDATE cw_requests SET proposal=%s WHERE id=%s",(Jsonb(p),key))
        queue(sql,notify,key,"proposal")
    else:
        label = f"<t:{p['start']}:F> – <t:{p['end']}:t>"
        sql("""UPDATE cw_requests SET starts=%s,ends=%s,availability=%s,proposal=NULL,reminded=false,
               expires=%s WHERE id=%s""",(p["start"],p["end"],label,p["end"]+172800,key))
        sql("""DELETE FROM cw_events WHERE payload->>'requestId'=%s AND event IN ('cw_booked','cw_reminder')""",(key,))
        sql("""UPDATE cw_events SET payload=jsonb_set(payload,'{availability}',to_jsonb(%s::text))
               WHERE event='cw_trial' AND payload->>'requestId'=%s""",(label,key))
        queue(sql,notify,key,"rescheduled")
