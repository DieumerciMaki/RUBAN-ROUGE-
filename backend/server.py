#!/usr/bin/env python3
"""Backend REST, authentification et SQLite de R>>R CODM Manager."""

from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import sqlite3
from contextlib import closing
from datetime import datetime, timedelta, timezone
from http import HTTPStatus
from http.cookies import SimpleCookie
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

PROJECT_ROOT = Path(__file__).resolve().parent.parent
FRONTEND_DIR = PROJECT_ROOT / "frontend"
DB_PATH = PROJECT_ROOT / "database" / "presence_rr.db"
PSEUDO_SUFFIX = "R><R"
SESSION_HOURS = 24 * 7
ROLES = {"admin", "vice_captain", "member"}


def connect():
    db = sqlite3.connect(DB_PATH)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    return db


def canonical_pseudo(value):
    base = " ".join(str(value or "").strip().split())
    while base.upper().endswith(PSEUDO_SUFFIX.upper()):
        base = base[:-len(PSEUDO_SUFFIX)].rstrip()
    if not base:
        raise ValueError("Pseudo requis")
    return f"{base} {PSEUDO_SUFFIX}"


def password_hash(password, salt=None):
    salt = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), 210_000).hex()
    return f"{salt}${digest}"


def password_ok(password, stored):
    try:
        salt, _ = stored.split("$", 1)
        return hmac.compare_digest(password_hash(password, salt), stored)
    except (ValueError, AttributeError):
        return False


def init_database():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    with closing(connect()) as db:
        db.executescript("""
        CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS events (
          id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, type TEXT NOT NULL,
          date TEXT NOT NULL, time TEXT NOT NULL DEFAULT '20:00', players INTEGER NOT NULL DEFAULT 12,
          notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE IF NOT EXISTS settings (
          id INTEGER PRIMARY KEY CHECK(id=1), team_name TEXT NOT NULL, tag TEXT NOT NULL,
          region TEXT NOT NULL, game TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS players (
          id INTEGER PRIMARY KEY AUTOINCREMENT, pseudo TEXT NOT NULL UNIQUE, uid TEXT NOT NULL UNIQUE,
          role TEXT NOT NULL DEFAULT 'Joueur', level INTEGER NOT NULL DEFAULT 1, nat TEXT NOT NULL DEFAULT '🌍',
          color TEXT NOT NULL DEFAULT '#DC2626', is_admin INTEGER NOT NULL DEFAULT 0 CHECK(is_admin IN (0,1)),
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE IF NOT EXISTS attendance (
          event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
          player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
          status TEXT NOT NULL DEFAULT 'unknown' CHECK(status IN ('present','absent','late','unknown')),
          kills INTEGER NOT NULL DEFAULT 0 CHECK(kills >= 0),
          PRIMARY KEY(event_id, player_id));
        CREATE TABLE IF NOT EXISTS users (
          id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
          password_hash TEXT NOT NULL, display_name TEXT NOT NULL, access_role TEXT NOT NULL DEFAULT 'member'
            CHECK(access_role IN ('admin','vice_captain','member')),
          approved INTEGER NOT NULL DEFAULT 0 CHECK(approved IN (0,1)),
          player_id INTEGER UNIQUE REFERENCES players(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE IF NOT EXISTS sessions (
          token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE IF NOT EXISTS warnings (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          issued_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          level TEXT NOT NULL DEFAULT 'warning' CHECK(level IN ('reminder','warning','final')),
          reason TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','resolved')),
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          resolved_at TEXT);
        CREATE TABLE IF NOT EXISTS account_requests (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          username TEXT NOT NULL UNIQUE COLLATE NOCASE,
          password_hash TEXT NOT NULL,
          display_name TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          reviewed_at TEXT);
        """)
        attendance_columns = {row[1] for row in db.execute("PRAGMA table_info(attendance)")}
        if "kills" not in attendance_columns:
            db.execute("ALTER TABLE attendance ADD COLUMN kills INTEGER NOT NULL DEFAULT 0 CHECK(kills >= 0)")
        user_columns = {row[1] for row in db.execute("PRAGMA table_info(users)")}
        if "approved" not in user_columns:
            db.execute("ALTER TABLE users ADD COLUMN approved INTEGER NOT NULL DEFAULT 0 CHECK(approved IN (0,1))")
        db.execute("INSERT OR IGNORE INTO settings VALUES (1,'RUBAN ROUGE','R><R','Afrique','Call of Duty: Mobile')")
        db.execute("UPDATE settings SET team_name='RUBAN ROUGE',tag='R><R' WHERE id=1")
        admin_player = db.execute("SELECT id FROM players WHERE uid='ADMIN-BROKMAN'").fetchone()
        if not admin_player:
            cur = db.execute("INSERT INTO players(pseudo,uid,role,level,nat,color,is_admin) VALUES(?,?,?,?,?,?,1)",
                             (canonical_pseudo("BROKMAN"), "ADMIN-BROKMAN", "Administrateur", 1, "🌍", "#DC2626"))
            admin_player = (cur.lastrowid,)
        db.execute("INSERT OR IGNORE INTO users(username,password_hash,display_name,access_role,player_id,approved) VALUES(?,?,?,?,?,1)",
                   ("BROKMAN", password_hash("Admin@123"), "BROKMAN R><R", "admin", admin_player[0]))
        db.execute("UPDATE users SET approved=1 WHERE username IN ('BROKMAN','DARK')")
        db.commit()


PLAYER_SELECT = """SELECT p.*,
 ((SELECT COUNT(*) FROM attendance a WHERE a.player_id=p.id AND a.status IN ('present','late')) * 3) matches,
 (SELECT COUNT(*) FROM attendance a WHERE a.player_id=p.id AND a.status IN ('present','late')) events_played,
 COALESCE((SELECT SUM(a.kills) FROM attendance a WHERE a.player_id=p.id AND a.status IN ('present','late')),0) kills,
 COALESCE(ROUND(100.0*(SELECT COUNT(*) FROM attendance a WHERE a.player_id=p.id AND a.status IN ('present','late')) /
 NULLIF((SELECT COUNT(*) FROM attendance a WHERE a.player_id=p.id AND a.status!='unknown'),0)),0) presence,
 COALESCE((SELECT SUM(100 + MIN(a.kills,30)) FROM attendance a
   WHERE a.player_id=p.id AND a.status IN ('present','late')),0) score
 ,COALESCE((SELECT SUM(100 + MIN(a.kills,30)) FROM attendance a JOIN events e ON e.id=a.event_id
   WHERE a.player_id=p.id AND a.status IN ('present','late') AND strftime('%Y-%m',e.date)=strftime('%Y-%m','now','localtime')),0) monthly_score
 ,(SELECT COUNT(*) FROM attendance a JOIN events e ON e.id=a.event_id
   WHERE a.player_id=p.id AND a.status IN ('present','late') AND strftime('%Y-%m',e.date)=strftime('%Y-%m','now','localtime')) monthly_events
 ,COALESCE((SELECT SUM(a.kills) FROM attendance a JOIN events e ON e.id=a.event_id
   WHERE a.player_id=p.id AND a.status IN ('present','late') AND strftime('%Y-%m',e.date)=strftime('%Y-%m','now','localtime')),0) monthly_kills
 FROM players p"""


def player_by_id(db, player_id):
    row = db.execute(PLAYER_SELECT + " WHERE p.id=?", (player_id,)).fetchone()
    return dict(row) if row else None


def all_players(db):
    return [dict(r) for r in db.execute(PLAYER_SELECT + " ORDER BY p.is_admin DESC,p.id")]


def rows(db, query, params=()):
    return [dict(r) for r in db.execute(query, params)]


class AppHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(FRONTEND_DIR), **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()

    def json_response(self, payload, status=HTTPStatus.OK, cookie=None):
        body = json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        if cookie:
            self.send_header("Set-Cookie", cookie)
        self.end_headers(); self.wfile.write(body)

    def read_json(self):
        length = int(self.headers.get("Content-Length", "0"))
        return json.loads(self.rfile.read(length).decode()) if length else {}

    def parts(self): return [p for p in urlparse(self.path).path.split("/") if p]

    def current_user(self, db):
        cookie = SimpleCookie(self.headers.get("Cookie", "")); morsel = cookie.get("rr_session")
        if not morsel: return None
        return db.execute("""SELECT u.id,u.username,u.display_name,u.access_role,u.player_id
          FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires_at>? AND u.approved=1""",
          (morsel.value, datetime.now(timezone.utc).isoformat())).fetchone()

    def require(self, db, roles=None):
        user = self.current_user(db)
        if not user: self.json_response({"error":"Connexion requise"}, HTTPStatus.UNAUTHORIZED); return None
        if roles and user["access_role"] not in roles:
            self.json_response({"error":"Vous n’avez pas la permission pour cette action"}, HTTPStatus.FORBIDDEN); return None
        return user

    def do_GET(self):
        p = self.parts()
        if not p or p[0] != "api": return super().do_GET()
        try:
            with closing(connect()) as db:
                if p == ["api","health"]: return self.json_response({"status":"ok"})
                user = self.require(db)
                if not user: return
                if p == ["api","me"]: return self.json_response(dict(user))
                if p == ["api","bootstrap"]:
                    return self.json_response({"players":all_players(db), "events":rows(db,"SELECT * FROM events ORDER BY date,time,id"),
                      "attendance":rows(db,"SELECT event_id,player_id,status,kills FROM attendance"),
                      "settings":dict(db.execute("SELECT * FROM settings WHERE id=1").fetchone()), "user":dict(user),
                      "warnings":rows(db,"""SELECT w.*,issuer.display_name issued_by_name FROM warnings w
                        JOIN users issuer ON issuer.id=w.issued_by WHERE w.user_id=? ORDER BY w.created_at DESC""",(user["id"],)),
                      "pseudo_suffix":PSEUDO_SUFFIX})
                if p == ["api","users"]:
                    if not self.require(db,{"admin"}): return
                    return self.json_response(rows(db,"SELECT id,username,display_name,access_role,player_id,created_at FROM users ORDER BY created_at DESC"))
                if p == ["api","warnings"]:
                    if not self.require(db,{"admin"}): return
                    return self.json_response(rows(db,"""SELECT w.*,target.display_name target_name,issuer.display_name issued_by_name
                      FROM warnings w JOIN users target ON target.id=w.user_id JOIN users issuer ON issuer.id=w.issued_by
                      ORDER BY w.status,w.created_at DESC"""))
                if p == ["api","account-requests"]:
                    if not self.require(db,{"admin"}): return
                    return self.json_response(rows(db,"SELECT id,username,display_name,status,created_at FROM account_requests ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END,created_at DESC"))
                if p == ["api","players"]: return self.json_response(all_players(db))
                if p == ["api","events"]: return self.json_response(rows(db,"SELECT * FROM events ORDER BY date,time,id"))
                if p == ["api","settings"]: return self.json_response(dict(db.execute("SELECT * FROM settings WHERE id=1").fetchone()))
            return self.json_response({"error":"Route introuvable"},404)
        except Exception as exc: return self.json_response({"error":str(exc)},500)

    def do_POST(self):
        p = self.parts()
        try:
            data = self.read_json()
            with closing(connect()) as db:
                if p == ["api","auth","login"]:
                    user = db.execute("SELECT * FROM users WHERE username=?",(str(data.get("username","")).strip(),)).fetchone()
                    if not user or not password_ok(str(data.get("password","")),user["password_hash"]):
                        return self.json_response({"error":"Identifiants incorrects"},401)
                    if not user["approved"]: return self.json_response({"error":"Ton compte attend encore la validation d’un administrateur"},403)
                    token=secrets.token_urlsafe(32); expiry=(datetime.now(timezone.utc)+timedelta(hours=SESSION_HOURS)).isoformat()
                    db.execute("INSERT INTO sessions(token,user_id,expires_at) VALUES(?,?,?)",(token,user["id"],expiry)); db.commit()
                    safe={k:user[k] for k in ("id","username","display_name","access_role","player_id")}
                    return self.json_response(safe,cookie=f"rr_session={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={SESSION_HOURS*3600}")
                if p == ["api","auth","register"]:
                    username=str(data.get("username","")).strip(); password=str(data.get("password","")); display=str(data.get("display_name","")).strip()
                    if len(username)<3 or len(password)<8 or not display: return self.json_response({"error":"Pseudo (3 caractères), nom et mot de passe (8 caractères) requis"},400)
                    if db.execute("SELECT 1 FROM users WHERE username=?",(username,)).fetchone(): return self.json_response({"error":"Cet identifiant existe déjà"},409)
                    db.execute("INSERT INTO account_requests(username,password_hash,display_name) VALUES(?,?,?)",(username,password_hash(password),canonical_pseudo(display)));db.commit()
                    return self.json_response({"requested":True,"message":"Demande envoyée. Un administrateur doit maintenant la valider."},201)
                if p == ["api","auth","logout"]:
                    cookie=SimpleCookie(self.headers.get("Cookie","")); token=cookie.get("rr_session")
                    if token: db.execute("DELETE FROM sessions WHERE token=?",(token.value,)); db.commit()
                    return self.json_response({"ok":True},cookie="rr_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0")
                if p == ["api","warnings"]:
                    user=self.require(db,{"admin"})
                    if not user:return
                    target=int(data.get("user_id",0)); level=data.get("level","warning"); reason=str(data.get("reason","")).strip()
                    if level not in {"reminder","warning","final"} or not reason:return self.json_response({"error":"Membre, niveau et motif requis"},400)
                    if not db.execute("SELECT 1 FROM users WHERE id=?",(target,)).fetchone():return self.json_response({"error":"Membre introuvable"},404)
                    cur=db.execute("INSERT INTO warnings(user_id,issued_by,level,reason) VALUES(?,?,?,?)",(target,user["id"],level,reason));db.commit()
                    return self.json_response({"id":cur.lastrowid,"created":True},201)
                user=self.require(db,{"admin","vice_captain"})
                if not user:return
                if p == ["api","players"]:
                    cur=db.execute("INSERT INTO players(pseudo,uid,role,level,nat,color) VALUES(?,?,?,?,?,?)",(canonical_pseudo(data.get("pseudo")),str(data.get("uid","")).strip(),data.get("role") or "Joueur",int(data.get("level") or 1),data.get("nat") or "🌍",data.get("color") or "#3B82F6")); db.commit(); return self.json_response(player_by_id(db,cur.lastrowid),201)
                if p == ["api","events"]:
                    event_type=data.get("type","scrim")
                    if event_type not in {"scrim","tournament","league"}: return self.json_response({"error":"Type d’événement invalide"},400)
                    cur=db.execute("INSERT INTO events(name,type,date,time,players,notes) VALUES(?,?,?,?,?,?)",(data["name"].strip(),event_type,data["date"],data.get("time","20:00"),int(data.get("players",12)),data.get("notes",""))); db.commit(); return self.json_response(dict(db.execute("SELECT * FROM events WHERE id=?",(cur.lastrowid,)).fetchone()),201)
            return self.json_response({"error":"Route introuvable"},404)
        except sqlite3.IntegrityError: return self.json_response({"error":"Pseudo, UID ou identifiant déjà utilisé"},409)
        except Exception as exc: return self.json_response({"error":str(exc)},400)

    def do_PUT(self):
        p=self.parts()
        try:
            data=self.read_json()
            with closing(connect()) as db:
                user=self.require(db); 
                if not user:return
                if len(p)==3 and p[1]=="users":
                    if not self.require(db,{"admin"}):return
                    role=data.get("access_role"); uid=int(p[2])
                    if role not in ROLES:return self.json_response({"error":"Rôle invalide"},400)
                    target=db.execute("SELECT access_role FROM users WHERE id=?",(uid,)).fetchone()
                    if not target:return self.json_response({"error":"Compte introuvable"},404)
                    if uid==user["id"] and role!="admin":return self.json_response({"error":"Vous ne pouvez pas retirer votre propre accès admin"},400)
                    db.execute("UPDATE users SET access_role=? WHERE id=?",(role,uid)); db.commit(); return self.json_response({"id":uid,"access_role":role})
                if len(p)==3 and p[1]=="warnings":
                    if user["access_role"]!="admin":return self.json_response({"error":"Réservé à l’administrateur"},403)
                    wid=int(p[2]); status=data.get("status")
                    if status not in {"active","resolved"}:return self.json_response({"error":"Statut invalide"},400)
                    db.execute("UPDATE warnings SET status=?,resolved_at=CASE WHEN ?='resolved' THEN CURRENT_TIMESTAMP ELSE NULL END WHERE id=?",(status,status,wid));db.commit();return self.json_response({"id":wid,"status":status})
                if len(p)==3 and p[1]=="account-requests":
                    if user["access_role"]!="admin":return self.json_response({"error":"Réservé à l’administrateur"},403)
                    rid=int(p[2]); decision=data.get("decision"); request=db.execute("SELECT * FROM account_requests WHERE id=? AND status='pending'",(rid,)).fetchone()
                    if not request:return self.json_response({"error":"Demande introuvable ou déjà traitée"},404)
                    if decision=="approved":
                        uid=f"ACCOUNT-{request['username'].upper()}";cur=db.execute("INSERT INTO players(pseudo,uid) VALUES(?,?)",(request["display_name"],uid))
                        db.execute("INSERT INTO users(username,password_hash,display_name,player_id,approved) VALUES(?,?,?,?,1)",(request["username"],request["password_hash"],request["display_name"],cur.lastrowid))
                    elif decision!="rejected":return self.json_response({"error":"Décision invalide"},400)
                    db.execute("UPDATE account_requests SET status=?,reviewed_by=?,reviewed_at=CURRENT_TIMESTAMP WHERE id=?",(decision,user["id"],rid));db.commit();return self.json_response({"id":rid,"status":decision})
                if user["access_role"] not in {"admin","vice_captain"}:return self.json_response({"error":"Permission refusée"},403)
                if len(p)==3 and p[1]=="players":
                    pid=int(p[2]); current=db.execute("SELECT * FROM players WHERE id=?",(pid,)).fetchone()
                    if not current:return self.json_response({"error":"Joueur introuvable"},404)
                    m={**dict(current),**data}; db.execute("UPDATE players SET pseudo=?,uid=?,role=?,level=?,nat=?,color=? WHERE id=?",(canonical_pseudo(m["pseudo"]),m["uid"],m["role"],int(m["level"]),m["nat"],m["color"],pid));db.commit();return self.json_response(player_by_id(db,pid))
                if len(p)==4 and p[1]=="events" and p[3]=="attendance":
                    eid=int(p[2]); records=data.get("records",[]); db.execute("DELETE FROM attendance WHERE event_id=?",(eid,));db.executemany("INSERT INTO attendance(event_id,player_id,status,kills) VALUES(?,?,?,?)",[(eid,int(r["player_id"]),r["status"],max(0,int(r.get("kills",0)))) for r in records]);db.commit();return self.json_response({"saved":len(records),"players":all_players(db)})
                if p==["api","settings"]:
                    if user["access_role"]!="admin":return self.json_response({"error":"Réservé à l’administrateur"},403)
                    db.execute("UPDATE settings SET team_name=?,tag='R><R',region=?,game='Call of Duty: Mobile' WHERE id=1",(data.get("team_name","RUBAN ROUGE"),data.get("region","Afrique")));db.commit();return self.json_response(dict(db.execute("SELECT * FROM settings WHERE id=1").fetchone()))
            return self.json_response({"error":"Route introuvable"},404)
        except Exception as exc:return self.json_response({"error":str(exc)},400)

    def do_DELETE(self):
        p=self.parts()
        try:
            with closing(connect()) as db:
                user=self.require(db,{"admin","vice_captain"});
                if not user:return
                if len(p)==3 and p[1]=="players":
                    pid=int(p[2]); linked=db.execute("SELECT 1 FROM users WHERE player_id=?",(pid,)).fetchone()
                    if linked:return self.json_response({"error":"Un compte lié ne peut pas être supprimé"},403)
                    db.execute("DELETE FROM players WHERE id=?",(pid,));db.commit();return self.json_response({"deleted":pid})
                if len(p)==3 and p[1]=="events":
                    eid=int(p[2]);db.execute("DELETE FROM events WHERE id=?",(eid,));db.commit();return self.json_response({"deleted":eid})
            return self.json_response({"error":"Route introuvable"},404)
        except Exception as exc:return self.json_response({"error":str(exc)},400)


if __name__ == "__main__":
    init_database(); address=("127.0.0.1",8000)
    print(f"R>>R CODM Manager: http://{address[0]}:{address[1]}")
    try: ThreadingHTTPServer(address,AppHandler).serve_forever()
    except KeyboardInterrupt: print("\nServeur arrêté.")
