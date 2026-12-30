# PHZINNN Discord Bot

## SKYHOST

- Service type: Worker
- Start command: `npm start`
- The `start` script runs `node index.js` directly.
- Add `DISCORD_TOKEN` and other settings as service environment variables in SKYHOST.
- Attach a persistent volume and set `PHZINNN_DATA_DIR` to its mount path (for example, `/data`) to keep bot settings, orders, and logs across restarts.
- Without a persistent volume, the Linux fallback is `/tmp/phzinnn-data`; files can disappear when the service restarts.
- Keep `.env` and all secrets out of GitHub.
- Use SKYHOST redeploys to restart the worker and apply repository updates.
