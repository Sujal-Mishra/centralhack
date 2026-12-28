# Setting up Google, the admin and Supabase

Everything here goes into files in `deploy/secrets/`. Run `deploy/connect.sh`: it asks for each value, hides the secret ones as you paste, and shows what is still missing. The sections below say where to find them. Never send these values in chat or email.

## 1. The default admin

Put the VIT email in `default_admin_email`. **It is permanent:** once the site has started with it, it can't be changed or removed from the site.

## 2. Google sign-in

1. Go to https://console.cloud.google.com and create a project. Use an account that will still be managed after the event.
2. Open **Google Auth Platform** and fill in the app name and contact email.
3. Audience: choose **External**, then publish the app. In testing mode only listed test users can sign in. The site itself still refuses everyone outside VIT.
4. Open **Clients**, then **Create client**, then **Web application**. Add these redirect addresses exactly, with no slash at the end:
   - `http://localhost:3300/api/auth/google/callback`
   - `https://YOUR-DOMAIN/api/auth/google/callback`, once you have a domain
5. Put the client ID in `google_client_id` and the client secret in `google_client_secret`.

VIT's Google administrator may restrict which apps students can sign in to. Try it early with one student account and one staff account.

## 3. Supabase

1. The project is **CENTRAL HACK**, on the free plan, in Ireland. Its tables already exist. If you don't have its database password, reset it in the database settings.
2. Leave the **Data API** settings as they are: none of our tables or functions are exposed through it. Never add the `app` schema there.
3. In the database settings, download the SSL certificate. Replace the contents of `supabase_ca` with it.
4. Run `deploy/connect.sh`. For a project other than CENTRAL HACK, first press **Connect**, **Direct**, and copy the **Session pooler** address.

The site uses the transaction pooler (port 6543), so several copies of the backend can share the plan's few connections. Table changes use the session pooler (5432).

Free projects have no backups and can be paused when unused. Our own hourly copies are described in [RECOVERY.md](RECOVERY.md); have them running before real registrations open.

The site refuses to start if the connection isn't encrypted and checked, or if its account is powerful enough to get around the security rules.

## 4. Email

`connect.sh` also asks for an email server. It sends the codes that reset the correction password or delete a team. With Gmail, use `smtp.gmail.com:587`, the full address as the username, and an app password.

## 5. Start the real build on this computer

The test build only uses the local database, so stop it first, then from `deploy/`:

```
docker compose -f compose.yml -f compose.desk.yml -f compose.supabase.yml up -d --build
```

To use the local database with real Google sign-in, leave out `-f compose.supabase.yml` and add `--profile database` before `up`.
