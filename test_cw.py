import io
import json
import os
import secrets
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import app1
from cw_rules import analyze


def battle(when=1000000, swap=False):
    return dict(room_type=2, timestamp_secs=when, mode_map_id=15, winner_team_number=1,
                author={"account_id": 1},
                players=[dict(account_id=i, info=dict(team=3-i if swap else i, nickname=str(i))) for i in [1, 2]],
                player_results=[dict(info=dict(account_id=i, damage_dealt=1200)) for i in [1, 2]])


class Rules(unittest.TestCase):
    def test_discord_name_survives_login(self):
        uid = "123456789012345678"
        secret = "a" * 40
        client = app1.app.test_client()
        with patch.dict(app1.app.config, CW_DATABASE_URL="test", CW_BOT_SECRET=secret), patch("cw.database") as db:
            sql = db.return_value.__enter__.return_value
            sql.return_value.fetchone.return_value = {"uid": uid}
            for name in ("roman.test", None):
                result = client.post("/api/cw-bot/code", headers={"x-cw-bot-secret": secret},
                                     json={"discordId": uid, "username": name})
                code = result.json["code"]
                self.assertEqual(sql.call_args.args[1][0], code)
                login = client.post("/api/clan-wars/login", json={"code": code})
                session = client.get("/api/clan-wars/session",
                                     headers={"Authorization": "Bearer " + login.json["token"]})
                self.assertTrue(session.json["signedIn"])
                self.assertEqual(session.json["username"], name)

    def test_local_callback_and_database(self):
        from urllib.parse import parse_qs, urlsplit
        import psycopg
        production = "https://blitzscrim.sneeko.fr/api/clan-wars/discord/callback"
        local = "http://127.0.0.1:5000/api/clan-wars/discord/callback"
        with patch.dict(os.environ, CW_DISCORD_CLIENT_ID="id", CW_DISCORD_CLIENT_SECRET="secret",
                        CW_DISCORD_REDIRECT_URI=production), patch.dict(app1.app.config,
                        CW_DATABASE_URL="old", CW_BOT_SECRET="a"*40), patch.object(
                        app1, "dotenv_values", return_value={"CW_DATABASE_URL":"postgresql://localhost/test"}):
            client = app1.app.test_client()
            def callback(origin):
                r = client.get("/api/clan-wars/discord", base_url=origin)
                return parse_qs(urlsplit(r.location).query)["redirect_uri"][0]
            origin = "http://127.0.0.1:5000"
            public = "https://blitzscrim.sneeko.fr"
            self.assertEqual(callback(public), production)
            self.assertEqual(callback(origin), local)
            path = "/api/clan-wars/discord/local"
            self.assertEqual(client.get(path,base_url=public).status_code,403)
            self.assertEqual(client.get(path,base_url=origin,headers={"X-Forwarded-For":"192.0.2.1"}).status_code,403)
            self.assertEqual(client.get(path,base_url=origin,environ_base={"REMOTE_ADDR":"192.0.2.1"}).status_code,403)
            self.assertEqual(client.get(path,base_url="http://localhost:5000").location, origin+path)
            start = client.get(path,base_url=origin)
            params = parse_qs(urlsplit(start.location).query)
            self.assertEqual(params["redirect_uri"], [local])
            self.assertEqual(params["prompt"], ["consent"])
            with patch("cw_teams.requests.post") as token, patch("cw_teams.requests.get") as profile, \
                    patch("cw.issue_code",return_value="test-code"):
                token.return_value.json.return_value = {"access_token":"fake"}
                profile.return_value.json.return_value = {"id":"123456789012345678"}
                result = client.get(local,query_string=dict(code="x",state=params["state"][0]))
                self.assertEqual(result.location, "/clan-wars/my#code=test-code")
                self.assertEqual(token.call_args.kwargs["data"]["redirect_uri"],local)
            app1.configure_local()
            self.assertEqual(callback(origin), local)
            self.assertEqual(callback(public), production)
            self.assertEqual(os.environ["CW_DISCORD_REDIRECT_URI"], production)
            with patch("psycopg.connect",side_effect=psycopg.OperationalError("could not resolve SECRET")) as connect, \
                    self.assertLogs(app1.app.logger, level="ERROR"):
                r = client.get("/api/clan-wars/training")
                self.assertEqual(connect.call_args.args[0],"postgresql://localhost/test")
                self.assertIn("DNS",r.json["error"])
                self.assertNotIn("SECRET",r.json["error"])

    def test_guest_login_survives_database_failure(self):
        import psycopg
        client = app1.app.test_client()
        with patch.dict(app1.app.config, CW_DATABASE_URL="postgresql://localhost/test",
                        CW_BOT_SECRET="a"*40, DEBUG=True), patch.dict(os.environ,
                        CW_DISCORD_CLIENT_ID="id", CW_DISCORD_CLIENT_SECRET="secret",
                        CW_DISCORD_REDIRECT_URI="http://localhost/api/clan-wars/discord/callback"), \
                patch("psycopg.connect",side_effect=psycopg.OperationalError("private")) as connect:
            self.assertTrue(client.get("/api/clan-wars/session").json["oauth"])
            self.assertEqual(client.get("/api/clan-wars/discord").status_code,302)
            connect.assert_not_called()
            for path in ("squads","training"):
                with self.assertLogs(app1.app.logger, level="ERROR"):
                    response = client.get("/api/clan-wars/"+path)
                self.assertEqual(response.status_code,503)
                self.assertEqual(response.json["code"],"DB_CONNECTION")
                self.assertNotIn(b"private",response.data)

    def test_regions(self):
        from wg_regions import endpoint, enabled_regions
        with patch.dict(os.environ,WG_REGION="EU, NA, ASIA"):
            self.assertEqual([endpoint(x,"account/list") for x in enabled_regions()],
                             ["https://api.wotblitz."+host+"/wotb/account/list/" for host in ("eu","com","asia")])

    def test_sides(self):
        rows = [dict(arena="20", result=battle(1000100, True)), dict(arena="10", result=battle())]
        result = analyze(rows, 1, "AA", "BB", None, 1000200)
        self.assertTrue(result["ok"])
        self.assertEqual(result["analysis"]["scoreA"], 1)
        self.assertFalse(analyze(rows, 1, "AA", "BB", None, 2000000)["ok"])
        self.assertTrue(analyze(rows, 5, "AA", "BB", None, 1000200)["sideChoice"])
        rows[0]["result"]["winner_team_number"] = 0
        self.assertFalse(analyze(rows, 1, "AA", "BB", None, 1000200)["ok"])

    def test_analyzer_cleanup(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(app1, "UPLOAD_TMP_ROOT", Path(tmp)), \
                patch.object(app1, "usage_stats"), patch.object(app1.parser, "available", return_value=True):
            paths = []

            def read(path):
                self.assertFalse(any(p.exists() for p in paths))
                paths.append(Path(path))
                if len(paths) == 1:
                    raise RuntimeError("Bad file")
                return battle(), None

            with patch.object(app1.parser, "battle_results", side_effect=read):
                r = app1.app.test_client().post("/api/upload", data={"files": [
                    (io.BytesIO(b"abc"), "a.wotbreplay"), (io.BytesIO(b"def"), "a.wotbreplay")]})
                self.assertEqual(r.json["processed"], 1)
                self.assertEqual(len(r.json["errors"]), 1)
                self.assertEqual(list(Path(tmp).iterdir()), [])


@unittest.skipUnless(os.getenv("CW_TEST_URL"), "Set CW_TEST_URL for PostgreSQL integration tests")
class Workflow(unittest.TestCase):
    def setUp(self):
        import psycopg
        self.uid = "123456789012345678"
        self.other = "223456789012345678"
        self.headers = {"x-cw-bot-secret": "a"*40}
        self.client = app1.app.test_client()
        self.pg = psycopg.connect(os.environ["CW_TEST_URL"], autocommit=True)
        self.addCleanup(self.pg.close)
        schema = "test_" + secrets.token_hex(8)
        self.pg.execute("CREATE SCHEMA " + schema)
        self.addCleanup(self.pg.execute, "DROP SCHEMA " + schema + " CASCADE")
        self.pg.execute("SET search_path TO " + schema)
        self.pg.execute(Path(__file__).with_name("cw.sql").read_text())
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        url = psycopg.conninfo.make_conninfo(os.environ["CW_TEST_URL"], options="-csearch_path="+schema)
        self.enterContext(patch.dict(app1.app.config, TESTING=True, CW_DATABASE_URL=url, CW_BOT_SECRET="a"*40,
                                     CW_UPLOAD_ROOT=Path(self.tmp.name)))

    def bot(self, path, uid=None, **data):
        return self.client.post("/api/cw-bot/"+path, headers=self.headers,
                                json=dict(discordId=uid or self.uid, **data))

    def login(self, uid):
        code = self.bot("code", uid).json
        url = "/api/clan-wars/login"
        token = self.client.post(url, json=code).json["token"]
        self.assertEqual(self.client.post(url, json=code).status_code, 401)
        return {"Authorization": "Bearer " + token}

    def upload(self, content):
        return self.client.post("/api/cw-bot/replay", headers=self.headers,
                                data=dict(replay=(io.BytesIO(content), "training.wotbreplay"), discordId=self.uid))

    def test_wg_verification_and_admin_relink(self):
        self.enterContext(patch.dict(os.environ, CW_ADMIN_IDS=self.other, WG_APP_ID="test",
                                     CW_PUBLIC_ORIGIN="https://example.test"))
        user, admin = self.login(self.uid), self.login(self.other)
        root = "/api/clan-wars/"
        start = self.client.post(root+"wg/start", headers=user, json={"region":"EU"}).json
        data = dict(challenge=start["challenge"], nonce=start["nonce"], token="test", account_id=999)
        self.assertEqual(self.client.post(root+"wg/verify", headers=admin, json=data).status_code,403)
        with patch("cw_teams.requests.post") as post, patch("cw_teams.requests.get") as get:
            post.return_value.json.return_value = {"status":"ok","data":{"account_id":111,"access_token":"new"}}
            get.return_value.json.return_value = {"data":{"111":{"account_id":111,"nickname":"Player"}}}
            self.assertEqual(self.client.post(root+"wg/verify", headers=user, json=data).status_code,200)
        self.assertEqual(self.client.get(root+"links", headers=user).status_code,403)
        def linked():
            return self.client.get(root+"links?q="+self.uid, headers=admin).json["links"][0]["account"]
        self.assertEqual(linked(),111)
        change = dict(action="relink", uid=self.uid, previous=111, account=222, region="NA")
        def update(headers, body):
            return self.client.post(root+"squads", headers=headers, json=body).status_code
        self.assertEqual(update(user,change),403)
        self.assertEqual(update(admin,change),200)
        self.assertEqual(update(admin,change),409)
        self.assertEqual(linked(),222)
        self.assertEqual(update(user,dict(action="claim",region="EU",account=333,nickname="Another")),403)
        self.assertEqual(linked(),222)
        self.assertEqual(self.client.get(root+"squads",headers=user).json["adminContact"],self.other)
        with patch("cw_teams.requests.get") as get:
            get.return_value.json.return_value = {"data":{"222":{"account_id":222,"nickname":"Pilot"},"333":None}}
            response = self.client.post(root+"players",headers=admin,json={"region":"NA","accounts":[222,333]})
            self.assertEqual(response.json, {"names":{"222":"Pilot"}})
            self.assertIn("api.wotblitz.com",get.call_args.args[0])

    def test_roster_trials(self):
        user, other = self.login(self.uid), self.login(self.other)
        self.pg.execute("INSERT INTO cw_links(uid,account) VALUES(%s,1),(%s,9)",(self.uid,self.other))
        url = "/api/clan-wars/squads"
        data = dict(action="save",tag="ABC",squad="A",name="Alpha",level="Top 16",
                    accounts="1,2,3,4,5,6,7,8",trial_accounts=[2,8])
        def save(headers):
            return self.client.post(url,headers=headers,json=data).status_code
        data["trial_accounts"]=[1]
        self.assertEqual(save(user),400)
        data["trial_accounts"]=[2,8]
        self.assertEqual(save(user),200)
        squad = self.client.get(url,headers=user).json["teams"][0]
        self.assertEqual(squad["trial_accounts"],[2,8])
        self.assertEqual(squad["captain_account"],1)
        data.update(revision=1,accounts="1,2,3,4,5,6,9")
        self.assertEqual(save(user),400)
        data.update(trial_accounts=[9])
        self.assertEqual(save(other),403)
        self.assertEqual(save(user),200)
        self.assertEqual(save(user),409)
        updated = self.client.get(url,headers=user).json["teams"][0]
        self.assertEqual(updated["trial_accounts"],[9])
        self.assertEqual(updated["accounts"][-1],9)

    def test_schema_upgrade(self):
        from check_cw import verify_schema
        verify_schema(self.pg)
        self.pg.execute("ALTER TABLE cw_codes DISABLE ROW LEVEL SECURITY")
        self.pg.execute("GRANT SELECT ON cw_codes TO PUBLIC")
        with self.assertRaises(AssertionError):
            verify_schema(self.pg)
        self.pg.execute(Path(__file__).with_name("cw.sql").read_text())
        verify_schema(self.pg)

    def test_oauth(self):
        from urllib.parse import urlparse, parse_qs
        self.enterContext(patch.dict(os.environ, CW_DISCORD_CLIENT_ID="id", CW_DISCORD_CLIENT_SECRET="secret",
                                     CW_DISCORD_REDIRECT_URI="http://localhost/api/clan-wars/discord/callback"))
        url = "/api/clan-wars/discord"
        start = self.client.get(url)
        state = parse_qs(urlparse(start.location).query)["state"][0]
        self.assertNotIn("secret",start.location)
        self.assertEqual(self.client.get(url+"/callback?code=x&state=no").status_code,400)
        with patch("cw_teams.requests.post") as token, patch("cw_teams.requests.get") as profile:
            token.return_value.json.return_value = {"access_token":"private"}
            profile.return_value.json.return_value = {"id": self.uid}
            callback = self.client.get(url+"/callback",query_string=dict(code="x",state=state))
            self.assertEqual(callback.status_code,302)
            self.assertNotIn("private",callback.location)
            code = parse_qs(urlparse(callback.location).fragment)["code"][0]
            self.assertIn("token",self.client.post("/api/clan-wars/login",json=dict(code=code)).json)
            self.assertEqual(self.client.get(url+"/callback",query_string=dict(code="x",state=state)).status_code,400)

    def test_flow(self):
        self.assertFalse(self.client.get("/api/clan-wars/session").json["signedIn"])
        self.assertEqual(self.client.get("/api/clan-wars/squads").json["teams"],[])
        self.assertEqual(self.client.get("/api/cw-bot/events").status_code, 401)
        path = os.getenv("CW_TEST_REPLAY")
        if path:
            content = Path(path).read_bytes()
            data, err = app1.parser.battle_results(path)
            self.assertIsNone(err)
        else:
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w") as archive:
                archive.writestr("meta.json", json.dumps({"arenaUniqueId": "123456"}))
                archive.writestr("battle_results.dat", b"fixture")
            content, data = buf.getvalue(), battle()
            self.enterContext(patch.object(app1.parser, "available", return_value=True))
            self.enterContext(patch.object(app1.parser, "battle_results", return_value=(data, None)))
        admin_id = "323456789012345678"
        self.enterContext(patch.dict(os.environ, CW_ADMIN_IDS=admin_id))
        ts = data["timestamp_secs"]
        clock = self.enterContext(patch("cw.time.time", return_value=ts-600))
        user, other, admin = map(self.login, (self.uid,self.other,admin_id))
        endpoint = "/api/clan-wars/squads"

        def post(who, action, expected=200, **args):
            response = self.client.post(endpoint, headers=who, json=dict(action=action, **args))
            self.assertEqual(response.status_code,expected,response.json)

        active = {r["info"]["account_id"] for r in data["player_results"]}
        side = next(p["info"]["team"] for p in data["players"] if p["account_id"]==data["author"]["account_id"])
        for n,(name,headers,uid) in enumerate([("AA",user,self.uid),("BB",other,self.other)]):
            ids = [p["account_id"] for p in data["players"] if p["info"]["team"]==(side if not n else 3-side)
                   and p["account_id"] in active]
            ids += list(range(100+n*10,100+n*10+7-len(ids)))
            post(headers,"claim",403,region="EU",account=ids[0],nickname=name)
            post(headers,"link",403,region="EU",uid=uid,account=ids[0])
            self.pg.execute("INSERT INTO cw_claims VALUES (%s,%s,'EU',%s)",(uid,ids[0],name))
            post(admin,"link",403,region="EU",uid=uid,account=ids[0])
            self.pg.execute("DELETE FROM cw_claims WHERE uid=%s",(uid,))
            self.pg.execute("INSERT INTO cw_links(uid,account) VALUES(%s,%s)",(uid,ids[0]))
            post(headers,"save",tag=name,name=name,squad="MAIN",accounts=" ".join(map(str,ids)),level="Top 16")
            review = dict(code=name+".MAIN.EU",revision=1)
            post(admin,"approve",409,**review)
            for aid in ids[1:]:
                member = str(500000000000000000+aid)
                self.pg.execute("INSERT INTO cw_links(uid,account) VALUES(%s,%s)",(member,aid))
                post(self.login(member),"join",**review)
            post(admin,"approve",**review)
        url = "/api/clan-wars/training"
        for offset in (0,60):
            r = self.client.post(url, headers=user, json=dict(action="create",code="AA.MAIN.EU",
                                 starts=ts+offset,ends=ts+3600,format="7v7",games=10))
            self.assertEqual(r.status_code,200,r.json)
        posted = self.client.get("/api/cw-bot/events", headers=self.headers).json["events"]
        self.assertFalse(any(e["event"] == "cw_room" for e in posted))
        public = [e["payload"] for e in posted if e["event"] == "cw_request_posted"]
        self.assertEqual(len(public), 2)
        self.assertEqual((public[0]["region"],public[0]["games"]), ("EU",10))
        rows = self.client.get(url).json["requests"]
        self.assertNotIn("uid",rows[0])
        self.assertNotIn("lineups",rows[0])
        key = rows[0]["id"]
        for row in rows:
            offer = dict(requestId=row["id"],code="BB.MAIN.EU")
            self.assertEqual(self.client.post(url,headers=other,json=dict(action="interested",**offer)).status_code,200)
            self.assertEqual(self.client.post(url,headers=other,json=dict(action="accept",**offer)).status_code,403)
        for row in rows:
            offer = dict(requestId=row["id"],code="BB.MAIN.EU")
            res = self.client.post(url,headers=user,json=dict(action="accept",**offer))
            self.assertEqual(res.status_code,200 if row["id"]==key else 409,res.json)
        events = self.client.get("/api/cw-bot/events", headers=self.headers).json["events"]
        self.assertEqual([e["payload"]["ping"] for e in events if e["event"]=="cw_request_posted"],[True,False])
        self.assertEqual(sum(e["event"]=="cw_reminder" for e in events),2)
        def change(who, action, expected=200, **args):
            response = self.client.post(url,headers=who,json=dict(requestId=key,action=action,**args))
            self.assertEqual(response.status_code,expected,response.json)

        def room():
            entries = self.client.get("/api/cw-bot/events",headers=self.headers).json["events"]
            return next(e for e in entries if e["event"]=="cw_room")

        def booking(who):
            return next(r for r in self.client.get(url,headers=who).json["requests"] if r["id"]==key)

        initial = room()
        self.assertEqual(len(initial["payload"]["members"]),14)
        receipt = dict(roomId="111222333444555666",serverId="444555666777888999")
        self.bot(f"events/{initial['id']}/ack",**receipt)
        self.assertEqual(booking(user)["room_id"],receipt["roomId"])
        self.assertEqual(len(booking(other)["lineups"]),2)
        change(user,"propose",starts=ts+60,ends=ts+3620)
        proposal = booking(other)["proposal"]["id"]
        change(user,"acceptTime",403,proposal=proposal)
        change(other,"acceptTime",409,proposal="stale")
        self.assertEqual(booking(user)["starts"],ts)
        change(other,"acceptTime",proposal=proposal)
        self.assertEqual(booking(user)["starts"],ts+60)
        trial_uid = "800000000000000001"
        self.pg.execute("INSERT INTO cw_links(uid,account) VALUES(%s,555)",(trial_uid,))
        guest = self.login(trial_uid)
        change(user,"trialInvite",account=555)
        self.assertIsNone(booking(guest)["room_id"])
        self.assertNotIn("lineups",booking(guest))
        self.assertNotIn(trial_uid,room()["payload"]["members"])
        change(other,"trialAccept",409)
        change(guest,"trialAccept")
        self.assertIn(trial_uid,room()["payload"]["members"])
        self.assertEqual(booking(guest)["room_id"],receipt["roomId"])
        change(guest,"propose",403,starts=ts+100,ends=ts+3600)
        change(other,"trialRemove",409,account=555)
        change(user,"trialRemove",account=555)
        self.assertNotIn(trial_uid,room()["payload"]["members"])
        self.assertEqual(self.bot("trainings", self.other).json["trainings"][0]["own"]["teamId"], "BB.MAIN.EU")
        clock.return_value = ts+500
        self.assertEqual(self.upload(b"broken").status_code, 422)
        res = self.upload(content)
        self.assertEqual(res.status_code, 200, res.json)
        self.assertEqual(list(Path(self.tmp.name).iterdir()), [])
        token = res.json["token"]
        body = dict(tokens=[token, token], requestId=key, opponentTeamId="BB")
        self.assertFalse(self.bot("report", self.other, action="preview", **body).json["preview"]["ok"])
        preview = self.bot("report", action="preview", **body).json["preview"]
        self.assertEqual(len(preview["analysis"]["games"]), 1)
        result = self.bot("report", action="submit", **body)
        self.assertEqual(result.status_code, 200, result.json)
        self.assertTrue(room()["payload"]["final"])
        def announcements():
            return [e for e in self.client.get("/api/cw-bot/events",headers=self.headers).json["events"]
                    if e["event"] in ("cw_training_result","cw_result_delete")]
        announcement, = announcements()
        self.assertEqual(announcement["payload"]["roomId"],receipt["roomId"])
        self.assertEqual(announcement["payload"]["matchId"],result.json["matchId"])
        self.assertEqual(announcement["payload"]["expiresAt"],ts+500+86400)
        self.bot(f"events/{announcement['id']}/ack",messageId="123456789012345678",**receipt)
        self.assertFalse(announcements())
        duplicate = self.upload(content).json["token"]
        self.assertEqual(self.bot("report", action="submit", tokens=[duplicate], ownClan="AA", opponentClan="BB").status_code, 409)
        board = "/api/clan-wars/leaderboard"
        if not path:
            self.assertEqual(self.client.get(board).json["teams"], [])
            post(admin,"rate",matchId=result.json["matchId"])
        self.assertEqual(len(self.client.get(board).json["teams"]), 2)
        profile = self.client.get("/api/clan-wars/teams/AA.MAIN.EU").json
        self.assertIn("BPR", profile["players"][0])
        self.assertEqual(profile["maps"][0]["games"], 1)
        detail = self.client.get("/api/clan-wars/matches/" + result.json["matchId"]).json
        self.assertEqual(detail["playersA"], profile["players"])
        self.assertEqual(len(detail["playersA"]) + len(detail["playersB"]), len(data["player_results"]))
        self.assertNotIn("result", detail["games"][0])
        details = "/api/clan-wars/matches/" + result.json["matchId"]
        clock.return_value = ts+500+86399
        self.assertEqual(self.client.get(details).status_code,200)
        self.assertFalse(announcements())
        clock.return_value += 1
        self.assertEqual(self.client.get(details).status_code,410)
        self.assertEqual(announcements()[0]["event"],"cw_result_delete")
        self.assertEqual(len(self.client.get(board).json["teams"]),2)
        clock.return_value = ts+501
        for headers, status in [(other, 409), (user, 200)]:
            r = self.client.post("/api/clan-wars/matches", headers=headers, json=dict(matchId=result.json["matchId"]))
            self.assertEqual(r.status_code, status)
        self.assertEqual(self.client.get(board).json["teams"], [])
