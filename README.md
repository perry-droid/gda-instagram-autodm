# GDA Instagram auto-DM
Free ManyChat alternative. Edit keyword rules in `rules.json`.
Env vars (Vercel): IG_ACCESS_TOKEN (EAA system user token), IG_APP_SECRET (App settings > Basic), WEBHOOK_VERIFY_TOKEN, CRON_SECRET, DRY_RUN=true. Optional IG_USER_ID (defaults to 17841414983761045).
Webhook: https://<project>.vercel.app/api/webhook. Backup check: /api/poll?key=CRON_SECRET every minute (cron-job.org). Log: /api/log?key=CRON_SECRET.

Database: Upstash for Redis, connected from Vercel Storage (KV_REST_API_URL / KV_REST_API_TOKEN).
Go live: set DRY_RUN=false in Vercel and redeploy.
