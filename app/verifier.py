from __future__ import annotations

import asyncio
import re
from typing import Any

import httpx

ISO_DUR_RE = re.compile(r"^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$")
SHORT_HINT_RE = re.compile(r"(#shorts?\b|/shorts/)", re.IGNORECASE)

VERIFY_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
}


def parse_iso_duration(raw: str | None) -> int | None:
    if not raw:
        return None
    m = ISO_DUR_RE.match(raw)
    if not m:
        return None
    hours = int(m.group(1) or 0)
    minutes = int(m.group(2) or 0)
    seconds = int(m.group(3) or 0)
    return hours * 3600 + minutes * 60 + seconds


async def _enrich_with_youtube_api(
    client: httpx.AsyncClient,
    videos: list[dict[str, Any]],
    api_key: str,
) -> dict[str, dict[str, Any]]:
    """Batch fetch exact duration, privacyStatus, embeddable, and views (1 quota unit per 50 videos)."""
    details: dict[str, dict[str, Any]] = {}
    ids = [v["video_id"] for v in videos]
    for i in range(0, len(ids), 50):
        chunk = ids[i : i + 50]
        try:
            resp = await client.get(
                "https://www.googleapis.com/youtube/v3/videos",
                params={
                    "part": "contentDetails,status,statistics",
                    "id": ",".join(chunk),
                    "key": api_key,
                },
            )
            if resp.status_code != 200:
                continue
            for item in resp.json().get("items", []):
                vid = item.get("id")
                if not vid:
                    continue
                status = item.get("status") or {}
                cd = item.get("contentDetails") or {}
                stats = item.get("statistics") or {}
                duration_s = parse_iso_duration(cd.get("duration"))
                views = int(stats["viewCount"]) if str(stats.get("viewCount", "")).isdigit() else None
                details[vid] = {
                    "exists": True,
                    "public": status.get("privacyStatus") == "public",
                    "embeddable": bool(status.get("embeddable", True)),
                    "duration_seconds": duration_s,
                    "view_count": views,
                }
        except Exception:
            continue
    return details


async def _verify_single_oembed(
    client: httpx.AsyncClient,
    video: dict[str, Any],
    sem: asyncio.Semaphore,
    check_shorts_redirect: bool,
) -> tuple[bool, bool, str | None]:
    """
    Returns (is_valid_link, is_short, verified_thumbnail_url).
    Uses official YouTube oEmbed endpoint (no API key, no quota).
    """
    vid = video["video_id"]
    oembed_url = f"https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v={vid}&format=json"

    hint_short = bool(
        SHORT_HINT_RE.search(video.get("raw_link", ""))
        or SHORT_HINT_RE.search(video.get("title", ""))
        or SHORT_HINT_RE.search(video.get("description", ""))
    )

    async with sem:
        try:
            resp = await client.get(oembed_url)
            if resp.status_code != 200:
                return False, hint_short, None
            data = resp.json()
            thumb = data.get("thumbnail_url")
            # Vertical oEmbed dimensions are a strong signal for Shorts
            width = data.get("width") or 0
            height = data.get("height") or 0
            if height > width and width > 0:
                hint_short = True
        except Exception:
            return False, hint_short, None

        if check_shorts_redirect and not hint_short:
            try:
                s_resp = await client.head(
                    f"https://www.youtube.com/shorts/{vid}",
                    follow_redirects=False,
                )
                if s_resp.status_code == 200:
                    hint_short = True
            except Exception:
                pass

    return True, hint_short, thumb


async def verify_and_filter_videos(
    candidates: list[dict[str, Any]],
    youtube_api_key: str = "",
) -> list[dict[str, Any]]:
    """
    Verifies every candidate video so zero broken/private links enter the feed,
    and flags/excludes YouTube Shorts.
    """
    if not candidates:
        return []

    sem = asyncio.Semaphore(12)
    verified: list[dict[str, Any]] = []

    async with httpx.AsyncClient(headers=VERIFY_HEADERS, timeout=10.0) as client:
        api_details: dict[str, dict[str, Any]] = {}
        if youtube_api_key:
            api_details = await _enrich_with_youtube_api(client, candidates, youtube_api_key)

        if api_details:
            # We have authoritative status & exact duration from YouTube Data API v3
            for v in candidates:
                info = api_details.get(v["video_id"])
                if not info or not info["exists"] or not info["public"]:
                    continue
                dur = info.get("duration_seconds")
                hint_short = bool(
                    SHORT_HINT_RE.search(v.get("raw_link", ""))
                    or SHORT_HINT_RE.search(v.get("title", ""))
                )
                is_short = hint_short or (dur is not None and 0 < dur <= 65)
                if is_short:
                    continue
                v["duration_seconds"] = dur
                v["view_count"] = info.get("view_count")
                v["embeddable"] = info.get("embeddable", True)
                v["is_verified"] = True
                v["is_short"] = False
                verified.append(v)
        else:
            # Zero-quota verification via YouTube oEmbed + Shorts redirect check
            checks = await asyncio.gather(
                *(_verify_single_oembed(client, v, sem, check_shorts_redirect=True) for v in candidates)
            )
            for v, (is_valid, is_short, oembed_thumb) in zip(candidates, checks):
                if not is_valid or is_short:
                    continue
                if oembed_thumb:
                    v["thumbnail_url"] = oembed_thumb
                v["is_verified"] = True
                v["is_short"] = False
                v["embeddable"] = True
                verified.append(v)

    return verified
