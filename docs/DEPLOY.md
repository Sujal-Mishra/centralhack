# Putting the site online

First run `deploy/connect.sh` and see that nothing says MISSING.

## On Vercel, with Supabase

`vercel.json` describes everything: the pages, and the Go server as a container in Dublin, next to the database.

1. Prepare the database from this computer. The owner's password never goes to Vercel:
   ```
   cd deploy && docker compose -f compose.yml -f compose.supabase.yml run --rm --build migrate
   ```
2. In Vercel, import the GitHub repository and import `deploy/secrets/vercel.env` under **Settings**, **Environment Variables**, for Production, marked **Sensitive**. `connect.sh` makes that file. It holds:

   | Setting | Where to copy it from |
   |---|---|
   | `SITE_URL` | the site's address, such as `https://centralhack-black.vercel.app` |
   | `PORT` | `8000` |
   | `DATABASE_URL_API` | `deploy/secrets/supabase_url_api` |
   | `SUPABASE_CA` | `deploy/secrets/supabase_ca` |
   | `GOOGLE_CLIENT_ID` | `deploy/secrets/google_client_id` |
   | `GOOGLE_CLIENT_SECRET` | `deploy/secrets/google_client_secret` |
   | `SMTP_URL` | `deploy/secrets/smtp_url`, for emailed codes |
   | `REDIS_URL` | optional, a `rediss://` address |

   Never add `supabase_url_owner`: it can change the whole database.
3. In Google Cloud, add `https://YOUR-ADDRESS/api/auth/google/callback` to the client's redirect addresses.
4. Deploy.

What is different from your own server:
- Uploads (templates and certificate backgrounds) are limited to about 4.5 MB.
- Without Redis, each copy of the server counts rate limits by itself, and the hall screen updates within 3 seconds instead of at once.
- The free plan has monthly limits, and a site that passes them is paused. Check the usage page during the event, or use a paid plan or your own server for it.
- Backups run on another computer: `deploy/live-backup.sh start`. See [RECOVERY.md](RECOVERY.md).

## On your own server

It needs Docker, ports 80 and 443, and a domain pointing to it. 2 cores and 4 GB of memory are enough to start; run `tests/load.sh` there to see what it carries.

1. Copy the project over, and `deploy/secrets/` separately and privately.
2. In `deploy/`, create `.env` with `SITE_URL=https://YOUR-DOMAIN` and `SITE_ADDRESS=YOUR-DOMAIN`.
3. Start it. With Supabase:
   ```
   docker compose -f compose.yml -f compose.supabase.yml up -d --build
   ```
   With the database on the server:
   ```
   docker compose -f compose.yml --profile database up -d --build
   ```
4. Add the Google redirect address as above.
5. Check it from another computer: `U=https://YOUR-DOMAIN tests/outside.sh`.

To move from Supabase to the server's own database, start it with the second command, then restore the latest hourly copy with `./restore.sh copy`.

If the site moves to another address, change it in `frontend/public/robots.txt` and `frontend/public/sitemap.xml` too.
