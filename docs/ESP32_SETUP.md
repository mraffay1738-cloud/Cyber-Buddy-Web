# Connecting the ESP32 to the web platform

The firmware (the [Cyber-Buddy](https://github.com/mraffay1738-cloud/Cyber-Buddy) repository) has two connection modes. You choose one in `include/config.h`:

| Mode | The robot talks to | Works from |
|---|---|---|
| `CONNECTION_LOCAL` (default) | The laptop server in `server/` (HTTP) | The same Wi-Fi as the laptop only |
| `CONNECTION_CLOUD` | This web platform (secure WebSocket) | Any Wi-Fi with internet. The website shows the robot live. |

LOCAL mode is unchanged, so it still works as a fallback.

## Switch to cloud mode

1. **Deploy the server first** ([DEPLOYMENT.md](DEPLOYMENT.md)), or run it on your laptop for a test. Note its `DEVICE_TOKEN`.

2. **Edit `include/secrets.h`** (it is git-ignored). Add these lines; the template is in `secrets.example.h`:

   ```cpp
   #define CLOUD_HOST "your-service.onrender.com"   // no https://, no slash
   #define CLOUD_PORT 443
   #define CLOUD_USE_TLS 1
   #define CLOUD_DEVICE_ID "cyber-buddy-01"          // = DEVICE_ID on the server
   #define CLOUD_DEVICE_TOKEN "…"                    // = DEVICE_TOKEN on the server
   ```

3. **Edit `include/config.h`.** Change

   ```cpp
   #define CONNECTION_MODE CONNECTION_LOCAL
   ```

   to `CONNECTION_CLOUD`. On a paid host or a VPS, also set `CLOUD_KEEP_AWAKE_MIN` to `0`.

4. **Upload.** In VS Code: PlatformIO → Upload. Then open the Serial Monitor. You should see:

   ```
   [cloud] Cloud mode: server your-service.onrender.com:443 (secure)
   Wi-Fi: connected, ESP32 IP 192.168.x.x, signal -58 dBm
   [cloud] Connected to your-service.onrender.com as cyber-buddy-01
   ```

   The website's top bar now says **Robot online**.

> The first upload after this change also writes a new partition table (`huge_app.csv`, 3 MB for the program). That is expected. The robot doesn't use over-the-air updates, so nothing is lost.

### Testing against the server on your laptop

Run `run_server.bat`. Then in `secrets.h` set:
- `CLOUD_HOST` to the laptop's IP (from `ipconfig`)
- `CLOUD_PORT 8000`
- `CLOUD_USE_TLS 0`

The firewall must allow port 8000, the same as for LOCAL mode.

## What the robot does in cloud mode

- **Connects out** to `wss://CLOUD_HOST/ws/device` and sends its id, token and firmware version.
- **Heartbeat every 10 s**, with uptime, Wi-Fi signal, mood, face, AI emotion and time since the last interaction. It sends an extra update immediately when the face changes.
- **Website chat**: shows the thinking face, then the reply's emotion, through the existing `applyChatEmotionName()` and `setChatThinking()`. The expression priorities are unchanged: touch beats everything.
- **Serial Monitor chat** still works. Messages go through the server, and the website shows them too.
- **Reconnects by itself**: after Wi-Fi or server drops, with waits of 2 s → 60 s, and registers again.
- **Detects dead connections** through WebSocket pings every 15 s.
- **Never blocks the face**: all networking runs on core 0, and the face, touch and servo run on core 1.
- **Reports** a brownout, crash or watchdog restart to the owner's "Reported errors" list.

## Troubleshooting

| Serial Monitor says | Fix |
|---|---|
| `The server refused the robot: wrong device token` | `CLOUD_DEVICE_TOKEN` must equal `DEVICE_TOKEN` on the server |
| `… unknown device id` | `CLOUD_DEVICE_ID` must equal `DEVICE_ID` on the server |
| `… DEVICE_TOKEN is not set on the server` | Add `DEVICE_TOKEN` in the host's environment variables |
| `Can't reach … yet, next try in N s` (repeating) | Check `CLOUD_HOST` (no `https://`), that the server is deployed, and the internet on that Wi-Fi |
| `Server didn't answer in time` | A cold start took longer than 75 s. It retries automatically. |
| `Not connected to the server yet` when typing | Wait for `[cloud] Connected`; a sleeping server takes up to a minute |

## Security note

The connection is **encrypted (TLS) and verified**. The robot only accepts the server if its certificate:
- chains up to one of the root certificates in the firmware's `include/server_ca.h` (Google Trust Services, which Render uses, and Let's Encrypt), and
- is issued for `CLOUD_HOST`.

So someone on the robot's Wi-Fi can't pretend to be the server and steal the device token. Certificates are only valid between two dates, so the robot first gets the time from internet time servers (`pool.ntp.org`, `time.google.com`, `time.cloudflare.com`).

If the host ever switches to a certificate authority that isn't in `server_ca.h`, the robot stops connecting and its log says to check that file: add that authority's root certificate there. `#define CLOUD_VERIFY_CERT 0` in `secrets.h` turns the check off, for debugging only.
