# Cyber Buddy: Web Platform

[![CI](https://github.com/mraffay1738-cloud/Cyber-Buddy-Web/actions/workflows/ci.yml/badge.svg)](https://github.com/mraffay1738-cloud/Cyber-Buddy-Web/actions/workflows/ci.yml)
[![Live demo](https://img.shields.io/badge/live-cyber--buddy--marx.onrender.com-e8742a)](https://cyber-buddy-marx.onrender.com)

The online side of **Cyber Buddy**, an ESP32 desktop robot with an animated OLED face, touch sensors and a servo-driven head.

This repository contains the server and website. The robot firmware lives in its own repository: [Cyber-Buddy](https://github.com/mraffay1738-cloud/Cyber-Buddy).

- **Website**: a live dashboard with six pages: Dashboard, AI Chat, Device Status, Emotion Monitor, Hardware & Connections and About.
- **Server**: FastAPI. It:
  - talks to the AI (OpenRouter),
  - keeps the robot's live connection,
  - pushes updates to every open browser.
- **Robot link**: the ESP32 dials **out** to the server over a secure WebSocket. Nothing on the home network has to be opened.

```
Browser ──HTTPS / WebSocket──▶  Cyber Buddy server  ◀──secure WebSocket── ESP32 robot
                                      │
                                      └──HTTPS──▶ OpenRouter (AI)
```

## What works today

| Feature | Status |
|---|---|
| Website: all six pages, responsive, cream/black/burnt-orange theme | ✅ Done |
| Virtual OLED: pixel-for-pixel port of all 11 firmware faces | ✅ Done |
| Owner login (signed sessions, rate limited) | ✅ Done |
| AI chat from the website, same prompt and 9 emotions as the robot | ✅ Done (needs `OPENROUTER_API_KEY`) |
| Live robot status: online/offline from real heartbeats only | ✅ Done |
| Emotion sync: website chat → robot's OLED, robot → dashboard | ✅ Done |
| Owner remote emotion buttons | ✅ Done |
| Personality modes: Normal, Roast, Crazy, Shayar 🌙, Ustad 📚 (own AI voice, own animated OLED face, own head movement) | ✅ Done |
| Hidden personalities behind a password: Mehbooba ❤️, Kela Kha Gya 🍌, Ammi 👩‍🍳 | ✅ Done |
| Robot reconnects by itself (backoff 2 s → 60 s, re-registers) | ✅ Done |
| Automated tests (27 backend tests; browser-checked frontend) | ✅ Done |
| ESP32 cloud mode (`cloud_link.cpp` in the firmware repo) | ✅ Builds. ⏳ Needs a test on the real robot |
| Online deployment | ⏳ Needs a hosting account (see [DEPLOYMENT.md](docs/DEPLOYMENT.md)) |
| Photos on the Hardware page | ⏳ Add your own to `frontend/assets/photos/` |
| Voice input/output | 📋 Planned (needs a microphone and speaker) |

**Real data only.** The website never fakes the robot being online. It shows "Online" only while heartbeats arrive. Values it can't know are shown as "—".

## Run it on your laptop

You need Python 3.11 or newer.

1. Double-click **`run_server.bat`**, or run `.\run_server.ps1` in PowerShell.
2. The first run creates `backend\.env` from the template and stops. Open that file and fill it in:
   - `OPENROUTER_API_KEY`: your OpenRouter key (for chat)
   - `OWNER_PASSWORD`: the password you'll type on the website
   - `SESSION_SECRET` and `DEVICE_TOKEN`: random values. Make each one with:
     ```
     python -c "import secrets; print(secrets.token_urlsafe(32))"
     ```
3. Run the script again, then open **http://localhost:8000**.

API docs are at http://localhost:8000/docs.

To connect the real robot, see [docs/ESP32_SETUP.md](docs/ESP32_SETUP.md).

## Tests

```powershell
cd backend
.\venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\venv\Scripts\python.exe -m pytest -q
```

The tests use a fake AI and a simulated robot. They need no API key and no hardware.

## Project layout

```
backend/
  app/
    main.py       HTTP routes, WebSockets (/ws/device for the robot, /ws/live for browsers)
    hub.py        live robot state, heartbeat watchdog, broadcasting
    chat.py       one chat turn: AI call, history, sending the emotion to the robot
    ai.py         OpenRouter client + the shared system prompt
    security.py   owner sessions, rate limiting
    config.py     settings from environment variables
    emotions.py   the 9 emotion names shared with the firmware
    personalities.py  all 8 personalities: prompts, names, moods, which are hidden
  tests/          pytest suite
  .env.example    every setting, documented
frontend/
  index.html      all seven pages (no build step)
  css/styles.css  theme
  js/             app.js (pages), oled.js (face renderer), chat.js, personality.js, unlock.js, live.js, auth.js, api.js
docs/             API, deployment, ESP32 setup
render.yaml       one-click Render deployment
Dockerfile        for a VPS or any Docker host
```

## Security

- Secrets are environment variables only. `.env` is git-ignored, and the server logs which secrets are missing, never their values.
- The AI key stays on the server. It is never sent to the browser or the ESP32.
- Chat and robot controls need the owner login. Everything else is public and read-only.
- The public status hides the robot's Wi-Fi name, local IP and memory figures.
- Rate limits apply to login, website chat and robot chat. A failed login is slowed down, and an IP gets at most 20 wrong passwords an hour.
- Hidden personalities need a second password (`SECRET_MODES_PASSWORD`), checked only on the server; until then they are masked as "Secret Mode" everywhere.
- The interactive API docs (`/docs`) are off on the live server (`API_DOCS`).
- Security headers: HTTPS-only (HSTS), no camera / microphone / location access, cross-origin isolation, and a CSP that only lets the page connect back to its own server.
- CI deploys only after every test passes, and the full git history has been checked for leaked secrets.
- Every input is validated, and messages are limited to 500 characters.
- A strict Content-Security-Policy is set, the site can't be framed, and robot data is shown as text, never as HTML.
- Robot WebSocket frames are capped in size, and the device must send its token within 10 seconds.

- The ESP32's connection is encrypted and the server's certificate is verified against pinned root certificates, so nobody on the robot's Wi-Fi can impersonate the server. See [ESP32_SETUP.md](docs/ESP32_SETUP.md#security-note).

## Documentation

- [docs/API.md](docs/API.md): HTTP and WebSocket API
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): Render (free or paid), a VPS, or Docker
- [docs/ESP32_SETUP.md](docs/ESP32_SETUP.md): connecting the robot
