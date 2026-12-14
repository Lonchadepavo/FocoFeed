from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from typing import Any

from . import database as db
from .config import Settings
from .curator import curate_with_gemini
from .ingest import (
    fetch_press_rss_feeds,
    fetch_youtube_keyword_discovery,
    fetch_youtube_rss_channels,
)
from .verifier import verify_and_filter_videos

_refresh_lock = asyncio.Lock()


def is_refresh_running() -> bool:
    return _refresh_lock.locked()


async def run_feed_refresh(trigger_type: str = "manual") -> dict[str, Any]:
    """
    Full deterministic + AI editorial pipeline:
    1. Ingest YouTube RSS channels, YouTube Data API v3 keywords, and Space Press RSS feeds
    2. Filter blocked channels & recent window, deduplicate
    3. Verify every video link (no broken links, no Shorts)
    4. Run Gemini 'Editor Jefe' (or deterministic fallback if no key)
    5. Persist curated feed and press context to SQLite
    """
    if _refresh_lock.locked():
        return {"status": "already_running", "message": "Ya hay una actualización en curso."}

    async with _refresh_lock:
        settings = Settings.load()
        run_id = db.create_refresh_run(trigger_type)

        try:
            channels = db.list_channels(only_enabled=True)
            keywords = db.list_keywords(only_enabled=True)
            press_feeds = db.list_press_feeds(only_enabled=True)
            blocked_ids = db.get_blocked_channel_ids()
            topic_name = db.get_meta("topic_name", db.DEFAULT_TOPIC)

            rss_videos, api_videos, press_articles = await asyncio.gather(
                fetch_youtube_rss_channels(channels),
                fetch_youtube_keyword_discovery(
                    settings.youtube_api_key, keywords, settings.lookback_hours
                ),
                fetch_press_rss_feeds(press_feeds),
            )

            if press_articles:
                db.save_press_articles(press_articles)

            # Deduplicate candidates (prefer RSS metadata if in both, preserve matched_keyword)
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

            # Build a balanced candidate pool (cap per channel so high-volume channels don't crowd out others)
            cutoff = datetime.now(timezone.utc) - timedelta(hours=settings.lookback_hours)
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

            # Ensure at least 36 diverse candidates across channels even in quiet weeks
            if len(recent_candidates) < 36:
                seen_ids = {v["video_id"] for v in recent_candidates}
                per_channel_extra: dict[str, int] = dict(per_channel_recent)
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

            verified_videos = await verify_and_filter_videos(
                recent_candidates, youtube_api_key=settings.youtube_api_key
            )

            # Run Gemini curator in worker thread so event loop stays responsive
            curated_videos, curator_mode = await asyncio.to_thread(
                curate_with_gemini,
                verified_videos,
                press_articles,
                settings.gemini_api_key,
                settings.gemini_model,
                topic_name,
                settings.max_featured_videos,
            )

            featured_count = sum(
                1 for v in curated_videos if v.get("is_featured") and not v.get("is_discarded")
            )
            db.save_curated_videos(run_id, curated_videos, reset_featured=bool(curated_videos))
            db.finish_refresh_run(
                run_id=run_id,
                status="completed",
                candidates_found=len(all_candidates),
                verified_count=len(verified_videos),
                featured_count=featured_count,
                press_count=len(press_articles),
                curator_mode=curator_mode,
            )
            return {
                "status": "completed",
                "run_id": run_id,
                "candidates_found": len(all_candidates),
                "verified_count": len(verified_videos),
                "featured_count": featured_count,
                "press_count": len(press_articles),
                "curator_mode": curator_mode,
            }
        except Exception as exc:
            db.finish_refresh_run(
                run_id=run_id,
                status="error",
                error_message=str(exc),
            )
            raise
