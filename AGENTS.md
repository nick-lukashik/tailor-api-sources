# AGENTS.md

`tailor-api-sources`: the service of Tailor that knows where vacancies come from and keeps the raw material as it came: sources, runs, raw items (the link, the text, what the reader received). It reads links in pg-boss jobs and announces every new text with `sources.raw.created.v1` through the outbox. Parsing, the base of vacancies, profiles and applications belong to other services. The human-facing description is `README.md`.

## Commands

- `pnpm install`: dependencies (Node 26, pnpm 12; versions pinned exactly). `@nick-lukashik/auth` comes from GitHub Packages (`.npmrc` names the scope only; the token is user-level).
- `pnpm infra:up` / `pnpm infra:down` / `pnpm infra:reset`: Postgres 18 and RabbitMQ 4 from `compose.yaml`.
- `pnpm env:local`: `.env` from `.env.example`; `pnpm db:migrate`: build, migrations and the pg-boss schema; `pnpm dev`: build, `tsc --watch` and `node --watch`.
- `pnpm verify`: lint + typecheck + build + test. It must be green before you hand work over; report the command and its actual result.
- `pnpm test:unit` (no Docker), `pnpm test:int` (Postgres and RabbitMQ in Testcontainers, or the ones at `TEST_DATABASE_URL` and `TEST_RABBITMQ_URL`; tables are truncated and the consumer's queues purged). Tests only through `vitest run`, never watch.
- `pnpm db:generate --name <what_it_changes>`: an SQL migration from `src/db/schema.ts`; read the generated SQL.
- `pnpm messaging:replay-dlq <queue> [--limit N]`: dead letters back to their queue.
- `pnpm format`: Biome with fixes.
- `pnpm openapi:write`: the OpenAPI document into `openapi.json` at the root, without Postgres, RabbitMQ or pg-boss. It is committed: consumers (the gateway) copy it with `pnpm contracts:pull`; a unit test fails while it differs from the code. Run it after any change to a route or schema.

## Structure

- `src/main.ts`: entry point; `src/app.module.ts`: module wiring; `src/app.setup.ts`: HTTP setup (shared with the tests).
- `src/config/`: the Zod env schema (`env.ts`) and the `registerAs` groups (`config.ts`). Nothing else reads `process.env`.
- `src/common/`: infrastructure without business logic, from `nest-example`: `http`, `database`, `health`, `metrics`, `logging`, `openapi`, `context`, `messaging` (outbox, inbox, relay, consumers), `jobs` (pg-boss). `ids.ts`: UUID v7 made in code, so nothing needs PostgreSQL 18. Change shared code in `nest-example` first, then copy it here.
- `src/request-budget.ts`, `src/access/`: copied from `tailor-api-profile` (the per-route budget; `@TailorAccess()`, the open mode, `GET /me`).
- `src/db/`: Drizzle schema, types, `migrate.ts`; `drizzle/`: SQL migrations and `meta/` (generated).
- `src/fetch/`: reading a link. `fetch-http.ts` (`safeFetch`: public addresses only, time, size and redirect limits), `fetch-routes.ts` (which reader a link goes to), `readers.ts` (the text of each board's answer, of a Telegram post and of a page; `RawDocument`), `host-limiter.ts` (at most 2 requests to one host at a time, in process: two pods mean up to 4 per host), `browser.ts` (`PageBrowser`: headless Chromium through patchright for pages that need their scripts, D-185; patchright only, never Playwright, for reading vacancies; nothing that hides the browser or answers a challenge), `html.ts` (HTML to text, JSON-LD `JobPosting`), `link-reader.ts` (the reader as a Nest provider), `url-key.ts` (the key the same vacancy is found by).
- `src/sources/`: `adapter.ts` (the interface of a kind of source and `SourceAdapters`), `manual/` (the `manual` adapter), `sources.schemas.ts` (HTTP contract), `sources.repository.ts`, `sources.service.ts`, `sources.controller.ts` (people's routes, `/internal/raw/:id` and `/internal/raw/reread`), `fetch.job.ts` (`sources.fetch`: 2 quick retries for timeouts, network errors and 5xx; a 429 read again as a new job, up to 6 reads over ~15 minutes with `Retry-After`; a final 404/410 is the reason `gone`), `sources.events.ts` (`sources.raw.created.v1`).
- `test/`: integration tests; `harness.ts` starts the app in `token` mode with stand-ins for id-api (`identity.ts`) and the job boards (`sites.ts`), and listens to the bus (`bus.ts`). `fixtures/vacancy-sites.ts`: invented answers of the boards. Unit tests sit next to the code.

## Conventions

- Code style is Biome's (`biome.json`): 4 spaces, single quotes, no `;`, lines up to 120 characters, objects and arrays always expanded, operators at the start of a wrapped line, `type` over `interface`, `string[]`, kebab-case file names. Run `pnpm format` after edits.
- ESM: relative imports end in `.js`. Injectable classes are imported as values, not `import type` (DI reads `emitDecoratorMetadata`). Non-classes go through a `Symbol` token (`DB`, `PG_POOL`).
- Controllers are thin: the schema on the parameter (`@Body({ schema })`, `@Query({ schema })`), a service call. SQL lives only in `*.repository.ts`.
- The contract is described by Zod schemas in `<feature>.schemas.ts` with `.meta({ id })`; OpenAPI (`/openapi.json`) is built from them. Responses through `@ApiOkResponse({ standardSchema })`, errors through `@ApiErrors(...)`.
- Events: declared with `defineEvent` next to their feature, published only with `enqueueEvent(tx, event)` in the transaction of the change, then `relay.kick()`. A consumer's effect and its inbox row commit together (`processOnce`); slow work is a pg-boss job sent from that transaction. An event carries ids and versions, or the document a consumer must store; anything else is asked over HTTP from its owner.
- Degradation: readiness requires Postgres only; RabbitMQ is degradable (the outbox keeps events while it is down).
- A new kind of source is a new adapter in `SourceAdapters`; runs, raw items, link reading and the event do not change for it.
- A raw item's text changes only by its reader or by the person, and every change is a new `revision` with its event. Never overwrite a person's text with a later read.
- Every outgoing request goes through `safeFetch`, or through `PageBrowser`, whose pages load only what `browserMayLoad` lets through; never `fetch` a link of a vacancy directly (SSRF). Fixtures are invented (`Example Labs`, `example.com`).
- Migrations: compatible with the code that is running (add → switch → remove, over separate releases), forward only, no long-locking DDL mixed into a feature migration, backfills as batched jobs ("Migrations" in `README.md`).
- A new environment variable: `src/config/env.ts` → a group in `src/config/config.ts` → `.env.example`. Secrets have no `.default()`.
- Logs: pino JSON, only `Logger` from `@nestjs/common`; the object first, a constant message. Secrets, tokens and personal data are never logged.
- English everywhere: code, comments (short and rare) and docs.
- No secrets, real IPs or e-mail addresses in files (examples use `example.com`).

## Library rules

Short rules for each library, checked against the installed versions. Read the relevant file before changing code in that area.

- `.claude/rules/nestjs.md`: NestJS 12, @nestjs/config, terminus, swagger (NestJS llms.txt).
- `.claude/rules/rabbitmq.md` and `.claude/rules/pg-boss.md`: the capabilities copied from nest-example (amqplib, pg-boss 12).
- `.claude/rules/zod.md`: Zod 4 (Zod llms.txt).
- `.claude/rules/drizzle.md`: Drizzle ORM 0.45 and drizzle-kit 0.31 (Drizzle llms.txt).
- `.claude/rules/pino.md`: pino 10 and nestjs-pino 5 (docs summary).
- `.claude/rules/prometheus.md`: @prometheus-io/client (docs summary).
- `.claude/rules/vitest.md`: Vitest 5 (Vitest llms.txt and its guide for AI agents).
- `.claude/rules/testcontainers.md`: Testcontainers for Node 12 (docs summary).
- `.claude/rules/biome.md`: Biome 2 (docs summary).
