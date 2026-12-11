"""Cyber Buddy Web backend: website API, live updates and the ESP32 connection.

Run locally:   python -m uvicorn app.main:app --host 0.0.0.0 --port 8000
API docs:      http://localhost:8000/docs   (and docs/API.md)
"""

import asyncio
import json
import logging
from contextlib import asynccontextmanager
from typing import Literal

from fastapi import Depends, FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .ai import AIClient, AIError
from .chat import run_chat
from .config import APP_VERSION, Settings
from .emotions import EMOTIONS, normalize_emotion
from .hub import Hub, Viewer, mask_entry
from .personalities import PERSONALITIES, SECRET_ID, is_hidden, normalize_personality, public_info
from .security import (RateLimiter, client_ip, create_session_token, create_unlock_token, is_owner,
                       is_unlocked, require_owner, safe_equals, verify_session_token,
                       verify_unlock_token)

log = logging.getLogger("cyberbuddy")

MAX_MESSAGE_LENGTH = 500          # same limit as the firmware and local server
MAX_WS_FRAME = 4096               # bytes; ESP32 and browsers never need more


# ---------------- request bodies ----------------

class LoginRequest(BaseModel):
    password: str = Field(min_length=1, max_length=200)


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=MAX_MESSAGE_LENGTH)


class UnlockRequest(BaseModel):
    password: str = Field(min_length=1, max_length=200)


class PersonalityRequest(BaseModel):
    personality: str = Field(min_length=1, max_length=20)


class CommandRequest(BaseModel):
    command: Literal["set_emotion"]
    emotion: str = Field(min_length=1, max_length=20)


# ---------------- app factory ----------------

def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings.from_env()
    logging.basicConfig(
        level=getattr(logging, settings.log_level, logging.INFO),
        format="%(asctime)s %(levelname)-7s %(name)s: %(message)s",
    )

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        missing = settings.missing_secrets()
        if missing:
            log.warning("Not configured: %s (see .env.example)", ", ".join(missing))
        app.state.hub.start()
        log.info("Cyber Buddy Web %s is running. Waiting for the ESP32 (device id %s).",
                 APP_VERSION, settings.device_id)
        yield
        await app.state.hub.stop()

    app = FastAPI(
        title="Cyber Buddy Web API",
        version=APP_VERSION,
        description="Website API, live updates and ESP32 connection for Cyber Buddy. "
                    "See docs/API.md for the WebSocket protocols.",
        lifespan=lifespan,
        # No public map of the API on the live server (see Settings.api_docs).
        docs_url="/docs" if settings.api_docs else None,
        redoc_url="/redoc" if settings.api_docs else None,
        openapi_url="/openapi.json" if settings.api_docs else None,
    )
    app.state.settings = settings
    app.state.hub = Hub(settings)
    app.state.ai = AIClient(settings)
    app.state.chat_limiter = RateLimiter(settings.chat_rate_per_min)
    app.state.device_chat_limiter = RateLimiter(settings.device_chat_rate_per_min)
    app.state.login_limiter = RateLimiter(settings.login_rate_per_min)
    # On top of the per-minute limit: at most 20 wrong passwords an hour per IP
    # (owner login and the hidden-modes password counted separately).
    app.state.failed_login_limiter = RateLimiter(20, 3600)

    if settings.allowed_origins:
        # Only needed when the frontend is hosted on a different domain.
        app.add_middleware(
            CORSMiddleware,
            allow_origins=settings.allowed_origins,
            allow_methods=["GET", "POST", "DELETE"],
            allow_headers=["Authorization", "Content-Type"],
        )

    @app.middleware("http")
    async def security_headers(request: Request, call_next):
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        response.headers["X-Frame-Options"] = "DENY"
        # Browsers must only ever use HTTPS for this site (ignored over plain HTTP, e.g. locally).
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
        # The page never needs these; nothing injected could ask for them either.
        response.headers["Permissions-Policy"] = (
            "camera=(), microphone=(), geolocation=(), payment=(), usb=(), "
            "serial=(), bluetooth=(), interest-cohort=()"
        )
        response.headers["Cross-Origin-Opener-Policy"] = "same-origin"
        response.headers["Cross-Origin-Resource-Policy"] = "same-origin"
        response.headers["X-Permitted-Cross-Domain-Policies"] = "none"
        if not request.url.path.startswith(("/docs", "/redoc", "/openapi.json")):
            # Live updates may only go to this same server (not any ws:// / wss:// host).
            host = request.url.netloc
            response.headers["Content-Security-Policy"] = (
                "default-src 'self'; script-src 'self'; object-src 'none'; "
                "style-src 'self' https://fonts.googleapis.com; "
                "font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; "
                f"connect-src 'self' wss://{host} ws://{host}; frame-ancestors 'none'; "
                "base-uri 'self'; form-action 'self'"
            )
        if request.url.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        else:
            # Website files: browsers may keep them but must check for a newer version
            # (a cheap 304 via ETag), so a redeploy shows up on the next reload.
            response.headers.setdefault("Cache-Control", "no-cache")
        return response

    _add_http_routes(app)
    _add_websocket_routes(app)

    if settings.frontend_dir.is_dir():
        app.mount("/", StaticFiles(directory=settings.frontend_dir, html=True), name="frontend")
    else:
        log.info("No frontend folder at %s; serving the API only.", settings.frontend_dir)

    return app


# ---------------- HTTP API ----------------

def _add_http_routes(app: FastAPI) -> None:

    @app.get("/api/health", tags=["status"])
    async def health():
        """For uptime checks and the ESP32's keep-awake ping. Always public."""
        return {"status": "online", "version": APP_VERSION}

    @app.get("/api/status", tags=["status"])
    async def status(request: Request):
        """Live server + device status. The owner also sees IP, Wi-Fi name and errors."""
        return request.app.state.hub.status(owner=is_owner(request), unlocked=is_unlocked(request))

    @app.get("/api/emotions", tags=["status"])
    async def emotions():
        return {"emotions": EMOTIONS}

    @app.get("/api/personalities", tags=["personality"])
    async def personalities(request: Request):
        """All personalities and which one is on. Public: anyone can see the robot's mode."""
        hub: Hub = request.app.state.hub
        unlocked = is_unlocked(request)
        visible = [public_info(p) for p in PERSONALITIES.values() if unlocked or not p.hidden]
        active = SECRET_ID if is_hidden(hub.personality) and not unlocked else hub.personality
        return {
            "active": active,
            "personalities": visible,
            "locked": 0 if unlocked else sum(1 for p in PERSONALITIES.values() if p.hidden),
            "unlocked": unlocked,
        }

    @app.post("/api/personalities/unlock", tags=["personality"])
    async def unlock_personalities(body: UnlockRequest, request: Request):
        """Reveals the hidden personalities for this browser (SECRET_MODES_PASSWORD)."""
        settings: Settings = request.app.state.settings
        key = "unlock:" + client_ip(request)
        if request.app.state.failed_login_limiter.blocked(key):
            raise HTTPException(429, "Too many wrong passwords. Try again in an hour.")
        if not request.app.state.login_limiter.allow(key):
            raise HTTPException(429, "Too many attempts. Wait a minute and try again.")
        if not settings.secret_modes_password or not settings.session_secret:
            raise HTTPException(503, "Hidden modes are not set up on the server (SECRET_MODES_PASSWORD).")
        if not safe_equals(body.password, settings.secret_modes_password):
            request.app.state.failed_login_limiter.allow(key)
            log.warning("Wrong secret-modes password from %s", client_ip(request))
            await asyncio.sleep(0.5)
            raise HTTPException(401, "Wrong password.")
        token, expires_at = create_unlock_token(settings)
        log.info("Hidden personalities unlocked")
        return {"token": token, "expires_at": expires_at}

    @app.post("/api/personality", tags=["personality"], dependencies=[Depends(require_owner)])
    async def set_personality(body: PersonalityRequest, request: Request):
        """Switches Cyber Buddy's personality. It stays on until it is switched again.

        Works while the robot is offline too: it gets the mode when it reconnects.
        """
        personality = normalize_personality(body.personality)
        unlocked = is_unlocked(request)
        if personality is None or (is_hidden(personality) and not unlocked):
            # A locked mode answers exactly like an unknown one: its name stays secret.
            names = [p.id for p in PERSONALITIES.values() if unlocked or not p.hidden]
            raise HTTPException(422, f"Unknown personality. Use one of: {', '.join(names)}")
        hub: Hub = request.app.state.hub
        delivered = await hub.set_personality(personality)
        log.info("Personality set to %s (robot got it: %s)", personality, delivered)
        return {"personality": personality, "delivered_to_device": delivered}

    @app.post("/api/auth/login", tags=["auth"])
    async def login(body: LoginRequest, request: Request):
        settings: Settings = request.app.state.settings
        if request.app.state.failed_login_limiter.blocked("owner:" + client_ip(request)):
            raise HTTPException(429, "Too many wrong passwords. Try again in an hour.")
        if not request.app.state.login_limiter.allow(client_ip(request)):
            raise HTTPException(429, "Too many login attempts. Wait a minute and try again.")
        if not settings.owner_password or not settings.session_secret:
            raise HTTPException(503, "Owner login is not configured on the server.")
        if not safe_equals(body.password, settings.owner_password):
            request.app.state.failed_login_limiter.allow("owner:" + client_ip(request))
            log.warning("Failed owner login from %s", client_ip(request))
            await asyncio.sleep(0.5)
            raise HTTPException(401, "Wrong password.")
        token, expires_at = create_session_token(settings)
        log.info("Owner logged in")
        return {"token": token, "expires_at": expires_at}

    @app.get("/api/auth/session", tags=["auth"])
    async def session(request: Request):
        return {"owner": is_owner(request)}

    @app.post("/api/chat", tags=["chat"], dependencies=[Depends(require_owner)])
    async def chat(body: ChatRequest, request: Request):
        """Sends a message to Cyber Buddy. The reply's emotion also goes to the ESP32."""
        if not request.app.state.chat_limiter.allow(client_ip(request)):
            raise HTTPException(429, "Slow down a little: too many messages this minute.")
        message = body.message.strip()
        if not message:
            raise HTTPException(422, "Message is empty.")
        try:
            return await run_chat(request.app.state.hub, request.app.state.ai, message, "web")
        except AIError as error:
            raise HTTPException(502, str(error))

    @app.get("/api/history", tags=["chat"], dependencies=[Depends(require_owner)])
    async def history(request: Request):
        unlocked = is_unlocked(request)
        return {"entries": [mask_entry(e, unlocked) for e in request.app.state.hub.history]}

    @app.delete("/api/history", tags=["chat"], dependencies=[Depends(require_owner)])
    async def clear_history(request: Request):
        hub: Hub = request.app.state.hub
        hub.clear_history()
        await hub.broadcast({"type": "history_cleared"}, owner_only=True)
        return {"cleared": True}

    @app.post("/api/device/command", tags=["device"], dependencies=[Depends(require_owner)])
    async def device_command(body: CommandRequest, request: Request):
        """Supported command: set_emotion (shows an emotion on the OLED, like an AI reply)."""
        hub: Hub = request.app.state.hub
        if not PERSONALITIES[hub.personality].uses_emotions:
            name = "a secret mode" if is_hidden(hub.personality) else PERSONALITIES[hub.personality].name
            raise HTTPException(409, f"Emotions are locked while {name} is on.")
        emotion = normalize_emotion(body.emotion)
        if body.emotion.strip().upper() not in EMOTIONS:
            raise HTTPException(422, f"Unknown emotion. Use one of: {', '.join(EMOTIONS)}")
        if not await hub.send_to_device({"type": "set_emotion", "emotion": emotion}):
            raise HTTPException(409, "Cyber Buddy is offline.")
        hub.add_activity(f"Owner set the emotion to {emotion.lower()}")
        await hub.broadcast_status()
        return {"delivered": True, "emotion": emotion}


# ---------------- WebSockets ----------------

async def _receive_json(websocket: WebSocket, timeout: float | None = None) -> dict | None:
    """Reads one JSON object. Returns None for oversized or invalid frames."""
    if timeout is None:
        text = await websocket.receive_text()
    else:
        text = await asyncio.wait_for(websocket.receive_text(), timeout=timeout)
    if len(text) > MAX_WS_FRAME:
        return None
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        return None
    return data if isinstance(data, dict) else None


async def _reject(websocket: WebSocket, code: int, reason: str) -> None:
    """Tells the ESP32 why it was refused (its WebSocket library hides close codes), then closes."""
    try:
        await websocket.send_json({"type": "rejected", "code": code, "reason": reason})
    except Exception:
        pass
    await websocket.close(code=code, reason=reason)


def _add_websocket_routes(app: FastAPI) -> None:

    @app.websocket("/ws/device")
    async def device_socket(websocket: WebSocket):
        """The ESP32 connects here (outgoing from the robot, so no open ports at home).

        First message must be: {"type": "hello", "device_id": "...", "token": "...", "firmware": "...",
        "personality": "NORMAL"}  (personality is optional: the mode the robot remembers)
        """
        settings: Settings = websocket.app.state.settings
        hub: Hub = websocket.app.state.hub
        await websocket.accept()

        try:
            hello = await _receive_json(websocket, timeout=10)
        except (asyncio.TimeoutError, WebSocketDisconnect):
            return
        if not hello or hello.get("type") != "hello":
            await _reject(websocket, 4400, "send hello first")
            return
        if not settings.device_token:
            await _reject(websocket, 4503, "DEVICE_TOKEN is not set on the server")
            return
        if not safe_equals(str(hello.get("token", "")), settings.device_token):
            log.warning("Device connection with a wrong token from %s", client_ip(websocket))
            await asyncio.sleep(1)
            await _reject(websocket, 4401, "wrong device token: CLOUD_DEVICE_TOKEN must equal DEVICE_TOKEN")
            return
        if str(hello.get("device_id", "")) != settings.device_id:
            await _reject(websocket, 4403, "unknown device id: CLOUD_DEVICE_ID must equal DEVICE_ID")
            return

        hub.adopt_device_personality(hello.get("personality"))
        await hub.device_connected(websocket, str(hello.get("firmware", "")))
        await websocket.send_json({
            "type": "welcome",
            "device_id": settings.device_id,
            "heartbeat_interval_s": settings.heartbeat_interval_s,
            "personality": hub.personality,      # the robot switches to it right away
        })

        try:
            while True:
                msg = await _receive_json(websocket)
                if msg is None:
                    continue
                kind = msg.get("type")
                if kind in ("heartbeat", "state"):
                    await hub.update_report(msg)
                elif kind == "chat":
                    hub.touch_device()
                    await _device_chat(websocket.app, msg)
                elif kind == "error":
                    hub.touch_device()
                    hub.add_device_error(msg.get("message"))
                else:
                    hub.touch_device()
        except WebSocketDisconnect:
            pass
        finally:
            await hub.device_disconnected(websocket)

    async def _device_chat(app: FastAPI, msg: dict) -> None:
        """A message typed in the ESP32's Serial Monitor."""
        hub: Hub = app.state.hub
        message = msg.get("message")
        if not isinstance(message, str) or not message.strip() or len(message) > MAX_MESSAGE_LENGTH:
            await hub.send_to_device({"type": "chat_error", "error": "Message must be 1-500 characters."})
            return
        if not app.state.device_chat_limiter.allow("device"):
            await hub.send_to_device({"type": "chat_error", "error": "Too many messages, wait a moment."})
            return

        async def worker():
            try:
                await run_chat(hub, app.state.ai, message.strip(), "device")
            except AIError:
                pass   # already reported to the device and the website
            except Exception:
                log.exception("Device chat failed")
                await hub.send_to_device({"type": "chat_error", "error": "Server error."})

        # Don't block the socket while the AI thinks (heartbeats keep flowing).
        asyncio.create_task(worker())

    @app.websocket("/ws/live")
    async def live_socket(websocket: WebSocket):
        """Live updates for the website. Public viewers get status; the owner also gets chat.

        Send {"type": "auth", "token": "<session token>"} to become the owner.
        """
        settings: Settings = websocket.app.state.settings
        hub: Hub = websocket.app.state.hub
        await websocket.accept()
        viewer = Viewer(websocket=websocket)
        hub.add_viewer(viewer)
        try:
            await websocket.send_json({"type": "status", "status": hub.status(owner=False)})
            while True:
                msg = await _receive_json(websocket)
                if msg is None:
                    continue
                kind = msg.get("type")
                if kind == "auth":
                    if verify_session_token(settings, str(msg.get("token", ""))):
                        viewer.owner = True
                        await websocket.send_json({"type": "auth_ok"})
                        await websocket.send_json({"type": "status", "status": hub.status(owner=True, unlocked=viewer.unlocked)})
                        await websocket.send_json({"type": "history",
                                                   "entries": [mask_entry(e, viewer.unlocked) for e in hub.history]})
                    else:
                        await websocket.send_json({"type": "auth_failed"})
                elif kind == "unlock":
                    # Reveals the hidden personalities on this connection.
                    if verify_unlock_token(settings, str(msg.get("token", ""))):
                        viewer.unlocked = True
                        await websocket.send_json({"type": "unlock_ok"})
                        await websocket.send_json({"type": "status", "status": hub.status(owner=viewer.owner, unlocked=True)})
                        if viewer.owner:
                            await websocket.send_json({"type": "history", "entries": list(hub.history)})
                    else:
                        await websocket.send_json({"type": "unlock_failed"})
                elif kind == "ping":
                    await websocket.send_json({"type": "pong"})
        except WebSocketDisconnect:
            pass
        finally:
            hub.remove_viewer(viewer)


app = create_app()
