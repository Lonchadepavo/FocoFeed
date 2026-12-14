"""
FocoFeed silent launcher for Windows taskbar shortcut.
Starts the local FastAPI server in the background (with no console window)
if it is not already running, waits until it responds, and opens FocoFeed in the browser.
"""
from __future__ import annotations

import os
import subprocess
import sys
import time
import urllib.request
import webbrowser
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
LOG_PATH = DATA_DIR / "server.log"
PYTHON_EXE = BASE_DIR / ".venv" / "Scripts" / "python.exe"


def _load_host_port() -> tuple[str, int]:
    host = "127.0.0.1"
    port = 8000
    env_file = BASE_DIR / ".env"
    if env_file.exists():
        for line in env_file.read_text(encoding="utf-8", errors="ignore").splitlines():
            s = line.strip()
            if not s or s.startswith("#") or "=" not in s:
                continue
            k, v = s.split("=", 1)
            k = k.strip()
            v = v.strip()
            if k == "HOST" and v:
                host = v
            elif k == "PORT" and v.isdigit():
                port = int(v)
    return host, port


def is_server_running(url: str) -> bool:
    try:
        with urllib.request.urlopen(f"{url}/api/config", timeout=1.2) as resp:
            return resp.status == 200
    except Exception:
        return False


def start_server_silently(host: str, port: int) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    py_exe = str(PYTHON_EXE if PYTHON_EXE.exists() else sys.executable)
    cmd = [
        py_exe,
        "-m",
        "uvicorn",
        "app.main:app",
        "--host",
        host,
        "--port",
        str(port),
    ]

    creation_flags = 0
    if os.name == "nt":
        creation_flags = (
            getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
            | getattr(subprocess, "DETACHED_PROCESS", 0x00000008)
            | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x00000200)
        )

    log_fp = open(LOG_PATH, "a", encoding="utf-8")
    subprocess.Popen(
        cmd,
        cwd=str(BASE_DIR),
        stdin=subprocess.DEVNULL,
        stdout=log_fp,
        stderr=log_fp,
        creationflags=creation_flags,
        close_fds=True,
    )


def main() -> None:
    host, port = _load_host_port()
    base_url = f"http://{host}:{port}"

    if not is_server_running(base_url):
        start_server_silently(host, port)
        deadline = time.time() + 12.0
        while time.time() < deadline:
            if is_server_running(base_url):
                break
            time.sleep(0.25)

    webbrowser.open(base_url)


if __name__ == "__main__":
    main()
