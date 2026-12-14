from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
ENV_PATH = BASE_DIR / ".env"
DATA_DIR = BASE_DIR / "data"
DB_PATH = DATA_DIR / "focofeed.db"
DOCS_DIR = BASE_DIR / "docs"

load_dotenv(ENV_PATH)


@dataclass
class Settings:
    gemini_api_key: str
    gemini_model: str
    youtube_api_key: str
    timezone: str
    schedule_hours: list[int]
    lookback_hours: int
    max_featured_videos: int
    host: str
    port: int

    @classmethod
    def load(cls) -> "Settings":
        load_dotenv(ENV_PATH, override=True)
        raw_hours = os.getenv("SCHEDULE_HOURS", "8,20")
        hours: list[int] = []
        for part in raw_hours.split(","):
            part = part.strip()
            if part.isdigit():
                val = int(part)
                if 0 <= val <= 23:
                    hours.append(val)
        if not hours:
            hours = [8, 20]

        return cls(
            gemini_api_key=os.getenv("GEMINI_API_KEY", "").strip(),
            gemini_model=os.getenv("GEMINI_MODEL", "gemini-2.5-flash").strip() or "gemini-2.5-flash",
            youtube_api_key=os.getenv("YOUTUBE_API_KEY", "").strip(),
            timezone=os.getenv("TIMEZONE", "Europe/Madrid").strip() or "Europe/Madrid",
            schedule_hours=sorted(set(hours)),
            lookback_hours=max(12, int(os.getenv("LOOKBACK_HOURS", "72"))),
            max_featured_videos=max(3, min(20, int(os.getenv("MAX_FEATURED_VIDEOS", "8")))),
            host=os.getenv("HOST", "127.0.0.1").strip() or "127.0.0.1",
            port=int(os.getenv("PORT", "8000")),
        )


def save_env_values(updates: dict[str, str]) -> None:
    """Safely update or insert keys in the local .env file."""
    existing_lines: list[str] = []
    if ENV_PATH.exists():
        existing_lines = ENV_PATH.read_text(encoding="utf-8").splitlines()
    elif (BASE_DIR / ".env.example").exists():
        existing_lines = (BASE_DIR / ".env.example").read_text(encoding="utf-8").splitlines()

    remaining = dict(updates)
    new_lines: list[str] = []
    for line in existing_lines:
        stripped = line.strip()
        if stripped and not stripped.startswith("#") and "=" in stripped:
            key = stripped.split("=", 1)[0].strip()
            if key in remaining:
                val = remaining.pop(key).replace("\n", "").replace("\r", "")
                new_lines.append(f"{key}={val}")
                continue
        new_lines.append(line)

    for key, val in remaining.items():
        clean_val = val.replace("\n", "").replace("\r", "")
        new_lines.append(f"{key}={clean_val}")

    ENV_PATH.write_text("\n".join(new_lines) + "\n", encoding="utf-8")
    load_dotenv(ENV_PATH, override=True)
