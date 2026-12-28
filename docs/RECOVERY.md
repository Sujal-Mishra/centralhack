# Backups and recovery

Run these from `deploy/`. Both ways of recovering were rehearsed on a throwaway copy with `tests/recover.sh`; run it again after changing anything here.

| | How far back | Works with |
|---|---|---|
| Hourly copies in `deploy/backups/` | Every copy for two days, then one a day for 60 days | Supabase and your own server |
| Any chosen minute | The last week | Your own server's database only |

The hourly copies are encrypted with `deploy/secrets/backup_password`. **Keep that password somewhere other than this server.** Without it the copies can't be opened. Copy `deploy/backups/` to a second place every day as well, such as another computer.

## The live site (Vercel and Supabase)

Vercel can't run a scheduled container, so one computer makes the live copies. They go to `deploy/backups/live/`, apart from the local ones.

```
./live-backup.sh start      start them; they come back by themselves whenever Docker starts
./live-backup.sh status     is it working, and when was the last copy
./live-backup.sh check      open the newest copy and count what is in it
./live-backup.sh restore backups/live/FILE    replace the live database with that copy
```

Copies are made only while that computer is awake with Docker running. If it slept past an hour, it makes one within a minute of waking. In Docker Desktop, switch on Settings, General, **Start Docker Desktop when you sign in**. The free Supabase plan has no backups of its own, so check `status` now and then, and use a computer that stays on during the event.

Before a restore, stop people using the site, for example by closing registration and marks entry.

## Look first

```
./restore.sh list
./restore.sh check backups/FILE
```

`check` opens a copy in a throwaway database and counts the people, teams and marks in it. It changes nothing.

## Something was deleted or changed by mistake (your own server)

```
./restore.sh minute "2027-02-01 10:30"
```

Give the last minute when everything was right, in Indian time. The site stops, goes back and starts again. The database from before is kept.

## The database is lost

```
./restore.sh copy backups/FILE
```

This replaces everything with that copy, after first saving the present state. For the live site use `./live-backup.sh restore`, as above.
