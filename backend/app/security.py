"""Owner login sessions, device-token checks and simple rate limiting.

Sessions are signed tokens (HMAC-SHA256 with SESSION_SECRET), so the server
needs no database. The browser sends them in the Authorization header, which
also avoids cross-site request forgery.
"""

import base64
import hashlib
import hmac
import secrets
import time
from collections import defaultdict, deque

from fastapi import Depends, HTTPException, Request

from .config import Settings


# ---------------- comparisons ----------------

def safe_equals(given: str | None, expected: str) -> bool:
    """Constant-time comparison; False if either side is empty."""
    if not given or not expected:
        return False
    return secrets.compare_digest(given.encode(), expected.encode())


# ---------------- owner sessions ----------------

def _sign(secret: str, payload: str) -> str:
    digest = hmac.new(secret.encode(), payload.encode(), hashlib.sha256).digest()
    return base64.urlsafe_b64encode(digest).decode().rstrip("=")


def create_session_token(settings: Settings) -> tuple[str, int]:
    """Returns (token, expires_at_unix)."""
    expires_at = int(time.time()) + settings.session_hours * 3600
    payload = f"owner.{expires_at}.{secrets.token_urlsafe(8)}"
    return f"{payload}.{_sign(settings.session_secret, payload)}", expires_at


def verify_session_token(settings: Settings, token: str | None) -> bool:
    if not token or not settings.session_secret:
        return False
    try:
        payload, signature = token.rsplit(".", 1)
        role, expires_at, _nonce = payload.split(".", 2)
        if role != "owner" or int(expires_at) < time.time():
            return False
    except ValueError:
        return False
    return hmac.compare_digest(signature, _sign(settings.session_secret, payload))


# ---------------- hidden personalities ----------------
# A second signed token, separate from the owner login: it only reveals and allows
# the hidden personalities. The browser sends it in the X-Unlock-Token header.

def create_unlock_token(settings: Settings) -> tuple[str, int]:
    expires_at = int(time.time()) + settings.session_hours * 3600
    payload = f"unlock.{expires_at}.{secrets.token_urlsafe(8)}"
    return f"{payload}.{_sign(settings.session_secret, payload)}", expires_at


def verify_unlock_token(settings: Settings, token: str | None) -> bool:
    if not token or not settings.session_secret or not settings.secret_modes_password:
        return False
    try:
        payload, signature = token.rsplit(".", 1)
        role, expires_at, _nonce = payload.split(".", 2)
        if role != "unlock" or int(expires_at) < time.time():
            return False
    except ValueError:
        return False
    return hmac.compare_digest(signature, _sign(settings.session_secret, payload))


def is_unlocked(request: Request) -> bool:
    return verify_unlock_token(request.app.state.settings, request.headers.get("x-unlock-token"))


def bearer_token(request: Request) -> str | None:
    header = request.headers.get("authorization", "")
    if header.lower().startswith("bearer "):
        return header[7:].strip()
    return None


def get_settings(request: Request) -> Settings:
    return request.app.state.settings


def is_owner(request: Request) -> bool:
    return verify_session_token(request.app.state.settings, bearer_token(request))


def require_owner(request: Request, settings: Settings = Depends(get_settings)) -> None:
    if not settings.owner_password or not settings.session_secret:
        raise HTTPException(503, "Owner login is not configured on the server.")
    if not verify_session_token(settings, bearer_token(request)):
        raise HTTPException(401, "Please log in to chat with Cyber Buddy.")


# ---------------- rate limiting ----------------

class RateLimiter:
    """Allows at most `limit` events per `window_s` seconds for each key (e.g. an IP)."""

    def __init__(self, limit: int, window_s: float = 60.0):
        self.limit = limit
        self.window_s = window_s
        self._events: dict[str, deque] = defaultdict(deque)

    def blocked(self, key: str) -> bool:
        """True if `key` is at the limit, without recording anything."""
        now = time.monotonic()
        events = self._events.get(key)
        if not events:
            return False
        while events and now - events[0] > self.window_s:
            events.popleft()
        return len(events) >= self.limit

    def allow(self, key: str) -> bool:
        now = time.monotonic()
        events = self._events[key]
        while events and now - events[0] > self.window_s:
            events.popleft()
        if len(events) >= self.limit:
            return False
        events.append(now)
        if len(self._events) > 10_000:          # keep memory bounded
            self._events = defaultdict(deque, {k: v for k, v in self._events.items() if v})
        return True


def client_ip(request) -> str:
    """The caller's IP, for rate limiting. Works for HTTP requests and WebSockets.

    Only when TRUST_PROXY is on (Render, nginx, ...) is X-Forwarded-For used, and
    then its LAST entry: that one is added by our proxy, earlier ones can be faked.
    """
    if request.app.state.settings.trust_proxy:
        forwarded = request.headers.get("x-forwarded-for")
        if forwarded:
            return forwarded.split(",")[-1].strip()
    return request.client.host if request.client else "unknown"
