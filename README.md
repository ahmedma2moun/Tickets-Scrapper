# Tazkarti Watcher

Tazkarti Watcher monitors the Tazkarti matches page for a chosen football team. When it finds a match that has not been recorded before, it stores the match in PostgreSQL and asks a separate mail service to send a ticket alert.

Each alert contains the teams, date, time, venue (when Tazkarti provides it), competition, availability status, and a link to Tazkarti.

## How it works

1. A scheduler calls `GET /api/check` with the `x-cron-secret` header.
2. The app uses Playwright/Chromium to load Tazkarti's matches page and reveal additional matches.
3. It filters match cards by `TEAM_NAME` (case-insensitive partial match against either team).
4. It checks PostgreSQL for a previously seen match.
5. For each new match, it stores the record and sends its details to the configured mail API.

The service also exposes `GET /health`, which returns `{ "ok": true }`.

## Requirements

- Node.js 20 or later for local development
- PostgreSQL database
- A mail API accepting the request described in [Mail API contract](#mail-api-contract)
- Chromium for local Playwright runs (the Docker image installs it automatically)

## Configuration

Copy the example configuration and fill in the values:

```bash
cp .env.example .env.local
```

| Variable | Required | Description |
| --- | --- | --- |
| `TEAM_NAME` | Yes | Team to watch, e.g. `ISMAILY SC`. A partial, case-insensitive match is used. |
| `TAZKARTI_URL` | No | Matches URL. Defaults to `https://www.tazkarti.com/#/matches`. |
| `NOTIFY_TO` | Yes | Comma-separated recipient email addresses. |
| `MAIL_API_URL` | Yes | Base URL of the mail service, without a trailing route. |
| `MAIL_SECRET` | Yes | Shared secret sent to the mail service in `x-mail-secret`. |
| `CRON_SECRET` | Yes | Secret required from the scheduler in `x-cron-secret`. |
| `DATABASE_URL` | Yes | PostgreSQL connection URL used by Prisma at runtime. |
| `DIRECT_URL` | Yes | Direct PostgreSQL connection URL used by Prisma migrations. |
| `PORT` | No | HTTP port; defaults to `3000`. |

Keep `.env.local` private. In particular, do not commit database credentials or either secret.

## Local setup

Install dependencies, install Chromium, generate Prisma's client, and apply migrations:

```bash
npm ci
npx playwright install chromium
npx prisma generate
npx prisma migrate deploy
```

Start the service with the local environment file:

```bash
npm run dev
```

Check its health:

```bash
curl http://localhost:3000/health
```

Run a manual ticket check:

```bash
curl -H "x-cron-secret: your-cron-secret" http://localhost:3000/api/check
```

## Docker

The included `Dockerfile` installs the system dependencies and Chromium required by Playwright, installs Node dependencies, and generates the Prisma client.

```bash
docker build -t tazkarti-watcher .
docker run --rm -p 3000:3000 --env-file .env.local tazkarti-watcher
```

The database must be reachable from the container. Apply `npx prisma migrate deploy` against the production database as a deployment step before running a newly migrated version.

## Scheduling

Use any scheduler that can make an HTTP `GET` request, such as cron-job.org, Railway cron, or a cloud scheduler. Configure it to call:

```text
https://your-service.example/api/check
```

Add this request header:

```text
x-cron-secret: <CRON_SECRET>
```

Run it at the interval you prefer (for example, every 30 minutes). The header must match the configured `CRON_SECRET`; otherwise the endpoint returns `401 Unauthorized`.

## Mail API contract

For every new match, the watcher makes this request:

```text
POST <MAIL_API_URL>/api/send
Content-Type: application/json
x-mail-secret: <MAIL_SECRET>
```

The JSON request body has this shape:

```json
{
  "to": ["you@example.com"],
  "subject": "Ticket Alert: Home Team vs Away Team",
  "html": "<h2>Match Available on Tazkarti!</h2>..."
}
```

The mail service must return a successful 2xx response. Mail-provider credentials belong in that separate service, not in this watcher.

## Data model

The `seen_matches` table records the match identifier, teams, date/time, competition, ticket URL, source status, and the time it was first observed. It prevents repeat alerts for matches that have already been saved.

## Useful commands

```bash
npm run dev          # Start locally with .env.local
npm start            # Start with the current process environment
npm run build        # Generate Prisma client
npm run db:migrate   # Apply pending Prisma migrations
npm run db:studio    # Open Prisma Studio
```
