from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any, Iterator

from .config import DATA_DIR, DB_PATH

DEFAULT_YT_CHANNELS = [
    ("UCxzC4EngIsMrPmbm6Nxvb-A", "Scott Manley", "Análisis técnico, propulsión y actualidad espacial"),
    ("UC6uKrU_WqJ1R2HMTY3LIx5Q", "Everyday Astronaut", "Cohetes, motores y divulgación profunda"),
    ("UCSUu1lih2RifWkKtDOJdsBA", "NASASpaceflight", "Cobertura diaria de lanzamientos y Starbase"),
    ("UCBNHHEoiSF8pcLgqLKVugOw", "Marcus House", "Resumen semanal de noticias del sector espacial"),
    ("UCIBaDdAbGlFDeS33shmlD0A", "European Space Agency, ESA", "Canal oficial de la Agencia Espacial Europea"),
    ("UCLA_DiR1FfKNvjuUpBHmylQ", "NASA", "Canal oficial de la NASA"),
    ("UCryGec9PdUCLjpJW2mgCuLw", "NASA Jet Propulsion Laboratory", "Misiones planetarias y robótica espacial"),
    ("UCtI0Hodo5o5dUb67FeUjDeA", "SpaceX", "Lanzamientos y actualizaciones oficiales de SpaceX"),
    ("UCy6Q9UCG7Wa-N7nht2BFrHA", "CSI Starbase", "Ingeniería forense de Starbase y Starship"),
    ("UCogrSQkBJn1KF0N9I4oM7eQ", "Fraser Cain", "Astronomía, exploración y entrevistas técnicas"),
    ("UCurxSOUxQszWp-5juh48wmg", "Frontera Espacial", "Actualidad aeroespacial en español"),
    ("UCch5At0S1Q-qqCM3iilFI5w", "Control de Misión", "Divulgación y noticias espaciales en español"),
    ("UCuCeO7D60_urvIFmaax22NQ", "CDM Extra", "Noticias rápidas y actualidad espacial (Control de Misión)"),
    ("UC65IX-jCCdgZcpklAguFFJA", "CdeCiencia News", "Noticias de ciencia y espacio en español"),
    ("UC-2A6Z4k5-AJBLO_wDA-ZUg", "Astrum Español", "Astronomía, sistema solar y exploración espacial en español"),
    ("UC8zqCEvaRwHcfz3IhjhMMxQ", "NASA en Español", "Canal oficial de la NASA en español"),
]

DEFAULT_KEYWORDS = [
    "SpaceX Starship",
    "ESA Ariane 6",
    "NASA Artemis Lunar Gateway",
    "ECLSS spacecraft life support",
    "Rocket Lab Neutron",
    "Blue Origin New Glenn",
]

DEFAULT_PRESS_FEEDS = [
    ("SpaceNews", "https://spacenews.com/feed/"),
    ("European Spaceflight", "https://europeanspaceflight.com/feed/"),
    ("Ars Technica Space", "https://arstechnica.com/space/feed/"),
    ("NASASpaceflight", "https://www.nasaspaceflight.com/feed/"),
]

DEFAULT_TOPIC = "Sector Aeroespacial"


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


@contextmanager
def get_conn() -> Iterator[sqlite3.Connection]:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init_db() -> None:
    with get_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS channels (
                channel_id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                notes TEXT DEFAULT '',
                enabled INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS keywords (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                phrase TEXT NOT NULL UNIQUE,
                enabled INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS press_feeds (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                url TEXT NOT NULL UNIQUE,
                enabled INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS blocked_channels (
                channel_id TEXT PRIMARY KEY,
                channel_name TEXT NOT NULL,
                reason TEXT DEFAULT '',
                blocked_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS app_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS press_articles (
                url TEXT PRIMARY KEY,
                source TEXT NOT NULL,
                title TEXT NOT NULL,
                summary TEXT DEFAULT '',
                published_at TEXT NOT NULL,
                fetched_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS videos (
                video_id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                url TEXT NOT NULL,
                channel_id TEXT NOT NULL,
                channel_name TEXT NOT NULL,
                published_at TEXT NOT NULL,
                thumbnail_url TEXT NOT NULL,
                description TEXT DEFAULT '',
                source_type TEXT NOT NULL,
                matched_keyword TEXT DEFAULT '',
                duration_seconds INTEGER,
                view_count INTEGER,
                embeddable INTEGER NOT NULL DEFAULT 1,
                is_verified INTEGER NOT NULL DEFAULT 1,
                is_short INTEGER NOT NULL DEFAULT 0,
                rigor_score INTEGER NOT NULL DEFAULT 5,
                rigor_reason TEXT DEFAULT '',
                is_featured INTEGER NOT NULL DEFAULT 0,
                is_discarded INTEGER NOT NULL DEFAULT 0,
                discard_reason TEXT DEFAULT '',
                ai_summary TEXT DEFAULT '',
                tags_json TEXT NOT NULL DEFAULT '[]',
                story_group TEXT DEFAULT '',
                related_press_title TEXT DEFAULT '',
                related_press_url TEXT DEFAULT '',
                curated_by TEXT DEFAULT 'local',
                last_seen_run_id INTEGER,
                updated_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_videos_published ON videos(published_at DESC);
            CREATE INDEX IF NOT EXISTS idx_videos_featured ON videos(is_featured, rigor_score DESC);
            CREATE INDEX IF NOT EXISTS idx_videos_channel ON videos(channel_id);

            CREATE TABLE IF NOT EXISTS refresh_runs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                trigger_type TEXT NOT NULL,
                status TEXT NOT NULL,
                started_at TEXT NOT NULL,
                finished_at TEXT,
                candidates_found INTEGER DEFAULT 0,
                verified_count INTEGER DEFAULT 0,
                featured_count INTEGER DEFAULT 0,
                press_count INTEGER DEFAULT 0,
                curator_mode TEXT DEFAULT '',
                error_message TEXT DEFAULT ''
            );
            """
        )

        # Lightweight schema migration for existing SQLite databases
        cols = {r["name"] for r in conn.execute("PRAGMA table_info(videos)").fetchall()}
        if "rigor_reason" not in cols:
            conn.execute("ALTER TABLE videos ADD COLUMN rigor_reason TEXT DEFAULT ''")

        # Seed defaults only on first initialization
        seeded = conn.execute("SELECT value FROM app_meta WHERE key = 'seeded_v1'").fetchone()
        if not seeded:
            now = utc_now_iso()
            conn.executemany(
                "INSERT OR IGNORE INTO channels (channel_id, name, notes, enabled, created_at) VALUES (?, ?, ?, 1, ?)",
                [(cid, name, notes, now) for cid, name, notes in DEFAULT_YT_CHANNELS],
            )
            conn.executemany(
                "INSERT OR IGNORE INTO keywords (phrase, enabled, created_at) VALUES (?, 1, ?)",
                [(kw, now) for kw in DEFAULT_KEYWORDS],
            )
            conn.executemany(
                "INSERT OR IGNORE INTO press_feeds (name, url, enabled, created_at) VALUES (?, ?, 1, ?)",
                [(name, url, now) for name, url in DEFAULT_PRESS_FEEDS],
            )
            conn.execute(
                "INSERT OR REPLACE INTO app_meta (key, value) VALUES ('topic_name', ?)",
                (DEFAULT_TOPIC,),
            )
            conn.execute(
                "INSERT OR REPLACE INTO app_meta (key, value) VALUES ('seeded_v1', '1')"
            )


def get_meta(key: str, default: str = "") -> str:
    with get_conn() as conn:
        row = conn.execute("SELECT value FROM app_meta WHERE key = ?", (key,)).fetchone()
        return row["value"] if row else default


def set_meta(key: str, value: str) -> None:
    with get_conn() as conn:
        conn.execute("INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)", (key, value))


def list_channels(only_enabled: bool = False) -> list[dict[str, Any]]:
    with get_conn() as conn:
        q = "SELECT * FROM channels"
        if only_enabled:
            q += " WHERE enabled = 1"
        q += " ORDER BY name COLLATE NOCASE ASC"
        return [dict(r) for r in conn.execute(q).fetchall()]


def upsert_channel(channel_id: str, name: str, notes: str = "") -> None:
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO channels (channel_id, name, notes, enabled, created_at)
            VALUES (?, ?, ?, 1, ?)
            ON CONFLICT(channel_id) DO UPDATE SET name = excluded.name, notes = excluded.notes, enabled = 1
            """,
            (channel_id, name, notes, utc_now_iso()),
        )


def delete_channel(channel_id: str) -> None:
    with get_conn() as conn:
        conn.execute("DELETE FROM channels WHERE channel_id = ?", (channel_id,))


def list_keywords(only_enabled: bool = False) -> list[dict[str, Any]]:
    with get_conn() as conn:
        q = "SELECT * FROM keywords"
        if only_enabled:
            q += " WHERE enabled = 1"
        q += " ORDER BY id ASC"
        return [dict(r) for r in conn.execute(q).fetchall()]


def add_keyword(phrase: str) -> dict[str, Any]:
    clean = " ".join(phrase.strip().split())
    if not clean:
        raise ValueError("La palabra clave no puede estar vacía.")
    with get_conn() as conn:
        conn.execute(
            "INSERT OR IGNORE INTO keywords (phrase, enabled, created_at) VALUES (?, 1, ?)",
            (clean, utc_now_iso()),
        )
        row = conn.execute("SELECT * FROM keywords WHERE phrase = ?", (clean,)).fetchone()
        return dict(row)


def delete_keyword(keyword_id: int) -> None:
    with get_conn() as conn:
        conn.execute("DELETE FROM keywords WHERE id = ?", (keyword_id,))


def list_press_feeds(only_enabled: bool = False) -> list[dict[str, Any]]:
    with get_conn() as conn:
        q = "SELECT * FROM press_feeds"
        if only_enabled:
            q += " WHERE enabled = 1"
        q += " ORDER BY name COLLATE NOCASE ASC"
        return [dict(r) for r in conn.execute(q).fetchall()]


def add_press_feed(name: str, url: str) -> dict[str, Any]:
    clean_name = name.strip()
    clean_url = url.strip()
    if not clean_name or not clean_url.startswith(("http://", "https://")):
        raise ValueError("Introduce un nombre válido y una URL RSS http(s).")
    with get_conn() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO press_feeds (name, url, enabled, created_at) VALUES (?, ?, 1, ?)",
            (clean_name, clean_url, utc_now_iso()),
        )
        row = conn.execute("SELECT * FROM press_feeds WHERE url = ?", (clean_url,)).fetchone()
        return dict(row)


def delete_press_feed(feed_id: int) -> None:
    with get_conn() as conn:
        conn.execute("DELETE FROM press_feeds WHERE id = ?", (feed_id,))


def list_blocked_channels() -> list[dict[str, Any]]:
    with get_conn() as conn:
        return [
            dict(r)
            for r in conn.execute("SELECT * FROM blocked_channels ORDER BY blocked_at DESC").fetchall()
        ]


def get_blocked_channel_ids() -> set[str]:
    with get_conn() as conn:
        rows = conn.execute("SELECT channel_id FROM blocked_channels").fetchall()
        return {r["channel_id"] for r in rows}


def block_channel(channel_id: str, channel_name: str, reason: str = "Bloqueado desde portada") -> None:
    with get_conn() as conn:
        conn.execute(
            """
            INSERT OR REPLACE INTO blocked_channels (channel_id, channel_name, reason, blocked_at)
            VALUES (?, ?, ?, ?)
            """,
            (channel_id, channel_name, reason, utc_now_iso()),
        )
        conn.execute("UPDATE channels SET enabled = 0 WHERE channel_id = ?", (channel_id,))
        conn.execute(
            "UPDATE videos SET is_featured = 0, is_discarded = 1, discard_reason = 'Canal bloqueado' WHERE channel_id = ?",
            (channel_id,),
        )


def unblock_channel(channel_id: str) -> None:
    with get_conn() as conn:
        conn.execute("DELETE FROM blocked_channels WHERE channel_id = ?", (channel_id,))
        conn.execute("UPDATE channels SET enabled = 1 WHERE channel_id = ?", (channel_id,))


def create_refresh_run(trigger_type: str) -> int:
    with get_conn() as conn:
        cur = conn.execute(
            "INSERT INTO refresh_runs (trigger_type, status, started_at) VALUES (?, 'running', ?)",
            (trigger_type, utc_now_iso()),
        )
        return int(cur.lastrowid)


def finish_refresh_run(
    run_id: int,
    status: str,
    candidates_found: int = 0,
    verified_count: int = 0,
    featured_count: int = 0,
    press_count: int = 0,
    curator_mode: str = "",
    error_message: str = "",
) -> None:
    with get_conn() as conn:
        conn.execute(
            """
            UPDATE refresh_runs
            SET status = ?, finished_at = ?, candidates_found = ?, verified_count = ?,
                featured_count = ?, press_count = ?, curator_mode = ?, error_message = ?
            WHERE id = ?
            """,
            (
                status,
                utc_now_iso(),
                candidates_found,
                verified_count,
                featured_count,
                press_count,
                curator_mode,
                error_message,
                run_id,
            ),
        )


def get_latest_run() -> dict[str, Any] | None:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM refresh_runs ORDER BY id DESC LIMIT 1").fetchone()
        return dict(row) if row else None


def save_press_articles(articles: list[dict[str, Any]]) -> None:
    now = utc_now_iso()
    with get_conn() as conn:
        for art in articles:
            conn.execute(
                """
                INSERT INTO press_articles (url, source, title, summary, published_at, fetched_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(url) DO UPDATE SET
                    title = excluded.title,
                    summary = excluded.summary,
                    published_at = excluded.published_at,
                    fetched_at = excluded.fetched_at
                """,
                (
                    art["url"],
                    art["source"],
                    art["title"],
                    art.get("summary", ""),
                    art["published_at"],
                    now,
                ),
            )


def get_recent_press_articles(limit: int = 20) -> list[dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM press_articles ORDER BY published_at DESC LIMIT ?",
            (limit,),
        ).fetchall()
        return [dict(r) for r in rows]


def save_curated_videos(run_id: int, videos: list[dict[str, Any]], reset_featured: bool = True) -> None:
    now = utc_now_iso()
    with get_conn() as conn:
        if reset_featured and videos:
            conn.execute("UPDATE videos SET is_featured = 0")

        for v in videos:
            conn.execute(
                """
                INSERT INTO videos (
                    video_id, title, url, channel_id, channel_name, published_at,
                    thumbnail_url, description, source_type, matched_keyword,
                    duration_seconds, view_count, embeddable, is_verified, is_short,
                    rigor_score, rigor_reason, is_featured, is_discarded, discard_reason,
                    ai_summary, tags_json, story_group,
                    related_press_title, related_press_url, curated_by,
                    last_seen_run_id, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(video_id) DO UPDATE SET
                    title = excluded.title,
                    thumbnail_url = excluded.thumbnail_url,
                    description = excluded.description,
                    source_type = excluded.source_type,
                    matched_keyword = CASE WHEN excluded.matched_keyword != '' THEN excluded.matched_keyword ELSE videos.matched_keyword END,
                    duration_seconds = COALESCE(excluded.duration_seconds, videos.duration_seconds),
                    view_count = COALESCE(excluded.view_count, videos.view_count),
                    embeddable = excluded.embeddable,
                    is_verified = excluded.is_verified,
                    is_short = excluded.is_short,
                    rigor_score = excluded.rigor_score,
                    rigor_reason = excluded.rigor_reason,
                    is_featured = excluded.is_featured,
                    is_discarded = excluded.is_discarded,
                    discard_reason = excluded.discard_reason,
                    ai_summary = excluded.ai_summary,
                    tags_json = excluded.tags_json,
                    story_group = excluded.story_group,
                    related_press_title = excluded.related_press_title,
                    related_press_url = excluded.related_press_url,
                    curated_by = excluded.curated_by,
                    last_seen_run_id = excluded.last_seen_run_id,
                    updated_at = excluded.updated_at
                """,
                (
                    v["video_id"],
                    v["title"],
                    v["url"],
                    v["channel_id"],
                    v["channel_name"],
                    v["published_at"],
                    v["thumbnail_url"],
                    v.get("description", ""),
                    v.get("source_type", "rss"),
                    v.get("matched_keyword", ""),
                    v.get("duration_seconds"),
                    v.get("view_count"),
                    1 if v.get("embeddable", True) else 0,
                    1 if v.get("is_verified", True) else 0,
                    1 if v.get("is_short", False) else 0,
                    int(v.get("rigor_score", 6)),
                    v.get("rigor_reason", ""),
                    1 if v.get("is_featured", False) else 0,
                    1 if v.get("is_discarded", False) else 0,
                    v.get("discard_reason", ""),
                    v.get("ai_summary", ""),
                    json.dumps(v.get("tags", []), ensure_ascii=False),
                    v.get("story_group", ""),
                    v.get("related_press_title", ""),
                    v.get("related_press_url", ""),
                    v.get("curated_by", "local"),
                    run_id,
                    now,
                ),
            )


def query_feed_videos(
    view: str = "featured",
    tag: str | None = None,
    search: str | None = None,
    limit: int = 40,
) -> list[dict[str, Any]]:
    with get_conn() as conn:
        blocked = get_blocked_channel_ids()
        clauses = ["is_verified = 1", "is_short = 0", "is_discarded = 0"]
        params: list[Any] = []

        if view == "featured":
            clauses.append("is_featured = 1")
        if search:
            clauses.append("(title LIKE ? OR channel_name LIKE ? OR ai_summary LIKE ? OR tags_json LIKE ?)")
            pattern = f"%{search.strip()}%"
            params.extend([pattern, pattern, pattern, pattern])

        order = "rigor_score DESC, published_at DESC" if view == "featured" else "published_at DESC, rigor_score DESC"
        sql = f"SELECT * FROM videos WHERE {' AND '.join(clauses)} ORDER BY {order} LIMIT ?"
        params.append(limit * 2)
        rows = [dict(r) for r in conn.execute(sql, params).fetchall()]

    result: list[dict[str, Any]] = []
    for r in rows:
        if r["channel_id"] in blocked:
            continue
        try:
            tags = json.loads(r.get("tags_json") or "[]")
        except json.JSONDecodeError:
            tags = []
        r["tags"] = tags
        if tag and tag != "Todas" and tag not in tags:
            continue
        result.append(r)
        if len(result) >= limit:
            break
    return result
