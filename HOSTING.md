# Hosting StoryVault for Free

StoryVault runs a lightweight Node.js server (`dist-server/server.mjs`) that serves the built web app from `dist/` and handles Telegram requests safely on the server.

## Option 1: Render (Free Web Service)

1. Push this project to a GitHub repository.
2. In [Render](https://render.com), click **New → Blueprint** and select the repo (`render.yaml` is already configured with `plan: free` and `/api/healthz`).
3. When prompted, enter your three Telegram environment variables:
   - `TELEGRAM_API_ID`
   - `TELEGRAM_API_HASH`
   - `TELEGRAM_SESSION`
4. Deploy. Render gives you a free HTTPS URL automatically (free services sleep after 15 minutes of inactivity and wake on the next visit).

## Option 2: Docker (Koyeb Free / Fly.io / Oracle Cloud Always Free)

The included `Dockerfile` builds a small Node 22 Alpine image that runs as a non-root user and defaults to `ZIP_CONCURRENCY=2` to fit comfortably inside 512 MB RAM limits.

Pass these environment variables when creating the service:

```env
TELEGRAM_API_ID=your_api_id
TELEGRAM_API_HASH=your_api_hash
TELEGRAM_SESSION=your_string_session
```

Optional tuning:
- `ZIP_CONCURRENCY` (`1`–`6`, default `2` in production): lower to `1` on 256 MB hosts, or raise to `4` on hosts with 1 GB+ RAM for faster batch ZIP downloads.
- Health check path: `/api/healthz`
