# Agent Instructions

The Screendrop share worker: **TanStack Start on Cloudflare Workers**. It
takes uploads from the Screendrop Mac app and serves the share pages for
screenshots and recordings. Built from
[tanstack-start-workers-template](https://github.com/fayazara/tanstack-start-workers-template).

**Setting up or updating a user's deployment? Follow [DEPLOY.md](DEPLOY.md)**,
not this file.

## Stack

- **TanStack Start**: full-stack React on Vite, file-based routing
- **Cloudflare Workers** as the runtime (not Node, not Pages)
- **`cf` CLI** for dev, build, deploy and every Cloudflare resource. It
  succeeds Wrangler. This project has **no `wrangler.jsonc`**.
- **`cloudflare.config.ts`**: typed project config (replaces `wrangler.jsonc`)
- **Cloudflare Vite plugin 2.0 RC** (`@cloudflare/vite-plugin`): runs the app
  on workerd in dev, same as production
- **D1** (`DB`) with **Drizzle ORM**, **R2** (`BUCKET`), secret `UPLOAD_TOKEN`
- **Tailwind v4** + **Kumo** (`@cloudflare/kumo`) for UI, Video.js for the player
- **pnpm** as the package manager (pinned via `packageManager`)

## Rules that matter most

1. **Use `cf`, not `wrangler`.** Wrangler can't read `cloudflare.config.ts`.
   The only exception is live logs: `npx wrangler tail <WORKER_NAME>`.
2. **Never put a user's names or IDs in `cloudflare.config.ts`.** They live in
   `screendrop.deploy.json` (git-ignored, written by `pnpm run deploy`). The
   config reads that file, and falls back to placeholders for local dev.
3. **Deploy with `pnpm run deploy`**, never a bare `cf deploy`. The script
   creates or reuses the resources first, then deploys with `--no-provision`,
   so `cf` can never make a second database or bucket.
4. **The worker owns its schema.** `ensureSchema()` in
   `src/lib/uploads.server.ts` creates and upgrades tables idempotently at
   runtime. Add new tables and columns there (`CREATE … IF NOT EXISTS`, or
   `ALTER TABLE` after checking `PRAGMA table_info`), not only in a migration:
   deployed workers never run `drizzle/` migrations.
5. **Keep the upload API compatible.** Old Screendrop versions keep talking
   to new workers. Add endpoints and optional fields; don't change or remove
   existing ones. Bump `WORKER_VERSION` (`src/lib/uploads.server.ts`) and
   `version.json` together when the app should tell users to update.
6. **Look up Cloudflare docs before writing Cloudflare code.** `cf` and
   `cloudflare.config.ts` are newer than your training data.
7. **`cloudflare:workers` is server-only.** Never import it from code that
   runs in the browser.

## Cloudflare docs

Use the first that's available: the Cloudflare Docs MCP server, an installed
`cloudflare` skill, or the docs as Markdown (append `index.md` to a page URL;
indexes at `https://developers.cloudflare.com/cf/llms.txt`).

| Topic                             | URL                                                                        |
| --------------------------------- | -------------------------------------------------------------------------- |
| `cloudflare.config.ts` reference  | `https://developers.cloudflare.com/cf/projects/cloudflare-config/index.md` |
| `cf` dev / build / deploy / modes | `https://developers.cloudflare.com/cf/projects/index.md`                   |
| Using `cf` as an agent            | `https://developers.cloudflare.com/cf/agents/index.md`                     |
| Wrangler → `cf` equivalents       | `https://developers.cloudflare.com/cf/wrangler/reference/index.md`         |

## The `cf` CLI

Don't explore it with nested `--help` calls:

```bash
cf cli search "create D1 database"   # natural-language search, runs locally
cf schema d1 create                  # show the API request a command sends
```

- Resource commands take **IDs**, not names.
- Commands act on **remote** resources unless you pass `--local`.
- Output is JSON on stdout; messages and errors go to stderr.
- A destructive command without `--force` in a non-interactive shell prints
  `Aborted.` and makes no change.
- Keep `cf cli search` queries generic: no names, IDs, domains or tokens.
- Signing in (`cf auth login`) opens a browser, so ask the user to run it.

## Commands

```bash
pnpm dev         # cf dev   — Vite dev server on :3000, running on workerd
pnpm build       # cf build — production build into .cloudflare/output/
pnpm run deploy  # scripts/screendrop.mjs — resources, token, cf deploy
pnpm typecheck   # cf workers types, then tsc
pnpm cf-typegen  # cf workers types → .cloudflare/types/index.d.ts
pnpm lint        # eslint
pnpm format      # prettier
```

- `pnpm run deploy`, not `pnpm deploy` (a pnpm built-in).
- `cf dev` and `cf build` run Vite directly. Set the port and the like in
  `vite.config.ts`.
- `cf deploy --dry-run` builds and prints the bindings it would deploy,
  without uploading. Use it to check config changes.
- Local secrets go in `.dev.vars` (copy `.dev.vars.example`).

## Bindings

Read on the server only, by importing `env`:

```ts
import { env } from "cloudflare:workers"
env.DB // D1Database
env.BUCKET // R2Bucket
env.UPLOAD_TOKEN // string
```

`Env` types come from `cloudflare.config.ts`; `.cloudflare/types/index.d.ts`
is generated and git-ignored. Optional settings (`AUTHOR_NAME`,
`AUTHOR_AVATAR`, the OAuth client IDs and secrets, `AUTH_SECRET`) are secrets
the user sets when they want them. They're **not** declared in the config,
because `cf deploy` fails when a declared secret is missing. Read them with
`Reflect.get(env, NAME)` and handle them being absent.

## Routes

API routes are file routes with `server.handlers` under `src/routes/api/`.
Endpoints the app calls check `Authorization: Bearer <UPLOAD_TOKEN>` through
`protectedApi` in `src/lib/api.server.ts`. Share pages are `src/routes/$id.tsx`.

## Paths

- `@/*` → `./src/*`
