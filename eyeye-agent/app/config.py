"""The application's single configuration entry point."""

from __future__ import annotations

import os
import sys
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv


if sys.version_info < (3, 11):
    raise RuntimeError("EyeEye Agent requires Python 3.11 or newer.")

PROJECT_ROOT = Path(__file__).resolve().parent.parent
ENV_FILE = PROJECT_ROOT / ".env"
load_dotenv(ENV_FILE)


def _project_path(name: str, default: Path) -> Path:
    raw = os.getenv(name, "").strip()
    if not raw:
        return default
    path = Path(raw).expanduser()
    return (PROJECT_ROOT / path).resolve() if not path.is_absolute() else path.resolve()


DEFAULT_DATA_DIR = PROJECT_ROOT / "data"
DEFAULT_DATABASE_PATH = DEFAULT_DATA_DIR / "eyeye.sqlite3"
DATA_DIR = _project_path("EYEYE_DATA_DIR", DEFAULT_DATA_DIR)
DATABASE_PATH = _project_path("EYEYE_DATABASE_PATH", DATA_DIR / "eyeye.sqlite3")
CAMERA_SOURCE = os.getenv("EYEYE_CAMERA_SOURCE", "camera").strip() or "camera"
if CAMERA_SOURCE not in {"camera", "camera_mock"}:
    raise RuntimeError("EYEYE_CAMERA_SOURCE must be 'camera' or 'camera_mock'")
AGENT_LOG_DIR = DATA_DIR / "agent_logs"
SESSION_ROOT = DATA_DIR / "sessions"
CORPUS_DIR = PROJECT_ROOT / "app" / "knowledge" / "corpus"
CORDIS_PATH = PROJECT_ROOT / "cordis.yml"


def _required(name: str) -> str:
    value = os.getenv(name, "").strip()
    if not value:
        raise RuntimeError(f"Missing required configuration: {name}")
    return value


def _positive_int(name: str, default: int) -> int:
    raw = os.getenv(name, str(default)).strip()
    try:
        value = int(raw)
    except ValueError as error:
        raise RuntimeError(f"{name} must be a positive integer") from error
    if value <= 0:
        raise RuntimeError(f"{name} must be a positive integer")
    return value


@dataclass(frozen=True)
class Settings:
    openai_api_key: str
    openai_base_url: str
    model: str
    dsh_max_tokens: int
    dsh_request_timeout_seconds: int


settings = Settings(
    openai_api_key=_required("OPENAI_API_KEY"),
    openai_base_url=_required("OPENAI_BASE_URL"),
    model=_required("MODEL"),
    dsh_max_tokens=_positive_int("DSH_MAX_TOKENS", 4096),
    dsh_request_timeout_seconds=_positive_int("DSH_REQUEST_TIMEOUT_SECONDS", 240),
)
