from __future__ import annotations

import asyncio
import html
import re
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from typing import Any

import feedparser
import httpx

BROWSER_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": "application/rss+xml, application/atom+xml, application/xml, text/xml, */*;q=0.8",
    "Accept-Language": "es-ES,es;q=0.9,en-US;q=0.8,en;q=0.7",
}

TAG_RE = re.compile(r"<[^>]+>")
WS_RE = re.compile(r"\s+")
CHANNEL_ID_RE = re.compile(r"^UC[a-zA-Z0-9_-]{22}$")


def clean_text(raw: str | None, max_len: int = 800) -> str:
    if not raw:
        return ""
    text = html.unescape(TAG_RE.sub(" ", raw))
    text = WS_RE.sub(" ", text).strip()
    if len(text) > max_len:
        return text[: max_len - 1].rstrip() + "…"
    return text


def parse_entry_datetime(entry: Any) -> datetime:
    for attr in ("published_parsed", "updated_parsed"):
        parsed = entry.get(attr)
        if parsed:
            try:
                return datetime(*parsed[:6], tzinfo=timezone.utc)
            except Exception:
                pass
    for attr in ("published", "updated"):
        raw = entry.get(attr)
        if raw:
            try:
                dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
                return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
            except Exception:
                try:
                    dt = parsedate_to_datetime(raw)
                    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
                except Exception:
                    pass
    return datetime.now(timezone.utc)


async def resolve_youtube_channel(input_str: str) -> tuple[str, str]:
    """Resolve a YouTube channel_id, @handle, or channel URL into (channel_id, channel_name)."""
    raw = input_str.strip()
    if not raw:
        raise ValueError("Introduce un ID de canal, @handle o URL de YouTube.")

    channel_id: str | None = None
    if CHANNEL_ID_RE.match(raw):
        channel_id = raw
    else:
        m_url = re.search(r"youtube\.com/channel/(UC[a-zA-Z0-9_-]{22})", raw)
        if m_url:
            channel_id = m_url.group(1)

    async with httpx.AsyncClient(headers=BROWSER_HEADERS, timeout=12.0, follow_redirects=True) as client:
        if not channel_id:
            if raw.startswith("http://") or raw.startswith("https://"):
                target_url = raw
            elif raw.startswith("@"):
                target_url = f"https://www.youtube.com/{raw}"
            else:
                target_url = f"https://www.youtube.com/@{raw}"

            resp = await client.get(target_url)
            if resp.status_code >= 400:
                raise ValueError(f"No se pudo encontrar el canal ({resp.status_code}).")
            page = resp.text
            match = (
                re.search(r'<link rel="canonical" href="https://www\.youtube\.com/channel/(UC[a-zA-Z0-9_-]{22})"', page)
                or re.search(r'<meta itemprop="identifier" content="(UC[a-zA-Z0-9_-]{22})"', page)
                or re.search(r'"browseId":"(UC[a-zA-Z0-9_-]{22})"', page)
            )
            if not match:
                raise ValueError("No se pudo extraer el channel_id de esa URL o handle.")
            channel_id = match.group(1)

        rss_url = f"https://www.youtube.com/feeds/videos.xml?channel_id={channel_id}"
        rss_resp = await client.get(rss_url)
        if rss_resp.status_code != 200:
            raise ValueError(f"El feed RSS del canal {channel_id} no está disponible (HTTP {rss_resp.status_code}).")
        parsed = feedparser.parse(rss_resp.text)
        title = (parsed.feed.get("title") or "").strip() or channel_id
        return channel_id, title


async def _fetch_single_youtube_rss(
    client: httpx.AsyncClient,
    channel: dict[str, Any],
    sem: asyncio.Semaphore,
) -> list[dict[str, Any]]:
    cid = channel["channel_id"]
    url = f"https://www.youtube.com/feeds/videos.xml?channel_id={cid}"
    async with sem:
        try:
            resp = await client.get(url)
            if resp.status_code != 200:
                return []
            feed = feedparser.parse(resp.text)
        except Exception:
            return []

    channel_name = (feed.feed.get("title") or channel.get("name") or cid).strip()
    videos: list[dict[str, Any]] = []
    for entry in feed.entries[:12]:
        video_id = entry.get("yt_videoid") or ""
        link = entry.get("link") or ""
        if not video_id and "v=" in link:
            video_id = link.split("v=", 1)[1].split("&", 1)[0]
        if not video_id:
            continue

        pub_dt = parse_entry_datetime(entry)
        thumb = f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"
        thumbs = entry.get("media_thumbnail") or []
        if thumbs and isinstance(thumbs, list) and thumbs[0].get("url"):
            thumb = thumbs[0]["url"]

        raw_desc = entry.get("summary") or entry.get("description") or ""
        videos.append(
            {
                "video_id": video_id,
                "title": clean_text(entry.get("title") or "", max_len=240),
                "url": f"https://www.youtube.com/watch?v={video_id}",
                "raw_link": link,
                "channel_id": entry.get("yt_channelid") or cid,
                "channel_name": channel_name,
                "published_at": pub_dt.isoformat(),
                "thumbnail_url": thumb,
                "description": clean_text(raw_desc, max_len=900),
                "source_type": "rss",
                "matched_keyword": "",
            }
        )
    return videos


async def fetch_youtube_rss_channels(channels: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if not channels:
        return []
    sem = asyncio.Semaphore(8)
    async with httpx.AsyncClient(headers=BROWSER_HEADERS, timeout=12.0, follow_redirects=True) as client:
        batches = await asyncio.gather(
            *(_fetch_single_youtube_rss(client, ch, sem) for ch in channels),
            return_exceptions=False,
        )
    results: list[dict[str, Any]] = []
    for batch in batches:
        results.extend(batch)
    return results


async def fetch_youtube_keyword_discovery(
    api_key: str,
    keywords: list[dict[str, Any]],
    lookback_hours: int,
) -> list[dict[str, Any]]:
    """Discover videos via YouTube Data API v3 search.list using user-defined keywords."""
    if not api_key or not keywords:
        return []

    published_after = (
        datetime.now(timezone.utc) - timedelta(hours=max(lookback_hours, 48))
    ).strftime("%Y-%m-%dT%H:%M:%SZ")

    sem = asyncio.Semaphore(4)
    results: list[dict[str, Any]] = []

    async def query_kw(client: httpx.AsyncClient, phrase: str) -> list[dict[str, Any]]:
        params = {
            "part": "snippet",
            "type": "video",
            "order": "relevance",
            "maxResults": 8,
            "publishedAfter": published_after,
            "q": phrase,
            "safeSearch": "none",
            "key": api_key,
        }
        async with sem:
            try:
                resp = await client.get("https://www.googleapis.com/youtube/v3/search", params=params)
                if resp.status_code != 200:
                    return []
                payload = resp.json()
            except Exception:
                return []

        items: list[dict[str, Any]] = []
        for item in payload.get("items", []):
            vid = (item.get("id") or {}).get("videoId")
            snip = item.get("snippet") or {}
            if not vid or not snip:
                continue
            thumbs = snip.get("thumbnails") or {}
            thumb_url = (
                (thumbs.get("high") or {}).get("url")
                or (thumbs.get("medium") or {}).get("url")
                or f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"
            )
            pub_raw = snip.get("publishedAt") or datetime.now(timezone.utc).isoformat()
            try:
                pub_iso = datetime.fromisoformat(pub_raw.replace("Z", "+00:00")).isoformat()
            except Exception:
                pub_iso = datetime.now(timezone.utc).isoformat()

            items.append(
                {
                    "video_id": vid,
                    "title": clean_text(snip.get("title") or "", max_len=240),
                    "url": f"https://www.youtube.com/watch?v={vid}",
                    "raw_link": f"https://www.youtube.com/watch?v={vid}",
                    "channel_id": snip.get("channelId") or "",
                    "channel_name": clean_text(snip.get("channelTitle") or "YouTube", max_len=120),
                    "published_at": pub_iso,
                    "thumbnail_url": thumb_url,
                    "description": clean_text(snip.get("description") or "", max_len=900),
                    "source_type": "youtube_api",
                    "matched_keyword": phrase,
                }
            )
        return items

    async with httpx.AsyncClient(timeout=15.0) as client:
        batches = await asyncio.gather(*(query_kw(client, kw["phrase"]) for kw in keywords))
    for batch in batches:
        results.extend(batch)
    return results


async def _fetch_single_press_feed(
    client: httpx.AsyncClient,
    feed_cfg: dict[str, Any],
    sem: asyncio.Semaphore,
) -> list[dict[str, Any]]:
    async with sem:
        try:
            resp = await client.get(feed_cfg["url"])
            if resp.status_code != 200:
                return []
            parsed = feedparser.parse(resp.text)
        except Exception:
            return []

    articles: list[dict[str, Any]] = []
    for entry in parsed.entries[:10]:
        link = (entry.get("link") or "").strip()
        title = clean_text(entry.get("title") or "", max_len=240)
        if not link or not title:
            continue
        pub_dt = parse_entry_datetime(entry)
        articles.append(
            {
                "url": link,
                "source": feed_cfg["name"],
                "title": title,
                "summary": clean_text(entry.get("summary") or entry.get("description") or "", max_len=360),
                "published_at": pub_dt.isoformat(),
            }
        )
    return articles


async def fetch_press_rss_feeds(press_feeds: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if not press_feeds:
        return []
    sem = asyncio.Semaphore(6)
    async with httpx.AsyncClient(headers=BROWSER_HEADERS, timeout=12.0, follow_redirects=True) as client:
        batches = await asyncio.gather(
            *(_fetch_single_press_feed(client, pf, sem) for pf in press_feeds)
        )
    articles: list[dict[str, Any]] = []
    seen: set[str] = set()
    for batch in batches:
        for art in batch:
            if art["url"] not in seen:
                seen.add(art["url"])
                articles.append(art)
    articles.sort(key=lambda a: a["published_at"], reverse=True)
    return articles
