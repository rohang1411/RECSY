# Backup and restore (Plan 35 WP-36)

## What the Supabase plan covers

The free plan takes no automatic backups. Check the current plan under Project Settings, then Add-ons, in the
Supabase dashboard. Until a paid plan is in place, `pnpm db:backup` is the only copy.

## Back up

```bash
# .env.local
BACKUP_DIR=C:/Users/you/recsy-backups   # outside the repository

pnpm db:backup            # catalog, scorecard, eval and billing tables
pnpm db:backup --corpus   # also sources and chunks (large; ingestion can rebuild them)
```

The files hold billing and account rows and are not encrypted. Keep the folder private. To run it nightly on
Windows:

```powershell
schtasks /create /tn "RECSY backup" /sc daily /st 03:00 /tr "cmd /c cd /d C:\path\to\recsy && pnpm db:backup"
```

A public repository cannot store these files, so no GitHub workflow does this.

## Restore drill

Run it into a scratch project, never the live one.

1. Create a new Supabase project (or a local Postgres with pgvector).
2. Apply the schema: `DATABASE_URL=<scratch url> pnpm db:setup`.
3. `RESTORE_DATABASE_URL=<scratch url> pnpm db:restore <backup folder> --overwrite`. `--overwrite` is needed
   because `db:setup` seeds phones.
4. The command prints the time taken and writes `restore-drill.json` beside the backup. Keep that file.

Restore truncates the tables it loads, with `CASCADE`. It refuses to run against the database in `DATABASE_URL`.

## Not covered

Chat history, recommendation sessions, query leases, usage counters, rate limits, the LLM cache and Supabase Auth
users are not in the dump.

## Retention

`pnpm db:prune --dry-run` counts rows past the periods on the privacy page. Deletion is off until the repository
variable `RETENTION_PRUNE_ENABLED` is `true` (or `--retention` is passed by hand). Read a dry run first.
