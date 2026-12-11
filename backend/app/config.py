"""All settings come from environment variables (or a local .env file).

Nothing secret has a default: if a secret is missing, the feature that needs it
refuses to work instead of running unprotected.
"""

import os
from dataclasses import dataclass, field
from pathlib import Path

from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parent.parent
PROJECT_DIR = BACKEND_DIR.parent

load_dotenv(BACKEND_DIR / ".env")

APP_VERSION = "1.0.0"


def _int(name: str, default: int) -> int:
    try:
        return int(os.getenv(name, default))
    except ValueError:
        return default


def _float(name: str, default: float) -> float:
    try:
        return float(os.getenv(name, default))
    except ValueError:
        return default


def _list(name: str) -> list[str]:
    raw = os.getenv(name, "")
    return [item.strip().rstrip("/") for item in raw.split(",") if item.strip()]


@dataclass
class Settings:
    # ---- AI (same provider and model as the firmware's local server) ----
    openrouter_api_key: str = ""
    openrouter_model: str = "openrouter/free"
    ai_timeout_s: float = 12.0
    ai_max_retries: int = 1

    # ---- Owner login (website chat and robot commands) ----
    owner_password: str = ""
    session_secret: str = ""
    session_hours: int = 168
    # Unlocks the hidden personalities (Mehbooba, Kela Kha Gya, Ammi). Empty = they stay locked.
    secret_modes_password: str = ""
    # Interactive API docs (/docs, /openapi.json). Off by default: on a public server they
    # hand every visitor a map of the API. Turn on locally with API_DOCS=true.
    api_docs: bool = False

    # ---- ESP32 device ----
    device_token: str = ""
    device_id: str = "cyber-buddy-01"
    heartbeat_interval_s: int = 10
    device_offline_after_s: int = 30

    # ---- Web ----
    allowed_origins: list[str] = field(default_factory=list)
    chat_rate_per_min: int = 10
    device_chat_rate_per_min: int = 20
    login_rate_per_min: int = 5
    trust_proxy: bool = False
    history_size: int = 100
    frontend_dir: Path = PROJECT_DIR / "frontend"
    log_level: str = "INFO"

    @classmethod
    def from_env(cls) -> "Settings":
        frontend = os.getenv("FRONTEND_DIR")
        return cls(
            openrouter_api_key=os.getenv("OPENROUTER_API_KEY", ""),
            openrouter_model=os.getenv("OPENROUTER_MODEL", "openrouter/free"),
            ai_timeout_s=_float("AI_TIMEOUT_S", 12.0),
            ai_max_retries=_int("AI_MAX_RETRIES", 1),
            owner_password=os.getenv("OWNER_PASSWORD", ""),
            session_secret=os.getenv("SESSION_SECRET", ""),
            session_hours=_int("SESSION_HOURS", 168),
            secret_modes_password=os.getenv("SECRET_MODES_PASSWORD", ""),
            api_docs=os.getenv("API_DOCS", "").strip().lower() in ("1", "true", "yes"),
            device_token=os.getenv("DEVICE_TOKEN", ""),
            device_id=os.getenv("DEVICE_ID", "cyber-buddy-01"),
            heartbeat_interval_s=_int("HEARTBEAT_INTERVAL_S", 10),
            device_offline_after_s=_int("DEVICE_OFFLINE_AFTER_S", 30),
            allowed_origins=_list("ALLOWED_ORIGINS"),
            chat_rate_per_min=_int("CHAT_RATE_PER_MIN", 10),
            device_chat_rate_per_min=_int("DEVICE_CHAT_RATE_PER_MIN", 20),
            login_rate_per_min=_int("LOGIN_RATE_PER_MIN", 5),
            trust_proxy=os.getenv("TRUST_PROXY", "false").strip().lower() in ("1", "true", "yes"),
            history_size=_int("HISTORY_SIZE", 100),
            frontend_dir=Path(frontend) if frontend else PROJECT_DIR / "frontend",
            log_level=os.getenv("LOG_LEVEL", "INFO").upper(),
        )

    def missing_secrets(self) -> list[str]:
        """Names of secrets that are not set (reported at startup, never their values)."""
        missing = []
        for env_name, value in (
            ("OPENROUTER_API_KEY", self.openrouter_api_key),
            ("OWNER_PASSWORD", self.owner_password),
            ("SESSION_SECRET", self.session_secret),
            ("DEVICE_TOKEN", self.device_token),
        ):
            if not value:
                missing.append(env_name)
        return missing
