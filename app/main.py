from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from typing import Any
from zoneinfo import ZoneInfo

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.cron import CronTrigger
from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import database as db
from .config import DOCS_DIR, Settings, save_env_values
from .curator import ALLOWED_TAGS
from .ingest import resolve_youtube_channel
from .pipeline import is_refresh_running, run_feed_refresh

scheduler: AsyncIOScheduler | None = None


async def _scheduled_job() -> None:
    try:
        await run_feed_refresh(trigger_type="scheduled")
    except Exception as exc:
        print(f"[FocoFeed] Error en actualización programada: {exc}")


def _get_next_run_iso() -> str | None:
    if not scheduler:
        return None
    job = scheduler.get_job("daily_feed_refresh")
    if job and job.next_run_time:
        return job.next_run_time.isoformat()
    return None


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global scheduler
    db.init_db()
    settings = Settings.load()

    try:
        tz = ZoneInfo(settings.timezone)
    except Exception:
        tz = ZoneInfo("UTC")

    hours_expr = ",".join(str(h) for h in settings.schedule_hours)
    scheduler = AsyncIOScheduler(timezone=tz)
    scheduler.add_job(
        _scheduled_job,
        CronTrigger(hour=hours_expr, minute=0, timezone=tz),
        id="daily_feed_refresh",
        replace_existing=True,
        coalesce=True,
        max_instances=1,
    )
    scheduler.start()

    # If DB has no videos yet, kick off an initial refresh in background
    if not db.query_feed_videos(view="all", limit=1):
        asyncio.create_task(run_feed_refresh(trigger_type="startup"))

    yield

    if scheduler:
        scheduler.shutdown(wait=False)
        scheduler = None


app = FastAPI(title="FocoFeed", version="1.0.0", lifespan=lifespan)


class KeywordIn(BaseModel):
    phrase: str


class ChannelIn(BaseModel):
    input: str
    notes: str = ""


class PressFeedIn(BaseModel):
    name: str
    url: str


class BlockChannelIn(BaseModel):
    channel_id: str
    channel_name: str
    reason: str = "Bloqueado desde portada"


class SettingsUpdateIn(BaseModel):
    topic_name: str | None = None
    gemini_model: str | None = None
    gemini_api_key: str | None = None
    youtube_api_key: str | None = None
    max_featured_videos: int | None = None


@app.get("/api/feed")
async def get_feed(
    view: str = Query("featured", pattern="^(featured|all)$"),
    tag: str | None = Query(None),
    q: str | None = Query(None),
) -> dict[str, Any]:
    settings = Settings.load()
    videos = db.query_feed_videos(view=view, tag=tag, search=q, limit=48)
    all_featured_count = len(db.query_feed_videos(view="featured", limit=48))
    all_verified_count = len(db.query_feed_videos(view="all", limit=100))
    press_articles = db.get_recent_press_articles(limit=16)
    latest_run = db.get_latest_run()

    return {
        "topic_name": db.get_meta("topic_name", db.DEFAULT_TOPIC),
        "view": view,
        "videos": videos,
        "counts": {
            "featured": all_featured_count,
            "all": all_verified_count,
        },
        "tags": ALLOWED_TAGS,
        "press_articles": press_articles,
        "latest_run": latest_run,
        "is_refreshing": is_refresh_running(),
        "schedule": {
            "hours": settings.schedule_hours,
            "timezone": settings.timezone,
            "next_run": _get_next_run_iso(),
        },
        "integrations": {
            "gemini_configured": bool(settings.gemini_api_key),
            "gemini_model": settings.gemini_model,
            "youtube_api_configured": bool(settings.youtube_api_key),
        },
    }


@app.post("/api/refresh")
async def trigger_refresh() -> dict[str, Any]:
    if is_refresh_running():
        return {"status": "already_running", "message": "Ya hay una actualización en curso."}
    try:
        result = await run_feed_refresh(trigger_type="manual")
        return result
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Error al actualizar el feed: {exc}") from exc


@app.get("/api/config")
async def get_config() -> dict[str, Any]:
    settings = Settings.load()
    return {
        "topic_name": db.get_meta("topic_name", db.DEFAULT_TOPIC),
        "channels": db.list_channels(),
        "keywords": db.list_keywords(),
        "press_feeds": db.list_press_feeds(),
        "blocked_channels": db.list_blocked_channels(),
        "schedule": {
            "hours": settings.schedule_hours,
            "timezone": settings.timezone,
            "next_run": _get_next_run_iso(),
        },
        "settings": {
            "gemini_configured": bool(settings.gemini_api_key),
            "gemini_model": settings.gemini_model,
            "youtube_api_configured": bool(settings.youtube_api_key),
            "max_featured_videos": settings.max_featured_videos,
        },
    }


@app.put("/api/settings")
async def update_settings(payload: SettingsUpdateIn) -> dict[str, Any]:
    if payload.topic_name is not None and payload.topic_name.strip():
        db.set_meta("topic_name", payload.topic_name.strip())

    env_updates: dict[str, str] = {}
    if payload.gemini_model is not None and payload.gemini_model.strip():
        env_updates["GEMINI_MODEL"] = payload.gemini_model.strip()
    if payload.gemini_api_key is not None and payload.gemini_api_key.strip():
        env_updates["GEMINI_API_KEY"] = payload.gemini_api_key.strip()
    if payload.youtube_api_key is not None and payload.youtube_api_key.strip():
        env_updates["YOUTUBE_API_KEY"] = payload.youtube_api_key.strip()
    if payload.max_featured_videos is not None:
        clamped = max(3, min(20, payload.max_featured_videos))
        env_updates["MAX_FEATURED_VIDEOS"] = str(clamped)

    if env_updates:
        save_env_values(env_updates)

    return {"ok": True}


@app.post("/api/keywords")
async def create_keyword(payload: KeywordIn) -> dict[str, Any]:
    try:
        kw = db.add_keyword(payload.phrase)
        return kw
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete("/api/keywords/{keyword_id}")
async def remove_keyword(keyword_id: int) -> dict[str, Any]:
    db.delete_keyword(keyword_id)
    return {"ok": True}


@app.post("/api/channels")
async def create_channel(payload: ChannelIn) -> dict[str, Any]:
    try:
        channel_id, name = await resolve_youtube_channel(payload.input)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    db.upsert_channel(channel_id, name, payload.notes.strip())
    return {"channel_id": channel_id, "name": name}


@app.delete("/api/channels/{channel_id}")
async def remove_channel(channel_id: str) -> dict[str, Any]:
    db.delete_channel(channel_id)
    return {"ok": True}


@app.post("/api/press-feeds")
async def create_press_feed(payload: PressFeedIn) -> dict[str, Any]:
    try:
        return db.add_press_feed(payload.name, payload.url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete("/api/press-feeds/{feed_id}")
async def remove_press_feed(feed_id: int) -> dict[str, Any]:
    db.delete_press_feed(feed_id)
    return {"ok": True}


@app.post("/api/blocked-channels")
async def add_blocked_channel(payload: BlockChannelIn) -> dict[str, Any]:
    if not payload.channel_id.strip():
        raise HTTPException(status_code=400, detail="channel_id requerido.")
    db.block_channel(payload.channel_id.strip(), payload.channel_name.strip() or payload.channel_id, payload.reason)
    return {"ok": True}


@app.delete("/api/blocked-channels/{channel_id}")
async def remove_blocked_channel(channel_id: str) -> dict[str, Any]:
    db.unblock_channel(channel_id)
    return {"ok": True}


app.mount("/", StaticFiles(directory=DOCS_DIR, html=True), name="docs")
