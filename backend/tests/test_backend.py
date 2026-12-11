"""Backend tests. Run from backend/:   python -m pytest -q

They use a simulated ESP32 (a WebSocket client) and a fake AI, so no API key,
network or hardware is needed.
"""

import time

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.ai import AIError, AIResult, parse_ai_content
from app.config import Settings
from app.main import create_app

PASSWORD = "test-owner-password"
SECRET_MODES = "test-secret-modes"
DEVICE_TOKEN = "test-device-token"


def make_settings(**overrides) -> Settings:
    settings = Settings(
        openrouter_api_key="test-key",
        owner_password=PASSWORD,
        session_secret="test-session-secret",
        device_token=DEVICE_TOKEN,
        device_id="cyber-buddy-01",
        heartbeat_interval_s=10,
        device_offline_after_s=30,
        chat_rate_per_min=100,
        login_rate_per_min=100,
        secret_modes_password=SECRET_MODES,
    )
    for key, value in overrides.items():
        setattr(settings, key, value)
    return settings


class FakeAI:
    def __init__(self, reply="Hello! Nice to meet you.", emotion="HAPPY", fail=False, mood=None):
        self.reply, self.emotion, self.fail, self.mood = reply, emotion, fail, mood
        self.calls = []

    async def ask(self, message, personality="NORMAL", context=None):
        self.calls.append(message)
        self.personalities = getattr(self, "personalities", []) + [personality]
        self.contexts = getattr(self, "contexts", []) + [list(context or [])]
        if self.fail:
            raise AIError("The AI model did not answer in time. Please try again.")
        return AIResult(self.reply, self.emotion, self.mood)


@pytest.fixture
def make_client():
    clients = []

    def _make(**overrides):
        app = create_app(make_settings(**overrides))
        app.state.ai = FakeAI()
        client = TestClient(app)
        client.__enter__()          # runs startup (heartbeat watchdog)
        client.open_sockets = []    # simulated ESP32 connections, closed at the end
        clients.append(client)
        return client

    yield _make
    for client in clients:
        for ws in reversed(client.open_sockets):
            try:
                ws.__exit__(None, None, None)
            except Exception:
                pass
        client.__exit__(None, None, None)


def login(client) -> dict:
    token = client.post("/api/auth/login", json={"password": PASSWORD}).json()["token"]
    return {"Authorization": f"Bearer {token}"}


def unlocked(client, headers: dict) -> dict:
    """Owner headers plus the unlock token for the hidden personalities."""
    token = client.post("/api/personalities/unlock", json={"password": SECRET_MODES}).json()["token"]
    return {**headers, "X-Unlock-Token": token}


def connect_device(client, token=DEVICE_TOKEN, device_id="cyber-buddy-01", personality=None):
    ws = client.websocket_connect("/ws/device")
    sock = ws.__enter__()
    client.open_sockets.append(ws)
    hello = {"type": "hello", "device_id": device_id, "token": token, "firmware": "test-1.0"}
    if personality:
        hello["personality"] = personality
    sock.send_json(hello)
    return ws, sock


def heartbeat(sock, **fields):
    data = {"type": "heartbeat", "uptime_s": 42, "rssi": -50, "ssid": "ESP_TEST",
            "ip": "10.0.0.5", "mood": "IDLE", "expression": "IDLE",
            "chat_emotion": "NEUTRAL", "thinking": False, "last_interaction_s": 3}
    data.update(fields)
    sock.send_json(data)


def wait_for(predicate, timeout=3.0):
    end = time.time() + timeout
    while time.time() < end:
        if predicate():
            return True
        time.sleep(0.05)
    return False


# ---------------- AI parsing (same rules as the firmware's local server) ----------------

def test_parse_plain_json():
    result = parse_ai_content('{"reply": "Hi!", "emotion": "EXCITED"}')
    assert (result.reply, result.emotion) == ("Hi!", "EXCITED")


def test_parse_code_fence_and_unknown_emotion():
    result = parse_ai_content('```json\n{"reply": "Hmm", "emotion": "BORED"}\n```')
    assert (result.reply, result.emotion) == ("Hmm", "NEUTRAL")


@pytest.mark.parametrize("content", [None, "", "not json", '{"emotion": "HAPPY"}', "[1, 2]"])
def test_parse_rejects_bad_answers(content):
    with pytest.raises(AIError):
        parse_ai_content(content)


# ---------------- public API ----------------

def test_health_and_security_headers(make_client):
    client = make_client()
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json()["status"] == "online"
    assert "default-src 'self'" in response.headers["content-security-policy"]


def test_status_is_offline_without_device(make_client):
    device = make_client().get("/api/status").json()["device"]
    assert device["online"] is False
    assert device["has_reported"] is False


def test_frontend_is_served(make_client):
    response = make_client().get("/")
    assert response.status_code == 200
    assert "Cyber Buddy" in response.text


# ---------------- owner login ----------------

def test_login(make_client):
    client = make_client()
    assert client.post("/api/auth/login", json={"password": "wrong"}).status_code == 401
    headers = login(client)
    assert client.get("/api/auth/session", headers=headers).json() == {"owner": True}
    assert client.get("/api/auth/session").json() == {"owner": False}


def test_tampered_token_is_rejected(make_client):
    client = make_client()
    headers = login(client)
    headers["Authorization"] = headers["Authorization"][:-2] + "xx"
    assert client.get("/api/auth/session", headers=headers).json() == {"owner": False}


def test_login_rate_limit(make_client):
    client = make_client(login_rate_per_min=3)
    codes = [client.post("/api/auth/login", json={"password": "x"}).status_code for _ in range(4)]
    assert codes[-1] == 429


# ---------------- chat ----------------

def test_chat_requires_login(make_client):
    assert make_client().post("/api/chat", json={"message": "hi"}).status_code == 401


def test_chat_returns_reply_and_emotion(make_client):
    client = make_client()
    response = client.post("/api/chat", json={"message": "Hello Cyber Buddy!"}, headers=login(client))
    body = response.json()
    assert response.status_code == 200
    assert body["ai"]["text"] == "Hello! Nice to meet you."
    assert body["ai"]["emotion"] == "HAPPY"
    assert body["delivered_to_device"] is False          # no ESP32 connected
    history = client.get("/api/history", headers=login(client)).json()["entries"]
    assert [e["role"] for e in history] == ["user", "ai"]


def test_chat_validation_and_ai_failure(make_client):
    client = make_client()
    headers = login(client)
    assert client.post("/api/chat", json={"message": ""}, headers=headers).status_code == 422
    assert client.post("/api/chat", json={"message": "x" * 501}, headers=headers).status_code == 422
    client.app.state.ai = FakeAI(fail=True)
    assert client.post("/api/chat", json={"message": "hi"}, headers=headers).status_code == 502


def test_chat_rate_limit(make_client):
    client = make_client(chat_rate_per_min=2)
    headers = login(client)
    codes = [client.post("/api/chat", json={"message": "hi"}, headers=headers).status_code for _ in range(3)]
    assert codes == [200, 200, 429]


def test_clear_history(make_client):
    client = make_client()
    headers = login(client)
    client.post("/api/chat", json={"message": "hi"}, headers=headers)
    assert client.delete("/api/history", headers=headers).status_code == 200
    assert client.get("/api/history", headers=headers).json()["entries"] == []


# ---------------- ESP32 connection ----------------

def test_device_wrong_token_is_rejected(make_client):
    client = make_client()
    ws, sock = connect_device(client, token="wrong")
    rejected = sock.receive_json()
    assert rejected["type"] == "rejected" and rejected["code"] == 4401
    with pytest.raises(WebSocketDisconnect) as closed:
        sock.receive_json()
    assert closed.value.code == 4401
    assert client.get("/api/status").json()["device"]["online"] is False


def test_device_unknown_id_is_rejected(make_client):
    ws, sock = connect_device(make_client(), device_id="someone-else")
    assert sock.receive_json()["code"] == 4403
    with pytest.raises(WebSocketDisconnect) as closed:
        sock.receive_json()
    assert closed.value.code == 4403


def test_device_comes_online_and_reports(make_client):
    client = make_client()
    ws, sock = connect_device(client)
    assert sock.receive_json()["type"] == "welcome"
    heartbeat(sock, mood="HAPPY", expression="HAPPY")
    assert wait_for(lambda: client.get("/api/status").json()["device"]["report"].get("mood") == "HAPPY")

    public = client.get("/api/status").json()["device"]
    assert public["online"] is True
    assert public["firmware"] == "test-1.0"
    assert "ip" not in public["report"] and "ssid" not in public["report"]   # private

    owner = client.get("/api/status", headers=login(client)).json()["device"]
    assert owner["report"]["ip"] == "10.0.0.5"
    client.open_sockets.remove(ws)
    ws.__exit__(None, None, None)
    assert wait_for(lambda: client.get("/api/status").json()["device"]["online"] is False)


def test_device_goes_offline_when_heartbeats_stop(make_client):
    client = make_client(device_offline_after_s=1)
    ws, sock = connect_device(client)
    sock.receive_json()
    heartbeat(sock)
    assert wait_for(lambda: client.get("/api/status").json()["device"]["online"] is True)
    # No more heartbeats: the watchdog must report OFFLINE (it checks every 2 s).
    assert wait_for(lambda: client.get("/api/status").json()["device"]["online"] is False, timeout=5)


def test_device_reconnect_re_registers(make_client):
    client = make_client()
    ws1, sock1 = connect_device(client)
    sock1.receive_json()
    ws2, sock2 = connect_device(client)               # e.g. after a Wi-Fi drop
    assert sock2.receive_json()["type"] == "welcome"
    heartbeat(sock2)
    assert wait_for(lambda: client.get("/api/status").json()["device"]["online"] is True)
    assert client.get("/api/status", headers=login(client)).json()["device"]["connections"] == 2


def test_web_chat_reaches_device(make_client):
    client = make_client()
    ws, sock = connect_device(client)
    sock.receive_json()
    heartbeat(sock)
    response = client.post("/api/chat", json={"message": "Hello Cyber Buddy!"}, headers=login(client))
    assert response.json()["delivered_to_device"] is True
    assert sock.receive_json() == {"type": "thinking", "source": "web"}
    assert sock.receive_json() == {"type": "chat_result", "reply": "Hello! Nice to meet you.",
                                   "emotion": "HAPPY", "source": "web", "personality": "NORMAL"}


def test_device_chat_from_serial_monitor(make_client):
    client = make_client()
    ws, sock = connect_device(client)
    sock.receive_json()
    sock.send_json({"type": "chat", "message": "hi from the serial monitor"})
    reply = sock.receive_json()
    assert reply["type"] == "chat_result" and reply["source"] == "device"
    history = client.get("/api/history", headers=login(client)).json()["entries"]
    assert history[0]["text"] == "hi from the serial monitor" and history[0]["source"] == "device"


def test_set_emotion_command(make_client):
    client = make_client()
    headers = login(client)
    body = {"command": "set_emotion", "emotion": "SURPRISED"}
    assert client.post("/api/device/command", json=body, headers=headers).status_code == 409   # offline
    ws, sock = connect_device(client)
    sock.receive_json()
    heartbeat(sock)
    assert client.post("/api/device/command", json=body, headers=headers).status_code == 200
    assert sock.receive_json() == {"type": "set_emotion", "emotion": "SURPRISED"}
    bad = {"command": "set_emotion", "emotion": "SLEEPY"}
    assert client.post("/api/device/command", json=bad, headers=headers).status_code == 422


# ---------------- live website updates ----------------

def test_live_socket_public_and_owner(make_client):
    client = make_client()
    with client.websocket_connect("/ws/live") as live:
        first = live.receive_json()
        assert first["type"] == "status" and first["status"]["device"]["online"] is False

        live.send_json({"type": "auth", "token": "nonsense"})
        assert live.receive_json()["type"] == "auth_failed"

        token = login(client)["Authorization"].split(" ", 1)[1]
        live.send_json({"type": "auth", "token": token})
        assert live.receive_json()["type"] == "auth_ok"
        assert live.receive_json()["type"] == "status"
        assert live.receive_json()["type"] == "history"


# ---------------- personalities ----------------

def test_parse_plain_text_only_in_character_modes():
    with pytest.raises(AIError):
        parse_ai_content("Hey cutie, I missed you!")
    result = parse_ai_content("Hey cutie, I missed you!", allow_plain_text=True)
    assert (result.reply, result.emotion) == ("Hey cutie, I missed you!", "NEUTRAL")
    wrapped = parse_ai_content('Sure! {"reply": "Burn.", "emotion": "HAPPY"} done')
    assert wrapped.reply == "Burn."


def test_personality_list_is_public_and_switch_is_owner_only(make_client):
    client = make_client()
    body = client.get("/api/personalities").json()
    assert body["active"] == "NORMAL"
    assert [p["id"] for p in body["personalities"]] == ["NORMAL", "ROAST", "CRAZY", "SHAYAR", "USTAD"]
    assert body["locked"] == 3 and body["unlocked"] is False
    assert "prompt" not in body["personalities"][0]                    # prompts stay on the server
    assert client.post("/api/personality", json={"personality": "GF"}).status_code == 401
    headers = login(client)
    assert client.post("/api/personality", json={"personality": "BORED"}, headers=headers).status_code == 422
    response = client.post("/api/personality", json={"personality": "roast"}, headers=headers)
    assert response.status_code == 200 and response.json() == {"personality": "ROAST", "delivered_to_device": False}
    assert client.get("/api/status").json()["personality"]["id"] == "ROAST"


def test_personality_reaches_device_and_locks_emotions(make_client):
    client = make_client()
    headers = login(client)
    ws, sock = connect_device(client)
    assert sock.receive_json()["personality"] == "NORMAL"              # welcome
    heartbeat(sock)
    response = client.post("/api/personality", json={"personality": "CRAZY"}, headers=headers)
    assert response.json()["delivered_to_device"] is True
    assert sock.receive_json() == {"type": "set_personality", "personality": "CRAZY"}
    emotion = {"command": "set_emotion", "emotion": "HAPPY"}
    assert client.post("/api/device/command", json=emotion, headers=headers).status_code == 409
    client.post("/api/personality", json={"personality": "NORMAL"}, headers=headers)
    assert sock.receive_json() == {"type": "set_personality", "personality": "NORMAL"}
    assert client.post("/api/device/command", json=emotion, headers=headers).status_code == 200


def test_chat_uses_the_active_personality_and_its_memory(make_client):
    client = make_client()
    headers = login(client)
    client.post("/api/chat", json={"message": "normal hi"}, headers=headers)
    headers = unlocked(client, headers)
    client.post("/api/personality", json={"personality": "GF"}, headers=headers)
    first = client.post("/api/chat", json={"message": "hi babe"}, headers=headers).json()
    client.post("/api/chat", json={"message": "miss me?"}, headers=headers)
    ai = client.app.state.ai
    assert ai.personalities == ["NORMAL", "GF", "GF"]
    assert ai.contexts[1] == []                                         # normal chat isn't GF memory
    assert [e["text"] for e in ai.contexts[2]] == ["hi babe", "Hello! Nice to meet you."]
    assert first["ai"]["personality"] == "GF" and first["ai"]["emotion"] is None


def test_server_restart_adopts_the_robots_personality(make_client):
    client = make_client()
    ws, sock = connect_device(client, personality="ROAST")
    assert sock.receive_json()["personality"] == "ROAST"
    assert client.get("/api/status").json()["personality"]["id"] == "ROAST"

    chosen = make_client()                                              # owner already picked a mode
    chosen.post("/api/personality", json={"personality": "NORMAL"}, headers=login(chosen))
    ws2, sock2 = connect_device(chosen, personality="GF")
    assert sock2.receive_json()["personality"] == "NORMAL"


def test_parse_reads_a_mood():
    assert parse_ai_content('{"reply": "Jao.", "mood": "naraz"}').mood == "NARAZ"
    assert parse_ai_content('{"reply": "Hi", "emotion": "HAPPY"}').mood is None


def test_kela_mode_sends_its_mood_to_the_robot_and_remembers_longer(make_client):
    client = make_client()
    headers = login(client)
    ws, sock = connect_device(client)
    sock.receive_json()
    heartbeat(sock)
    headers = unlocked(client, headers)
    client.post("/api/personality", json={"personality": "KELA"}, headers=headers)
    assert sock.receive_json() == {"type": "set_personality", "personality": "KELA"}
    client.app.state.ai = FakeAI(reply="Chalo theek hai, maaf kiya... lekin yaad rahega.", mood="MAAN_GAYA")
    for i in range(6):
        body = client.post("/api/chat", json={"message": f"sorry {i}"}, headers=headers).json()
    assert body["ai"]["personality"] == "KELA" and body["ai"]["mood"] == "MAAN_GAYA"
    assert body["ai"]["emotion"] is None
    sock.receive_json()                                                  # thinking
    result = sock.receive_json()
    assert result["type"] == "chat_result" and result["mood"] == "MAAN_GAYA" and result["personality"] == "KELA"
    assert len(client.app.state.ai.contexts[-1]) == 10                   # 5 exchanges of memory
    emotion = {"command": "set_emotion", "emotion": "HAPPY"}
    assert client.post("/api/device/command", json=emotion, headers=headers).status_code == 409


def test_normal_chat_result_has_no_mood(make_client):
    client = make_client()
    body = client.post("/api/chat", json={"message": "hi"}, headers=login(client)).json()
    assert body["ai"]["mood"] is None


def test_cut_off_json_is_rescued_only_in_character_modes():
    cut = '{"reply": "Jao, mujhe koi farq nahi parta", "mood": "NARAZ"'
    with pytest.raises(AIError):
        parse_ai_content(cut)
    result = parse_ai_content(cut, allow_plain_text=True)
    assert (result.reply, result.mood) == ("Jao, mujhe koi farq nahi parta", "NARAZ")


def test_a_hanging_ai_request_gives_up(monkeypatch):
    """OpenRouter can keep a request open forever; the hard deadline must end it."""
    import asyncio
    from app.ai import AIClient

    class Hanging:
        class chat:
            class completions:
                @staticmethod
                async def create(**_):
                    await asyncio.sleep(60)

    client = AIClient(make_settings(ai_timeout_s=0.2))
    monkeypatch.setattr(client, "_get_client", lambda: Hanging)
    started = time.time()
    with pytest.raises(AIError):
        asyncio.run(client.ask("hi", personality="KELA"))
    assert time.time() - started < 5


def test_kela_mood_word_is_removed_from_the_reply(monkeypatch):
    import asyncio
    from types import SimpleNamespace
    from app.ai import AIClient

    def fake(content):
        class Fake:
            class chat:
                class completions:
                    @staticmethod
                    async def create(**_):
                        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=content))])
        return Fake

    client = AIClient(make_settings())
    monkeypatch.setattr(client, "_get_client", lambda: fake('{"reply": "Biryani? Abhi nahi. NARAZ", "mood": "NARAZ"}'))
    assert asyncio.run(client.ask("hi", personality="KELA")).reply == "Biryani? Abhi nahi."
    monkeypatch.setattr(client, "_get_client", lambda: fake('{"reply": "Naraz nahi hoon main!", "mood": "MAAN_GAYA"}'))
    assert asyncio.run(client.ask("hi", personality="KELA")).reply == "Naraz nahi hoon main!"



# ---------------- hidden personalities ----------------

def test_hidden_modes_need_the_password(make_client):
    client = make_client()
    headers = login(client)
    # Locked: a hidden mode can't be switched on, even by the owner, and isn't named.
    response = client.post("/api/personality", json={"personality": "AMMI"}, headers=headers)
    assert response.status_code == 422 and "AMMI" not in response.text
    assert client.post("/api/personalities/unlock", json={"password": "wrong"}).status_code == 401
    token = client.post("/api/personalities/unlock", json={"password": SECRET_MODES}).json()["token"]
    with_token = {"X-Unlock-Token": token}
    body = client.get("/api/personalities", headers=with_token).json()
    assert [p["id"] for p in body["personalities"]] == ["NORMAL", "GF", "ROAST", "CRAZY", "KELA", "AMMI", "SHAYAR", "USTAD"]
    assert body["unlocked"] is True and body["locked"] == 0
    assert client.post("/api/personality", json={"personality": "AMMI"}, headers={**headers, **with_token}).status_code == 200
    # The owner's login token is not an unlock token.
    assert client.get("/api/personalities", headers={"X-Unlock-Token": headers["Authorization"][7:]}).json()["unlocked"] is False


def test_an_active_hidden_mode_stays_secret(make_client):
    client = make_client()
    headers = unlocked(client, login(client))
    ws, sock = connect_device(client)
    sock.receive_json()
    client.post("/api/personality", json={"personality": "KELA"}, headers=headers)
    sock.receive_json()                                                  # set_personality
    heartbeat(sock, personality="KELA", expression="KELA", persona_mood="NARAZ")
    client.app.state.ai = FakeAI(reply="Jao.", mood="NARAZ")
    client.post("/api/chat", json={"message": "hi"}, headers=headers)
    assert wait_for(lambda: client.get("/api/status").json()["device"]["report"].get("expression") == "SECRET")

    public = client.get("/api/status").json()
    assert public["personality"]["id"] == "SECRET" and "Kela" not in str(public)
    assert public["device"]["report"]["personality"] == "SECRET"
    assert client.get("/api/personalities").json()["active"] == "SECRET"
    owner_only = client.get("/api/history", headers=login(client)).json()["entries"]
    assert {e["personality"] for e in owner_only} == {"SECRET"}
    revealed = client.get("/api/status", headers=headers).json()
    assert revealed["personality"]["id"] == "KELA" and revealed["device"]["report"]["expression"] == "KELA"
    assert client.get("/api/history", headers=headers).json()["entries"][-1]["personality"] == "KELA"


def test_hidden_modes_stay_locked_without_a_server_password(make_client):
    client = make_client(secret_modes_password="")
    assert client.post("/api/personalities/unlock", json={"password": "anything"}).status_code == 503


def test_live_socket_unlock(make_client):
    client = make_client()
    headers = unlocked(client, login(client))
    client.post("/api/personality", json={"personality": "AMMI"}, headers=headers)
    with client.websocket_connect("/ws/live") as live:
        assert live.receive_json()["status"]["personality"]["id"] == "SECRET"
        live.send_json({"type": "unlock", "token": headers["X-Unlock-Token"]})
        assert live.receive_json()["type"] == "unlock_ok"
        assert live.receive_json()["status"]["personality"]["id"] == "AMMI"


# ---------------- hardening ----------------

def test_api_docs_are_off_unless_enabled(make_client):
    client = make_client()
    assert client.get("/docs").status_code == 404 and client.get("/openapi.json").status_code == 404
    assert make_client(api_docs=True).get("/openapi.json").status_code == 200


def test_security_headers_on_pages_and_api(make_client):
    client = make_client()
    for path in ("/", "/api/health"):
        headers = client.get(path).headers
        assert headers["strict-transport-security"].startswith("max-age=")
        assert "microphone=()" in headers["permissions-policy"]
        assert headers["cross-origin-opener-policy"] == "same-origin"
        csp = headers["content-security-policy"]
        assert "connect-src 'self' wss://testserver ws://testserver;" in csp and "object-src 'none'" in csp


def test_wrong_passwords_are_capped_per_hour(make_client):
    client = make_client(login_rate_per_min=1000)
    for _ in range(20):
        assert client.post("/api/auth/login", json={"password": "guess"}).status_code == 401
    # Even the right password is refused for the rest of the hour from this IP.
    assert client.post("/api/auth/login", json={"password": PASSWORD}).status_code == 429
