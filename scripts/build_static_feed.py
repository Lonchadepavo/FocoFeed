"""
Static feed builder for GitHub Actions + GitHub Pages.
Reads config.json + secret env vars (GEMINI_API_KEY, YOUTUBE_API_KEY),
runs the exact same ingestion, verification, and Gemini curation pipeline,
and writes docs/feed.json with zero secrets exposed.
"""
from __future__ import annotations

import asyncio
import json
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

BASE_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BASE_DIR))

from dotenv import load_dotenv

from app.curator import ALLOWED_TAGS, curate_with_gemini
from app.ingest import (
    CHANNEL_ID_RE,
    fetch_press_rss_feeds,
    fetch_youtube_keyword_discovery,
    fetch_youtube_rss_channels,
    resolve_youtube_channel,
)
from app.verifier import verify_and_filter_videos

CONFIG_PATH = BASE_DIR / "config.json"
DOCS_DIR = BASE_DIR / "docs"
FEED_OUT_PATH = DOCS_DIR / "feed.json"
CONFIG_OUT_PATH = DOCS_DIR / "config.json"


def compute_next_scheduled_run(hours: list[int], tz_name: str) -> str:
    try:
        tz = ZoneInfo(tz_name)
    except Exception:
        tz = ZoneInfo("UTC")
    now = datetime.now(tz)
    sorted_hours = sorted(set(h for h in hours if 0 <= int(h) <= 23)) or [8, 20]
    for h in sorted_hours:
        cand = now.replace(hour=h, minute=0, second=0, microsecond=0)
        if cand > now:
            return cand.isoformat()
    tomorrow = now + timedelta(days=1)
    return tomorrow.replace(hour=sorted_hours[0], minute=0, second=0, microsecond=0).isoformat()


async def build_feed() -> dict[str, Any]:
    load_dotenv(BASE_DIR / ".env")

    cfg = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    topic_name = cfg.get("topic_name", "Sector Aeroespacial")
    github_repo = cfg.get("github_repo", "Lonchadepavo/FocoFeed")
    max_featured = max(3, min(20, int(cfg.get("max_featured_videos", 8))))
    lookback_hours = max(12, int(cfg.get("lookback_hours", 72)))
    schedule_hours = cfg.get("schedule_hours", [8, 20])
    tz_name = cfg.get("timezone", "Europe/Madrid")

    gemini_api_key = os.getenv("GEMINI_API_KEY", "").strip()
    gemini_model = os.getenv("GEMINI_MODEL", "").strip() or cfg.get("gemini_model", "gemini-2.5-flash")
    youtube_api_key = os.getenv("YOUTUBE_API_KEY", "").strip()

    # Auto-resolve any newly added @handle or URL in config.json channels
    raw_channels = cfg.get("channels", [])
    resolved_channels: list[dict[str, Any]] = []
    config_modified = False
    for ch in raw_channels:
        cid = (ch.get("channel_id") or "").strip()
        if not cid:
            continue
        if not CHANNEL_ID_RE.match(cid):
            try:
                real_id, real_name = await resolve_youtube_channel(cid)
                ch = {
                    "channel_id": real_id,
                    "name": ch.get("name") if ch.get("name") and ch.get("name") != cid else real_name,
                    "notes": ch.get("notes", ""),
                }
                config_modified = True
            except Exception as exc:
                print(f"[build_static_feed] No se pudo resolver canal '{cid}': {exc}")
                continue
        resolved_channels.append(ch)

    if config_modified:
        cfg["channels"] = resolved_channels
        CONFIG_PATH.write_text(json.dumps(cfg, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    blocked_list = cfg.get("blocked_channels", [])
    blocked_ids = {b["channel_id"] for b in blocked_list if b.get("channel_id")}
    active_channels = [c for c in resolved_channels if c["channel_id"] not in blocked_ids]
    keywords = [{"phrase": kw} for kw in cfg.get("keywords", []) if isinstance(kw, str) and kw.strip()]
    press_feeds = cfg.get("press_feeds", [])

    started_at = datetime.now(timezone.utc).isoformat()
    print(f"[FocoFeed] Ingestando {len(active_channels)} canales RSS, {len(keywords)} keywords, {len(press_feeds)} medios...")

    rss_videos, api_videos, press_articles = await asyncio.gather(
        fetch_youtube_rss_channels(active_channels),
        fetch_youtube_keyword_discovery(youtube_api_key, keywords, lookback_hours),
        fetch_press_rss_feeds(press_feeds),
    )

    by_id: dict[str, dict[str, Any]] = {}
    for v in rss_videos + api_videos:
        if v["channel_id"] in blocked_ids:
            continue
        vid = v["video_id"]
        if vid not in by_id:
            by_id[vid] = v
        elif v.get("matched_keyword") and not by_id[vid].get("matched_keyword"):
            by_id[vid]["matched_keyword"] = v["matched_keyword"]

    all_candidates = list(by_id.values())
    all_candidates.sort(key=lambda x: x["published_at"], reverse=True)

    cutoff = datetime.now(timezone.utc) - timedelta(hours=lookback_hours)
    recent_candidates: list[dict[str, Any]] = []
    per_channel_recent: dict[str, int] = {}
    for v in all_candidates:
        try:
            dt = datetime.fromisoformat(v["published_at"].replace("Z", "+00:00"))
        except Exception:
            dt = datetime.now(timezone.utc)
        cid = v["channel_id"]
        if dt >= cutoff and per_channel_recent.get(cid, 0) < 4:
            recent_candidates.append(v)
            per_channel_recent[cid] = per_channel_recent.get(cid, 0) + 1

    if len(recent_candidates) < 36:
        seen_ids = {v["video_id"] for v in recent_candidates}
        per_channel_extra = dict(per_channel_recent)
        for v in all_candidates:
            if len(recent_candidates) >= 44:
                break
            if v["video_id"] in seen_ids:
                continue
            cid = v["channel_id"]
            if per_channel_extra.get(cid, 0) >= 4:
                continue
            recent_candidates.append(v)
            seen_ids.add(v["video_id"])
            per_channel_extra[cid] = per_channel_extra.get(cid, 0) + 1
    else:
        recent_candidates = recent_candidates[:48]

    print(f"[FocoFeed] Verificando enlaces y filtrando Shorts ({len(recent_candidates)} candidatos)...")
    verified_videos = await verify_and_filter_videos(recent_candidates, youtube_api_key=youtube_api_key)

    print(f"[FocoFeed] Curando {len(verified_videos)} vídeos verificados (Gemini: {bool(gemini_api_key)})...")
    curated_videos, curator_mode = curate_with_gemini(
        verified_videos,
        press_articles,
        gemini_api_key,
        gemini_model,
        topic_name,
        max_featured,
    )

    clean_videos = [
        {
            "video_id": v["video_id"],
            "title": v["title"],
            "url": v["url"],
            "channel_id": v["channel_id"],
            "channel_name": v["channel_name"],
            "published_at": v["published_at"],
            "thumbnail_url": v["thumbnail_url"],
            "description": (v.get("description") or "")[:400],
            "source_type": v.get("source_type", "rss"),
            "matched_keyword": v.get("matched_keyword", ""),
            "duration_seconds": v.get("duration_seconds"),
            "view_count": v.get("view_count"),
            "embeddable": bool(v.get("embeddable", True)),
            "rigor_score": int(v.get("rigor_score", 6)),
            "is_featured": bool(v.get("is_featured", False)),
            "ai_summary": v.get("ai_summary", ""),
            "tags": v.get("tags", []),
            "story_group": v.get("story_group", ""),
            "related_press_title": v.get("related_press_title", ""),
            "related_press_url": v.get("related_press_url", ""),
            "curated_by": v.get("curated_by", curator_mode),
        }
        for v in curated_videos
        if not v.get("is_discarded", False)
    ]

    clean_videos.sort(key=lambda x: (1 if x["is_featured"] else 0, x["rigor_score"], x["published_at"]), reverse=True)
    featured_count = sum(1 for v in clean_videos if v["is_featured"])
    finished_at = datetime.now(timezone.utc).isoformat()

    output = {
        "topic_name": topic_name,
        "github_repo": github_repo,
        "videos": clean_videos,
        "counts": {
            "featured": featured_count,
            "all": len(clean_videos),
        },
        "tags": ALLOWED_TAGS,
        "press_articles": press_articles[:16],
        "latest_run": {
            "trigger_type": os.getenv("GITHUB_EVENT_NAME", "static_build"),
            "status": "completed",
            "started_at": started_at,
            "finished_at": finished_at,
            "candidates_found": len(all_candidates),
            "verified_count": len(verified_videos),
            "featured_count": featured_count,
            "press_count": len(press_articles),
            "curator_mode": curator_mode,
        },
        "schedule": {
            "hours": schedule_hours,
            "timezone": tz_name,
            "next_run": compute_next_scheduled_run(schedule_hours, tz_name),
        },
        "integrations": {
            "gemini_configured": bool(gemini_api_key),
            "gemini_model": gemini_model,
            "youtube_api_configured": bool(youtube_api_key),
        },
    }

    DOCS_DIR.mkdir(parents=True, exist_ok=True)
    FEED_OUT_PATH.write_text(json.dumps(output, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    # Also publish a clean read-only copy of config.json in docs/ for the static UI
    CONFIG_OUT_PATH.write_text(json.dumps(cfg, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    print(
        f"[FocoFeed] OK -> {FEED_OUT_PATH} | destacados={featured_count} | "
        f"verificados={len(clean_videos)} | prensa={len(press_articles)} | modo={curator_mode}"
    )
    return output


if __name__ == "__main__":
    asyncio.run(build_feed())
