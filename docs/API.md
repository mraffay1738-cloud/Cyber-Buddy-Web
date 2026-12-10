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
| POST | `/api/device/command` | 🔒 | `{"command":"set_emotion","emotion":"HAPPY"}`. Returns 409 if the robot is offline or a personality mode is on, and 422 for an unknown emotion. |
| GET | `/api/personalities` | 🔓 | `{"active","personalities":[…],"locked","unlocked"}`: id, name, tagline, description, face, head, placeholder, uses_emotions, moods, hidden. Hidden personalities are only listed with a valid `X-Unlock-Token`; `locked` counts the ones left out. The prompts stay on the server. |
| POST | `/api/personalities/unlock` | 🔓 | `{"password"}` checked against `SECRET_MODES_PASSWORD` returns `{"token","expires_at"}`. Send it as the `X-Unlock-Token` header. 401 wrong password, 503 when no password is set on the server, 429 after 5 tries a minute. |
| POST | `/api/personality` | 🔒 | `{"personality":"GF"}` (`NORMAL`, `GF`, `ROAST`, `CRAZY`, `KELA`, `AMMI`, `SHAYAR`, `USTAD`) returns `{"personality","delivered_to_device"}`. Stays on until switched again; an offline robot gets it when it reconnects. 422 for an unknown id. |

### Personalities

Only one is on at a time. `NORMAL` answers with `{"reply","emotion"}`; `GF`, `ROAST`, `CRAZY` and `KELA` answer in character with `{"reply"}` (plain text and cut-off JSON are accepted too) and their entries have `emotion: null`. Each chat also sends the AI the last exchanges of the same personality (3, or 5 for `KELA`), so it remembers the conversation.

`KELA` (Kela Kha Gya) also has a mood: the AI answers `{"reply","mood"}` with `NARAZ` (sulking, the default) or `MAAN_GAYA` (forgiven). The mood is stored in the chat entry (`mood`), sent to the robot in `chat_result`, and the robot's face follows it. Other personalities have `mood: null`.

Every AI request has a hard deadline (2 × `AI_TIMEOUT_S`), and an unusable answer is asked for once more if there is time. While a special mode is on, the robot shows that mode's face, and its touch pads, sleep and emotion faces are off.

`/api/status` includes `"personality": {"id","name","since"}`.

`USTAD` also has moods: `TEACHING` (default), `CORRECT` or `WRONG` for your answer to its quiz question.

**Hidden personalities** (`GF` Mehbooba, `KELA`, `AMMI`) need the unlock token, even for the owner: without it they are not listed, can't be switched on (422, like an unknown id), and when one is active everything shows `"SECRET"` / "Secret Mode 🔒" instead: the status, the robot's reported `personality` and `expression`, chat entries' `personality`, and the live `personality` message.

A chat entry looks like this:

```json
{"id": 7, "role": "ai", "text": "Hi!", "source": "web", "emotion": "HAPPY", "personality": "NORMAL", "mood": null, "time": "2026-12-09T14:00:00Z"}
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
| `{"type":"unlock","token":"…"}` | `unlock_ok`, then an unmasked `status` (and `history` for the owner), or `unlock_failed` |
| `{"type":"ping"}` | `{"type":"pong"}` |

Pushed by the server:
- To everyone: `status`, on every heartbeat or state change.
- To everyone: `personality` (`personality`) when the owner switches modes.
- To the owner only: `chat` (`entry`), `thinking` (`on`, `source`), `chat_error` (`error`, `source`), `history_cleared`.

## WebSocket `/ws/device` (the ESP32)

1. The robot sends:
   ```json
   {"type":"hello","device_id":"cyber-buddy-01","token":"…","firmware":"2.0.0","personality":"NORMAL"}
   ```
   It must arrive within 10 s. `personality` is the mode the robot remembers (saved in flash). If the owner hasn't picked a mode since the server started (for example after a restart), the server adopts it.
2. The server answers `{"type":"welcome","device_id":"…","heartbeat_interval_s":10,"personality":"NORMAL"}`, and the robot switches to that mode.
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
| `heartbeat` / `state` | Any of `uptime_s`, `rssi`, `ssid`, `ip`, `mood`, `expression`, `chat_emotion`, `thinking`, `last_interaction_s`, `personality`, `reacting`, `persona_mood`, `free_heap`, `wifi_reconnects`, `server_reconnects`. Unknown fields are ignored. `expression` is `GF`, `ROAST`, `CRAZY` or `KELA` in a personality mode, `persona_mood` is `NARAZ` / `MAAN_GAYA` in `KELA`, and `reacting` is true while that face reacts to a reply. |
| `chat` | `message` (1–500 characters, 20 a minute) |
| `error` | `message`, shown to the owner under "Reported errors" |

Server → robot:

| Message | Meaning |
|---|---|
| `thinking` | Someone is chatting on the website. Show the thinking face. |
| `chat_result` | `reply`, `emotion`, `source`, `personality`, and `mood` for personalities that have one: show the emotion, or in a personality mode play that face's reaction |
| `chat_error` | `error`: stop thinking |
| `set_emotion` | `emotion`: the owner pressed an emotion button (ignored in a personality mode) |
| `set_personality` | `personality`: switch modes and remember it |

The robot counts as offline when no message arrives for `DEVICE_OFFLINE_AFTER_S` (30 s by default).
