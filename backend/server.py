#!/usr/bin/env python3
"""Backend REST, authentification et SQLite de R>>R CODM Manager."""

from __future__ import annotations

import hashlib
from getpass import getpass
import hmac
import json
import base64
import binascii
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
UPLOAD_DIR = FRONTEND_DIR / "uploads"
DB_PATH = PROJECT_ROOT / "database" / "presence_rr.db"
PSEUDO_SUFFIX = "R><R"
SESSION_HOURS = 24 * 7
ROLES = {"admin", "vice_captain", "member"}


def connect():
    db = sqlite3.connect(DB_PATH)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    return db


def valid_squad(division,squad):
    # Les anciennes routes et les créations de comptes partagent la même liste.
    if division=="BR":
        return squad=="ÉQUIPE SPÉCIALE BR"
    return division=="MJ" and squad in ("TEAM APEX","TEAM BRAVO (TB)","TEAM CHARLIE (TC)","TEAM ALPHA (TA)")


def canonical_pseudo(value):
    if not isinstance(value,str):
        raise ValueError("Pseudo requis")
    base = " ".join(value.split())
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
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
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
        CREATE TABLE IF NOT EXISTS recruitment_applications (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          pseudo TEXT NOT NULL,
          age TEXT NOT NULL DEFAULT '',
          country TEXT NOT NULL,
          division TEXT NOT NULL CHECK(division IN ('BR','MP','STAFF')),
          player_role TEXT NOT NULL,
          rank TEXT NOT NULL DEFAULT '',
          contact TEXT NOT NULL,
          message TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','contacted','accepted','rejected')),
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE IF NOT EXISTS audit_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          action TEXT NOT NULL,
          target_type TEXT NOT NULL,
          target_label TEXT NOT NULL DEFAULT '',
          details TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
        """)
        attendance_columns = {row[1] for row in db.execute("PRAGMA table_info(attendance)")}
        if "kills" not in attendance_columns:
            db.execute("ALTER TABLE attendance ADD COLUMN kills INTEGER NOT NULL DEFAULT 0 CHECK(kills >= 0)")
        for column, definition in {
            "deaths":"INTEGER NOT NULL DEFAULT 0", "assists":"INTEGER NOT NULL DEFAULT 0",
            "damage":"INTEGER NOT NULL DEFAULT 0", "objective_score":"INTEGER NOT NULL DEFAULT 0",
            "placement":"INTEGER NOT NULL DEFAULT 0", "survival_seconds":"INTEGER NOT NULL DEFAULT 0",
            "revives":"INTEGER NOT NULL DEFAULT 0", "won":"INTEGER NOT NULL DEFAULT 0",
            "is_mvp":"INTEGER NOT NULL DEFAULT 0"
        }.items():
            if column not in attendance_columns:
                db.execute(f"ALTER TABLE attendance ADD COLUMN {column} {definition}")
        player_columns = {row[1] for row in db.execute("PRAGMA table_info(players)")}
        if "division" not in player_columns:
            db.execute("ALTER TABLE players ADD COLUMN division TEXT NOT NULL DEFAULT 'MJ'")
        if "squad" not in player_columns:
            db.execute("ALTER TABLE players ADD COLUMN squad TEXT NOT NULL DEFAULT 'TEAM APEX'")
        event_columns = {row[1] for row in db.execute("PRAGMA table_info(events)")}
        for column, definition in {
            "division":"TEXT NOT NULL DEFAULT 'MJ'",
            "squad":"TEXT NOT NULL DEFAULT 'TEAM APEX'",
            "result_title":"TEXT NOT NULL DEFAULT ''",
            "result_summary":"TEXT NOT NULL DEFAULT ''",
            "result_screenshot":"TEXT NOT NULL DEFAULT ''",
            "report_submitted_at":"TEXT",
            "report_submitted_by":"INTEGER",
            "is_published":"INTEGER NOT NULL DEFAULT 0"
        }.items():
            if column not in event_columns:
                db.execute(f"ALTER TABLE events ADD COLUMN {column} {definition}")
        # La déduction par nom ne concerne que les anciennes bases sans division.
        if "division" not in event_columns:
            db.execute("UPDATE events SET division='BR' WHERE division='MJ' AND (UPPER(name) LIKE '% BR %' OR UPPER(name) LIKE 'BR %' OR UPPER(name) LIKE '% BR' OR UPPER(notes) LIKE '% BR %')")
        if "squad" not in event_columns or "division" not in event_columns:
            db.execute("UPDATE events SET squad='ÉQUIPE SPÉCIALE BR' WHERE division='BR'")
        # Les statistiques consultent les présences par joueur, à l’inverse de la clé primaire.
        db.execute("CREATE INDEX IF NOT EXISTS attendance_player_status ON attendance(player_id,status,event_id)")
        db.execute("CREATE INDEX IF NOT EXISTS events_team_date ON events(division,squad,date,time)")
        db.execute("""CREATE INDEX IF NOT EXISTS events_official ON events(division,report_submitted_at DESC,id DESC)
                    WHERE is_published=1 AND report_submitted_at IS NOT NULL""")
        user_columns = {row[1] for row in db.execute("PRAGMA table_info(users)")}
        if "approved" not in user_columns:
            db.execute("ALTER TABLE users ADD COLUMN approved INTEGER NOT NULL DEFAULT 0 CHECK(approved IN (0,1))")
        db.execute("INSERT OR IGNORE INTO settings VALUES (1,'RUBAN ROUGE','R><R','Afrique','Call of Duty: Mobile')")
        # Les valeurs par défaut ne concernent que la création de la base.
        db.execute("UPDATE settings SET tag='R><R' WHERE id=1 AND tag!='R><R'")
        if not db.execute("SELECT 1 FROM users LIMIT 1").fetchone():
            while True:
                password = getpass("Créer le mot de passe de MOBUTU (12 caractères minimum) : ")
                if len(password) >= 12 and password == getpass("Confirmer le mot de passe : "):
                    break
                print("Mot de passe trop court ou confirmation différente.")
            name = canonical_pseudo("MOBUTU")
            player = db.execute("INSERT INTO players(pseudo,uid,role,is_admin) VALUES(?,?,?,1)",
                                (name, "ADMIN-MOBUTU", "ADMIN SUPRÊME"))
            db.execute("INSERT INTO users(username,password_hash,display_name,access_role,player_id,approved) VALUES(?,?,?,'admin',?,1)",
                       ("MOBUTU", password_hash(password), name, player.lastrowid))
        db.commit()


PLAYER_SELECT = """SELECT p.*,
 (SELECT COUNT(*) FROM attendance a WHERE a.player_id=p.id AND a.status IN ('present','late')) matches,
 (SELECT COUNT(*) FROM attendance a WHERE a.player_id=p.id AND a.status IN ('present','late')) events_played,
 COALESCE((SELECT SUM(a.kills) FROM attendance a WHERE a.player_id=p.id AND a.status IN ('present','late')),0) kills,
 COALESCE((SELECT SUM(a.deaths) FROM attendance a WHERE a.player_id=p.id AND a.status IN ('present','late')),0) deaths,
 COALESCE((SELECT SUM(a.assists) FROM attendance a WHERE a.player_id=p.id AND a.status IN ('present','late')),0) assists,
 COALESCE((SELECT SUM(a.damage) FROM attendance a WHERE a.player_id=p.id AND a.status IN ('present','late')),0) damage,
 COALESCE((SELECT SUM(a.objective_score) FROM attendance a WHERE a.player_id=p.id AND a.status IN ('present','late')),0) objective_score,
 COALESCE((SELECT SUM(a.revives) FROM attendance a WHERE a.player_id=p.id AND a.status IN ('present','late')),0) revives,
 COALESCE((SELECT SUM(a.won) FROM attendance a WHERE a.player_id=p.id AND a.status IN ('present','late')),0) wins,
 COALESCE((SELECT SUM(a.is_mvp) FROM attendance a WHERE a.player_id=p.id AND a.status IN ('present','late')),0) mvps,
 COALESCE(ROUND(1.0*(SELECT SUM(a.kills) FROM attendance a WHERE a.player_id=p.id AND a.status IN ('present','late')) /
 MAX(1,(SELECT SUM(a.deaths) FROM attendance a WHERE a.player_id=p.id AND a.status IN ('present','late'))),2),0) kd_ratio,
 COALESCE(ROUND(1.0*(SELECT SUM(a.damage) FROM attendance a WHERE a.player_id=p.id AND a.status IN ('present','late')) /
 NULLIF((SELECT COUNT(*) FROM attendance a WHERE a.player_id=p.id AND a.status IN ('present','late')),0),0),0) avg_damage,
 COALESCE(ROUND(1.0*(SELECT SUM(a.objective_score) FROM attendance a WHERE a.player_id=p.id AND a.status IN ('present','late')) /
 NULLIF((SELECT COUNT(*) FROM attendance a WHERE a.player_id=p.id AND a.status IN ('present','late')),0),0),0) avg_objective,
 COALESCE(ROUND(1.0*(SELECT SUM(a.placement) FROM attendance a WHERE a.player_id=p.id AND a.status IN ('present','late') AND a.placement>0) /
 NULLIF((SELECT COUNT(*) FROM attendance a WHERE a.player_id=p.id AND a.status IN ('present','late') AND a.placement>0),0),1),0) avg_placement,
 COALESCE(ROUND(1.0*(SELECT SUM(a.survival_seconds) FROM attendance a WHERE a.player_id=p.id AND a.status IN ('present','late')) /
 NULLIF((SELECT COUNT(*) FROM attendance a WHERE a.player_id=p.id AND a.status IN ('present','late')),0),0),0) avg_survival_seconds,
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


def is_supreme(user):
    return user["access_role"] == "admin" and str(user["username"]).upper() == "MOBUTU"


def scoped_players(db, user):
    if is_supreme(user): return all_players(db)
    return [dict(r) for r in db.execute(PLAYER_SELECT + " WHERE p.division=? AND p.squad=? ORDER BY p.is_admin DESC,p.id", (user["division"],user["squad"]))]


def scoped_events(db, user):
    query="""SELECT e.*,u.display_name report_submitted_by_name FROM events e
      LEFT JOIN users u ON u.id=e.report_submitted_by"""
    if is_supreme(user): return rows(db,query+" ORDER BY e.date,e.time,e.id")
    return rows(db,query+" WHERE e.division=? AND e.squad=? ORDER BY e.date,e.time,e.id",(user["division"],user["squad"]))


def scoped_attendance(db, user):
    query="""SELECT a.event_id,a.player_id,a.status,a.kills,a.deaths,a.assists,a.damage,
      a.objective_score,a.placement,a.survival_seconds,a.revives,a.won,a.is_mvp
      FROM attendance a JOIN events e ON e.id=a.event_id"""
    if is_supreme(user): return rows(db,query)
    return rows(db,query+" WHERE e.division=? AND e.squad=?",(user["division"],user["squad"]))


def rows(db, query, params=()):
    return [dict(r) for r in db.execute(query, params)]


def audit(db, user, action, target_type, target_label="", details=""):
    actor_id = user["id"] if user else None
    db.execute("INSERT INTO audit_logs(actor_user_id,action,target_type,target_label,details) VALUES(?,?,?,?,?)",
               (actor_id, action, target_type, str(target_label)[:120], str(details)[:500]))


class AppHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(FRONTEND_DIR), **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        # Les contrôles du portail ne doivent pas être superposés dans une iframe tierce.
        self.send_header("Content-Security-Policy","frame-ancestors 'none'; base-uri 'self'; object-src 'none'")
        self.send_header("Referrer-Policy","no-referrer")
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
        # Les 8 Mio incluent les 5 Mio de capture encodés en base64 et les scores.
        if not 0 <= length <= 8 * 1024 * 1024:
            self.close_connection=True
            raise ValueError("Taille de la requête invalide.")
        # Les commandes REST utilisent exclusivement des objets JSON.
        try:
            data = json.loads(self.rfile.read(length).decode()) if length else {}
        except ValueError:
            raise ValueError("JSON invalide.") from None
        if not isinstance(data,dict):
            raise ValueError("Objet JSON attendu.")
        return data

    def parts(self):
        parts = [p for p in urlparse(self.path).path.split("/") if p]
        # Une URL de fichier statique ne doit jamais déclencher une écriture.
        if self.command in {"PUT","DELETE","POST"} and parts[:1]!=["api"]:
            return []
        return parts

    def current_user(self, db):
        cookie = SimpleCookie(self.headers.get("Cookie", "")); morsel = cookie.get("rr_session")
        if not morsel: return None
        return db.execute("""SELECT u.id,u.username,u.display_name,u.access_role,u.player_id,COALESCE(p.division,'MJ') division,COALESCE(p.squad,'TEAM APEX') squad
          FROM sessions s JOIN users u ON u.id=s.user_id LEFT JOIN players p ON p.id=u.player_id
          WHERE s.token=? AND s.expires_at>? AND u.approved=1
            AND (p.id IS NOT NULL OR (u.username='MOBUTU' AND u.access_role='admin'))""",
          (morsel.value, datetime.now(timezone.utc).isoformat())).fetchone()

    def require(self, db, roles=None):
        user = self.current_user(db)
        if not user: self.json_response({"error":"Connexion requise"}, HTTPStatus.UNAUTHORIZED); return None
        if roles and user["access_role"] not in roles:
            self.json_response({"error":"Vous n’avez pas la permission pour cette action"}, HTTPStatus.FORBIDDEN); return None
        return user

    def list_directory(self, path):
        self.send_error(404)
        return None

    def send_head(self):
        # GET and HEAD share this check, including paths normalized by the static handler.
        path = Path(self.translate_path(self.path)).resolve()
        if path.is_relative_to(UPLOAD_DIR.resolve()):
            with closing(connect()) as db:
                event = db.execute("""SELECT division,squad,is_published FROM events
                                      WHERE result_screenshot=? AND report_submitted_at IS NOT NULL""",
                                   ("/uploads/" + path.name,)).fetchone()
                user = self.current_user(db)
                if not event or path.parent != UPLOAD_DIR.resolve() or not (
                    event["is_published"] or user and (is_supreme(user) or
                    (user["division"], user["squad"]) == (event["division"], event["squad"]))
                ):
                    self.send_error(404)
                    return None
        return super().send_head()

    def do_GET(self):
        p = self.parts()
        request_path = urlparse(self.path).path.rstrip("/")
        if request_path == "":
            self.path = "/public.html"
            return super().do_GET()
        if request_path == "/portal":
            self.path = "/portal.html"
            return super().do_GET()
        if request_path == "/legacy":
            self.path = "/index.html"
            return super().do_GET()
        if not p or p[0] != "api": return super().do_GET()
        try:
            with closing(connect()) as db:
                if p == ["api","health"]: return self.json_response({"status":"ok"})
                if p == ["api","public"]:
                    settings = dict(db.execute("SELECT team_name,tag,region,game FROM settings WHERE id=1").fetchone())
                    people = rows(db,"SELECT pseudo,role,nat,color,division,squad FROM players WHERE is_admin=0 ORDER BY division,squad,id")
                    # Les notes tactiques restent réservées au portail de l’équipe.
                    events = rows(db,"""SELECT name,type,date,time,division,squad FROM events
                      WHERE date >= date('now','localtime') AND report_submitted_at IS NULL
                      ORDER BY date,time,id LIMIT 6""")
                    # Limiter avant la jointure pour préserver les deux divisions et leurs statistiques.
                    results = rows(db,"""WITH latest AS (
                      SELECT id FROM (SELECT id FROM events WHERE is_published=1 AND report_submitted_at IS NOT NULL
                        AND division='BR' ORDER BY report_submitted_at DESC,id DESC LIMIT 6)
                      UNION ALL
                      SELECT id FROM (SELECT id FROM events WHERE is_published=1 AND report_submitted_at IS NOT NULL
                        AND division='MJ' ORDER BY report_submitted_at DESC,id DESC LIMIT 6)
                    )
                      SELECT e.id,e.name,e.type,e.division,e.squad,e.date,e.result_title,e.result_summary,e.result_screenshot,
                      COUNT(CASE WHEN a.status IN ('present','late') THEN 1 END) participants,
                      COALESCE(SUM(CASE WHEN a.status IN ('present','late') THEN a.kills ELSE 0 END),0) kills,
                      COALESCE(SUM(CASE WHEN a.status IN ('present','late') THEN a.deaths ELSE 0 END),0) deaths,
                      COALESCE(SUM(CASE WHEN a.status IN ('present','late') THEN a.assists ELSE 0 END),0) assists,
                      COALESCE(SUM(CASE WHEN a.status IN ('present','late') THEN a.damage ELSE 0 END),0) damage,
                      (SELECT p.pseudo FROM attendance ma JOIN players p ON p.id=ma.player_id
                       WHERE ma.event_id=e.id AND ma.status IN ('present','late') AND ma.is_mvp=1
                       ORDER BY ma.player_id LIMIT 1) mvp
                      FROM latest JOIN events e ON e.id=latest.id LEFT JOIN attendance a ON a.event_id=e.id
                      GROUP BY e.id ORDER BY e.report_submitted_at DESC,e.id DESC""")
                    return self.json_response({"settings":settings,"people":people,"events":events,"results":results})
                user = self.require(db)
                if not user: return
                if p == ["api","me"]: return self.json_response(dict(user))
                if p == ["api","bootstrap"]:
                    return self.json_response({"players":scoped_players(db,user), "events":scoped_events(db,user),
                      "attendance":scoped_attendance(db,user),
                      "settings":dict(db.execute("SELECT * FROM settings WHERE id=1").fetchone()), "user":dict(user),
                      "warnings":rows(db,"""SELECT w.*,issuer.display_name issued_by_name FROM warnings w
                        JOIN users issuer ON issuer.id=w.issued_by WHERE w.user_id=? ORDER BY w.created_at DESC""",(user["id"],)),
                      "pseudo_suffix":PSEUDO_SUFFIX})
                if p == ["api","users"]:
                    if not self.require(db,{"admin"}): return
                    return self.json_response(rows(db,"""SELECT u.id,u.username,u.display_name,u.access_role,u.player_id,u.created_at,
                      COALESCE(p.division,'MJ') division,COALESCE(p.squad,'TEAM APEX') squad
                      FROM users u LEFT JOIN players p ON p.id=u.player_id
                      WHERE ? OR (p.division=? AND p.squad=? AND u.username!='MOBUTU')
                      ORDER BY u.created_at DESC""",(is_supreme(user),user["division"],user["squad"])))
                if p == ["api","warnings"]:
                    if not self.require(db,{"admin"}): return
                    return self.json_response(rows(db,"""SELECT w.*,target.display_name target_name,issuer.display_name issued_by_name
                      FROM warnings w JOIN users target ON target.id=w.user_id JOIN users issuer ON issuer.id=w.issued_by
                      LEFT JOIN players p ON p.id=target.player_id
                      WHERE ? OR (target.access_role!='admin' AND p.division=? AND p.squad=?)
                      ORDER BY w.status,w.created_at DESC""",(is_supreme(user),user["division"],user["squad"])))
                if p == ["api","account-requests"]:
                    if not is_supreme(user): return self.json_response({"error":"Réservé à MOBUTU."},403)
                    if not self.require(db,{"admin"}): return
                    return self.json_response(rows(db,"SELECT id,username,display_name,status,created_at FROM account_requests ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END,created_at DESC"))
                if p == ["api","recruitment-applications"]:
                    if not self.require(db,{"admin"}): return
                    query="SELECT * FROM recruitment_applications"
                    params=()
                    if not is_supreme(user):query+=" WHERE division=?";params=("BR" if user["division"]=="BR" else "MP",)
                    return self.json_response(rows(db,query+" ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END,created_at DESC",params))
                if p == ["api","audit-logs"]:
                    if not self.require(db,{"admin"}): return
                    return self.json_response(rows(db,"""SELECT l.*,COALESCE(u.display_name,'Site public') actor_name
                      FROM audit_logs l LEFT JOIN users u ON u.id=l.actor_user_id
                      WHERE ? OR l.actor_user_id=?
                      ORDER BY l.created_at DESC,l.id DESC LIMIT 150""",(is_supreme(user),user["id"])))
                if p == ["api","players"]: return self.json_response(scoped_players(db,user))
                if p == ["api","events"]: return self.json_response(scoped_events(db,user))
                if p == ["api","settings"]: return self.json_response(dict(db.execute("SELECT * FROM settings WHERE id=1").fetchone()))
            return self.json_response({"error":"Route introuvable"},404)
        except Exception as exc:
            self.log_error("Lecture API impossible (%s)",type(exc).__name__)
            return self.json_response({"error":"Lecture temporairement indisponible."},500)

    def do_POST(self):
        p = self.parts()
        try:
            data = self.read_json()
            with closing(connect()) as db:
                if p == ["api","public","applications"]:
                    def clean(field, limit=500):
                        # Un champ absent ou null ne peut pas devenir le texte « None ».
                        value = data.get(field,"")
                        return " ".join(value.split())[:limit] if isinstance(value,str) else ""
                    pseudo, country, division = clean("pseudo", 40), clean("country", 60), clean("division", 10).upper()
                    player_role, contact = clean("player_role", 60), clean("contact", 120)
                    if not all((pseudo,country,player_role,contact)) or division not in {"BR","MP","STAFF"}:
                        return self.json_response({"error":"Merci de compléter tous les champs obligatoires."},400)
                    # Deux onglets ouverts peuvent envoyer la même candidature simultanément.
                    db.execute("BEGIN IMMEDIATE")
                    if db.execute("""SELECT 1 FROM recruitment_applications WHERE status='pending'
                                  AND pseudo=? COLLATE NOCASE AND division=? AND contact=? COLLATE NOCASE""",
                                  (pseudo,division,contact)).fetchone():
                        return self.json_response({"error":"Cette candidature est déjà en attente."},409)
                    # L’âge reste facultatif et ne doit pas être tronqué.
                    age = str(data.get("age","")).strip()
                    if age and (not age.isdecimal() or len(age)>3 or not 1<=int(age)<=120):
                        return self.json_response({"error":"Âge invalide."},400)
                    cur=db.execute("""INSERT INTO recruitment_applications
                      (pseudo,age,country,division,player_role,rank,contact,message)
                      VALUES(?,?,?,?,?,?,?,?)""",
                      (pseudo,age,country,division,player_role,clean("rank",60),contact,clean("message",1000)))
                    audit(db,None,"application.created","recruitment",pseudo,f"{division} / {country}")
                    db.commit()
                    return self.json_response({"id":cur.lastrowid,"created":True,"message":"Candidature transmise au staff Ruban Rouge."},201)
                if p == ["api","auth","login"]:
                    # Aucune conversion implicite de nombres ou de valeurs nulles en mot de passe.
                    if any(not isinstance(data.get(field),str) for field in ("username","password")):
                        return self.json_response({"error":"Identifiants incorrects"},401)
                    user = db.execute("SELECT * FROM users WHERE username=?",(str(data.get("username","")).strip(),)).fetchone()
                    if not user or not password_ok(str(data.get("password","")),user["password_hash"]):
                        return self.json_response({"error":"Identifiants incorrects"},401)
                    if not user["approved"]: return self.json_response({"error":"Ton compte attend encore la validation d’un administrateur"},403)
                    # Sans profil joueur, aucune équipe ne peut être déduite de façon fiable.
                    if user["player_id"] is None and not is_supreme(user):
                        return self.json_response({"error":"Compte sans équipe. Contacte ton capitaine."},403)
                    # Conserver les connexions actives des autres appareils.
                    db.execute("DELETE FROM sessions WHERE expires_at<=?",(datetime.now(timezone.utc).isoformat(),))
                    # L’ancien jeton du navigateur ne doit plus ouvrir le compte précédent.
                    previous=SimpleCookie(self.headers.get("Cookie","")).get("rr_session")
                    if previous:
                        db.execute("DELETE FROM sessions WHERE token=?",(previous.value,))
                    token=secrets.token_urlsafe(32); expiry=(datetime.now(timezone.utc)+timedelta(hours=SESSION_HOURS)).isoformat()
                    db.execute("INSERT INTO sessions(token,user_id,expires_at) VALUES(?,?,?)",(token,user["id"],expiry)); db.commit()
                    safe={k:user[k] for k in ("id","username","display_name","access_role","player_id")}
                    return self.json_response(safe,cookie=f"rr_session={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={SESSION_HOURS*3600}")
                if p == ["api","auth","register"]:
                    return self.json_response({"error":"Les comptes joueurs sont créés exclusivement par le capitaine."},403)
                if p == ["api","auth","logout"]:
                    cookie=SimpleCookie(self.headers.get("Cookie","")); token=cookie.get("rr_session")
                    if token: db.execute("DELETE FROM sessions WHERE token=?",(token.value,)); db.commit()
                    return self.json_response({"ok":True},cookie="rr_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0")
                if p == ["api","warnings"]:
                    user=self.require(db,{"admin"})
                    if not user:return
                    target=int(data.get("user_id",0)); level=data.get("level","warning"); reason=str(data.get("reason","")).strip()
                    if level not in {"reminder","warning","final"} or not reason:return self.json_response({"error":"Membre, niveau et motif requis"},400)
                    db.execute("BEGIN IMMEDIATE")
                    if not is_supreme(user) and not db.execute("""SELECT 1 FROM users u JOIN players p ON p.id=u.player_id
                        WHERE u.id=? AND u.access_role!='admin' AND p.division=? AND p.squad=?""",
                        (target,user["division"],user["squad"])).fetchone():
                        return self.json_response({"error":"Impossible de modérer ce compte."},403)
                    if not db.execute("SELECT 1 FROM users WHERE id=?",(target,)).fetchone():return self.json_response({"error":"Membre introuvable"},404)
                    cur=db.execute("INSERT INTO warnings(user_id,issued_by,level,reason) VALUES(?,?,?,?)",(target,user["id"],level,reason));db.commit()
                    return self.json_response({"id":cur.lastrowid,"created":True},201)
                if p == ["api","admin","player-accounts"]:
                    user=self.require(db,{"admin","vice_captain"})
                    if not user:return
                    # JSON null ne doit jamais devenir un identifiant ou un mot de passe.
                    if any(not isinstance(data.get(field),str) or not data[field].strip()
                           for field in ("pseudo","uid","username","password")):
                        return self.json_response({"error":"Pseudo, UID, identifiant et mot de passe requis."},400)
                    username=str(data.get("username","")).strip(); password=str(data.get("password","")); pseudo=canonical_pseudo(data.get("pseudo"))
                    # Un compte ordinaire ne doit jamais porter l’identité de l’administrateur suprême.
                    if username.upper()=="MOBUTU":
                        return self.json_response({"error":"Identifiant réservé."},409)
                    uid=str(data.get("uid","")).strip(); division=str(data.get("division","MJ")).upper(); squad=str(data.get("squad","TEAM APEX")).upper()
                    if not is_supreme(user):division=user["division"];squad=user["squad"]
                    if len(username)<3 or len(password)<8 or not uid:return self.json_response({"error":"Identifiant, mot de passe (8 caractères), pseudo et UID requis"},400)
                    if division not in {"MJ","BR"}:return self.json_response({"error":"Division invalide"},400)
                    if not valid_squad(division,squad):
                        return self.json_response({"error":"Équipe invalide"},400)
                    # Réserver le droit d’écrire avant de compter les places restantes.
                    db.execute("BEGIN IMMEDIATE")
                    division_count=db.execute("SELECT COUNT(*) FROM players WHERE is_admin=0 AND division=?",(division,)).fetchone()[0]
                    if division_count>=30:return self.json_response({"error":f"La division {division} a atteint sa capacité de 30 joueurs."},409)
                    role=str(data.get("role") or "Joueur")[:60]; nat=str(data.get("nat") or "—")[:30]
                    cur=db.execute("INSERT INTO players(pseudo,uid,role,level,nat,color,division,squad) VALUES(?,?,?,?,?,?,?,?)",
                      (pseudo,uid,role,1,nat,data.get("color") or "#F02B35",division,squad))
                    player_id=cur.lastrowid
                    db.execute("INSERT INTO users(username,password_hash,display_name,access_role,player_id,approved) VALUES(?,?,?,?,?,1)",
                      (username,password_hash(password),pseudo,"member",player_id))
                    audit(db,user,"player_account.created","player",pseudo,f"{division} / {squad} / {username}")
                    db.commit();return self.json_response({"created":True,"player":player_by_id(db,player_id),"username":username},201)
                user=self.require(db,{"admin","vice_captain"})
                if not user:return
                if p == ["api","players"]:
                    db.execute("BEGIN IMMEDIATE")
                    division=str(data.get("division") or user["division"]).upper() if is_supreme(user) else user["division"]
                    squad=(data.get("squad") or ("ÉQUIPE SPÉCIALE BR" if division=="BR" else "TEAM APEX")) if is_supreme(user) else user["squad"]
                    if not valid_squad(division,squad):
                        return self.json_response({"error":"Équipe invalide"},400)
                    if db.execute("SELECT COUNT(*) FROM players WHERE is_admin=0 AND division=?",(division,)).fetchone()[0]>=30:return self.json_response({"error":f"La division {division} a atteint sa capacité de 30 joueurs."},409)
                    if not isinstance(data.get("uid"),str) or not data["uid"].strip():
                        return self.json_response({"error":"UID requis."},400)
                    cur=db.execute("INSERT INTO players(pseudo,uid,role,level,nat,color,division,squad) VALUES(?,?,?,?,?,?,?,?)",(canonical_pseudo(data.get("pseudo")),str(data.get("uid","")).strip(),data.get("role") or "Joueur",int(data.get("level") or 1),data.get("nat") or "—",data.get("color") or "#3B82F6",division,squad));audit(db,user,"player.created","player",data.get("pseudo"),squad);db.commit(); return self.json_response(player_by_id(db,cur.lastrowid),201)
                if p == ["api","events"]:
                    name = data.get("name")
                    if not isinstance(name,str) or not name.strip():
                        return self.json_response({"error":"Nom d’opération requis."},400)
                    if len(name.strip())>160 or not isinstance(data.get("notes",""),str) or len(data.get("notes",""))>4000:
                        return self.json_response({"error":"Nom limité à 160 caractères et notes à 4 000 caractères."},400)
                    # L’ordre lexical de l’agenda repose sur un format uniforme.
                    stamp = f"{data.get('date')} {data.get('time','20:00')}"
                    try:
                        parsed = datetime.strptime(stamp,"%Y-%m-%d %H:%M")
                        if parsed.strftime("%Y-%m-%d %H:%M") != stamp:
                            raise ValueError
                    except ValueError:
                        return self.json_response({"error":"Date ou heure invalide."},400)
                    count = data.get("players",12)
                    if not str(count).isdecimal() or not 1 <= int(count) <= 30:
                        return self.json_response({"error":"Prévois entre 1 et 30 joueurs."},400)
                    event_type=data.get("type","scrim")
                    if event_type not in {"scrim","tournament","league"}: return self.json_response({"error":"Type d’événement invalide"},400)
                    division=str(data.get("division") or user["division"]).upper() if is_supreme(user) else user["division"]
                    if division not in {"MJ","BR"}:return self.json_response({"error":"Division invalide"},400)
                    squad=str(data.get("squad") or ("ÉQUIPE SPÉCIALE BR" if division=="BR" else "TEAM APEX")).upper() if is_supreme(user) else user["squad"]
                    if not valid_squad(division,squad):
                        return self.json_response({"error":"Équipe invalide"},400)
                    cur=db.execute("INSERT INTO events(name,type,date,time,players,notes,division,squad) VALUES(?,?,?,?,?,?,?,?)",(data["name"].strip(),event_type,data["date"],data.get("time","20:00"),int(data.get("players",12)),data.get("notes",""),division,squad));audit(db,user,"event.created","event",data["name"],f"{event_type} / {division} / {squad}");db.commit(); return self.json_response(dict(db.execute("SELECT * FROM events WHERE id=?",(cur.lastrowid,)).fetchone()),201)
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
                    # Revalider l’équipe de la cible sous le verrou d’écriture.
                    db.execute("BEGIN IMMEDIATE")
                    target=db.execute("""SELECT u.username,u.access_role,p.division,p.squad
                                         FROM users u LEFT JOIN players p ON p.id=u.player_id
                                         WHERE u.id=?""",(uid,)).fetchone()
                    if target and not is_supreme(user) and (target["division"],target["squad"])!=(user["division"],user["squad"]):
                        return self.json_response({"error":"Compte hors équipe."},403)
                    if not target:return self.json_response({"error":"Compte introuvable"},404)
                    # Seul MOBUTU peut modifier les droits des autres administrateurs.
                    if not is_supreme(user) and ("admin" in (role,target["access_role"]) or target["username"].upper()=="MOBUTU"):
                        return self.json_response({"error":"Gestion réservée à MOBUTU."},403)
                    if uid==user["id"] and role!="admin":return self.json_response({"error":"Vous ne pouvez pas retirer votre propre accès admin"},400)
                    # Une ancienne session ne doit pas hériter de nouveaux privilèges.
                    if target["access_role"]==role:
                        return self.json_response({"id":uid,"access_role":role})
                    db.execute("DELETE FROM sessions WHERE user_id=?",(uid,))
                    db.execute("UPDATE users SET access_role=? WHERE id=?",(role,uid));audit(db,user,"account.role_changed","account",uid,role);db.commit(); return self.json_response({"id":uid,"access_role":role})
                if len(p)==3 and p[1]=="warnings":
                    if user["access_role"]!="admin":return self.json_response({"error":"Réservé à l’administrateur"},403)
                    wid=int(p[2]); status=data.get("status")
                    if status not in {"active","resolved"}:return self.json_response({"error":"Statut invalide"},400)
                    # Vérifier l’équipe actuelle de la cible, pas celle de l’émetteur.
                    db.execute("BEGIN IMMEDIATE")
                    if not is_supreme(user) and not db.execute("""SELECT 1 FROM warnings w JOIN users u ON u.id=w.user_id
                        JOIN players p ON p.id=u.player_id WHERE w.id=? AND u.access_role!='admin' AND p.division=? AND p.squad=?""",
                        (wid,user["division"],user["squad"])).fetchone():
                        return self.json_response({"error":"Impossible de modérer ce compte."},403)
                    updated=db.execute("""UPDATE warnings SET status=?,resolved_at=
                        CASE WHEN ?='resolved' THEN CURRENT_TIMESTAMP ELSE NULL END WHERE id=?""",(status,status,wid))
                    if not updated.rowcount:
                        return self.json_response({"error":"Avertissement introuvable."},404)
                    # Le motif disciplinaire reste absent du journal.
                    audit(db,user,"warning.status_changed","warning",wid,status)
                    db.commit()
                    return self.json_response({"id":wid,"status":status})
                if len(p)==3 and p[1]=="account-requests":
                    # Les demandes historiques n’ont pas de rattachement à une équipe.
                    if not is_supreme(user): return self.json_response({"error":"Réservé à MOBUTU."},403)
                    if user["access_role"]!="admin":return self.json_response({"error":"Réservé à l’administrateur"},403)
                    db.execute("BEGIN IMMEDIATE")
                    rid=int(p[2]); decision=data.get("decision"); request=db.execute("SELECT * FROM account_requests WHERE id=? AND status='pending'",(rid,)).fetchone()
                    if not request:return self.json_response({"error":"Demande introuvable ou déjà traitée"},404)
                    if decision=="approved":
                        if db.execute("SELECT COUNT(*) FROM players WHERE is_admin=0 AND division='MJ'").fetchone()[0]>=30:
                            return self.json_response({"error":"Division MJ complète."},409)
                        uid=f"ACCOUNT-{request['username'].upper()}";cur=db.execute("INSERT INTO players(pseudo,uid) VALUES(?,?)",(request["display_name"],uid))
                        db.execute("INSERT INTO users(username,password_hash,display_name,player_id,approved) VALUES(?,?,?,?,1)",(request["username"],request["password_hash"],request["display_name"],cur.lastrowid))
                    elif decision!="rejected":return self.json_response({"error":"Décision invalide"},400)
                    db.execute("UPDATE account_requests SET status=?,reviewed_by=?,reviewed_at=CURRENT_TIMESTAMP WHERE id=?",(decision,user["id"],rid));db.commit();return self.json_response({"id":rid,"status":decision})
                if len(p)==3 and p[1]=="recruitment-applications":
                    if user["access_role"]!="admin":return self.json_response({"error":"Réservé à l’administrateur"},403)
                    application_id=int(p[2]); status=data.get("status")
                    if status not in {"pending","contacted","accepted","rejected"}:return self.json_response({"error":"Statut invalide"},400)
                    db.execute("BEGIN IMMEDIATE")
                    candidate=db.execute("SELECT pseudo,division,status FROM recruitment_applications WHERE id=?",(application_id,)).fetchone()
                    if not candidate:return self.json_response({"error":"Candidature introuvable"},404)
                    allowed_division="BR" if user["division"]=="BR" else "MP"
                    if not is_supreme(user) and candidate["division"]!=allowed_division:return self.json_response({"error":"Cette candidature appartient à une autre division."},403)
                    # Réessayer une requête ne doit pas dupliquer le journal.
                    if candidate["status"]==status:
                        return self.json_response({"id":application_id,"status":status})
                    db.execute("UPDATE recruitment_applications SET status=? WHERE id=?",(status,application_id));audit(db,user,"application.status_changed","recruitment",candidate["pseudo"],status);db.commit()
                    return self.json_response({"id":application_id,"status":status})
                if len(p)==4 and p[1]=="events" and p[3]=="publish":
                    if user["access_role"]!="admin" or not is_supreme(user):return self.json_response({"error":"Seul MOBUTU peut publier un résultat sur le site officiel."},403)
                    # La lecture et l’écriture de l’état public forment une seule opération.
                    db.execute("BEGIN IMMEDIATE")
                    eid=int(p[2]);event=db.execute("SELECT * FROM events WHERE id=?",(eid,)).fetchone()
                    if not event:return self.json_response({"error":"Opération introuvable"},404)
                    if not event["report_submitted_at"]:return self.json_response({"error":"Le capitaine doit d’abord envoyer et verrouiller le rapport interne."},400)
                    if not event["is_published"]:
                        db.execute("UPDATE events SET is_published=1 WHERE id=?",(eid,));audit(db,user,"result.published","event",event["name"],"Site officiel");db.commit()
                    return self.json_response({"id":eid,"published":True})
                if user["access_role"] not in {"admin","vice_captain"}:return self.json_response({"error":"Permission refusée"},403)
                if len(p)==3 and p[1]=="players":
                    db.execute("BEGIN IMMEDIATE")
                    pid=int(p[2]); current=db.execute("SELECT * FROM players WHERE id=?",(pid,)).fetchone()
                    if not current:return self.json_response({"error":"Joueur introuvable"},404)
                    if not is_supreme(user) and (current["division"]!=user["division"] or current["squad"]!=user["squad"]):return self.json_response({"error":"Ce joueur appartient à une autre équipe."},403)
                    # La modification d’un profil met aussi à jour le nom du compte lié.
                    if not is_supreme(user) and (current["is_admin"] or db.execute(
                            "SELECT 1 FROM users WHERE player_id=? AND access_role='admin'",(pid,)).fetchone()):
                        return self.json_response({"error":"Profil administratif protégé."},403)
                    m={**dict(current),**data}
                    if is_supreme(user) and not current["is_admin"] and m["division"]!=current["division"]:
                        count=db.execute("SELECT COUNT(*) FROM players WHERE division=? AND is_admin=0",(m["division"],)).fetchone()[0]
                        if count>=30:
                            return self.json_response({"error":"Division complète."},409)
                    if not is_supreme(user):m["division"]=user["division"];m["squad"]=user["squad"]
                    if not valid_squad(m["division"],m["squad"]):
                        return self.json_response({"error":"Équipe invalide"},400)
                    if not isinstance(m["uid"],str) or not m["uid"].strip():
                        return self.json_response({"error":"UID requis."},400)
                    m["uid"]=m["uid"].strip()
                    db.execute("UPDATE players SET pseudo=?,uid=?,role=?,level=?,nat=?,color=?,division=?,squad=? WHERE id=?",(canonical_pseudo(m["pseudo"]),m["uid"],m["role"],int(m["level"]),m["nat"],m["color"],m.get("division","MJ"),m.get("squad","TEAM APEX"),pid))
                    # Le nom public et le nom du portail partagent le même suffixe.
                    db.execute("UPDATE users SET display_name=? WHERE player_id=?",(canonical_pseudo(m["pseudo"]),pid))
                    audit(db,user,"player.updated","player",m["pseudo"],m.get("squad",""));db.commit();return self.json_response(player_by_id(db,pid))
                if len(p)==4 and p[1]=="events" and p[3]=="attendance":
                    eid=int(p[2]);records=data.get("records",[])
                    db.execute("BEGIN IMMEDIATE")
                    event=db.execute("SELECT * FROM events WHERE id=?",(eid,)).fetchone()
                    if not event:return self.json_response({"error":"Opération introuvable"},404)
                    if not is_supreme(user) and (event["division"]!=user["division"] or event["squad"]!=user["squad"]):return self.json_response({"error":"Cette opération appartient à une autre équipe."},403)
                    if event["report_submitted_at"]:
                        return self.json_response({"error":"Ce rapport a déjà été envoyé et verrouillé par un capitaine."},409)
                    # Le texte publié doit correspondre à celui validé par le capitaine.
                    for key,limit in (("result_title",100),("result_summary",800)):
                        value = data.get(key,"")
                        if not isinstance(value,str) or len(value.strip())>limit:
                            return self.json_response({"error":f"Texte du rapport invalide (maximum {limit} caractères)."},400)
                    title=" ".join(str(data.get("result_title") or "").strip().split())[:100]
                    summary=" ".join(str(data.get("result_summary") or "").strip().split())[:800]
                    if not title:return self.json_response({"error":"Ajoute un titre de résultat pour le palmarès."},400)
                    if not records:return self.json_response({"error":"Le rapport doit contenir au moins un joueur."},400)
                    if not isinstance(records,list) or any(not isinstance(r,dict) or
                            type(r.get("player_id")) is not int for r in records):
                        return self.json_response({"error":"Liste de joueurs invalide."},400)
                    player_ids=[r["player_id"] for r in records]
                    if len(set(player_ids)) != len(player_ids):
                        return self.json_response({"error":"Chaque joueur ne peut apparaître qu’une fois."},400)
                    placeholders=",".join("?" for _ in player_ids)
                    # Les comptes techniques sont également exclus du tableau de saisie.
                    valid_players=db.execute(f"SELECT COUNT(*) FROM players WHERE is_admin=0 AND division=? AND squad=? AND id IN ({placeholders})",(event["division"],event["squad"],*player_ids)).fetchone()[0]
                    if valid_players!=len(set(player_ids)):return self.json_response({"error":"Le rapport contient un joueur d’une autre équipe."},403)
                    fields=("kills","deaths","assists","damage","objective_score","placement","survival_seconds","revives","won","is_mvp")
                    # Toutes les lignes sont vérifiées avant de créer le fichier de capture.
                    # Une valeur nulle reste compatible avec les anciennes feuilles.
                    excluded = ("objective_score",) if event["division"]=="BR" else ("damage","revives","survival_seconds","placement")
                    payload=[]
                    for r in records:
                        if r.get("status") not in ("present","late","absent","unknown"):
                            return self.json_response({"error":"Présence non reconnue."},400)
                        if r["status"] in ("absent","unknown") and any(r.get(key) for key in fields):
                            return self.json_response({"error":"Seuls les joueurs présents ou en retard peuvent avoir des statistiques."},400)
                        if any(r.get(key) for key in excluded):
                            return self.json_response({"error":"Statistique non applicable à cette division."},400)
                        for field in fields:
                            value = r.get(field,0)
                            limit = 1 if field in {"won","is_mvp"} else 2147483647
                            if type(value) is not int or not 0 <= value <= limit:
                                return self.json_response({"error":f"Valeur entière attendue pour {field} (0 à {limit})."},400)
                        payload.append((eid,r["player_id"],r["status"],*[r.get(field,0) for field in fields]))
                    # Un rapport vide ne doit pas verrouiller la rencontre.
                    if not any(r["status"] in ("present","late") for r in records):
                        return self.json_response({"error":"Indique au moins un joueur présent ou en retard."},400)
                    # Une seule distinction par match, sans imposer de désigner un MVP.
                    if sum(row.get("is_mvp",0) for row in records) > 1:
                        return self.json_response({"error":"Désigne un seul MVP pour ce match."},400)
                    screenshot_path=""
                    screenshot_data=str(data.get("screenshot_data") or "")
                    if screenshot_data:
                        try:
                            header,encoded=screenshot_data.split(",",1)
                            mime=header.split(";")[0].split(":",1)[1]
                            extensions={"image/png":"png","image/jpeg":"jpg","image/webp":"webp"}
                            # Le navigateur transmet une URL de données en base64.
                            if header != f"data:{mime};base64":raise ValueError("encodage")
                            if mime not in extensions:raise ValueError("format")
                            raw=base64.b64decode(encoded,validate=True)
                            if len(raw)>5*1024*1024:raise ValueError("size")
                            valid_signature=(mime=="image/png" and raw.startswith(b"\x89PNG\r\n\x1a\n")) or (mime=="image/jpeg" and raw.startswith(b"\xff\xd8\xff")) or (mime=="image/webp" and raw.startswith(b"RIFF") and raw[8:12]==b"WEBP")
                            if not valid_signature:raise ValueError("signature")
                            filename=f"result-{eid}-{secrets.token_hex(6)}.{extensions[mime]}"
                            screenshot_path=f"/uploads/{filename}"
                        except (ValueError,IndexError,binascii.Error):
                            return self.json_response({"error":"Capture invalide. Utilise une image PNG, JPG ou WebP de 5 Mo maximum."},400)
                    db.execute("DELETE FROM attendance WHERE event_id=?",(eid,))
                    db.executemany("""INSERT INTO attendance(event_id,player_id,status,kills,deaths,assists,damage,objective_score,placement,survival_seconds,revives,won,is_mvp)
                      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",payload)
                    lock_update=db.execute("""UPDATE events SET result_title=?,result_summary=?,result_screenshot=?,
                      report_submitted_at=CURRENT_TIMESTAMP,report_submitted_by=?,is_published=0 WHERE id=? AND report_submitted_at IS NULL""",
                      (title,summary,screenshot_path,user["id"],eid))
                    if lock_update.rowcount != 1:return self.json_response({"error":"Le rapport vient d’être envoyé par un autre capitaine."},409)
                    audit(db,user,"performance.report_saved","event",event["name"],f"{len(records)} joueurs / verrouillé")
                    # Écrire après validation SQL et retirer uniquement notre fichier si la transaction échoue.
                    if screenshot_path:
                        destination=UPLOAD_DIR/filename
                        with destination.open("xb") as image:
                            try:
                                image.write(raw)
                                image.close()
                                db.commit()
                            except Exception:
                                image.close()
                                destination.unlink(missing_ok=True)
                                raise
                    else:
                        db.commit()
                    return self.json_response({"saved":len(records),"locked":True,"players":scoped_players(db,user)})
                if p==["api","settings"]:
                    if not is_supreme(user): return self.json_response({"error":"Réservé à MOBUTU."},403)
                    if user["access_role"]!="admin":return self.json_response({"error":"Réservé à l’administrateur"},403)
                    previous=db.execute("SELECT team_name,region FROM settings WHERE id=1").fetchone()
                    name=data.get("team_name",previous["team_name"])
                    region=data.get("region",previous["region"])
                    if not all(isinstance(field,str) and field.strip() for field in (name,region)):
                        return self.json_response({"error":"Nom du clan et région requis."},400)
                    db.execute("UPDATE settings SET team_name=?,region=? WHERE id=1",(name.strip(),region.strip()))
                    audit(db,user,"settings.updated","settings",name.strip(),region.strip())
                    db.commit()
                    return self.json_response(dict(db.execute("SELECT * FROM settings WHERE id=1").fetchone()))
            return self.json_response({"error":"Route introuvable"},404)
        except sqlite3.IntegrityError:
            return self.json_response({"error":"Pseudo, UID ou identifiant déjà utilisé."},409)
        except Exception as exc:return self.json_response({"error":str(exc)},400)

    def do_DELETE(self):
        p=self.parts()
        try:
            with closing(connect()) as db:
                user=self.require(db,{"admin","vice_captain"});
                if not user:return
                if len(p)==3 and p[1]=="players":
                    db.execute("BEGIN IMMEDIATE")
                    pid=int(p[2]); player=db.execute("SELECT division,squad FROM players WHERE id=?",(pid,)).fetchone()
                    if not player:return self.json_response({"error":"Joueur introuvable"},404)
                    if not is_supreme(user) and (player["division"]!=user["division"] or player["squad"]!=user["squad"]):return self.json_response({"error":"Ce joueur appartient à une autre équipe."},403)
                    linked=db.execute("SELECT 1 FROM users WHERE player_id=?",(pid,)).fetchone()
                    if linked:return self.json_response({"error":"Un compte lié ne peut pas être supprimé"},403)
                    # La suppression en cascade effacerait aussi les statistiques publiées.
                    if db.execute("""SELECT 1 FROM attendance a JOIN events e ON a.event_id=e.id
                                     WHERE a.player_id=? AND e.report_submitted_at IS NOT NULL""",(pid,)).fetchone():
                        return self.json_response({"error":"Joueur lié à un rapport verrouillé."},409)
                    # Le journal identifie le profil par son numéro interne, sans UID CODM.
                    audit(db,user,"player.deleted","player",pid,player["squad"])
                    db.execute("DELETE FROM players WHERE id=?",(pid,));db.commit();return self.json_response({"deleted":pid})
                if len(p)==3 and p[1]=="events":
                    eid=int(p[2]);event=db.execute("SELECT division,squad FROM events WHERE id=?",(eid,)).fetchone()
                    if not event:return self.json_response({"error":"Opération introuvable"},404)
                    if not is_supreme(user) and (event["division"]!=user["division"] or event["squad"]!=user["squad"]):return self.json_response({"error":"Cette opération appartient à une autre équipe."},403)
                    deleted = db.execute("DELETE FROM events WHERE id=? AND report_submitted_at IS NULL",(eid,))
                    if not deleted.rowcount:
                        return self.json_response({"error":"Une opération verrouillée doit rester dans les archives."},409)
                    audit(db,user,"event.deleted","event",eid,event["squad"])
                    db.commit()
                    return self.json_response({"deleted":eid})
            return self.json_response({"error":"Route introuvable"},404)
        except Exception as exc:return self.json_response({"error":str(exc)},400)


if __name__ == "__main__":
    init_database(); address=("127.0.0.1",8000)
    print(f"R>>R CODM Manager: http://{address[0]}:{address[1]}")
    try: ThreadingHTTPServer(address,AppHandler).serve_forever()
    except KeyboardInterrupt: print("\nServeur arrêté.")
