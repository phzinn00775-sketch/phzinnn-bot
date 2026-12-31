# PHZINNN Discord Bot

## SKYHOST

- Service type: Web (to open the dashboard from outside the host)
- Start command: `npm start`
- The `start` script runs `node index.js` directly.
- Set `DASHBOARD_PUBLIC=true`, `DASHBOARD_TRUST_PROXY=true`, `DASHBOARD_PASSWORD` to a unique secret with at least 16 characters, and set `DASHBOARD_PUBLIC_URL` to the HTTPS URL assigned by SKYHOST.
- Set the web service's port to `8787` if SKYHOST does not supply `PORT` automatically. The dashboard answers `GET /health` for health checks.
- Add `DISCORD_TOKEN` and other settings as service environment variables in SKYHOST.
- Attach a persistent volume and set `PHZINNN_DATA_DIR` to its mount path (for example, `/data`) to keep bot settings, orders, and logs across restarts.
- Without a persistent volume, the Linux fallback is `/tmp/phzinnn-data`; files can disappear when the service restarts.
- Keep `.env` and all secrets out of GitHub.
- Use SKYHOST redeploys to restart the worker and apply repository updates.
