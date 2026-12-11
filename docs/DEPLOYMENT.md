# Deploying Cyber Buddy online

The server is a normal Python web app: one process, no database. The same code runs on all three options below. Only the hosting changes.

| Option | Cost | Always on? | Good for |
|---|---|---|---|
| Render Free | Free | No: sleeps after 15 min without web requests | Demos, getting started |
| Render Starter (paid) | ~$7/month | Yes | A permanent portfolio link |
| VPS (Hetzner, DigitalOcean…) | ~$4–6/month | Yes | Full control |

Whichever you pick, set these **environment variables** on the host. Never commit them. `backend/.env.example` explains each one.

| Variable | Value |
|---|---|
| `OPENROUTER_API_KEY` | Your OpenRouter key |
| `OWNER_PASSWORD` | A long password for the website login |
| `SESSION_SECRET` | A random value |
| `DEVICE_TOKEN` | A random value, the same as `CLOUD_DEVICE_TOKEN` in the robot's `secrets.h` |
| `SECRET_MODES_PASSWORD` | The password that unlocks the hidden personalities (Mehbooba, Kela Kha Gya, Ammi). Empty = they stay locked |
| `API_DOCS` | Leave unset (off) on a public server: `/docs` would show everyone a map of the API |
| `TRUST_PROXY` | `true` on Render or behind nginx; `false` when reached directly |

To make a random value:

```
python -c "import secrets; print(secrets.token_urlsafe(32))"
```

---

## Option 1: Render (free or paid)

1. Push this repository to GitHub.
2. On [render.com](https://render.com): **New → Blueprint**, then pick the repository. Render reads `render.yaml`.
3. Fill in the secret values it asks for: `OPENROUTER_API_KEY`, `OWNER_PASSWORD` and `DEVICE_TOKEN`. `SESSION_SECRET` is generated for you.
4. Wait for the deploy, then open `https://<your-service>.onrender.com`.
5. Put `<your-service>.onrender.com` into the robot's `CLOUD_HOST`. See [ESP32_SETUP.md](ESP32_SETUP.md).

### Deploy automatically after the tests pass

GitHub Actions (`.github/workflows/ci.yml`) runs the tests on every push. Its last job, **Deploy to Render**, starts a Render deploy, but only on `main` and only when every check passed, so a broken commit never goes live.

One-time setup:
1. In Render, open the service, then **Settings**, and copy the **Deploy Hook** URL. It works like a password.
2. On GitHub, open the repository, then **Settings → Secrets and variables → Actions → New repository secret**. Name it `RENDER_DEPLOY_HOOK` and paste the URL.

Without the secret, the job prints a notice and skips the deploy. You can still deploy by hand in Render with **Manual Deploy → Deploy latest commit**.

**To move to an always-on paid instance later**, change `plan: free` to `plan: starter` in `render.yaml`, or change the plan in the dashboard. No code changes are needed.

### How the robot copes with Render Free sleeping

Render Free stops the server after 15 minutes without web requests. The next request starts it again, which takes about 30–60 s (a "cold start"). The robot handles this **by itself**. Nobody has to open the website.

- **When the robot powers on**, it connects to the server. If the server is asleep, that connection attempt wakes it up. The robot waits up to 75 s for the answer.
- **If it can't connect**, it retries after 2 s, then 4, 8, 16, 32 and 60 s (with a little randomness), until it gets through.
- **While it is connected**, it calls `/api/health` every 10 minutes (`CLOUD_KEEP_AWAKE_MIN` in the firmware's `config.h`). This keeps the server from falling asleep under it.
- **If the server restarts anyway** (a new deploy, or maintenance), the connection drops. The robot notices through missing WebSocket pings, reconnects, and registers again.

Two consequences:
- Free instances have **750 hours a month**. One always-awake service uses about 744 hours in a 31-day month, so it just fits. Don't run a second free service on the same account.
- In-memory data (chat history, the activity list) is reset whenever the server restarts.

On a paid instance or a VPS, set `CLOUD_KEEP_AWAKE_MIN` to `0` in the firmware. It isn't needed there.

---

## Option 2: VPS with Docker (Hetzner, DigitalOcean, …)

Use an Ubuntu server with Docker installed.

```bash
git clone https://github.com/<you>/Cyber_Buddy_Web.git
cd Cyber_Buddy_Web
cp backend/.env.example backend/.env     # then edit it: nano backend/.env
docker build -t cyber-buddy .
docker run -d --name cyber-buddy --restart unless-stopped \
  -p 127.0.0.1:8000:8000 --env-file backend/.env cyber-buddy
```

Then put **nginx** (with a free Let's Encrypt certificate from `certbot --nginx`) in front for HTTPS. WebSockets need the two `Upgrade` lines:

```nginx
server {
    server_name buddy.example.com;

    location / {
        proxy_pass http://127.0.0.1:8000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout 120s;
    }
}
```

Set `TRUST_PROXY=true` in `.env`, because nginx is in front.

**Without Docker** (systemd): create a venv in `backend/`, install `requirements.txt`, and run this as a service:

```
uvicorn app.main:app --host 127.0.0.1 --port 8000
```

### Run only one server process

The live robot connection is kept in memory. Run **one** process: no `--workers 4`, and only one replica.

---

## Hosting the website separately (optional)

By default, the server also serves the website, which is simplest. To host `frontend/` elsewhere (for example GitHub Pages):

1. In `frontend/index.html`, set `<meta name="cyberbuddy-api" content="https://<your-server>">`.
2. On the server, set `ALLOWED_ORIGINS=https://<your-pages-site>`.

## Checking a deployment

- `https://<host>/api/health` should answer `{"status":"online",…}`.
- The server log lists any **missing** secrets at startup, by name only.
- The website's top bar shows the robot pill. "Robot online" appears within a few seconds of the robot connecting.
