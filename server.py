import gzip
import hashlib
import hmac
import json
import os
import secrets
import sqlite3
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

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 32 * 1024 * 1024  # 32 MB max upload


# ---------------------------------------------------------------------------
# Helpers: Time & Password Hashing (stdlib scrypt — zero extra C deps)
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
                    uploaded_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
                    uploaded_by_email TEXT NOT NULL DEFAULT '',
                    uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
            """)
            db.execute("CREATE INDEX IF NOT EXISTS idx_do_reports_uploaded_by ON do_reports(uploaded_by)")
            db.execute("CREATE INDEX IF NOT EXISTS idx_do_reports_uploaded_at ON do_reports(uploaded_at DESC)")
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
            db.execute("CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id)")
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
                    uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
                    uploaded_by_email TEXT NOT NULL DEFAULT '',
                    uploaded_at TEXT NOT NULL
                )
            """)
            db.execute("CREATE INDEX IF NOT EXISTS idx_do_reports_uploaded_by ON do_reports(uploaded_by)")

        # Seed Super Admin account idempotently (safe under concurrent startup)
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
        user = get_current_user()
        if not user:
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
# Static Frontend Routes (explicit Content-Type avoids Windows mimetypes bug)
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


@app.get("/healthz")
def healthz():
    with DBConnection() as db:
        db.fetchone("SELECT 1 AS ok")
    return jsonify({"ok": True, "database": "postgres" if USE_POSTGRES else "sqlite"})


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

    with DBConnection() as db:
        existing = db.fetchone("SELECT id FROM users WHERE email = %s", (email,))
        if existing:
            return jsonify({"error": "An account with this email already exists. Please sign in instead."}), 409

        db.execute(
            """
            INSERT INTO users (email, full_name, password_hash, role, is_active, created_at)
            VALUES (%s, %s, %s, 'analyst', %s, %s)
            """,
            (email, full_name, hash_password(password), True if db.is_pg else 1, utc_iso()),
        )
        user = db.fetchone("SELECT * FROM users WHERE email = %s", (email,))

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
# Retained DO Excel Reports API
# ---------------------------------------------------------------------------
@app.get("/api/reports")
@require_auth
def api_list_reports():
    with DBConnection() as db:
        rows = db.fetchall("""
            SELECT id, unit_name, file_name, file_size, sheet_name, report_date,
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
            SELECT id, unit_name, file_name, file_size, sheet_name, report_date,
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
        raw_gz = bytes(r["rows_gzip"])
        item["rows"] = json.loads(gzip.decompress(raw_gz).decode("utf-8"))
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
    rows_raw = request.form.get("rows", "")

    if not file_storage or not file_storage.filename:
        return jsonify({"error": "Excel file is required."}), 400
    if not meta_raw or not rows_raw:
        return jsonify({"error": "Parsed report metadata and rows are required."}), 400

    try:
        meta = json.loads(meta_raw)
        rows = json.loads(rows_raw)
        if not isinstance(rows, list) or len(rows) == 0:
            return jsonify({"error": "Report contains no valid item rows."}), 400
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

    # Server-side recomputation of summary totals for integrity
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

    with DBConnection() as db:
        existing = db.fetchone("SELECT id FROM do_reports WHERE file_name = %s", (file_name,))
        agg_val = is_aggregate if db.is_pg else (1 if is_aggregate else 0)
        now_val = utc_iso()
        if existing:
            db.execute(
                """
                UPDATE do_reports
                SET unit_name = %s, file_size = %s, sheet_name = %s, report_date = %s,
                    is_aggregate = %s, sku_count = %s, neg_count = %s,
                    total_do = %s, total_do_qty = %s, total_sr = %s, total_sr_qty = %s,
                    total_dc = %s, total_dc_qty = %s, net_do = %s, net_qty = %s, net_disc = %s,
                    file_bytes = %s, rows_gzip = %s, uploaded_by = %s, uploaded_by_email = %s, uploaded_at = %s
                WHERE id = %s
                """,
                (
                    unit_name, len(file_bytes), sheet_name, report_date,
                    agg_val, len(rows), neg_count,
                    total_do, total_do_qty, total_sr, total_sr_qty,
                    total_dc, total_dc_qty, net_do, net_qty, net_disc,
                    file_bytes, rows_gz, user["id"], user["email"], now_val,
                    existing["id"],
                ),
            )
            saved = db.fetchone(
                """
                SELECT id, unit_name, file_name, file_size, sheet_name, report_date,
                       is_aggregate, sku_count, neg_count,
                       total_do, total_do_qty, total_sr, total_sr_qty,
                       total_dc, total_dc_qty, net_do, net_qty, net_disc,
                       uploaded_by, uploaded_by_email, uploaded_at
                FROM do_reports WHERE id = %s
                """,
                (existing["id"],),
            )
            action = "updated"
        else:
            db.execute(
                """
                INSERT INTO do_reports (
                    unit_name, file_name, file_size, sheet_name, report_date,
                    is_aggregate, sku_count, neg_count,
                    total_do, total_do_qty, total_sr, total_sr_qty,
                    total_dc, total_dc_qty, net_do, net_qty, net_disc,
                    file_bytes, rows_gzip, uploaded_by, uploaded_by_email, uploaded_at
                ) VALUES (
                    %s, %s, %s, %s, %s,
                    %s, %s, %s,
                    %s, %s, %s, %s,
                    %s, %s, %s, %s, %s,
                    %s, %s, %s, %s, %s
                )
                """,
                (
                    unit_name, file_name, len(file_bytes), sheet_name, report_date,
                    agg_val, len(rows), neg_count,
                    total_do, total_do_qty, total_sr, total_sr_qty,
                    total_dc, total_dc_qty, net_do, net_qty, net_disc,
                    file_bytes, rows_gz, user["id"], user["email"], now_val,
                ),
            )
            saved = db.fetchone(
                """
                SELECT id, unit_name, file_name, file_size, sheet_name, report_date,
                       is_aggregate, sku_count, neg_count,
                       total_do, total_do_qty, total_sr, total_sr_qty,
                       total_dc, total_dc_qty, net_do, net_qty, net_disc,
                       uploaded_by, uploaded_by_email, uploaded_at
                FROM do_reports WHERE file_name = %s
                """,
                (file_name,),
            )
            action = "created"

    out = serialize_report_meta(saved)
    out["rows"] = rows
    return jsonify({"action": action, "report": out}), 201 if action == "created" else 200


@app.get("/api/reports/<int:report_id>/download")
@require_auth
def api_download_report(report_id: int):
    with DBConnection() as db:
        row = db.fetchone("SELECT file_name, file_bytes FROM do_reports WHERE id = %s", (report_id,))
    if not row:
        return jsonify({"error": "File not found."}), 404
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


@app.delete("/api/reports/<int:report_id>")
@require_auth
def api_delete_report(report_id: int):
    user = get_current_user()
    with DBConnection() as db:
        report = db.fetchone("SELECT id, uploaded_by FROM do_reports WHERE id = %s", (report_id,))
        if not report:
            return jsonify({"error": "Report not found."}), 404
        if user["role"] not in ("super_admin", "admin") and report["uploaded_by"] != user["id"]:
            return jsonify({"error": "Only administrators or the file uploader can delete this file."}), 403
        db.execute("DELETE FROM do_reports WHERE id = %s", (report_id,))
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
                   COUNT(r.id) AS upload_count
            FROM users u
            LEFT JOIN do_reports r ON r.uploaded_by = u.id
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


# Initialize database tables and seed Super Admin on module load (for gunicorn + local)
init_db()

if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8080"))
    app.run(host="0.0.0.0", port=port, debug=False)
