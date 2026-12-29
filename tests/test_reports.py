import json
import tempfile
import unittest
from contextlib import closing
from http.client import HTTPConnection
from pathlib import Path
from threading import Thread
from unittest.mock import patch

from backend import server


class Reports(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        config = patch.multiple(server, DB_PATH=root / "test.db", UPLOAD_DIR=root / "uploads",
                                getpass=lambda _: "test-fixture-only", FRONTEND_DIR=root)
        config.start()
        self.addCleanup(config.stop)
        server.init_database()
        with closing(server.connect()) as db:
            pid = db.execute("INSERT INTO players(pseudo,uid,squad) VALUES('TA','1','TEAM ALPHA (TA)')").lastrowid
            db.execute("""INSERT INTO users(username,password_hash,display_name,access_role,approved,player_id)
                          VALUES('alpha','','Alpha','vice_captain',1,?)""", (pid,))
            db.execute("INSERT INTO sessions SELECT username,id,'2999-01-01',CURRENT_TIMESTAMP FROM users")
            db.commit()
        self.http = server.ThreadingHTTPServer(("127.0.0.1", 0), server.AppHandler)
        Thread(target=self.http.serve_forever, daemon=True).start()
        self.addCleanup(self.http.server_close)
        self.addCleanup(self.http.shutdown)
        self.player = pid

    def request(self, user, method, path, status, body=None):
        with closing(HTTPConnection(*self.http.server_address, timeout=5)) as conn:
            conn.request(method, "/api/" + path, json.dumps(body or {}),
                         {"Cookie": "rr_session=" + user})
            response = conn.getresponse()
            data = json.load(response)
            self.assertEqual(response.status, status, data)
            return data

    def image_status(self, user, path):
        with closing(HTTPConnection(*self.http.server_address, timeout=5)) as conn:
            conn.request("GET", path, headers={"Cookie": "rr_session=" + user})
            return conn.getresponse().status

    def operation(self, **changes):
        data = {"name": "Match", "date": "2026-01-01", **changes}
        event = self.request("alpha", "POST", "events", 201, data)
        return f"events/{event['id']}"

    def submit(self, path, status=200, **score):
        record = {"player_id": self.player, "status": "present", **score}
        return self.request("alpha", "PUT", path + "/attendance", status,
                            {"result_title": "Match", "records": [record]})

    def test_no_active_player(self):
        path = self.operation()
        self.request("alpha","PUT",path+"/attendance",400,{"result_title":"Nul",
            "records":[{"player_id":self.player,"status":"unknown"}]})
        self.submit(path)

    def test_division_fields(self):
        path = self.operation()
        self.submit(path,400,revives=2)
        self.submit(path,objective_score=13,damage=0)

    def test_capture_encoding(self):
        self.request("alpha","PUT",self.operation()+"/attendance",400,{
            "records":[{"player_id":self.player,"status":"present"}],
            "result_title":"Match","screenshot_data":"data:image/png,iVBORw0KGgo="})
        self.assertFalse(list(server.UPLOAD_DIR.iterdir()))

    def test_report_text(self):
        path = self.operation()
        for value in (None,"x"*101):
            self.request("alpha","PUT",path+"/attendance",400,{"result_title":value,
                "records":[{"player_id":self.player,"status":"present"}]})
        self.submit(path)

    def test_retain_history(self):
        player = self.request("alpha","POST","players",201,{"pseudo":"Test","uid":"two"})
        self.submit(self.operation(),player_id=player["id"])
        self.request("alpha","DELETE",f"players/{player['id']}",409)

    def test_rename_actor(self):
        player = self.request("alpha","PUT",f"players/{self.player}",200,{"pseudo":"Bravo"})
        self.assertEqual(self.request("alpha","GET","me",200)["display_name"],player["pseudo"])

    def test_null_applicant(self):
        self.request("","POST","public/applications",400,{"pseudo":None,"country":"CD",
            "division":"BR","player_role":"Flex","contact":"Discord"})

    def test_age_optional(self):
        data={"pseudo":"Test","country":"CD","division":"BR","player_role":"Flex","contact":"Discord"}
        self.request("","POST","public/applications",400,{**data,"age":"1234"})
        self.request("","POST","public/applications",201,data)

    def test_pending_duplicate(self):
        data={"pseudo":"Test","country":"CD","division":"BR","player_role":"Flex","contact":"Discord"}
        self.request("","POST","public/applications",201,data)
        self.request("","POST","public/applications",409,{**data,"pseudo":"test"})
        self.request("","POST","public/applications",201,{**data,"division":"MP"})

    def test_repeat_status(self):
        data={"pseudo":"Test","country":"CD","division":"BR","player_role":"Flex","contact":"Discord"}
        app=self.request("","POST","public/applications",201,data)
        for _ in range(2):
            self.request("MOBUTU","PUT",f"recruitment-applications/{app['id']}",200,{"status":"contacted"})
        logs=self.request("MOBUTU","GET","audit-logs",200)
        self.assertEqual(sum(r["action"]=="application.status_changed" for r in logs),1)

    def test_expired_session_cleanup(self):
        with closing(server.connect()) as db:
            db.execute("UPDATE sessions SET expires_at='2000-01-01' WHERE token='alpha'")
            db.commit()
        self.request("","POST","auth/login",200,{"username":"MOBUTU","password":"test-fixture-only"})
        with closing(server.connect()) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM sessions").fetchone()[0],2)

    def test_reserved_identity(self):
        self.request("alpha","POST","admin/player-accounts",409,{"username":"mobutu","pseudo":"Test",
            "uid":"two","password":"test-only-123"})
        self.assertEqual(len(self.request("alpha","GET","players",200)),1)

    def test_protected_role(self):
        admin=self.request("MOBUTU","GET","me",200)
        with closing(server.connect()) as db:
            db.execute("UPDATE users SET access_role='admin' WHERE username='alpha'")
            db.commit()
        self.request("alpha","PUT",f"users/{admin['id']}",403,{"access_role":"member"})

    def test_relogin_after_role(self):
        user=self.request("alpha","GET","me",200)
        self.request("MOBUTU","PUT",f"users/{user['id']}",200,{"access_role":"member"})
        self.request("alpha","GET","me",401)

    def test_payload_shape(self):
        data=self.request("alpha","POST","events",400,["Match"])
        self.assertEqual(data["error"],"Objet JSON attendu.")

    def test_oversize(self):
        with closing(HTTPConnection(*self.http.server_address,timeout=5)) as conn:
            conn.request("POST","/api/events",headers={"Content-Length":"99999999"})
            self.assertEqual(conn.getresponse().status,400)

    def test_browser_headers(self):
        with closing(HTTPConnection(*self.http.server_address,timeout=5)) as conn:
            conn.request("GET","/api/health")
            response=conn.getresponse()
            self.assertEqual(response.getheader("Referrer-Policy"),"no-referrer")
            self.assertIn("frame-ancestors 'none'",response.getheader("Content-Security-Policy"))

    def test_api_namespace(self):
        path=self.operation()
        with closing(HTTPConnection(*self.http.server_address,timeout=5)) as conn:
            conn.request("DELETE","/static/"+path,headers={"Cookie":"rr_session=alpha"})
            self.assertEqual(conn.getresponse().status,404)
        self.assertEqual(len(self.request("alpha","GET","events",200)),1)

    def test_warning_status(self):
        self.request("MOBUTU","PUT","warnings/999",404,{"status":"resolved"})
        user=self.request("alpha","GET","me",200)
        warning=self.request("MOBUTU","POST","warnings",201,{"user_id":user["id"],"reason":"Motif"})
        self.request("MOBUTU","PUT",f"warnings/{warning['id']}",200,{"status":"resolved"})
        self.assertEqual(self.request("MOBUTU","GET","audit-logs",200)[0]["action"],"warning.status_changed")

    def test_player_squad(self):
        data={"division":"BR","squad":"TEAM APEX","pseudo":"Test","uid":"two"}
        self.request("MOBUTU","POST","players",400,data)
        self.request("MOBUTU","PUT",f"players/{self.player}",400,data)

    def test_transfer_limit(self):
        with closing(server.connect()) as db:
            db.executemany("INSERT INTO players(pseudo,uid,division,squad) VALUES(?,?,'BR','ÉQUIPE SPÉCIALE BR')",
                           [(f"P{i}",f"BR{i}") for i in range(30)])
            db.commit()
        self.request("MOBUTU","PUT",f"players/{self.player}",409,
                     {"division":"BR","squad":"ÉQUIPE SPÉCIALE BR"})

    def test_credential_types(self):
        account={"pseudo":"Beta","uid":"two","username":"beta","password":"sample-only"}
        for key,value in (("password"," "*10),("password",12345678),("username",None),("uid",None)):
            self.request("alpha","POST","admin/player-accounts",400,{**account,key:value})

    def test_no_admin_scores(self):
        event=self.request("MOBUTU","POST","events",201,{"name":"Test","date":"2026-12-01"})
        actor=self.request("MOBUTU","GET","me",200)
        self.request("MOBUTU","PUT",f"events/{event['id']}/attendance",403,{"result_title":"Test",
            "records":[{"player_id":actor["player_id"],"status":"present"}]})

    def test_log_order(self):
        with closing(server.connect()) as db:
            db.executemany("INSERT INTO audit_logs(action,target_type,created_at) VALUES(?,'event','2026-01-01')",
                           [("first",),("second",)])
            db.commit()
        logs=self.request("MOBUTU","GET","audit-logs",200)
        self.assertEqual([r["action"] for r in logs],["second","first"])

    def test_removal_log(self):
        player=self.request("alpha","POST","players",201,{"pseudo":"Test","uid":"private-id"})
        self.request("alpha","DELETE",f"players/{player['id']}",200)
        latest=self.request("MOBUTU","GET","audit-logs",200)[0]
        self.assertEqual(latest["action"],"player.deleted")
        self.assertNotIn("private-id",str(latest))

    def test_team_admin_scope(self):
        with closing(server.connect()) as db:
            db.execute("UPDATE users SET access_role='admin' WHERE username='alpha'")
            db.commit()
        self.request("MOBUTU","POST","admin/player-accounts",201,{"pseudo":"Beta","uid":"2",
            "username":"bravo","password":"fixture-only"})
        users=self.request("alpha","GET","users",200)
        self.assertEqual([u["username"] for u in users],["alpha"])
        other=next(u for u in self.request("MOBUTU","GET","users",200) if u["username"]=="bravo")
        self.request("alpha","PUT",f"users/{other['id']}",403,{"access_role":"vice_captain"})

    def test_global_administration(self):
        with closing(server.connect()) as db:
            db.execute("UPDATE users SET access_role='admin' WHERE username='alpha'")
            db.commit()
        self.request("alpha","GET","account-requests",403)
        self.request("alpha","PUT","account-requests/1",403,{"decision":"approved"})
        self.request("alpha","PUT","settings",403,{"team_name":"Other"})
        self.request("MOBUTU","POST","events",201,{"name":"Global","date":"2026-01-01"})
        self.operation()
        self.assertEqual(len(self.request("alpha","GET","audit-logs",200)),1)
        self.assertEqual(len(self.request("MOBUTU","GET","audit-logs",200)),2)

    def test_warning_scope(self):
        with closing(server.connect()) as db:
            db.execute("UPDATE users SET access_role='admin' WHERE username='alpha'")
            db.commit()
        data={"user_id":self.request("MOBUTU","GET","me",200)["id"],"reason":"Confidentiel"}
        self.request("alpha","POST","warnings",403,data)
        warning=self.request("MOBUTU","POST","warnings",201,data)
        self.assertEqual(self.request("alpha","GET","warnings",200),[])
        self.request("alpha","PUT",f"warnings/{warning['id']}",403,{"status":"resolved"})

    def test_capture_rollback(self):
        path=self.operation()
        data={"result_title":"Match","records":[{"player_id":self.player,"status":"present"}],
              "screenshot_data":"data:image/png;base64,iVBORw0KGgo="}
        with patch.object(server,"audit",side_effect=ValueError("Échec SQL")):
            self.request("alpha","PUT",path+"/attendance",400,data)
        self.assertFalse(list(server.UPLOAD_DIR.iterdir()))
        self.request("alpha","PUT",path+"/attendance",200,data)

    def test_admin_profile(self):
        with closing(server.connect()) as db:
            db.execute("UPDATE players SET squad='TEAM ALPHA (TA)' WHERE is_admin=1")
            db.commit()
        player=self.request("MOBUTU","GET","me",200)["player_id"]
        self.request("alpha","PUT",f"players/{player}",403,{"pseudo":"Fake"})

    def test_cookie_policy(self):
        with closing(HTTPConnection(*self.http.server_address,timeout=5)) as conn:
            conn.request("POST","/api/auth/login",json.dumps({"username":"mobutu","password":"test-fixture-only"}))
            response=conn.getresponse()
            self.assertEqual(response.status,200)
            cookie=server.SimpleCookie(response.getheader("Set-Cookie"))["rr_session"]
            self.assertTrue(cookie["httponly"])
            self.assertEqual(cookie["samesite"],"Strict")
            self.assertEqual(int(cookie["max-age"]),server.SESSION_HOURS*3600)
            self.assertNotIn("password_hash",json.load(response))

    def test_logout_session(self):
        self.request("alpha","POST","auth/logout",200)
        self.request("alpha","GET","me",401)
        self.request("alpha","POST","auth/logout",200)
        self.assertEqual(self.request("MOBUTU","GET","me",200)["username"],"MOBUTU")

    def test_disabled_actor(self):
        with closing(server.connect()) as db:
            db.execute("UPDATE users SET approved=0 WHERE username='MOBUTU'")
            db.commit()
        self.request("MOBUTU","GET","bootstrap",401)
        self.request("","POST","auth/login",403,{"username":"MOBUTU","password":"test-fixture-only"})

    def test_anonymous_access(self):
        for route in ("me","players","events","bootstrap","settings","users","warnings",
                      "audit-logs","recruitment-applications","account-requests"):
            with self.subTest(route=route):
                self.request("","GET",route,401)
        self.request("","GET","public",200)

    def test_member_permissions(self):
        path=self.operation()
        with closing(server.connect()) as db:
            db.execute("UPDATE users SET access_role='member' WHERE username='alpha'")
            db.commit()
        self.submit(path,403)
        self.request("alpha","DELETE",path,403)
        self.request("alpha","POST","events",403,{"name":"Inédit","date":"2027-05-04"})
        self.assertEqual(len(self.request("alpha","GET","events",200)),1)

    def test_account_rollback(self):
        data={"username":"ALPHA","uid":"new-player","pseudo":"Nouveau","password":"test-only-456"}
        self.request("alpha","POST","admin/player-accounts",409,data)
        self.assertEqual(len(self.request("alpha","GET","players",200)),1)
        self.request("alpha","POST","admin/player-accounts",201,{**data,"username":"other"})

    def test_new_account_scope(self):
        data={"username":"beta","uid":"beta","pseudo":"Beta","password":"test-only-456",
              "access_role":"admin","division":"BR","squad":"ÉQUIPE SPÉCIALE BR"}
        created=self.request("alpha","POST","admin/player-accounts",201,data)
        self.assertEqual(created["player"]["squad"],"TEAM ALPHA (TA)")
        logged_in=self.request("","POST","auth/login",200,data)
        self.assertEqual(logged_in["access_role"],"member")
        self.assertEqual(logged_in["player_id"],created["player"]["id"])

    def test_signup_disabled(self):
        self.request("","POST","auth/register",403,{"username":"candidate","password":"fixture-password"})
        self.assertEqual(self.request("MOBUTU","GET","account-requests",200),[])
        self.assertEqual(len(self.request("MOBUTU","GET","users",200)),2)

    def test_login_type(self):
        self.request("alpha","POST","admin/player-accounts",201,
                     {"username":"digits","uid":"2","pseudo":"Digits","password":"123456789"})
        self.request("","POST","auth/login",401,{"username":"digits","password":123456789})
        self.request("","POST","auth/login",200,{"username":"digits","password":"123456789"})

    def test_switch_accounts(self):
        self.request("alpha","POST","auth/login",200,{"username":"MOBUTU","password":"test-fixture-only"})
        self.request("alpha","GET","me",401)
        self.request("MOBUTU","GET","me",200)

    def test_private_capture_head(self):
        self.request("alpha","PUT",self.operation()+"/attendance",200,{
            "records":[{"player_id":self.player,"status":"present"}],
            "result_title":"Finale","screenshot_data":"data:image/png;base64,iVBORw0KGgo="})
        image=self.request("alpha","GET","events",200)[0]["result_screenshot"]
        with closing(server.connect()) as db:
            db.execute("UPDATE players SET squad='TEAM APEX' WHERE id=?",(self.player,))
            db.commit()
        self.assertEqual(self.image_status("alpha",image),404)
        with closing(HTTPConnection(*self.http.server_address,timeout=5)) as conn:
            conn.request("HEAD",image,headers={"Cookie":"rr_session=alpha"})
            self.assertEqual(conn.getresponse().status,404)

    def test_capture_type(self):
        path=self.operation()
        for mime in ("jpeg","webp","svg+xml"):
            self.request("alpha","PUT",path+"/attendance",400,{
                "records":[{"player_id":self.player,"status":"present"}],
                "result_title":"Finale","screenshot_data":f"data:image/{mime};base64,iVBORw0KGgo="})
        self.assertFalse(list(server.UPLOAD_DIR.iterdir()))
        self.submit(path)

    def test_public_roster(self):
        self.submit(self.operation(),kills=17)
        roster=self.request("","GET","public",200)["people"]
        self.assertEqual([p["pseudo"] for p in roster],["TA"])
        self.assertEqual(set(roster[0]),{"pseudo","role","color","nat","division","squad"})

    def test_simultaneous_reports(self):
        from concurrent.futures import ThreadPoolExecutor
        path=self.operation()
        def send(kills):
            with closing(HTTPConnection(*self.http.server_address,timeout=10)) as conn:
                body={"records":[{"player_id":self.player,"status":"present","kills":kills}],
                      "result_title":str(kills)}
                conn.request("PUT","/api/"+path+"/attendance",json.dumps(body),{"Cookie":"rr_session=alpha"})
                return conn.getresponse().status
        with ThreadPoolExecutor(2) as pool:
            self.assertEqual(sorted(pool.map(send,[4,8])),[200,409])
        boot=self.request("alpha","GET","bootstrap",200)
        self.assertEqual(str(boot["attendance"][0]["kills"]),boot["events"][0]["result_title"])

    def test_presence_denominator(self):
        other=self.request("alpha","POST","players",201,{"pseudo":"Autre","uid":"other"})
        for status in ("present","absent","late","unknown"):
            self.request("alpha","PUT",self.operation()+"/attendance",200,{
                "result_title":"Match","records":[{"player_id":self.player,"status":status},
                {"player_id":other["id"],"status":"present"}]})
        player=next(p for p in self.request("alpha","GET","players",200) if p["id"]==self.player)
        self.assertEqual(player["events_played"],2)
        self.assertEqual(player["presence"],67)

    def test_career_totals(self):
        self.submit(self.operation(),kills=45,deaths=2,won=1,is_mvp=1)
        self.submit(self.operation(),kills=5,deaths=8)
        player=self.request("alpha","GET","players",200)[0]
        # Les éliminations brutes restent intactes même si le bonus est plafonné par match.
        self.assertEqual(player["kills"],50)
        self.assertEqual(player["kd_ratio"],5)
        self.assertEqual(player["score"],235)
        self.assertEqual((player["wins"],player["mvps"]),(1,1))

    def test_br_averages(self):
        with closing(server.connect()) as db:
            db.execute("UPDATE players SET division='BR',squad='ÉQUIPE SPÉCIALE BR' WHERE id=?",(self.player,))
            db.commit()
        self.submit(self.operation(),placement=3,damage=700,survival_seconds=900,revives=2)
        self.submit(self.operation(),placement=0,damage=300,survival_seconds=600)
        p=self.request("alpha","GET","players",200)[0]
        self.assertEqual((p["avg_placement"],p["avg_damage"],p["avg_survival_seconds"],p["revives"]),(3,500,750,2))

    def test_foreign_player(self):
        other=self.request("MOBUTU","POST","players",201,{"pseudo":"Outside","uid":"outside"})
        path=self.operation()
        self.request("alpha","PUT",path+"/attendance",403,{
            "result_title":"Match","records":[{"player_id":pid,"status":"present"}
                                             for pid in (self.player,other["id"])]})
        self.assertEqual(self.request("alpha","GET","bootstrap",200)["attendance"],[])
        self.submit(path)

    def test_identity_on_restart(self):
        self.request("MOBUTU","PUT","settings",200,{"team_name":"Rouge","region":"KIN"})
        server.init_database()
        config=self.request("","GET","public",200)["settings"]
        self.assertEqual((config["team_name"],config["region"]),("Rouge","KIN"))

    def test_settings_patch(self):
        self.request("MOBUTU","PUT","settings",200,{"team_name":"Test"})
        self.request("MOBUTU","PUT","settings",400,{"team_name":" "})
        data=self.request("MOBUTU","PUT","settings",200,{"region":"Kin"})
        self.assertEqual((data["team_name"],data["region"]),("Test","Kin"))

    def test_invalid_pseudo(self):
        for value in ([],123,{"name":"Test"},None):
            self.request("alpha","POST","players",400,{"pseudo":value,"uid":"two"})
        player=self.request("alpha","POST","players",201,{"pseudo":" Test R><R R><R ","uid":"two"})
        self.assertEqual(player["pseudo"],"Test R><R")

    def test_uid_consistency(self):
        for value in (None," ",""):
            self.request("alpha","POST","players",400,{"pseudo":"Test","uid":value})
            self.request("alpha","PUT",f"players/{self.player}",400,{"uid":value})
        saved=self.request("alpha","PUT",f"players/{self.player}",200,{"uid":" 009 "})
        self.assertEqual(saved["uid"],"009")

    def test_duplicate_uid_update(self):
        self.request("alpha","POST","players",201,{"pseudo":"Beta","uid":"222"})
        data=self.request("alpha","PUT",f"players/{self.player}",409,{"uid":"222"})
        self.assertNotIn("UNIQUE",data["error"])
        self.assertEqual(self.request("alpha","GET","players",200)[0]["uid"],"1")

    def test_internal_error(self):
        with patch.object(server,"scoped_players",side_effect=RuntimeError("private-path")):
            result=self.request("alpha","GET","players",500)
        self.assertNotIn("private-path",str(result))

    def test_event_text_limits(self):
        for changes in ({"notes":123},{"notes":"x"*4001},{"name":"x"*161}):
            self.request("alpha","POST","events",400,{"name":"Cup","date":"2027-02-02",**changes})
        self.operation(notes="x"*4000,name="x"*160)

    def test_delete_only_unlocked(self):
        self.request("alpha", "DELETE", self.operation(), 200)
        path = self.operation()
        self.submit(path)
        self.request("alpha", "DELETE", path, 409)
        self.assertEqual(len(self.request("alpha", "GET", "events", 200)), 1)

    def test_duplicate_rows_leave_no_uploaded_file(self):
        path = self.operation()
        row = {"player_id": self.player, "status": "present"}
        self.request("alpha", "PUT", path + "/attendance", 400, {
            "records": [row, row], "result_title": "Finale",
            "screenshot_data": "data:image/png;base64,iVBORw0KGgo="})
        self.assertFalse(list(server.UPLOAD_DIR.iterdir()))
        self.submit(path)

    def test_malformed_stats_are_not_silently_changed(self):
        path = self.operation()
        for value in [-1, 1.5, 2**31, True, None]:
            self.submit(path, 400, kills=value)
        self.submit(path, 400, won=2)
        self.submit(path, kills=9, won=1)

    def test_absent_players_cannot_score(self):
        path = self.operation()
        for status in ("absent", "unknown", "missing"):
            self.request("alpha","PUT",path + "/attendance",400,{
                "result_title":"Match","records":[{"player_id":self.player,"status":status,"kills":2}]})
        self.submit(path, kills=2)

    def test_one_mvp_per_event(self):
        path = self.operation()
        other = self.request("alpha","POST","players",201,{"pseudo":"Alt","uid":"second"})
        records = [{"player_id":pid,"status":"late","is_mvp":1} for pid in (self.player,other["id"])]
        self.request("alpha","PUT",path+"/attendance",400,{"records":records,"result_title":"Finale"})
        self.submit(path, is_mvp=1)

    def test_notes_are_private(self):
        self.operation(date="2999-01-01", notes="stratégie secrète")
        self.assertNotIn("notes", self.request("", "GET", "public", 200)["events"][0])
        self.assertEqual(self.request("alpha", "GET", "events", 200)[0]["notes"], "stratégie secrète")

    def test_br_in_notes_does_not_move_an_mj_match(self):
        self.operation(notes="avant match BR prévu demain")
        server.init_database()
        events = self.request("alpha", "GET", "events", 200)
        self.assertEqual([e["division"] for e in events], ["MJ"])

    def test_public_schedule_prioritizes_nearest_dates(self):
        for date in ("2001-01-01","2999-02-01","2999-01-01"):
            self.operation(date=date)
        events = self.request("", "GET", "public", 200)["events"]
        self.assertEqual([e["date"] for e in events], ["2999-01-01","2999-02-01"])

    def test_neither_division_crowds_out_the_other(self):
        with closing(server.connect()) as db:
            db.executemany("""INSERT INTO events(name,type,date,division,is_published,report_submitted_at)
                VALUES('Finale','scrim','2026-01-01',?,1,CURRENT_TIMESTAMP)""",
                [("MJ",)] + [("BR",)] * 7)
            db.commit()
        results = self.request("", "GET", "public", 200)["results"]
        self.assertEqual([r["division"] for r in results], ["BR"] * 6 + ["MJ"])
        self.assertEqual(results[-1]["squad"], "TEAM APEX")

    def test_invalid_schedules_are_rejected(self):
        for fields in [{"date":"2026-02-29"},{"time":"25:00"},{"players":31},{"players":0},{"name":" "}]:
            self.request("alpha","POST","events",400,{"name":"Match","date":"2026-01-01",**fields})
        self.operation(players=30)

    def test_orphaned_session_cannot_access_default_squad(self):
        with closing(server.connect()) as db:
            db.execute("UPDATE users SET player_id=NULL WHERE username='alpha'")
            db.commit()
        self.request("alpha","GET","bootstrap",401)

    def test_simultaneous_publication_is_logged_once(self):
        from concurrent.futures import ThreadPoolExecutor
        path = self.operation()
        self.submit(path)
        with ThreadPoolExecutor(max_workers=2) as workers:
            results = list(workers.map(lambda _: self.request("MOBUTU","PUT",path+"/publish",200), range(2)))
        self.assertTrue(all(r["published"] for r in results))
        with closing(server.connect()) as db:
            count = db.execute("SELECT COUNT(*) FROM audit_logs WHERE action='result.published'").fetchone()[0]
            self.assertEqual(count, 1)

    def test_player_metrics_have_an_index_after_upgrade(self):
        server.init_database()
        with closing(server.connect()) as db:
            plan = db.execute("EXPLAIN QUERY PLAN SELECT SUM(kills) FROM attendance WHERE player_id=?", (self.player,))
            self.assertTrue(any("attendance_player_status" in row[3] for row in plan))

    def test_publication_requires_separate_admin_action(self):
        event = self.request("alpha", "POST", "events", 201,
                             {"name": "Finale", "date": "2026-01-01", "squad": "TEAM APEX"})
        self.assertEqual(event["squad"], "TEAM ALPHA (TA)")
        path = f"events/{event['id']}/"
        report = {"records": [{"player_id": self.player, "status": "present", "kills": 9}],
                  "screenshot_data": "data:image/png;base64,iVBORw0KGgo=",
                  "result_title": "Victoire"}
        self.request("MOBUTU", "PUT", path + "publish", 400)
        saved = self.request("alpha", "PUT", path + "attendance", 200, report)
        self.assertEqual([p["id"] for p in saved["players"]], [self.player])
        self.assertEqual(saved["players"][0]["kd_ratio"], 9)
        self.request("alpha", "PUT", path + "attendance", 409, report)
        self.request("alpha", "PUT", path + "publish", 403)
        self.assertEqual(self.request("", "GET", "public", 200)["results"], [])
        image = self.request("alpha", "GET", "events", 200)[0]["result_screenshot"]
        self.assertEqual(self.image_status("", image), 404)
        self.assertEqual(self.image_status("alpha", image), 200)
        self.assertEqual(self.image_status("MOBUTU", image), 200)
        self.request("MOBUTU", "PUT", path + "publish", 200)
        self.assertEqual(self.image_status("", image), 200)
        self.assertEqual(self.request("", "GET", "public", 200)["results"][0]["kills"], 9)
