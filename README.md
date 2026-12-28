# Yantra Central Hack 2027

The plan and progress are in [PLAN.md](PLAN.md). Guides: [setting up Google and Supabase](docs/SETUP.md), [putting it online](docs/DEPLOY.md), [admins](docs/ADMIN.md), [judges and the hall screen](docs/JUDGE.md), [backups and recovery](docs/RECOVERY.md).

| To do this | Run this from the `CODE` folder |
|---|---|
| Create the secrets folder (once) | `deploy/setup.sh` |
| Start on this computer with test accounts | `cd deploy && docker compose -f compose.yml -f compose.local.yml --profile database up -d --build`, then open http://localhost:3300 |
| Stop it (data is kept) | `cd deploy && docker compose -f compose.yml -f compose.local.yml --profile database down` |
| Test the backend and database rules | `tests/run.sh` |
| Test the running site from outside | `tests/outside.sh` |
| Test every page in Chrome | `node tests/browser.mjs` |
| Run a whole event through the pages (on a throwaway copy) | `tests/event.sh` |
| Attack the site in every way (on a throwaway copy, run it alone) | `tests/attack.sh` |
| Rehearse recovery (on a throwaway copy) | `tests/recover.sh` |
| See the emails the test site sends | open http://localhost:3301 |
| Test load, load balancing and failover (on a separate throwaway copy) | `tests/load.sh` |
| Add or remove marked sample content on the local site | `node tests/sample.mjs`, or `node tests/sample.mjs remove` |
| Connect Supabase and Google | `deploy/connect.sh` |
| Rebuild the animation file with sound | `cd frontend && npm run animation` |

Points of contact in the footer are in `frontend/src/Footer.tsx`. The Director and Assistant Directors are in `frontend/src/people.ts`, with their photos in `frontend/src/assets/team/`.

Rules for changing the code:
- A new endpoint goes in `backend/routes.go` with who may use it, and in the `expected` list in `backend/app_test.go`.
- A database change is a new file in `database/migrations`. Never edit one that has been applied.
- Never commit or share `deploy/secrets`.
