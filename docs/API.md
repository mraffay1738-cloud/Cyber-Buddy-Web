# Cyber Buddy API

Interactive docs are served by the running server at `/docs`.

**Auth:**
- 🔓 public
- 🔒 owner: send `Authorization: Bearer <token>`, where the token comes from `/api/auth/login`.

Errors look like `{"detail": "message"}`.

## HTTP

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/health` | 🔓 | `{"status":"online","version":"1.0.0"}`. Used by uptime checks and the robot's keep-awake ping. |
| GET | `/api/status` | 🔓 / 🔒 | Server, robot and activity snapshot. The owner also sees `ssid`, `ip`, `free_heap`, reconnect counters, `errors` and `connections`. |
| GET | `/api/emotions` | 🔓 | The 9 emotion names. |
| POST | `/api/auth/login` | 🔓 | `{"password"}` returns `{"token","expires_at"}` (Unix seconds). Allows 5 attempts a minute per IP. |
| GET | `/api/auth/session` | 🔓 | `{"owner": true/false}` for the sent token. |
| POST | `/api/chat` | 🔒 | `{"message"}` (1–500 characters) returns `{"user", "ai", "delivered_to_device"}`. The AI entry includes `emotion`. Returns 502 if the AI fails and 429 if rate limited. |
| GET | `/api/history` | 🔒 | `{"entries":[…]}`: the last 100 chat entries (in memory). |
| DELETE | `/api/history` | 🔒 | Clears the history. |
| POST | `/api/device/command` | 🔒 | `{"command":"set_emotion","emotion":"HAPPY"}`. Returns 409 if the robot is offline and 422 for an unknown emotion. |

A chat entry looks like this:

```json
{"id": 7, "role": "ai", "text": "Hi!", "source": "web", "emotion": "HAPPY", "time": "2026-12-09T14:00:00Z"}
```

Here `source` is `web` or `device` (typed in the robot's Serial Monitor).

The status shape:

```json
{
  "server": {"online": true, "uptime_s": 120, "time": "…"},
  "device": {
    "id": "cyber-buddy-01", "online": true, "has_reported": true, "firmware": "2.0.0",
    "last_heartbeat": "…", "last_heartbeat_age_s": 3.2, "connected_since": "…",
    "report": {"uptime_s": 3600, "rssi": -58, "mood": "NEUTRAL", "expression": "CURIOUS",
               "chat_emotion": "CURIOUS", "thinking": false, "last_interaction_s": 4}
  },
  "activity": [{"time": "…", "text": "Cyber Buddy connected to the server"}],
  "heartbeat_interval_s": 10,
  "offline_after_s": 30
}
```

## WebSocket `/ws/live` (browsers)

On connect, the server sends `{"type":"status","status":{…}}` (the public version).

| Client sends | Server answers |
|---|---|
| `{"type":"auth","token":"…"}` | `auth_ok`, then the owner `status`, then `{"type":"history","entries":[…]}`, or `auth_failed` |
| `{"type":"ping"}` | `{"type":"pong"}` |

Pushed by the server:
- To everyone: `status`, on every heartbeat or state change.
- To the owner only: `chat` (`entry`), `thinking` (`on`, `source`), `chat_error` (`error`, `source`), `history_cleared`.

## WebSocket `/ws/device` (the ESP32)

1. The robot sends:
   ```json
   {"type":"hello","device_id":"cyber-buddy-01","token":"…","firmware":"2.0.0"}
   ```
   It must arrive within 10 s.
2. The server answers `{"type":"welcome","device_id":"…","heartbeat_interval_s":10}`.
3. Or the server refuses with `{"type":"rejected","code":4401,"reason":"…"}` and closes with that code:

| Code | Meaning |
|---|---|
| 4400 | First message wasn't `hello` |
| 4401 | Wrong token |
| 4403 | Unknown device id |
| 4503 | The server has no `DEVICE_TOKEN` |
| 4408 | Heartbeats stopped (closed by the watchdog) |
| 4409 | Replaced by a newer connection from the same robot |

Robot → server:

| Message | Fields |
|---|---|
| `heartbeat` / `state` | Any of `uptime_s`, `rssi`, `ssid`, `ip`, `mood`, `expression`, `chat_emotion`, `thinking`, `last_interaction_s`, `free_heap`, `wifi_reconnects`, `server_reconnects`. Unknown fields are ignored. |
| `chat` | `message` (1–500 characters, 20 a minute) |
| `error` | `message`, shown to the owner under "Reported errors" |

Server → robot:

| Message | Meaning |
|---|---|
| `thinking` | Someone is chatting on the website. Show the thinking face. |
| `chat_result` | `reply`, `emotion`, `source`: show the emotion |
| `chat_error` | `error`: stop thinking |
| `set_emotion` | `emotion`: the owner pressed an emotion button |

The robot counts as offline when no message arrives for `DEVICE_OFFLINE_AFTER_S` (30 s by default).
