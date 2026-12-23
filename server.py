import gzip
import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from functools import wraps
from pathlib import Path

from flask import Flask, Response, g, jsonify, make_response, request

try:
    import psycopg
    from psycopg.rows import dict_row
except ImportError:
    psycopg = None
    dict_row = None

BASE_DIR = Path(__file__).resolve().parent
DATABASE_URL = os.environ.get("DATABASE_URL", "").strip()
USE_POSTGRES = bool(DATABASE_URL)

SUPER_ADMIN_EMAIL = os.environ.get("SUPER_ADMIN_EMAIL", "rfl1125@rflgroupbd.com").strip().lower()
SUPER_ADMIN_NAME = os.environ.get("SUPER_ADMIN_NAME", "Super Admin (RFL)").strip()
SUPER_ADMIN_PASSWORD = os.environ.get("SUPER_ADMIN_PASSWORD", "").strip()
SESSION_COOKIE_NAME = "do_hub_session"
SESSION_DAYS = 7

VALID_ROLES = ("super_admin", "admin", "analyst", "viewer")

# Group (NCGP) merge rules: normalized lowercase key -> canonical target Group name
GROUP_MERGE_PATTERNS = (
    (re.compile(r"^pride[\s\-_]*2$", re.IGNORECASE), "Passion"),
)


def normalize_ncgp_name(name: str) -> str:
    s = str(name or "").strip()
    if not s:
        return "Unassigned"
    for pattern, target in GROUP_MERGE_PATTERNS:
        if pattern.fullmatch(s):
            return target
    return s


def normalize_rows_groups(rows: list) -> list:
    if not isinstance(rows, list):
        return rows
    for r in rows:
        if isinstance(r, dict) and "NCGP_NAME" in r:
            r["NCGP_NAME"] = normalize_ncgp_name(r.get("NCGP_NAME"))
    return rows

DEFAULT_CMS = {
    "site_title": "DPL Operations",
    "site_subtitle": "DO & Sales BI",
    "login_headline": "Durable Plastic Ltd. — Unit DO Analysis & Retained Excel Archive",
    "login_notice": "Uploaded DO Excel files are retained permanently in PostgreSQL for all authorized team accounts.",
    "upload_guidelines": "Upload unit DO Summary Excel reports (.xlsx, .xls, .csv). Every upload is versioned in History so you can audit changes and compare against previous reports anytime.",
    "announcement_enabled": "false",
    "announcement_type": "info",
    "announcement_text": "",
    "accent_theme": "indigo",
    "allow_registration": "true",
    "default_signup_role": "analyst",
    "currency_label": "Value",
}

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 64 * 1024 * 1024  # 64 MB max upload
app.config["MAX_FORM_MEMORY_SIZE"] = 32 * 1024 * 1024  # 32 MB max form field


@app.errorhandler(413)
def handle_413(_err):
    return jsonify({"error": "Upload exceeds the 64 MB server limit."}), 413


# ---------------------------------------------------------------------------
# Helpers: Time, Password Hashing, User-Agent / IP Parsing
# ---------------------------------------------------------------------------
def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def utc_iso(dt: datetime | None = None) -> str:
    return (dt or utc_now()).isoformat()


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**14, r=8, p=1, dklen=32)
    return f"scrypt${salt.hex()}${dk.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        scheme, salt_hex, dk_hex = stored.split("$", 2)
        if scheme != "scrypt":
            return False
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(dk_hex)
        actual = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**14, r=8, p=1, dklen=32)
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def get_client_ip() -> str:
    xff = request.headers.get("X-Forwarded-For", "").strip()
    if xff:
        return xff.split(",")[0].strip()[:64]
    return (request.remote_addr or "unknown")[:64]


def parse_user_agent(ua: str) -> tuple[str, str, str]:
    s = (ua or "").lower()
    if "edg/" in s or "edge/" in s:
        browser = "Edge"
    elif "opr/" in s or "opera" in s:
        browser = "Opera"
    elif "chrome/" in s and "chromium" not in s:
        browser = "Chrome"
    elif "firefox/" in s:
        browser = "Firefox"
    elif "safari/" in s and "chrome/" not in s:
        browser = "Safari"
    else:
        browser = "Other"

    if "windows" in s:
        os_name = "Windows"
    elif "android" in s:
        os_name = "Android"
    elif "iphone" in s or "ipad" in s or "ios" in s:
        os_name = "iOS"
    elif "mac os" in s or "macintosh" in s:
        os_name = "macOS"
    elif "linux" in s:
        os_name = "Linux"
    else:
        os_name = "Other"

    if "mobile" in s or "iphone" in s or ("android" in s and "tablet" not in s):
        device = "Mobile"
    elif "ipad" in s or "tablet" in s:
        device = "Tablet"
    else:
        device = "Desktop"
    return browser, os_name, device


# ---------------------------------------------------------------------------
# Database Layer (PostgreSQL on Render, SQLite fallback locally)
# ---------------------------------------------------------------------------
class DBConnection:
    def __init__(self):
        if USE_POSTGRES:
            if psycopg is None:
                raise RuntimeError("psycopg is required when DATABASE_URL is set")
            self.conn = psycopg.connect(DATABASE_URL, row_factory=dict_row)
            self.is_pg = True
        else:
            db_path = os.environ.get("SQLITE_PATH", str(BASE_DIR / "local_do_hub.db"))
            self.conn = sqlite3.connect(db_path)
            self.conn.row_factory = sqlite3.Row
            self.conn.execute("PRAGMA foreign_keys = ON")
            self.is_pg = False

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        if exc_type:
            self.conn.rollback()
        else:
            self.conn.commit()
        self.conn.close()

    def _sql(self, sql: str) -> str:
        return sql if self.is_pg else sql.replace("%s", "?")

    def execute(self, sql: str, params=()):
        cur = self.conn.cursor()
        cur.execute(self._sql(sql), params)
        return cur

    def fetchone(self, sql: str, params=()):
        cur = self.execute(sql, params)
        row = cur.fetchone()
        return dict(row) if row is not None else None

    def fetchall(self, sql: str, params=()):
        cur = self.execute(sql, params)
        return [dict(r) for r in cur.fetchall()]


def init_db():
    with DBConnection() as db:
        if db.is_pg:
            db.execute("""
                CREATE TABLE IF NOT EXISTS users (
                    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
                    email TEXT NOT NULL UNIQUE,
                    full_name TEXT NOT NULL,
                    password_hash TEXT NOT NULL,
                    role TEXT NOT NULL DEFAULT 'analyst',
                    is_active BOOLEAN NOT NULL DEFAULT TRUE,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    last_login_at TIMESTAMPTZ
                )
            """)
            db.execute("""
                CREATE TABLE IF NOT EXISTS sessions (
                    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
                    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    token_hash TEXT NOT NULL UNIQUE,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    expires_at TIMESTAMPTZ NOT NULL
                )
            """)
            db.execute("CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id)")
            db.execute("CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at)")
            db.execute("""
                CREATE TABLE IF NOT EXISTS do_reports (
                    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
                    unit_name TEXT NOT NULL,
                    file_name TEXT NOT NULL UNIQUE,
                    file_size BIGINT NOT NULL DEFAULT 0,
                    sheet_name TEXT NOT NULL DEFAULT '',
                    report_date TEXT NOT NULL DEFAULT '',
                    is_aggregate BOOLEAN NOT NULL DEFAULT FALSE,
                    sku_count INTEGER NOT NULL DEFAULT 0,
                    neg_count INTEGER NOT NULL DEFAULT 0,
                    total_do DOUBLE PRECISION NOT NULL DEFAULT 0,
                    total_do_qty DOUBLE PRECISION NOT NULL DEFAULT 0,
                    total_sr DOUBLE PRECISION NOT NULL DEFAULT 0,
                    total_sr_qty DOUBLE PRECISION NOT NULL DEFAULT 0,
                    total_dc DOUBLE PRECISION NOT NULL DEFAULT 0,
                    total_dc_qty DOUBLE PRECISION NOT NULL DEFAULT 0,
                    net_do DOUBLE PRECISION NOT NULL DEFAULT 0,
                    net_qty DOUBLE PRECISION NOT NULL DEFAULT 0,
                    net_disc DOUBLE PRECISION NOT NULL DEFAULT 0,
                    file_bytes BYTEA NOT NULL,
                    rows_gzip BYTEA NOT NULL,
                    file_hash TEXT NOT NULL DEFAULT '',
                    uploaded_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
                    uploaded_by_email TEXT NOT NULL DEFAULT '',
                    uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
            """)
            db.execute("ALTER TABLE do_reports ADD COLUMN IF NOT EXISTS file_hash TEXT NOT NULL DEFAULT ''")
            db.execute("CREATE INDEX IF NOT EXISTS idx_do_reports_file_hash ON do_reports(file_hash)")
            db.execute("UPDATE do_reports SET file_hash = encode(sha256(file_bytes), 'hex') WHERE file_hash = '' AND file_bytes IS NOT NULL")
            db.execute("CREATE INDEX IF NOT EXISTS idx_do_reports_uploaded_by ON do_reports(uploaded_by)")
            db.execute("CREATE INDEX IF NOT EXISTS idx_do_reports_uploaded_at ON do_reports(uploaded_at DESC)")

            # Versioned Upload & Audit History table
            db.execute("""
                CREATE TABLE IF NOT EXISTS do_report_history (
                    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
                    report_id BIGINT,
                    unit_name TEXT NOT NULL,
                    file_name TEXT NOT NULL,
                    file_size BIGINT NOT NULL DEFAULT 0,
                    sheet_name TEXT NOT NULL DEFAULT '',
                    report_date TEXT NOT NULL DEFAULT '',
                    is_aggregate BOOLEAN NOT NULL DEFAULT FALSE,
                    version_num INTEGER NOT NULL DEFAULT 1,
                    action TEXT NOT NULL DEFAULT 'uploaded',
                    notes TEXT NOT NULL DEFAULT '',
                    sku_count INTEGER NOT NULL DEFAULT 0,
                    neg_count INTEGER NOT NULL DEFAULT 0,
                    total_do DOUBLE PRECISION NOT NULL DEFAULT 0,
                    total_do_qty DOUBLE PRECISION NOT NULL DEFAULT 0,
                    total_sr DOUBLE PRECISION NOT NULL DEFAULT 0,
                    total_sr_qty DOUBLE PRECISION NOT NULL DEFAULT 0,
                    total_dc DOUBLE PRECISION NOT NULL DEFAULT 0,
                    total_dc_qty DOUBLE PRECISION NOT NULL DEFAULT 0,
                    net_do DOUBLE PRECISION NOT NULL DEFAULT 0,
                    net_qty DOUBLE PRECISION NOT NULL DEFAULT 0,
                    net_disc DOUBLE PRECISION NOT NULL DEFAULT 0,
                    file_bytes BYTEA,
                    rows_gzip BYTEA,
                    uploaded_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
                    uploaded_by_email TEXT NOT NULL DEFAULT '',
                    uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
            """)
            db.execute("CREATE INDEX IF NOT EXISTS idx_history_unit_time ON do_report_history(unit_name, uploaded_at DESC)")
            db.execute("CREATE INDEX IF NOT EXISTS idx_history_uploaded_at ON do_report_history(uploaded_at DESC)")

            # Admin CMS settings table
            db.execute("""
                CREATE TABLE IF NOT EXISTS cms_settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL,
                    updated_by_email TEXT NOT NULL DEFAULT '',
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
            """)

            # Visitor & Activity Insights table
            db.execute("""
                CREATE TABLE IF NOT EXISTS visitor_events (
                    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
                    user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
                    user_email TEXT NOT NULL DEFAULT '',
                    user_role TEXT NOT NULL DEFAULT 'guest',
                    event_type TEXT NOT NULL,
                    view_name TEXT NOT NULL DEFAULT '',
                    ip_address TEXT NOT NULL DEFAULT '',
                    browser TEXT NOT NULL DEFAULT '',
                    os_name TEXT NOT NULL DEFAULT '',
                    device_type TEXT NOT NULL DEFAULT '',
                    meta_json TEXT NOT NULL DEFAULT '{}',
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
            """)
            db.execute("CREATE INDEX IF NOT EXISTS idx_visitor_created_at ON visitor_events(created_at DESC)")
            db.execute("CREATE INDEX IF NOT EXISTS idx_visitor_event_type ON visitor_events(event_type)")
            db.execute("CREATE INDEX IF NOT EXISTS idx_visitor_user_id ON visitor_events(user_id)")
        else:
            db.execute("""
                CREATE TABLE IF NOT EXISTS users (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    email TEXT NOT NULL UNIQUE,
                    full_name TEXT NOT NULL,
                    password_hash TEXT NOT NULL,
                    role TEXT NOT NULL DEFAULT 'analyst',
                    is_active INTEGER NOT NULL DEFAULT 1,
                    created_at TEXT NOT NULL,
                    last_login_at TEXT
                )
            """)
            db.execute("""
                CREATE TABLE IF NOT EXISTS sessions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    token_hash TEXT NOT NULL UNIQUE,
                    created_at TEXT NOT NULL,
                    expires_at TEXT NOT NULL
                )
            """)
            db.execute("""
                CREATE TABLE IF NOT EXISTS do_reports (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    unit_name TEXT NOT NULL,
                    file_name TEXT NOT NULL UNIQUE,
                    file_size INTEGER NOT NULL DEFAULT 0,
                    sheet_name TEXT NOT NULL DEFAULT '',
                    report_date TEXT NOT NULL DEFAULT '',
                    is_aggregate INTEGER NOT NULL DEFAULT 0,
                    sku_count INTEGER NOT NULL DEFAULT 0,
                    neg_count INTEGER NOT NULL DEFAULT 0,
                    total_do REAL NOT NULL DEFAULT 0,
                    total_do_qty REAL NOT NULL DEFAULT 0,
                    total_sr REAL NOT NULL DEFAULT 0,
                    total_sr_qty REAL NOT NULL DEFAULT 0,
                    total_dc REAL NOT NULL DEFAULT 0,
                    total_dc_qty REAL NOT NULL DEFAULT 0,
                    net_do REAL NOT NULL DEFAULT 0,
                    net_qty REAL NOT NULL DEFAULT 0,
                    net_disc REAL NOT NULL DEFAULT 0,
                    file_bytes BLOB NOT NULL,
                    rows_gzip BLOB NOT NULL,
                    file_hash TEXT NOT NULL DEFAULT '',
                    uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
                    uploaded_by_email TEXT NOT NULL DEFAULT '',
                    uploaded_at TEXT NOT NULL
                )
            """)
            cols = [r["name"] for r in db.fetchall("PRAGMA table_info(do_reports)")]
            if "file_hash" not in cols:
                db.execute("ALTER TABLE do_reports ADD COLUMN file_hash TEXT NOT NULL DEFAULT ''")
            db.execute("""
                CREATE TABLE IF NOT EXISTS do_report_history (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    report_id INTEGER,
                    unit_name TEXT NOT NULL,
                    file_name TEXT NOT NULL,
                    file_size INTEGER NOT NULL DEFAULT 0,
                    sheet_name TEXT NOT NULL DEFAULT '',
                    report_date TEXT NOT NULL DEFAULT '',
                    is_aggregate INTEGER NOT NULL DEFAULT 0,
                    version_num INTEGER NOT NULL DEFAULT 1,
                    action TEXT NOT NULL DEFAULT 'uploaded',
                    notes TEXT NOT NULL DEFAULT '',
                    sku_count INTEGER NOT NULL DEFAULT 0,
                    neg_count INTEGER NOT NULL DEFAULT 0,
                    total_do REAL NOT NULL DEFAULT 0,
                    total_do_qty REAL NOT NULL DEFAULT 0,
                    total_sr REAL NOT NULL DEFAULT 0,
                    total_sr_qty REAL NOT NULL DEFAULT 0,
                    total_dc REAL NOT NULL DEFAULT 0,
                    total_dc_qty REAL NOT NULL DEFAULT 0,
                    net_do REAL NOT NULL DEFAULT 0,
                    net_qty REAL NOT NULL DEFAULT 0,
                    net_disc REAL NOT NULL DEFAULT 0,
                    file_bytes BLOB,
                    rows_gzip BLOB,
                    uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
                    uploaded_by_email TEXT NOT NULL DEFAULT '',
                    uploaded_at TEXT NOT NULL
                )
            """)
            db.execute("""
                CREATE TABLE IF NOT EXISTS cms_settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL,
                    updated_by_email TEXT NOT NULL DEFAULT '',
                    updated_at TEXT NOT NULL
                )
            """)
            db.execute("""
                CREATE TABLE IF NOT EXISTS visitor_events (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                    user_email TEXT NOT NULL DEFAULT '',
                    user_role TEXT NOT NULL DEFAULT 'guest',
                    event_type TEXT NOT NULL,
                    view_name TEXT NOT NULL DEFAULT '',
                    ip_address TEXT NOT NULL DEFAULT '',
                    browser TEXT NOT NULL DEFAULT '',
                    os_name TEXT NOT NULL DEFAULT '',
                    device_type TEXT NOT NULL DEFAULT '',
                    meta_json TEXT NOT NULL DEFAULT '{}',
                    created_at TEXT NOT NULL
                )
            """)

        # Seed default CMS settings idempotently (refresh system defaults only, never overwrite admin edits)
        now_val = utc_iso()
        for k, v in DEFAULT_CMS.items():
            db.execute(
                """
                INSERT INTO cms_settings (key, value, updated_by_email, updated_at)
                VALUES (%s, %s, 'system', %s)
                ON CONFLICT (key) DO UPDATE SET
                    value = EXCLUDED.value,
                    updated_at = EXCLUDED.updated_at
                WHERE cms_settings.updated_by_email = 'system'
                """,
                (k, v, now_val),
            )

        # Backfill any pre-existing do_reports into do_report_history if history is empty
        hist_count = db.fetchone("SELECT COUNT(*) AS cnt FROM do_report_history")["cnt"]
        if hist_count == 0:
            existing_reports = db.fetchall("SELECT * FROM do_reports ORDER BY uploaded_at ASC")
            for rep in existing_reports:
                db.execute(
                    """
                    INSERT INTO do_report_history (
                        report_id, unit_name, file_name, file_size, sheet_name, report_date,
                        is_aggregate, version_num, action, notes, sku_count, neg_count,
                        total_do, total_do_qty, total_sr, total_sr_qty,
                        total_dc, total_dc_qty, net_do, net_qty, net_disc,
                        file_bytes, rows_gzip, uploaded_by, uploaded_by_email, uploaded_at
                    ) VALUES (
                        %s, %s, %s, %s, %s, %s,
                        %s, 1, 'uploaded', 'Initial retained snapshot', %s, %s,
                        %s, %s, %s, %s,
                        %s, %s, %s, %s, %s,
                        %s, %s, %s, %s, %s
                    )
                    """,
                    (
                        rep["id"], rep["unit_name"], rep["file_name"], rep["file_size"],
                        rep["sheet_name"], rep["report_date"], rep["is_aggregate"],
                        rep["sku_count"], rep["neg_count"],
                        rep["total_do"], rep["total_do_qty"], rep["total_sr"], rep["total_sr_qty"],
                        rep["total_dc"], rep["total_dc_qty"], rep["net_do"], rep["net_qty"], rep["net_disc"],
                        bytes(rep["file_bytes"]), bytes(rep["rows_gzip"]),
                        rep["uploaded_by"], rep["uploaded_by_email"], rep["uploaded_at"],
                    ),
                )

        # Seed Super Admin account idempotently
        existing = db.fetchone("SELECT id, role, is_active FROM users WHERE email = %s", (SUPER_ADMIN_EMAIL,))
        if not existing:
            if SUPER_ADMIN_PASSWORD:
                db.execute(
                    """
                    INSERT INTO users (email, full_name, password_hash, role, is_active, created_at)
                    VALUES (%s, %s, %s, 'super_admin', %s, %s)
                    ON CONFLICT (email) DO NOTHING
                    """,
                    (
                        SUPER_ADMIN_EMAIL,
                        SUPER_ADMIN_NAME,
                        hash_password(SUPER_ADMIN_PASSWORD),
                        True if db.is_pg else 1,
                        utc_iso(),
                    ),
                )
        elif existing["role"] != "super_admin" or not existing["is_active"]:
            db.execute(
                "UPDATE users SET role = 'super_admin', is_active = %s WHERE id = %s",
                (True if db.is_pg else 1, existing["id"]),
            )


def get_cms_dict(db: DBConnection | None = None) -> dict:
    def _load(conn):
        rows = conn.fetchall("SELECT key, value FROM cms_settings")
        out = dict(DEFAULT_CMS)
        for r in rows:
            out[r["key"]] = r["value"]
        return out

    if db is not None:
        return _load(db)
    with DBConnection() as conn:
        return _load(conn)


def log_visitor_event(event_type: str, view_name: str = "", meta: dict | None = None, user: dict | None = None):
    try:
        u = user if user is not None else get_current_user()
        browser, os_name, device = parse_user_agent(request.headers.get("User-Agent", ""))
        ip = get_client_ip()
        with DBConnection() as db:
            db.execute(
                """
                INSERT INTO visitor_events (
                    user_id, user_email, user_role, event_type, view_name,
                    ip_address, browser, os_name, device_type, meta_json, created_at
                ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                """,
                (
                    u["id"] if u else None,
                    u["email"] if u else "guest",
                    u["role"] if u else "guest",
                    event_type[:40],
                    (view_name or "")[:80],
                    ip,
                    browser,
                    os_name,
                    device,
                    json.dumps(meta or {})[:1000],
                    utc_iso(),
                ),
            )
    except Exception:
        pass


def serialize_user(u: dict) -> dict:
    return {
        "id": u["id"],
        "email": u["email"],
        "fullName": u["full_name"],
        "role": u["role"],
        "isActive": bool(u["is_active"]),
        "createdAt": u["created_at"].isoformat() if hasattr(u["created_at"], "isoformat") else u["created_at"],
        "lastLoginAt": (
            u["last_login_at"].isoformat()
            if hasattr(u.get("last_login_at"), "isoformat")
            else u.get("last_login_at")
        ),
        "uploadCount": int(u["upload_count"]) if "upload_count" in u and u["upload_count"] is not None else 0,
    }


def serialize_report_meta(r: dict) -> dict:
    uploaded_at = r["uploaded_at"].isoformat() if hasattr(r["uploaded_at"], "isoformat") else r["uploaded_at"]
    return {
        "id": r["id"],
        "name": r["unit_name"],
        "fileName": r["file_name"],
        "fileSize": int(r["file_size"] or 0),
        "fileHash": r.get("file_hash") or "",
        "sheetName": r["sheet_name"] or "",
        "reportDate": r["report_date"] or "",
        "isAggregate": bool(r["is_aggregate"]),
        "uploadedBy": r["uploaded_by"],
        "uploadedByEmail": r["uploaded_by_email"] or "",
        "uploadedAt": uploaded_at,
        "summary": {
            "skus": int(r["sku_count"] or 0),
            "negCount": int(r["neg_count"] or 0),
            "TOTAL_DO": float(r["total_do"] or 0),
            "TOTAL_DO_QTY": float(r["total_do_qty"] or 0),
            "TOTAL_SR": float(r["total_sr"] or 0),
            "TOTAL_SR_QTY": float(r["total_sr_qty"] or 0),
            "TOTAL_DC": float(r["total_dc"] or 0),
            "TOTAL_DC_QTY": float(r["total_dc_qty"] or 0),
            "DO": float(r["total_do"] or 0) - float(r["total_sr"] or 0) - float(r["total_dc"] or 0),
            "NET_QTY": float(r["net_qty"] or 0),
            "NET_DISC": float(r["net_disc"] or 0),
            "NET_DO": float(r["net_do"] or 0),
        },
    }


def serialize_history_meta(h: dict) -> dict:
    base = serialize_report_meta(h)
    base["reportId"] = h.get("report_id")
    base["versionNum"] = int(h.get("version_num") or 1)
    base["action"] = h.get("action") or "uploaded"
    base["notes"] = h.get("notes") or ""
    base["hasSnapshot"] = bool(h.get("has_snapshot"))
    return base


# ---------------------------------------------------------------------------
# Auth Middleware & Decorators
# ---------------------------------------------------------------------------
def get_current_user():
    if hasattr(g, "_current_user"):
        return g._current_user
    token = request.cookies.get(SESSION_COOKIE_NAME)
    if not token:
        g._current_user = None
        return None
    th = hash_token(token)
    with DBConnection() as db:
        row = db.fetchone(
            """
            SELECT u.*, s.expires_at
            FROM sessions s
            JOIN users u ON u.id = s.user_id
            WHERE s.token_hash = %s
            """,
            (th,),
        )
        if not row:
            g._current_user = None
            return None
        exp = row["expires_at"]
        if isinstance(exp, str):
            exp = datetime.fromisoformat(exp)
        if exp.tzinfo is None:
            exp = exp.replace(tzinfo=timezone.utc)
        if exp < utc_now() or not row["is_active"]:
            db.execute("DELETE FROM sessions WHERE token_hash = %s", (th,))
            g._current_user = None
            return None
        g._current_user = row
        return row


def create_session_response(user_row: dict, payload: dict, status_code: int = 200):
    token = secrets.token_urlsafe(32)
    expires = utc_now() + timedelta(days=SESSION_DAYS)
    with DBConnection() as db:
        db.execute(
            "INSERT INTO sessions (user_id, token_hash, created_at, expires_at) VALUES (%s, %s, %s, %s)",
            (user_row["id"], hash_token(token), utc_iso(), utc_iso(expires)),
        )
        db.execute("UPDATE users SET last_login_at = %s WHERE id = %s", (utc_iso(), user_row["id"]))
    resp = make_response(jsonify(payload), status_code)
    is_https = request.is_secure or request.headers.get("X-Forwarded-Proto", "") == "https"
    resp.set_cookie(
        SESSION_COOKIE_NAME,
        token,
        max_age=SESSION_DAYS * 86400,
        httponly=True,
        samesite="Lax",
        secure=is_https,
        path="/",
    )
    return resp


def require_auth(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        if not get_current_user():
            return jsonify({"error": "Authentication required"}), 401
        return fn(*args, **kwargs)

    return wrapper


def require_roles(*roles):
    def decorator(fn):
        @wraps(fn)
        def wrapper(*args, **kwargs):
            user = get_current_user()
            if not user:
                return jsonify({"error": "Authentication required"}), 401
            if user["role"] not in roles:
                return jsonify({"error": "Insufficient permissions for this action"}), 403
            return fn(*args, **kwargs)

        return wrapper

    return decorator


# ---------------------------------------------------------------------------
# Static Frontend Routes
# ---------------------------------------------------------------------------
def serve_static_text(filename: str, content_type: str):
    path = BASE_DIR / filename
    if not path.is_file():
        return Response("Not found", status=404)
    return Response(path.read_bytes(), content_type=content_type)


@app.get("/")
def index_page():
    return serve_static_text("index.html", "text/html; charset=utf-8")


@app.get("/styles.css")
def styles_css():
    return serve_static_text("styles.css", "text/css; charset=utf-8")


@app.get("/app.js")
def app_js():
    return serve_static_text("app.js", "application/javascript; charset=utf-8")


@app.get("/manifest.webmanifest")
def manifest_webmanifest():
    resp = serve_static_text("manifest.webmanifest", "application/manifest+json; charset=utf-8")
    resp.headers["Cache-Control"] = "no-cache"
    return resp


@app.get("/sw.js")
def service_worker_js():
    resp = serve_static_text("sw.js", "application/javascript; charset=utf-8")
    resp.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
    resp.headers["Service-Worker-Allowed"] = "/"
    return resp


PWA_ICONS = {
    "icon-192.png": "image/png",
    "icon-512.png": "image/png",
    "icon-maskable-512.png": "image/png",
    "apple-touch-icon.png": "image/png",
    "favicon.svg": "image/svg+xml",
}


@app.get("/icons/<path:filename>")
def pwa_icon(filename: str):
    ctype = PWA_ICONS.get(filename)
    if not ctype:
        return Response("Not found", status=404)
    path = BASE_DIR / "icons" / filename
    if not path.is_file():
        return Response("Not found", status=404)
    resp = Response(path.read_bytes(), content_type=ctype)
    resp.headers["Cache-Control"] = "public, max-age=86400"
    return resp


@app.get("/favicon.ico")
def favicon_ico():
    path = BASE_DIR / "icons" / "icon-192.png"
    if not path.is_file():
        return Response("", status=204)
    resp = Response(path.read_bytes(), content_type="image/png")
    resp.headers["Cache-Control"] = "public, max-age=86400"
    return resp


@app.get("/healthz")
def healthz():
    with DBConnection() as db:
        db.fetchone("SELECT 1 AS ok")
    db_kind = "neon" if "neon.tech" in DATABASE_URL else ("postgres" if USE_POSTGRES else "sqlite")
    return jsonify({"ok": True, "database": db_kind})


# ---------------------------------------------------------------------------
# Public & Admin CMS API
# ---------------------------------------------------------------------------
@app.get("/api/cms/public")
def api_cms_public():
    return jsonify({"cms": get_cms_dict()})


@app.get("/api/admin/cms")
@require_roles("super_admin", "admin")
def api_admin_get_cms():
    with DBConnection() as db:
        rows = db.fetchall("SELECT key, value, updated_by_email, updated_at FROM cms_settings")
    cms = dict(DEFAULT_CMS)
    last_updated = None
    last_by = ""
    for r in rows:
        cms[r["key"]] = r["value"]
        ts = r["updated_at"].isoformat() if hasattr(r["updated_at"], "isoformat") else r["updated_at"]
        if r["updated_by_email"] != "system" and (last_updated is None or ts > last_updated):
            last_updated = ts
            last_by = r["updated_by_email"]
    return jsonify({"cms": cms, "lastUpdatedAt": last_updated, "lastUpdatedBy": last_by})


@app.put("/api/admin/cms")
@require_roles("super_admin", "admin")
def api_admin_update_cms():
    user = get_current_user()
    data = request.get_json(silent=True) or {}
    allowed_themes = {"blue", "emerald", "indigo", "amber", "rose"}
    allowed_ann = {"info", "warning", "success"}
    allowed_signup_roles = {"analyst", "viewer"}

    updates = {}
    for k in DEFAULT_CMS:
        if k in data:
            val = str(data[k]).strip()
            if k == "accent_theme" and val not in allowed_themes:
                continue
            if k == "announcement_type" and val not in allowed_ann:
                continue
            if k == "default_signup_role" and val not in allowed_signup_roles:
                continue
            if k in ("announcement_enabled", "allow_registration"):
                val = "true" if str(data[k]).lower() in ("true", "1", "yes") else "false"
            updates[k] = val[:1200]

    now_val = utc_iso()
    with DBConnection() as db:
        for k, v in updates.items():
            db.execute(
                """
                INSERT INTO cms_settings (key, value, updated_by_email, updated_at)
                VALUES (%s, %s, %s, %s)
                ON CONFLICT (key) DO UPDATE SET
                    value = EXCLUDED.value,
                    updated_by_email = EXCLUDED.updated_by_email,
                    updated_at = EXCLUDED.updated_at
                """,
                (k, v, user["email"], now_val),
            )
        cms = get_cms_dict(db)
    log_visitor_event("cms_update", "admin_cms", {"keys": list(updates.keys())}, user=user)
    return jsonify({"cms": cms, "ok": True})


# ---------------------------------------------------------------------------
# Neon Database Storage, Capacity & Live Usage API (Admin CMS)
# ---------------------------------------------------------------------------
NEON_API_KEY = os.environ.get("NEON_API_KEY", "").strip()
NEON_PROJECT_ID = os.environ.get("NEON_PROJECT_ID", "").strip()

NEON_PLAN_LABELS = {
    "free_v3": "Neon Free Plan",
    "free_v2": "Neon Free Plan",
    "free": "Neon Free Plan",
    "launch": "Neon Launch Plan",
    "scale": "Neon Scale Plan",
    "business": "Neon Business Plan",
    "enterprise": "Neon Enterprise Plan",
}

NEON_REGION_LABELS = {
    "ap-southeast-1": "aws-ap-southeast-1 (Singapore)",
    "ap-southeast-2": "aws-ap-southeast-2 (Sydney)",
    "us-east-1": "aws-us-east-1 (N. Virginia)",
    "us-east-2": "aws-us-east-2 (Ohio)",
    "us-west-2": "aws-us-west-2 (Oregon)",
    "eu-central-1": "aws-eu-central-1 (Frankfurt)",
    "eu-west-2": "aws-eu-west-2 (London)",
    "sa-east-1": "aws-sa-east-1 (Sao Paulo)",
}

TABLE_FRIENDLY_LABELS = {
    "do_reports": "Active DO Reports & Excel Files",
    "do_report_history": "Version History & Snapshots",
    "visitor_events": "Visitor Analytics Events",
    "users": "User Accounts",
    "sessions": "Active Login Sessions",
    "cms_settings": "CMS Configuration",
}


def _detect_region_from_db_url(url: str) -> str:
    m = re.search(r"\.([a-z]{2}-[a-z]+-\d)\.aws\.neon\.tech", url or "")
    if m:
        code = m.group(1)
        return NEON_REGION_LABELS.get(code, f"aws-{code}")
    return "Local SQLite" if not USE_POSTGRES else "PostgreSQL Cloud"


def _next_month_start_iso() -> str:
    now = utc_now()
    if now.month == 12:
        nxt = datetime(now.year + 1, 1, 1, tzinfo=timezone.utc)
    else:
        nxt = datetime(now.year, now.month + 1, 1, tzinfo=timezone.utc)
    return nxt.isoformat()


def _neon_api_get(path: str, api_key: str) -> dict:
    req = urllib.request.Request(
        f"https://console.neon.tech/api/v2{path}",
        headers={
            "Authorization": f"Bearer {api_key}",
            "Accept": "application/json",
            "User-Agent": "DPL-DO-Analytics/1.0",
        },
        method="GET",
    )
    with urllib.request.urlopen(req, timeout=6) as resp:
        return json.loads(resp.read().decode("utf-8"))


@app.get("/api/admin/neon-usage")
@require_roles("super_admin", "admin")
def api_admin_neon_usage():
    db_kind = "neon" if "neon.tech" in DATABASE_URL else ("postgres" if USE_POSTGRES else "sqlite")

    # Verified Neon Free Plan (free_v3) baseline capacities
    plan = {
        "name": "Neon Free Plan" if db_kind == "neon" else ("PostgreSQL" if USE_POSTGRES else "Local SQLite"),
        "subscriptionType": "free_v3" if db_kind == "neon" else db_kind,
        "projectName": "Neon PostgreSQL" if db_kind == "neon" else "Local Database",
        "region": _detect_region_from_db_url(DATABASE_URL),
        "pgVersion": "",
        "autoscalingMinCu": 0.25,
        "autoscalingMaxCu": 2.0,
        "scaleToZeroMinutes": 5,
        "historyRetentionHours": 6.0,
        "quotaResetAt": _next_month_start_iso(),
        "consumptionPeriodStart": None,
        "limits": {
            "storageBytes": 1024 * 1024 * 1024,          # 1 GB per project (Free Plan)
            "computeCuHours": 100.0,                      # 100 CU-hours / month
            "networkTransferBytes": 5 * 1024 * 1024 * 1024,  # 5 GB / month egress
            "branches": 10,                               # 10 branches / project
            "maxConnections": 100,                        # Overridden live from Postgres
            "projectsPerAccount": 100,
        },
    }

    db_size_bytes = 0
    active_connections = 0
    max_connections = 100
    cache_hit_ratio = 0.0
    xact_commit = 0
    tables_out = []
    excel_archive = {
        "activeReportsCount": 0,
        "activeExcelBytes": 0,
        "activeRowsGzipBytes": 0,
        "activeSkusTotal": 0,
        "historyEntriesCount": 0,
        "historySnapshotsCount": 0,
        "historyExcelBytes": 0,
        "historyRowsGzipBytes": 0,
        "totalArchiveBytes": 0,
        "estimatedRemainingUploads": 0,
    }

    with DBConnection() as db:
        if db.is_pg:
            meta_row = db.fetchone("""
                SELECT
                    current_database() AS db_name,
                    pg_database_size(current_database()) AS db_size_bytes,
                    current_setting('max_connections')::int AS max_connections,
                    (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()) AS active_connections,
                    current_setting('server_version') AS pg_version,
                    (SELECT COALESCE(blks_hit, 0) FROM pg_stat_database WHERE datname = current_database()) AS blks_hit,
                    (SELECT COALESCE(blks_read, 0) FROM pg_stat_database WHERE datname = current_database()) AS blks_read,
                    (SELECT COALESCE(xact_commit, 0) FROM pg_stat_database WHERE datname = current_database()) AS xact_commit
            """)
            if meta_row:
                db_size_bytes = int(meta_row["db_size_bytes"] or 0)
                max_connections = int(meta_row["max_connections"] or 100)
                active_connections = int(meta_row["active_connections"] or 0)
                plan["pgVersion"] = str(meta_row["pg_version"] or "").split(" ")[0]
                plan["limits"]["maxConnections"] = max_connections
                hits = int(meta_row["blks_hit"] or 0)
                reads = int(meta_row["blks_read"] or 0)
                cache_hit_ratio = round((hits / (hits + reads)) * 100.0, 2) if (hits + reads) > 0 else 100.0
                xact_commit = int(meta_row["xact_commit"] or 0)

            tbl_rows = db.fetchall("""
                SELECT
                    c.relname AS table_name,
                    pg_table_size(c.oid) AS table_bytes,
                    pg_indexes_size(c.oid) AS index_bytes,
                    pg_total_relation_size(c.oid) AS total_bytes
                FROM pg_class c
                JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE c.relkind = 'r' AND n.nspname = 'public'
                ORDER BY pg_total_relation_size(c.oid) DESC
            """)
            # Exact row counts across our 6 known application tables
            exact_counts = {}
            for tname in TABLE_FRIENDLY_LABELS:
                cnt_row = db.fetchone(f"SELECT COUNT(*) AS cnt FROM {tname}")
                exact_counts[tname] = int(cnt_row["cnt"] or 0) if cnt_row else 0

            for tr in tbl_rows:
                tname = tr["table_name"]
                tot_b = int(tr["total_bytes"] or 0)
                tables_out.append({
                    "name": tname,
                    "label": TABLE_FRIENDLY_LABELS.get(tname, tname),
                    "rowCount": exact_counts.get(tname, 0),
                    "tableBytes": int(tr["table_bytes"] or 0),
                    "indexBytes": int(tr["index_bytes"] or 0),
                    "totalBytes": tot_b,
                    "pctOfDb": round((tot_b / db_size_bytes) * 100.0, 2) if db_size_bytes > 0 else 0.0,
                })

            rep_agg = db.fetchone("""
                SELECT
                    COUNT(*) AS cnt,
                    COALESCE(SUM(OCTET_LENGTH(file_bytes)), 0) AS excel_bytes,
                    COALESCE(SUM(OCTET_LENGTH(rows_gzip)), 0) AS rows_bytes,
                    COALESCE(SUM(sku_count), 0) AS skus
                FROM do_reports
            """)
            hist_agg = db.fetchone("""
                SELECT
                    COUNT(*) AS cnt,
                    COUNT(file_bytes) AS snap_cnt,
                    COALESCE(SUM(OCTET_LENGTH(file_bytes)), 0) AS excel_bytes,
                    COALESCE(SUM(OCTET_LENGTH(rows_gzip)), 0) AS rows_bytes
                FROM do_report_history
            """)
        else:
            db_path = Path(os.environ.get("SQLITE_PATH", str(BASE_DIR / "local_do_hub.db")))
            db_size_bytes = db_path.stat().st_size if db_path.is_file() else 0
            plan["pgVersion"] = f"SQLite {sqlite3.sqlite_version}"
            active_connections = 1
            max_connections = 1
            plan["limits"]["maxConnections"] = 1
            cache_hit_ratio = 100.0
            for tname, label in TABLE_FRIENDLY_LABELS.items():
                cnt_row = db.fetchone(f"SELECT COUNT(*) AS cnt FROM {tname}")
                tables_out.append({
                    "name": tname,
                    "label": label,
                    "rowCount": int(cnt_row["cnt"] or 0) if cnt_row else 0,
                    "tableBytes": 0,
                    "indexBytes": 0,
                    "totalBytes": 0,
                    "pctOfDb": 0.0,
                })
            rep_agg = db.fetchone("""
                SELECT
                    COUNT(*) AS cnt,
                    COALESCE(SUM(LENGTH(file_bytes)), 0) AS excel_bytes,
                    COALESCE(SUM(LENGTH(rows_gzip)), 0) AS rows_bytes,
                    COALESCE(SUM(sku_count), 0) AS skus
                FROM do_reports
            """)
            hist_agg = db.fetchone("""
                SELECT
                    COUNT(*) AS cnt,
                    COUNT(file_bytes) AS snap_cnt,
                    COALESCE(SUM(LENGTH(file_bytes)), 0) AS excel_bytes,
                    COALESCE(SUM(LENGTH(rows_gzip)), 0) AS rows_bytes
                FROM do_report_history
            """)

        if rep_agg:
            excel_archive["activeReportsCount"] = int(rep_agg["cnt"] or 0)
            excel_archive["activeExcelBytes"] = int(rep_agg["excel_bytes"] or 0)
            excel_archive["activeRowsGzipBytes"] = int(rep_agg["rows_bytes"] or 0)
            excel_archive["activeSkusTotal"] = int(rep_agg["skus"] or 0)
        if hist_agg:
            excel_archive["historyEntriesCount"] = int(hist_agg["cnt"] or 0)
            excel_archive["historySnapshotsCount"] = int(hist_agg["snap_cnt"] or 0)
            excel_archive["historyExcelBytes"] = int(hist_agg["excel_bytes"] or 0)
            excel_archive["historyRowsGzipBytes"] = int(hist_agg["rows_bytes"] or 0)
        excel_archive["totalArchiveBytes"] = (
            excel_archive["activeExcelBytes"]
            + excel_archive["activeRowsGzipBytes"]
            + excel_archive["historyExcelBytes"]
            + excel_archive["historyRowsGzipBytes"]
        )

    # Optional live Neon Platform API enrichment (compute CU-hrs, egress, branches, logical size)
    neon_api_key = os.environ.get("NEON_API_KEY", "").strip()
    neon_project_id = os.environ.get("NEON_PROJECT_ID", "").strip()
    neon_api_connected = False
    neon_api_error = None
    logical_size_bytes = None
    compute_cu_hours = None
    active_time_seconds = None
    network_transfer_bytes = None
    written_data_bytes = None
    branches_count = None
    branches_list = []
    compute_last_active_at = None

    if neon_api_key:
        try:
            proj_id = neon_project_id
            if not proj_id:
                projs = _neon_api_get("/projects?limit=1", neon_api_key).get("projects") or []
                if projs:
                    proj_id = projs[0].get("id", "")
            if proj_id:
                proj_resp = _neon_api_get(f"/projects/{proj_id}", neon_api_key)
                proj = proj_resp.get("project") or proj_resp
                br_resp = _neon_api_get(f"/projects/{proj_id}/branches", neon_api_key)
                raw_branches = br_resp.get("branches") or []

                neon_api_connected = True
                owner = proj.get("owner") or {}
                sub_type = owner.get("subscription_type") or plan["subscriptionType"]
                plan["subscriptionType"] = sub_type
                plan["name"] = NEON_PLAN_LABELS.get(sub_type, f"Neon ({sub_type})")
                plan["projectName"] = proj.get("name") or plan["projectName"]
                reg_id = proj.get("region_id") or ""
                if reg_id:
                    short_reg = reg_id.replace("aws-", "")
                    plan["region"] = NEON_REGION_LABELS.get(short_reg, reg_id)

                ep = proj.get("default_endpoint_settings") or {}
                if ep.get("autoscaling_limit_min_cu") is not None:
                    plan["autoscalingMinCu"] = float(ep["autoscaling_limit_min_cu"])
                if ep.get("autoscaling_limit_max_cu") is not None:
                    plan["autoscalingMaxCu"] = float(ep["autoscaling_limit_max_cu"])
                suspend_sec = int(ep.get("suspend_timeout_seconds") or 0)
                plan["scaleToZeroMinutes"] = 5 if suspend_sec == 0 else round(suspend_sec / 60.0, 1)

                if proj.get("history_retention_seconds"):
                    plan["historyRetentionHours"] = round(int(proj["history_retention_seconds"]) / 3600.0, 1)
                if proj.get("consumption_period_end"):
                    plan["quotaResetAt"] = proj["consumption_period_end"]
                if proj.get("consumption_period_start"):
                    plan["consumptionPeriodStart"] = proj["consumption_period_start"]
                if proj.get("branch_logical_size_limit_bytes"):
                    plan["limits"]["storageBytes"] = int(proj["branch_logical_size_limit_bytes"])
                if owner.get("branches_limit"):
                    plan["limits"]["branches"] = int(owner["branches_limit"])

                compute_cu_hours = round(float(proj.get("compute_time_seconds") or 0) / 3600.0, 4)
                active_time_seconds = int(proj.get("active_time_seconds") or 0)
                network_transfer_bytes = int(proj.get("data_transfer_bytes") or 0)
                written_data_bytes = int(proj.get("written_data_bytes") or 0)
                compute_last_active_at = proj.get("compute_last_active_at")

                branches_count = len(raw_branches)
                total_branch_logical = 0
                for b in raw_branches:
                    b_size = int(b.get("logical_size") or 0)
                    total_branch_logical += b_size
                    branches_list.append({
                        "name": b.get("name") or b.get("id") or "branch",
                        "primary": bool(b.get("primary") or b.get("default")),
                        "state": b.get("current_state") or "ready",
                        "logicalSizeBytes": b_size,
                        "pgVersion": b.get("pg_version"),
                        "updatedAt": b.get("updated_at"),
                    })
                logical_size_bytes = total_branch_logical
        except urllib.error.HTTPError as exc:
            neon_api_error = f"Neon API HTTP {exc.code}"
        except Exception:
            neon_api_error = "Neon API temporarily unreachable"

    storage_limit = int(plan["limits"]["storageBytes"] or 1)
    effective_storage = logical_size_bytes if logical_size_bytes is not None else db_size_bytes
    storage_remaining = max(0, storage_limit - effective_storage)
    storage_pct = round((effective_storage / storage_limit) * 100.0, 2)

    # Estimate remaining uploads using real average snapshot size (or 600 KB default)
    snap_count = excel_archive["historySnapshotsCount"]
    if snap_count > 0:
        avg_upload_bytes = max(
            100 * 1024,
            (excel_archive["historyExcelBytes"] + excel_archive["historyRowsGzipBytes"]) // snap_count,
        )
    else:
        avg_upload_bytes = 600 * 1024
    excel_archive["estimatedRemainingUploads"] = int(storage_remaining // avg_upload_bytes)

    cu_limit = float(plan["limits"]["computeCuHours"] or 100.0)
    net_limit = int(plan["limits"]["networkTransferBytes"] or 1)
    br_limit = int(plan["limits"]["branches"] or 10)

    return jsonify({
        "status": {
            "databaseKind": db_kind,
            "neonApiConnected": neon_api_connected,
            "neonApiError": neon_api_error,
            "checkedAt": utc_iso(),
        },
        "plan": plan,
        "usage": {
            "dbSizeBytes": db_size_bytes,
            "logicalSizeBytes": logical_size_bytes,
            "effectiveStorageBytes": effective_storage,
            "storageRemainingBytes": storage_remaining,
            "storagePct": storage_pct,
            "computeCuHours": compute_cu_hours,
            "computePct": round((compute_cu_hours / cu_limit) * 100.0, 2) if compute_cu_hours is not None else None,
            "activeTimeSeconds": active_time_seconds,
            "networkTransferBytes": network_transfer_bytes,
            "networkTransferPct": round((network_transfer_bytes / net_limit) * 100.0, 2) if network_transfer_bytes is not None else None,
            "writtenDataBytes": written_data_bytes,
            "branchesCount": branches_count,
            "branchesPct": round((branches_count / br_limit) * 100.0, 2) if branches_count is not None else None,
            "branches": branches_list,
            "activeConnections": active_connections,
            "connectionsPct": round((active_connections / max_connections) * 100.0, 2) if max_connections > 0 else 0.0,
            "cacheHitRatio": cache_hit_ratio,
            "xactCommit": xact_commit,
            "computeLastActiveAt": compute_last_active_at,
        },
        "excelArchive": excel_archive,
        "tables": tables_out,
    })


# ---------------------------------------------------------------------------
# Visitor Tracking & Insights API
# ---------------------------------------------------------------------------
@app.post("/api/track")
def api_track_event():
    data = request.get_json(silent=True) or {}
    event_type = str(data.get("eventType", "page_view")).strip().lower()
    if event_type not in ("page_view", "view_change", "export", "compare"):
        return jsonify({"ok": True})
    view_name = str(data.get("viewName", "")).strip()
    meta = data.get("meta") if isinstance(data.get("meta"), dict) else {}
    log_visitor_event(event_type, view_name, meta)
    return jsonify({"ok": True})


@app.get("/api/admin/insights")
@require_roles("super_admin", "admin")
def api_admin_insights():
    try:
        days = int(request.args.get("days", "30"))
    except ValueError:
        days = 30
    days = max(1, min(days, 365))
    since = utc_now() - timedelta(days=days)
    since_iso = utc_iso(since)

    with DBConnection() as db:
        events = db.fetchall(
            """
            SELECT id, user_id, user_email, user_role, event_type, view_name,
                   ip_address, browser, os_name, device_type, meta_json, created_at
            FROM visitor_events
            WHERE created_at >= %s
            ORDER BY created_at DESC
            LIMIT 5000
            """,
            (since_iso,),
        )

    total_events = len(events)
    page_views = 0
    uploads = 0
    downloads = 0
    exports = 0
    compares = 0
    unique_visitors = set()
    active_users = set()

    daily_map = {}
    view_counts = {}
    browser_counts = {}
    device_counts = {}
    user_stats = {}

    for ev in events:
        et = ev["event_type"]
        email = ev["user_email"] or "guest"
        ip = ev["ip_address"] or "unknown"
        unique_visitors.add(email if email != "guest" else f"ip:{ip}")
        if email != "guest":
            active_users.add(email)

        if et in ("page_view", "view_change"):
            page_views += 1
        elif et == "upload":
            uploads += 1
        elif et == "download":
            downloads += 1
        elif et == "export":
            exports += 1
        elif et == "compare":
            compares += 1

        ts = ev["created_at"].isoformat() if hasattr(ev["created_at"], "isoformat") else str(ev["created_at"])
        day = ts[:10]
        if day not in daily_map:
            daily_map[day] = {"date": day, "visits": 0, "actions": 0, "uniques": set()}
        if et in ("page_view", "view_change", "login"):
            daily_map[day]["visits"] += 1
        else:
            daily_map[day]["actions"] += 1
        daily_map[day]["uniques"].add(email if email != "guest" else f"ip:{ip}")

        if ev["view_name"]:
            view_counts[ev["view_name"]] = view_counts.get(ev["view_name"], 0) + 1
        if ev["browser"]:
            browser_counts[ev["browser"]] = browser_counts.get(ev["browser"], 0) + 1
        if ev["device_type"]:
            device_counts[ev["device_type"]] = device_counts.get(ev["device_type"], 0) + 1

        if email != "guest":
            us = user_stats.get(email)
            if not us:
                us = {
                    "email": email,
                    "role": ev["user_role"],
                    "events": 0,
                    "uploads": 0,
                    "downloads": 0,
                    "exports": 0,
                    "lastSeen": ts,
                }
                user_stats[email] = us
            us["events"] += 1
            if et == "upload":
                us["uploads"] += 1
            elif et == "download":
                us["downloads"] += 1
            elif et == "export":
                us["exports"] += 1
            if ts > us["lastSeen"]:
                us["lastSeen"] = ts

    # Fill continuous days for clean chart
    daily_series = []
    for offset in range(min(days, 30) - 1, -1, -1):
        d_str = (utc_now() - timedelta(days=offset)).strftime("%Y-%m-%d")
        bucket = daily_map.get(d_str)
        daily_series.append({
            "date": d_str,
            "visits": bucket["visits"] if bucket else 0,
            "actions": bucket["actions"] if bucket else 0,
            "uniqueVisitors": len(bucket["uniques"]) if bucket else 0,
        })

    recent_logs = []
    for ev in events[:100]:
        ts = ev["created_at"].isoformat() if hasattr(ev["created_at"], "isoformat") else str(ev["created_at"])
        recent_logs.append({
            "id": ev["id"],
            "email": ev["user_email"] or "guest",
            "role": ev["user_role"] or "guest",
            "eventType": ev["event_type"],
            "viewName": ev["view_name"] or "",
            "ip": ev["ip_address"] or "",
            "browser": ev["browser"] or "",
            "os": ev["os_name"] or "",
            "device": ev["device_type"] or "",
            "meta": ev["meta_json"] or "{}",
            "createdAt": ts,
        })

    return jsonify({
        "days": days,
        "summary": {
            "totalEvents": total_events,
            "pageViews": page_views,
            "uniqueVisitors": len(unique_visitors),
            "activeUsers": len(active_users),
            "uploads": uploads,
            "downloads": downloads,
            "exports": exports,
            "compares": compares,
        },
        "daily": daily_series,
        "topViews": sorted(
            [{"name": k, "count": v} for k, v in view_counts.items()],
            key=lambda x: x["count"],
            reverse=True,
        )[:10],
        "browsers": sorted(
            [{"name": k, "count": v} for k, v in browser_counts.items()],
            key=lambda x: x["count"],
            reverse=True,
        ),
        "devices": sorted(
            [{"name": k, "count": v} for k, v in device_counts.items()],
            key=lambda x: x["count"],
            reverse=True,
        ),
        "topUsers": sorted(user_stats.values(), key=lambda x: x["events"], reverse=True)[:20],
        "recentLogs": recent_logs,
    })


# ---------------------------------------------------------------------------
# Auth API
# ---------------------------------------------------------------------------
@app.get("/api/auth/me")
def api_me():
    user = get_current_user()
    if not user:
        return jsonify({"authenticated": False, "user": None}), 200
    return jsonify({"authenticated": True, "user": serialize_user(user)})


@app.post("/api/auth/register")
def api_register():
    cms = get_cms_dict()
    if cms.get("allow_registration", "true") != "true":
        return jsonify({"error": "Public registration is currently disabled by an administrator."}), 403

    data = request.get_json(silent=True) or {}
    email = str(data.get("email", "")).strip().lower()
    full_name = str(data.get("fullName", "")).strip()
    password = str(data.get("password", ""))

    if not email or "@" not in email or "." not in email.split("@")[-1]:
        return jsonify({"error": "Please enter a valid email address."}), 400
    if len(full_name) < 2:
        return jsonify({"error": "Please enter your full name."}), 400
    if len(password) < 6:
        return jsonify({"error": "Password must be at least 6 characters long."}), 400

    default_role = cms.get("default_signup_role", "analyst")
    if default_role not in ("analyst", "viewer"):
        default_role = "analyst"

    with DBConnection() as db:
        if db.fetchone("SELECT id FROM users WHERE email = %s", (email,)):
            return jsonify({"error": "An account with this email already exists. Please sign in instead."}), 409

        db.execute(
            """
            INSERT INTO users (email, full_name, password_hash, role, is_active, created_at)
            VALUES (%s, %s, %s, %s, %s, %s)
            """,
            (email, full_name, hash_password(password), default_role, True if db.is_pg else 1, utc_iso()),
        )
        user = db.fetchone("SELECT * FROM users WHERE email = %s", (email,))

    log_visitor_event("register", "auth", {"role": default_role}, user=user)
    return create_session_response(user, {"user": serialize_user(user)}, status_code=201)


@app.post("/api/auth/login")
def api_login():
    data = request.get_json(silent=True) or {}
    email = str(data.get("email", "")).strip().lower()
    password = str(data.get("password", ""))

    if not email or not password:
        return jsonify({"error": "Email and password are required."}), 400

    with DBConnection() as db:
        user = db.fetchone("SELECT * FROM users WHERE email = %s", (email,))

    if not user or not verify_password(password, user["password_hash"]):
        return jsonify({"error": "Invalid email or password."}), 401
    if not user["is_active"]:
        return jsonify({"error": "This account has been disabled by an administrator."}), 403

    log_visitor_event("login", "auth", {}, user=user)
    return create_session_response(user, {"user": serialize_user(user)})


@app.post("/api/auth/logout")
def api_logout():
    token = request.cookies.get(SESSION_COOKIE_NAME)
    if token:
        with DBConnection() as db:
            db.execute("DELETE FROM sessions WHERE token_hash = %s", (hash_token(token),))
    resp = make_response(jsonify({"ok": True}))
    resp.delete_cookie(SESSION_COOKIE_NAME, path="/")
    return resp


@app.post("/api/auth/change-password")
@require_auth
def api_change_password():
    user = get_current_user()
    data = request.get_json(silent=True) or {}
    current_pw = str(data.get("currentPassword", ""))
    new_pw = str(data.get("newPassword", ""))

    if not verify_password(current_pw, user["password_hash"]):
        return jsonify({"error": "Current password is incorrect."}), 400
    if len(new_pw) < 6:
        return jsonify({"error": "New password must be at least 6 characters long."}), 400

    with DBConnection() as db:
        db.execute("UPDATE users SET password_hash = %s WHERE id = %s", (hash_password(new_pw), user["id"]))
    return jsonify({"ok": True})


# ---------------------------------------------------------------------------
# Retained DO Excel Reports & Version History API
# ---------------------------------------------------------------------------
@app.get("/api/reports")
@require_auth
def api_list_reports():
    with DBConnection() as db:
        rows = db.fetchall("""
            SELECT id, unit_name, file_name, file_size, file_hash, sheet_name, report_date,
                   is_aggregate, sku_count, neg_count,
                   total_do, total_do_qty, total_sr, total_sr_qty,
                   total_dc, total_dc_qty, net_do, net_qty, net_disc,
                   uploaded_by, uploaded_by_email, uploaded_at
            FROM do_reports
            ORDER BY is_aggregate DESC, unit_name ASC, uploaded_at DESC
        """)
    return jsonify({"reports": [serialize_report_meta(r) for r in rows]})


@app.get("/api/reports/all-data")
@require_auth
def api_all_reports_data():
    with DBConnection() as db:
        rows = db.fetchall("""
            SELECT id, unit_name, file_name, file_size, file_hash, sheet_name, report_date,
                   is_aggregate, sku_count, neg_count,
                   total_do, total_do_qty, total_sr, total_sr_qty,
                   total_dc, total_dc_qty, net_do, net_qty, net_disc,
                   rows_gzip, uploaded_by, uploaded_by_email, uploaded_at
            FROM do_reports
            ORDER BY is_aggregate DESC, unit_name ASC, uploaded_at DESC
        """)
    reports = []
    for r in rows:
        item = serialize_report_meta(r)
        item["rows"] = normalize_rows_groups(json.loads(gzip.decompress(bytes(r["rows_gzip"])).decode("utf-8")))
        reports.append(item)

    payload = json.dumps({"reports": reports}).encode("utf-8")
    if "gzip" in request.headers.get("Accept-Encoding", ""):
        return Response(
            gzip.compress(payload, compresslevel=6),
            content_type="application/json; charset=utf-8",
            headers={"Content-Encoding": "gzip"},
        )
    return Response(payload, content_type="application/json; charset=utf-8")


@app.post("/api/reports")
@require_roles("super_admin", "admin", "analyst")
def api_upload_report():
    user = get_current_user()
    file_storage = request.files.get("file")
    meta_raw = request.form.get("meta", "")
    rows_file = request.files.get("rowsFile")
    rows_raw = request.form.get("rows", "")
    notes = str(request.form.get("notes", "")).strip()[:500]

    if not file_storage or not file_storage.filename:
        return jsonify({"error": "Excel file is required."}), 400
    if not meta_raw or (not rows_raw and not rows_file):
        return jsonify({"error": "Parsed report metadata and rows are required."}), 400

    try:
        meta = json.loads(meta_raw)
        if rows_file:
            raw_bytes = rows_file.read()
            if raw_bytes[:2] == b"\x1f\x8b":
                raw_bytes = gzip.decompress(raw_bytes)
            rows = json.loads(raw_bytes.decode("utf-8"))
        else:
            rows = json.loads(rows_raw)
        if not isinstance(rows, list) or len(rows) == 0:
            return jsonify({"error": "Report contains no valid item rows."}), 400
        rows = normalize_rows_groups(rows)
    except Exception:
        return jsonify({"error": "Invalid report JSON payload."}), 400

    file_bytes = file_storage.read()
    if not file_bytes:
        return jsonify({"error": "Uploaded file is empty."}), 400

    file_name = os.path.basename(file_storage.filename).strip()
    unit_name = str(meta.get("name", file_name)).strip() or file_name
    sheet_name = str(meta.get("sheetName", "")).strip()
    report_date = str(meta.get("reportDate", "")).strip()
    is_aggregate = bool(meta.get("isAggregate", False))

    total_do = sum(float(r.get("TOTAL_DO") or 0) for r in rows)
    total_do_qty = sum(float(r.get("TOTAL_DO_QTY") or 0) for r in rows)
    total_sr = sum(float(r.get("TOTAL_SR") or 0) for r in rows)
    total_sr_qty = sum(float(r.get("TOTAL_SR_QTY") or 0) for r in rows)
    total_dc = sum(float(r.get("TOTAL_DC") or 0) for r in rows)
    total_dc_qty = sum(float(r.get("TOTAL_DC_QTY") or 0) for r in rows)
    net_do = sum(float(r.get("NET_DO") or 0) for r in rows)
    net_qty = sum(float(r.get("NET_QTY") or 0) for r in rows)
    net_disc = sum(float(r.get("NET_DISC") or 0) for r in rows)
    neg_count = sum(1 for r in rows if float(r.get("NET_DO") or 0) < 0)

    rows_gz = gzip.compress(json.dumps(rows, separators=(",", ":")).encode("utf-8"), compresslevel=6)
    file_hash = hashlib.sha256(file_bytes).hexdigest()

    with DBConnection() as db:
        dup_by_name = db.fetchone(
            "SELECT id, file_name, unit_name, report_date FROM do_reports WHERE LOWER(file_name) = LOWER(%s)",
            (file_name,),
        )
        if dup_by_name:
            return jsonify({
                "error": f"Duplicate file skipped: '{dup_by_name['file_name']}' is already uploaded.",
                "duplicate": True,
                "reason": "filename",
                "existingFileName": dup_by_name["file_name"],
                "existingUnit": dup_by_name["unit_name"],
                "existingDate": dup_by_name["report_date"],
            }), 409

        dup_by_hash = db.fetchone(
            "SELECT id, file_name, unit_name, report_date FROM do_reports WHERE file_hash = %s AND file_hash <> ''",
            (file_hash,),
        )
        if dup_by_hash:
            return jsonify({
                "error": f"Duplicate file content skipped: identical to '{dup_by_hash['file_name']}'.",
                "duplicate": True,
                "reason": "content",
                "existingFileName": dup_by_hash["file_name"],
                "existingUnit": dup_by_hash["unit_name"],
                "existingDate": dup_by_hash["report_date"],
            }), 409

        max_ver_row = db.fetchone(
            "SELECT COALESCE(MAX(version_num), 0) AS mv FROM do_report_history WHERE unit_name = %s",
            (unit_name,),
        )
        next_ver = int(max_ver_row["mv"] or 0) + 1
        agg_val = is_aggregate if db.is_pg else (1 if is_aggregate else 0)
        now_val = utc_iso()

        db.execute(
            """
            INSERT INTO do_reports (
                unit_name, file_name, file_size, file_hash, sheet_name, report_date,
                is_aggregate, sku_count, neg_count,
                total_do, total_do_qty, total_sr, total_sr_qty,
                total_dc, total_dc_qty, net_do, net_qty, net_disc,
                file_bytes, rows_gzip, uploaded_by, uploaded_by_email, uploaded_at
            ) VALUES (
                %s, %s, %s, %s, %s, %s,
                %s, %s, %s,
                %s, %s, %s, %s,
                %s, %s, %s, %s, %s,
                %s, %s, %s, %s, %s
            )
            """,
            (
                unit_name, file_name, len(file_bytes), file_hash, sheet_name, report_date,
                agg_val, len(rows), neg_count,
                total_do, total_do_qty, total_sr, total_sr_qty,
                total_dc, total_dc_qty, net_do, net_qty, net_disc,
                file_bytes, rows_gz, user["id"], user["email"], now_val,
            ),
        )
        saved_row = db.fetchone("SELECT id FROM do_reports WHERE file_name = %s", (file_name,))
        report_id = saved_row["id"]
        action = "uploaded"

        # Always append an immutable snapshot to do_report_history
        db.execute(
            """
            INSERT INTO do_report_history (
                report_id, unit_name, file_name, file_size, sheet_name, report_date,
                is_aggregate, version_num, action, notes, sku_count, neg_count,
                total_do, total_do_qty, total_sr, total_sr_qty,
                total_dc, total_dc_qty, net_do, net_qty, net_disc,
                file_bytes, rows_gzip, uploaded_by, uploaded_by_email, uploaded_at
            ) VALUES (
                %s, %s, %s, %s, %s, %s,
                %s, %s, %s, %s, %s, %s,
                %s, %s, %s, %s,
                %s, %s, %s, %s, %s,
                %s, %s, %s, %s, %s
            )
            """,
            (
                report_id, unit_name, file_name, len(file_bytes), sheet_name, report_date,
                agg_val, next_ver, action, notes, len(rows), neg_count,
                total_do, total_do_qty, total_sr, total_sr_qty,
                total_dc, total_dc_qty, net_do, net_qty, net_disc,
                file_bytes, rows_gz, user["id"], user["email"], now_val,
            ),
        )

        saved = db.fetchone(
            """
            SELECT id, unit_name, file_name, file_size, file_hash, sheet_name, report_date,
                   is_aggregate, sku_count, neg_count,
                   total_do, total_do_qty, total_sr, total_sr_qty,
                   total_dc, total_dc_qty, net_do, net_qty, net_disc,
                   uploaded_by, uploaded_by_email, uploaded_at
            FROM do_reports WHERE id = %s
            """,
            (report_id,),
        )

    log_visitor_event("upload", "files", {"fileName": file_name, "unit": unit_name, "version": next_ver, "action": action}, user=user)
    out = serialize_report_meta(saved)
    out["rows"] = rows
    out["versionNum"] = next_ver
    return jsonify({"action": action, "versionNum": next_ver, "report": out}), 201 if action == "uploaded" else 200


@app.get("/api/reports/<int:report_id>/download")
@require_auth
def api_download_report(report_id: int):
    user = get_current_user()
    with DBConnection() as db:
        row = db.fetchone("SELECT file_name, unit_name, file_bytes FROM do_reports WHERE id = %s", (report_id,))
    if not row:
        return jsonify({"error": "File not found."}), 404
    log_visitor_event("download", "files", {"fileName": row["file_name"], "unit": row["unit_name"]}, user=user)
    fname = row["file_name"].replace('"', "")
    ext = os.path.splitext(fname)[1].lower()
    ctype = (
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        if ext == ".xlsx"
        else "text/csv; charset=utf-8"
        if ext == ".csv"
        else "application/octet-stream"
    )
    return Response(
        bytes(row["file_bytes"]),
        content_type=ctype,
        headers={"Content-Disposition": f'attachment; filename="{fname}"'},
    )


@app.patch("/api/reports/<int:report_id>/date")
@require_roles("super_admin", "admin", "analyst")
def api_update_report_date(report_id: int):
    user = get_current_user()
    data = request.get_json(silent=True) or {}
    new_date = str(data.get("reportDate", "")).strip()[:40]
    with DBConnection() as db:
        report = db.fetchone("SELECT id, file_name, unit_name, uploaded_by FROM do_reports WHERE id = %s", (report_id,))
        if not report:
            return jsonify({"error": "Report not found."}), 404
        if user["role"] not in ("super_admin", "admin") and report["uploaded_by"] != user["id"]:
            return jsonify({"error": "Only administrators or the uploader can edit this report date."}), 403
        db.execute("UPDATE do_reports SET report_date = %s WHERE id = %s", (new_date, report_id))
        db.execute(
            "UPDATE do_report_history SET report_date = %s WHERE report_id = %s AND file_name = %s",
            (new_date, report_id, report["file_name"]),
        )
    return jsonify({"ok": True, "reportDate": new_date})


@app.delete("/api/reports/<int:report_id>")
@require_auth
def api_delete_report(report_id: int):
    user = get_current_user()
    with DBConnection() as db:
        report = db.fetchone("SELECT * FROM do_reports WHERE id = %s", (report_id,))
        if not report:
            return jsonify({"error": "Report not found."}), 404
        if user["role"] not in ("super_admin", "admin") and report["uploaded_by"] != user["id"]:
            return jsonify({"error": "Only administrators or the file uploader can delete this file."}), 403

        max_ver_row = db.fetchone(
            "SELECT COALESCE(MAX(version_num), 0) AS mv FROM do_report_history WHERE unit_name = %s",
            (report["unit_name"],),
        )
        next_ver = int(max_ver_row["mv"] or 0) + 1
        # Record audit entry in history while keeping previous snapshots intact
        db.execute(
            """
            INSERT INTO do_report_history (
                report_id, unit_name, file_name, file_size, sheet_name, report_date,
                is_aggregate, version_num, action, notes, sku_count, neg_count,
                total_do, total_do_qty, total_sr, total_sr_qty,
                total_dc, total_dc_qty, net_do, net_qty, net_disc,
                file_bytes, rows_gzip, uploaded_by, uploaded_by_email, uploaded_at
            ) VALUES (
                %s, %s, %s, %s, %s, %s,
                %s, %s, 'deleted', %s, %s, %s,
                %s, %s, %s, %s,
                %s, %s, %s, %s, %s,
                NULL, NULL, %s, %s, %s
            )
            """,
            (
                report["id"], report["unit_name"], report["file_name"], report["file_size"],
                report["sheet_name"], report["report_date"], report["is_aggregate"],
                next_ver, f"Removed from active dashboard by {user['email']}",
                report["sku_count"], report["neg_count"],
                report["total_do"], report["total_do_qty"], report["total_sr"], report["total_sr_qty"],
                report["total_dc"], report["total_dc_qty"], report["net_do"], report["net_qty"], report["net_disc"],
                user["id"], user["email"], utc_iso(),
            ),
        )
        db.execute("DELETE FROM do_reports WHERE id = %s", (report_id,))
    log_visitor_event("delete", "files", {"fileName": report["file_name"], "unit": report["unit_name"]}, user=user)
    return jsonify({"ok": True})


@app.get("/api/reports/history")
@require_auth
def api_reports_history():
    with DBConnection() as db:
        rows = db.fetchall("""
            SELECT id, report_id, unit_name, file_name, file_size, sheet_name, report_date,
                   is_aggregate, version_num, action, notes, sku_count, neg_count,
                   total_do, total_do_qty, total_sr, total_sr_qty,
                   total_dc, total_dc_qty, net_do, net_qty, net_disc,
                   (rows_gzip IS NOT NULL) AS has_snapshot,
                   uploaded_by, uploaded_by_email, uploaded_at
            FROM do_report_history
            ORDER BY uploaded_at DESC, id DESC
            LIMIT 300
        """)
    return jsonify({"history": [serialize_history_meta(h) for h in rows]})


@app.get("/api/reports/history/<int:history_id>/download")
@require_auth
def api_download_history_file(history_id: int):
    user = get_current_user()
    with DBConnection() as db:
        row = db.fetchone(
            "SELECT file_name, unit_name, version_num, file_bytes FROM do_report_history WHERE id = %s",
            (history_id,),
        )
    if not row or not row["file_bytes"]:
        return jsonify({"error": "Historical file snapshot not available."}), 404
    log_visitor_event(
        "download",
        "file_history",
        {"fileName": row["file_name"], "unit": row["unit_name"], "version": row["version_num"]},
        user=user,
    )
    fname = row["file_name"].replace('"', "")
    ext = os.path.splitext(fname)[1].lower()
    ctype = (
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        if ext == ".xlsx"
        else "text/csv; charset=utf-8"
        if ext == ".csv"
        else "application/octet-stream"
    )
    return Response(
        bytes(row["file_bytes"]),
        content_type=ctype,
        headers={"Content-Disposition": f'attachment; filename="v{row["version_num"]}_{fname}"'},
    )


@app.get("/api/reports/history/<int:history_id>/rows")
@require_auth
def api_history_rows(history_id: int):
    with DBConnection() as db:
        row = db.fetchone(
            """
            SELECT id, report_id, unit_name, file_name, file_size, sheet_name, report_date,
                   is_aggregate, version_num, action, notes, sku_count, neg_count,
                   total_do, total_do_qty, total_sr, total_sr_qty,
                   total_dc, total_dc_qty, net_do, net_qty, net_disc,
                   (rows_gzip IS NOT NULL) AS has_snapshot,
                   rows_gzip, uploaded_by, uploaded_by_email, uploaded_at
            FROM do_report_history
            WHERE id = %s
            """,
            (history_id,),
        )
    if not row or not row["rows_gzip"]:
        return jsonify({"error": "Historical snapshot data not available."}), 404
    meta = serialize_history_meta(row)
    rows = normalize_rows_groups(json.loads(gzip.decompress(bytes(row["rows_gzip"])).decode("utf-8")))
    payload = json.dumps({"snapshot": meta, "rows": rows}).encode("utf-8")
    if "gzip" in request.headers.get("Accept-Encoding", ""):
        return Response(
            gzip.compress(payload, compresslevel=6),
            content_type="application/json; charset=utf-8",
            headers={"Content-Encoding": "gzip"},
        )
    return Response(payload, content_type="application/json; charset=utf-8")


@app.post("/api/reports/history/<int:history_id>/restore")
@require_roles("super_admin", "admin", "analyst")
def api_restore_history(history_id: int):
    user = get_current_user()
    with DBConnection() as db:
        snap = db.fetchone("SELECT * FROM do_report_history WHERE id = %s", (history_id,))
        if not snap or not snap["file_bytes"] or not snap["rows_gzip"]:
            return jsonify({"error": "Cannot restore: snapshot data is unavailable."}), 404

        existing = db.fetchone("SELECT id FROM do_reports WHERE file_name = %s", (snap["file_name"],))
        now_val = utc_iso()
        snap_file_bytes = bytes(snap["file_bytes"])
        snap_hash = hashlib.sha256(snap_file_bytes).hexdigest()
        if existing:
            db.execute(
                """
                UPDATE do_reports
                SET unit_name = %s, file_size = %s, file_hash = %s, sheet_name = %s, report_date = %s,
                    is_aggregate = %s, sku_count = %s, neg_count = %s,
                    total_do = %s, total_do_qty = %s, total_sr = %s, total_sr_qty = %s,
                    total_dc = %s, total_dc_qty = %s, net_do = %s, net_qty = %s, net_disc = %s,
                    file_bytes = %s, rows_gzip = %s, uploaded_by = %s, uploaded_by_email = %s, uploaded_at = %s
                WHERE id = %s
                """,
                (
                    snap["unit_name"], snap["file_size"], snap_hash, snap["sheet_name"], snap["report_date"],
                    snap["is_aggregate"], snap["sku_count"], snap["neg_count"],
                    snap["total_do"], snap["total_do_qty"], snap["total_sr"], snap["total_sr_qty"],
                    snap["total_dc"], snap["total_dc_qty"], snap["net_do"], snap["net_qty"], snap["net_disc"],
                    snap_file_bytes, bytes(snap["rows_gzip"]),
                    user["id"], user["email"], now_val, existing["id"],
                ),
            )
            rep_id = existing["id"]
        else:
            db.execute(
                """
                INSERT INTO do_reports (
                    unit_name, file_name, file_size, file_hash, sheet_name, report_date,
                    is_aggregate, sku_count, neg_count,
                    total_do, total_do_qty, total_sr, total_sr_qty,
                    total_dc, total_dc_qty, net_do, net_qty, net_disc,
                    file_bytes, rows_gzip, uploaded_by, uploaded_by_email, uploaded_at
                ) VALUES (
                    %s, %s, %s, %s, %s, %s,
                    %s, %s, %s,
                    %s, %s, %s, %s,
                    %s, %s, %s, %s, %s,
                    %s, %s, %s, %s, %s
                )
                """,
                (
                    snap["unit_name"], snap["file_name"], snap["file_size"], snap_hash, snap["sheet_name"], snap["report_date"],
                    snap["is_aggregate"], snap["sku_count"], snap["neg_count"],
                    snap["total_do"], snap["total_do_qty"], snap["total_sr"], snap["total_sr_qty"],
                    snap["total_dc"], snap["total_dc_qty"], snap["net_do"], snap["net_qty"], snap["net_disc"],
                    snap_file_bytes, bytes(snap["rows_gzip"]),
                    user["id"], user["email"], now_val,
                ),
            )
            rep_id = db.fetchone("SELECT id FROM do_reports WHERE file_name = %s", (snap["file_name"],))["id"]

        max_ver_row = db.fetchone(
            "SELECT COALESCE(MAX(version_num), 0) AS mv FROM do_report_history WHERE unit_name = %s",
            (snap["unit_name"],),
        )
        next_ver = int(max_ver_row["mv"] or 0) + 1
        db.execute(
            """
            INSERT INTO do_report_history (
                report_id, unit_name, file_name, file_size, sheet_name, report_date,
                is_aggregate, version_num, action, notes, sku_count, neg_count,
                total_do, total_do_qty, total_sr, total_sr_qty,
                total_dc, total_dc_qty, net_do, net_qty, net_disc,
                file_bytes, rows_gzip, uploaded_by, uploaded_by_email, uploaded_at
            ) VALUES (
                %s, %s, %s, %s, %s, %s,
                %s, %s, 'restored', %s, %s, %s,
                %s, %s, %s, %s,
                %s, %s, %s, %s, %s,
                %s, %s, %s, %s, %s
            )
            """,
            (
                rep_id, snap["unit_name"], snap["file_name"], snap["file_size"], snap["sheet_name"], snap["report_date"],
                snap["is_aggregate"], next_ver, f"Restored from v{snap['version_num']} by {user['email']}",
                snap["sku_count"], snap["neg_count"],
                snap["total_do"], snap["total_do_qty"], snap["total_sr"], snap["total_sr_qty"],
                snap["total_dc"], snap["total_dc_qty"], snap["net_do"], snap["net_qty"], snap["net_disc"],
                bytes(snap["file_bytes"]), bytes(snap["rows_gzip"]),
                user["id"], user["email"], now_val,
            ),
        )
    log_visitor_event("restore", "file_history", {"fileName": snap["file_name"], "fromVersion": snap["version_num"]}, user=user)
    return jsonify({"ok": True})


# ---------------------------------------------------------------------------
# Super Admin / Admin User Management API
# ---------------------------------------------------------------------------
@app.get("/api/admin/users")
@require_roles("super_admin", "admin")
def api_admin_list_users():
    with DBConnection() as db:
        users = db.fetchall("""
            SELECT u.id, u.email, u.full_name, u.role, u.is_active, u.created_at, u.last_login_at,
                   COUNT(h.id) AS upload_count
            FROM users u
            LEFT JOIN do_report_history h ON h.uploaded_by = u.id AND h.action IN ('uploaded', 'replaced')
            GROUP BY u.id
            ORDER BY CASE u.role
                WHEN 'super_admin' THEN 1
                WHEN 'admin' THEN 2
                WHEN 'analyst' THEN 3
                ELSE 4
            END, u.created_at ASC
        """)
    return jsonify({"users": [serialize_user(u) for u in users]})


@app.post("/api/admin/users")
@require_roles("super_admin", "admin")
def api_admin_create_user():
    actor = get_current_user()
    data = request.get_json(silent=True) or {}
    email = str(data.get("email", "")).strip().lower()
    full_name = str(data.get("fullName", "")).strip()
    password = str(data.get("password", ""))
    role = str(data.get("role", "analyst")).strip().lower()

    if not email or "@" not in email:
        return jsonify({"error": "Valid email is required."}), 400
    if len(full_name) < 2:
        return jsonify({"error": "Full name is required."}), 400
    if len(password) < 6:
        return jsonify({"error": "Password must be at least 6 characters."}), 400
    if role not in VALID_ROLES:
        return jsonify({"error": "Invalid role."}), 400
    if role == "super_admin" and actor["role"] != "super_admin":
        return jsonify({"error": "Only a Super Admin can assign the super_admin role."}), 403

    with DBConnection() as db:
        if db.fetchone("SELECT id FROM users WHERE email = %s", (email,)):
            return jsonify({"error": "A user with this email already exists."}), 409
        db.execute(
            """
            INSERT INTO users (email, full_name, password_hash, role, is_active, created_at)
            VALUES (%s, %s, %s, %s, %s, %s)
            """,
            (email, full_name, hash_password(password), role, True if db.is_pg else 1, utc_iso()),
        )
        created = db.fetchone("SELECT * FROM users WHERE email = %s", (email,))
    return jsonify({"user": serialize_user(created)}), 201


@app.patch("/api/admin/users/<int:user_id>")
@require_roles("super_admin", "admin")
def api_admin_update_user(user_id: int):
    actor = get_current_user()
    data = request.get_json(silent=True) or {}

    with DBConnection() as db:
        target = db.fetchone("SELECT * FROM users WHERE id = %s", (user_id,))
        if not target:
            return jsonify({"error": "User not found."}), 404

        is_primary_super = target["email"].lower() == SUPER_ADMIN_EMAIL
        if target["role"] == "super_admin" and actor["role"] != "super_admin":
            return jsonify({"error": "Only a Super Admin can modify a Super Admin account."}), 403

        new_role = data.get("role", target["role"])
        new_active = data.get("isActive", bool(target["is_active"]))
        new_name = str(data.get("fullName", target["full_name"])).strip() or target["full_name"]
        new_password = data.get("password")

        if new_role not in VALID_ROLES:
            return jsonify({"error": "Invalid role."}), 400
        if new_role == "super_admin" and actor["role"] != "super_admin":
            return jsonify({"error": "Only a Super Admin can assign the super_admin role."}), 403
        if is_primary_super and (new_role != "super_admin" or not new_active):
            return jsonify({"error": "Primary Super Admin account cannot be demoted or disabled."}), 400
        if target["id"] == actor["id"] and not new_active:
            return jsonify({"error": "You cannot disable your own account."}), 400

        active_val = bool(new_active) if db.is_pg else (1 if new_active else 0)
        if new_password:
            if len(str(new_password)) < 6:
                return jsonify({"error": "Password must be at least 6 characters."}), 400
            db.execute(
                "UPDATE users SET full_name = %s, role = %s, is_active = %s, password_hash = %s WHERE id = %s",
                (new_name, new_role, active_val, hash_password(str(new_password)), user_id),
            )
        else:
            db.execute(
                "UPDATE users SET full_name = %s, role = %s, is_active = %s WHERE id = %s",
                (new_name, new_role, active_val, user_id),
            )

        if not new_active:
            db.execute("DELETE FROM sessions WHERE user_id = %s", (user_id,))

        updated = db.fetchone("SELECT * FROM users WHERE id = %s", (user_id,))
    return jsonify({"user": serialize_user(updated)})


@app.delete("/api/admin/users/<int:user_id>")
@require_roles("super_admin")
def api_admin_delete_user(user_id: int):
    actor = get_current_user()
    with DBConnection() as db:
        target = db.fetchone("SELECT * FROM users WHERE id = %s", (user_id,))
        if not target:
            return jsonify({"error": "User not found."}), 404
        if target["email"].lower() == SUPER_ADMIN_EMAIL or target["id"] == actor["id"]:
            return jsonify({"error": "Cannot delete the primary Super Admin or your own account."}), 400
        db.execute("DELETE FROM users WHERE id = %s", (user_id,))
    return jsonify({"ok": True})


_DB_INITIALIZED = False


def ensure_db_ready():
    global _DB_INITIALIZED
    if _DB_INITIALIZED:
        return
    init_db()
    _DB_INITIALIZED = True


@app.before_request
def _ensure_db_on_request():
    # Skip DB init for static frontend & PWA asset fetches so initial shell loads instantaneously
    if request.path in ("/", "/styles.css", "/app.js", "/manifest.webmanifest", "/sw.js", "/favicon.ico") or request.path.startswith("/icons/"):
        return None
    ensure_db_ready()
    return None


if __name__ == "__main__":
    ensure_db_ready()
    port = int(os.environ.get("PORT", "8080"))
    app.run(host="0.0.0.0", port=port, debug=False)
