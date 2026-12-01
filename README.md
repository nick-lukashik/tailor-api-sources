# tailor-api-sources

A service of Tailor (a CV per vacancy) that does one thing: it knows **where vacancies come from** and keeps the **raw material as it came**. A source is a kind of input (`manual` today: what a person adds by hand); a run is one pass over a source (one intake of a person); a raw item is one vacancy of a run: its link, the text read from the link or pasted, and every document the reader received (the job board's JSON, the page's HTML). When a raw item has a text, the service announces it with `sources.raw.created.v1`; `tailor-api-parser` turns it into a vacancy.

Parsing, the base of vacancies, people's profiles and applications are not here. Built from [`nest-starter`](https://github.com/nick-lukashik/nest-starter) (`.template-version`) with RabbitMQ (outbox) and pg-boss from [`nest-example`](https://github.com/nick-lukashik/nest-example): NestJS 12, Zod 4, Drizzle on PostgreSQL, pino, Prometheus metrics, Vitest, Biome. Access tokens are checked with `@nick-lukashik/auth`.

## Getting started

```sh
pnpm install         # @nick-lukashik/auth comes from GitHub Packages (a user-level token, packages README)
pnpm infra:up        # Postgres :5432 and RabbitMQ :5672 (app/app)
pnpm env:local       # .env from .env.example: the open access mode, port 4002
pnpm db:migrate      # build + Drizzle migrations + the pg-boss schema
pnpm dev             # http://localhost:4002, metrics http://localhost:9464/metrics
```

```sh
pnpm verify          # lint + typecheck + build + test (Docker, or TEST_DATABASE_URL and TEST_RABBITMQ_URL)
pnpm test:unit       # no database
pnpm test:int        # Postgres and RabbitMQ in Testcontainers, or at TEST_DATABASE_URL / TEST_RABBITMQ_URL
pnpm messaging:replay-dlq <queue> [--limit N]   # dead letters back to their queue (none consumed here yet)
```

Swagger UI: `/docs` (except with `NODE_ENV=production`), document: `/openapi.json`.

## Environment

Validated at start (`src/config/env.ts`); a bad or missing value stops the process. Secrets have no default.

| Variable                                                                                                       | Default                 | What                                                                                                                                  |
| -------------------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                                                                 | none (secret)           | PostgreSQL of this service                                                                                                            |
| `DATABASE_POOL_MAX`                                                                                            | `10`                    | pool size per pod                                                                                                                     |
| `RABBITMQ_URL`                                                                                                 | none (secret)           | the platform's RabbitMQ                                                                                                               |
| `INTERNAL_API_TOKEN`                                                                                           | none (secret)           | the token other services send to `/api/v1/internal/*` (the parser and the gateway), 32+ characters                                    |
| `ACCESS_MODE`                                                                                                  | `token`                 | `token`: access tokens of id-api; `open`: no token, everyone is one local person (stands and e2e; refused with `NODE_ENV=production`) |
| `ID_JWKS_URL`, `TOKEN_ISSUER`, `TOKEN_AUDIENCE`                                                                | the platform's          | id-api's keys, `iss` and `aud` (`token` mode)                                                                                         |
| `FETCH_GREENHOUSE_URL`, `FETCH_LEVER_API_URL`, `FETCH_LEVER_JOBS_URL`, `FETCH_ASHBY_URL`, `FETCH_WORKABLE_URL` | the boards' public APIs | set only to point tests at stand-ins                                                                                                  |
| `FETCH_ALLOW_PRIVATE`                                                                                          | `false`                 | tests only: a link may point at a private address; refused in production                                                              |
| `NODE_ENV`, `PORT`, `LOG_LEVEL`, `APP_VERSION`, `METRICS_PORT`, `TRUST_PROXY_HOPS`, `SHUTDOWN_DELAY_MS`        | as in nest-starter      | `PORT` 4002 locally, 3000 in the image                                                                                                |

## API

The whole contract is `openapi.json` at the root (`pnpm openapi:write`; a unit test keeps it current), the same document `/openapi.json` serves.

Prefix `/api`, version in the URI, `x-request-id` accepted or generated. People's routes need the `tailor` role (401 without a valid token, 403 without the role); a person sees only the runs and items they added. In the open mode every caller is `00000000-0000-7000-8000-000000000001`. The web reaches them through `tailor-api-gateway`.

| Method and path                                                 | Response                                                                                                                                                                               |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/intake` `{ items: [{ url?, text? }] }` (1 to 200) | 201 `{ run, items }`: one raw item per entry. With a text: `fetched`, revision 1, announced at once. Only a link: `queued` until its reader finishes                                   |
| `GET /api/v1/runs`, `GET /api/v1/runs/:id`                      | the caller's runs (newest 50); one run with its items, without texts                                                                                                                   |
| `GET /api/v1/raw?ids=a,b`, `?state=needs_text`                  | the caller's items by id, or in one state (the newest 200: `needs_text` lists the links that wait for the person's text), without texts                                                |
| `GET /api/v1/raw/:id`                                           | one item with its text and the list of documents (kind, url, length)                                                                                                                   |
| `POST /api/v1/raw/:id/text` `{ text }`                          | the person's text: revision + 1, announced; the same text again changes nothing; 409 while the link is being read                                                                      |
| `POST /api/v1/raw/:id/retry`                                    | reads the link of a `needs_text` item again; 409 for any other state                                                                                                                   |
| `GET /api/v1/sources`                                           | the caller's sources and the kinds this service can read                                                                                                                               |
| `GET /api/v1/internal/raw/:id`                                  | service token (`Authorization: Bearer <INTERNAL_API_TOKEN>`): any item whole, with the documents' bodies                                                                               |
| `POST /api/v1/internal/raw/reread` `{ reasons?, limit? }`       | service token: queues a new read of the `needs_text` items with a link (by reason, the oldest first, 200 by default); answers `{ queued }`; an item already queued is not queued twice |
| `GET /api/v1/me`                                                | `{ userId, allowed }`                                                                                                                                                                  |
| `GET /health/live`, `GET /health/ready`                         | ready: 503 without Postgres; RabbitMQ is reported, not required                                                                                                                        |

Error body: `{ code, message, details?, requestId }` as in every service of the platform (`VALIDATION_FAILED` 400, `UNAUTHORIZED` 401, `FORBIDDEN` 403, `NOT_FOUND` 404, `CONFLICT` 409, `PAYLOAD_TOO_LARGE` 413, `INTERNAL` 500, `UNAVAILABLE` 503, `TIMEOUT` 504).

### States of a raw item

`queued` (a link waiting for its reader) → `fetched` (there is a text) or `needs_text` (`reason`: the reader's short code, such as `http_403`, `http_429`, `timeout`, `gone` when the vacancy is closed (a final 404 or 410, or an Ashby job that is no longer there), or `too_short` / `no_content` when the page gave under 200 characters). A `needs_text` item becomes `fetched` when the person attaches a text, or `queued` again on retry. Every new text is a new `revision`.

### Reading a link

The job `sources.fetch` (pg-boss, 4 at once per pod, 2 retries with backoff for timeouts, network errors and 5xx) reads a link through the source's adapter. A 429 is read again as a new job, up to 6 reads over about 15 minutes (30 s doubling, ±20 % jitter, never sooner than the site's `Retry-After`), then `needs_text` with `http_429`. A pod sends at most 2 requests to one host at a time (in process: two pods mean up to 4). `src/fetch/` chooses the reader by the link (`fetch-routes.ts`): Greenhouse (`boards-api.greenhouse.io`, the job with its questions; also the `gh_jid` embed on a company page), Lever (`api.lever.co` and the `/apply` page), Ashby (`api.ashbyhq.com` job board, the job of the link; a job not on the board, unlisted, from the app data of its page on `jobs.ashbyhq.com`), Workable (`apply.workable.com` API and its form), Telegram (`t.me/<channel>/<post>`: the post in the embed view `?embed=1&mode=tme`, else the `og:description` of the plain page), BambooHR (`<company>.bamboohr.com/careers/<id>/detail` JSON), else the page itself (its JSON-LD `JobPosting`, or the readable text of `<main>`/`<article>`). Every request goes through `safeFetch`: public addresses only, 15 s, 5 MB, 5 redirects. A page (not a board's API) that gives under 200 characters or refuses with a 4xx other than 404, 410 and 429 is drawn by headless Chromium through patchright (D-185, `browser.ts`, reader `browser`, document `browser.html`): one browser per pod, one page at a time, a fresh context each, https on 443 to public names only, no pictures, fonts or video; 20 s to load and up to 8 s for its requests to settle. A Greenhouse board found in the drawn page is read through its API. The browser runs with its defaults and answers no challenge: a site that blocks it stays `needs_text`. `BROWSER_ENABLED=false` turns it off (tests, local runs without Chromium). An `http://` link is taken as `https://` (pods reach the web on 443 only). What the reader received is kept in `documents` (up to 5 MB each, as much as a read may bring) so the parser can read the apply form from it.

The link's key (`url-key.ts`) finds the same vacancy again: for a board, the board's own link of the job (`/application`, `/apply`, query strings and case do not matter); else the link without `www.`, fragment, credentials, tracking params, with the rest of the query sorted.

### A new kind of source

A kind is an adapter (`src/sources/adapter.ts`: `kind`, `discover(input)` → candidates, `read(url)`), listed in `SourceAdapters` in `sources.module.ts`. A Telegram channel or a board feed adds its adapter, its settings in `sources.config` and, when it runs on its own, a scheduled job that starts a run; runs, raw items, link reading and the event stay as they are.

## Events

Published through the outbox (`src/common/messaging/`, from nest-example) to the exchange `tailor-sources.events`:

| Type                     | When                                                                            | Payload                                                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `sources.raw.created.v1` | a raw item has a new text (an intake with a text, a link read, a text attached) | `{ rawId, revision, sourceId, sourceKind, addedBy, textSha256 }`; the text is asked from `GET /api/v1/internal/raw/:id` |

## Database

| Table             | What                                                                                                                                                            |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sources`         | a kind of input of a person or of everyone: `kind`, `owner_id`, `name`, `config`                                                                                |
| `runs`            | one pass over a source: who started it, how many items; `skipped` is unused (always 0) since the file import went                                               |
| `raw_items`       | a vacancy as it came: `input` (link or text), `url`, `url_key`, `state`, `reason`, `reader`, `text`, `text_sha256`, `documents` (jsonb), `revision`, `added_by` |
| `outbox`, `inbox` | the platform's event tables (nest-example)                                                                                                                      |

pg-boss keeps its jobs in the schema `pgboss` of the same database. Ids are UUID v7 made in code (`src/common/ids.ts`), so the migrations need no PostgreSQL 18 feature.

## Time budgets

A dependency that hangs fails the request fast instead of filling the pool (service contract, "Time budgets"):

| Budget                               | Value                      | Where                                                                                               | When exceeded                                                                                           |
| ------------------------------------ | -------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Whole request                        | 10 s                       | `RequestTimeoutInterceptor` via `RouteBudgetInterceptor` (`src/request-budget.ts`)                  | 504 `TIMEOUT`; `http_server_request_timeouts_total`                                                     |
| SQL statement                        | 5 s                        | `statement_timeout`, a startup parameter of every pool connection (`DATABASE_TIMEOUTS`)             | 503 `UNAVAILABLE`                                                                                       |
| Waiting for a lock                   | 2 s                        | `lock_timeout` (row and table locks, e.g. a migration's `ALTER TABLE`)                              | 503 `UNAVAILABLE`                                                                                       |
| Transaction idle without a statement | 10 s                       | `idle_in_transaction_session_timeout`: the server ends a leaked transaction                         | the connection is closed and replaced                                                                   |
| Waiting for a pool connection        | 2 s                        | `connectionTimeoutMillis`; the pool is bounded by `DATABASE_POOL_MAX` (10)                          | 503 `UNAVAILABLE` ("Database is busy")                                                                  |
| Request body                         | 1 MiB                      | the JSON and urlencoded body parsers (`BODY_LIMIT` in `src/app.setup.ts`), also chunked             | 413 `PAYLOAD_TOO_LARGE`                                                                                 |
| Migration waiting for a lock         | 1 s per run, up to 10 runs | `lock_timeout` of the migration connection (`MIGRATION_LOCKS` in `src/common/database/database.ts`) | the run is rolled back and repeated after 1–10 s; after about 1 min the Job fails and the rollout stops |

503s from Postgres are logged with the reason only (never the SQL) and counted in `http_server_database_failures_total{reason}`; `db_pool_connections{state=total|idle|waiting}` shows the pool. Postgres also has a 6 s client reply deadline: a connection whose server never replies is closed and removed from the pool.

## Migrations

`node dist/db/migrate.js` runs in the migrate Job before the new pods, while the old pods keep serving. So:

- **Compatible with the running code.** The old version runs during the Job, during the rollout and after a rollback. Add first (a column, a table, an index), switch the code in the next release, remove the old in the release after that. Never rename or drop in the same release that stops using it.
- **Forward only.** There are no down migrations; a rollback in gitops brings back the old image, which works with the new schema because of the rule above.
- **Short locks.** A DDL statement waiting for a lock holds up every later query on that table. The migration connection waits at most 1 s, below the app's 2 s, so the app's queries get through; the run (one transaction for every pending migration) is then rolled back and repeated, up to 10 times (`MIGRATION_LOCKS`, each retry logged). Once a statement holds its lock, it holds it until the end: a rewrite of a big table or an index on it is planned on its own, not mixed into a feature migration.
- **Data in batches.** Backfilling existing rows is a job, in batches, not an `UPDATE` of the whole table in the migration.

## Docker

```sh
# @nick-lukashik/auth needs the GitHub Packages token: the user-level ~/.npmrc as the secret `npmrc`
docker build --secret id=npmrc,src=$HOME/.npmrc --build-arg APP_VERSION=$(git rev-parse HEAD) -t tailor-api-sources .
docker run --rm --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges \
  --user 10001:10001 -p 4000:3000 -p 9464:9464 -e DATABASE_URL=... -e RABBITMQ_URL=... -e INTERNAL_API_TOKEN=... tailor-api-sources
```

Base `node:26.13.1-trixie-slim`, stages `deps` → `build` and `prod-deps` → `runtime`, `APP_VERSION` the only build arg, uid `10001`, read-only root filesystem with `/tmp` writable, `PORT` 3000 in the image, metrics on 9464, `node dist/main.js` as PID 1 with the 25 s shutdown deadline of `main.ts`; as in `nest-starter`.

## CI

`.github/workflows/ci.yml` calls the org reusable workflows from `nick-lukashik/.github` by the moving major tag `@v1`, never `@master`:

- job `ci`: `build.yml@v1.1.0` with `kind: api`, `services: postgres,rabbitmq` and `github-packages: true` (the token for `@nick-lukashik/auth`, passed to the image build as the secret `npmrc`). It exports the service containers as `TEST_DATABASE_URL` and `TEST_RABBITMQ_URL`, runs `pnpm verify` and builds the image with `APP_VERSION=<full SHA>`; on `master` it pushes the image to GHCR and outputs its digest. A change to docs only skips all of it. The required check is `ci / verify`.
- job `deploy`: on `master`, when an image was pushed: `deploy-pr.yml@v1` opens the gitops PR with the new digest. Secrets are passed explicitly, never `secrets: inherit`.

`test/global-setup.ts` uses `TEST_DATABASE_URL` and `TEST_RABBITMQ_URL` when both are set, else starts Postgres and RabbitMQ in Testcontainers. Plain `DATABASE_URL` and `RABBITMQ_URL` are never used, because the tests truncate tables and purge queues.

## Deploy

As every api of the platform ([service runtime contract](https://github.com/nick-lukashik/.github/blob/master/docs/service-contract.md), kind **api**): `apps/tailor-api-sources/prod` in gitops with `components/service`, `components/api` and `components/internal`: no route. Two pods (`maxReplicas: 2`, D-128).

- Image: `build.yml@v1.1.0` with `github-packages: true` (`@nick-lukashik/auth`), `ghcr.io/nick-lukashik/tailor-api-sources`, deployed by digest; the deploy PR updates the digest.
- Callers listed in its folder (NetworkPolicy): `tailor-api-gateway`, `tailor-api-parser`. It calls `id-api` (JWKS); job boards and pages on public 443 (a plain `http://` link on port 80 is not reachable and ends in `needs_text`): each of those lists it.
- ConfigMap `tailor-api-sources-config`: `LOG_LEVEL`, `DATABASE_POOL_MAX=3` (pg-boss adds 4). Everything else has its production value as the default; `ACCESS_MODE` stays `token`.
- SealedSecret `tailor-api-sources-secrets`: `DATABASE_URL`, `RABBITMQ_URL`, `INTERNAL_API_TOKEN` (the gateway's and the parser's `SOURCES_TOKEN`). Sealed by the owner with `scripts/seal-tailor-v1.sh` of infra.
- Data: database and role `tailor_sources`; RabbitMQ user `tailor-api-sources`, exchange `tailor-sources.events`.
- Migrations: the Sync-hook Job `node dist/db/migrate.js` (wave 0) before the Deployment; the rules of a migration are in "Migrations".

Conventions for agents and people: `AGENTS.md`; library rules: `.claude/rules/`.
