# Screendrop Worker

The cloud backend for [Screendrop](https://github.com/fayazara/screendrop), an open-source native macOS screenshot and screen recording tool. This worker handles uploading, storing, and sharing captures — screenshots get a clean viewer, and recordings get a full Loom-style share page.

Built with [TanStack Start](https://tanstack.com/start/latest) on [Cloudflare Workers](https://developers.cloudflare.com/workers/), with [Kumo](https://kumo-ui.com/) for the UI, [Video.js v10](https://videojs.org/) for the player, [R2](https://developers.cloudflare.com/r2/) for file storage, and [D1](https://developers.cloudflare.com/d1/) for metadata.

## How it works

1. The Screendrop macOS app captures a screenshot or screen recording
2. The file is uploaded to this worker (either via multipart form or streaming upload)
3. For recordings, the app then sends sidecar assets in the background: a poster frame, a title, the on-device transcript, and a scrub-preview sprite sheet
4. The worker stores files in R2 and metadata in D1
5. A shareable link is returned (e.g. `https://your-worker.workers.dev/a1b2c3d4`)

Anyone with a recording link sees a share page with:

- A video player with hover scrub previews, captions, playback speed, picture-in-picture, and theater mode
- A live transcript panel — the active line follows playback, clicking a line seeks, search filters with highlighting
- Comments, optionally pinned to a timestamp, and likes — both require signing in with GitHub or Google (see [Comment sign-in](#comment-sign-in-required-oauth) below); an upload can also turn both off entirely
- View counts, and OG tags so links unfurl with a poster image in chat apps

Screenshots keep a lightweight viewer page with download, copy link, and copy image actions, plus the same comments and likes as recordings. The transcript is rendered server-side, so share pages arrive readable and indexable.

Each upload picks its own title and whether comments/likes are enabled at upload time (the Screendrop app prompts for this before sharing); both default to on if the client doesn't specify.

## Deploy

The worker runs on your own Cloudflare account, on the free plan. Screendrop
doesn't run a server, so your captures stay yours.

1. Open **Screendrop → Settings → Cloud** and click **Copy Setup Prompt**.
2. Paste it into a coding agent (Claude Code, Codex, OpenCode, …). It forks or
   clones this repo, signs you in to Cloudflare, and runs `pnpm run deploy`,
   which creates the D1 database and R2 bucket, sets a random `UPLOAD_TOKEN`
   and deploys the worker.
3. Paste the Worker URL and token it gives you into Settings → Cloud, and click
   **Verify Connection**. The token is kept in your Keychain.

The agent follows [DEPLOY.md](DEPLOY.md), which you can also follow by hand.

**Already have a worker from the old Deploy to Cloudflare button?** Run the
same prompt. It takes over your existing worker
(`pnpm run deploy -- --adopt <your worker URL>`), keeping its database, bucket,
links and token, so Screendrop stays connected.

**Database schema:** the worker creates its own D1 tables at runtime (idempotently
on `/api/setup`, and again on the first upload), so there's no migration step.
`Verify Connection` calls `/api/setup` for you.

## Updating your worker

Screendrop checks the deployed worker's version (via `/api/ping`) against
[`version.json`](version.json) and tells you when an update is out. Run the
setup prompt again, or by hand:

```bash
git fetch upstream
git merge upstream/main
pnpm install
pnpm run deploy
```

Your resource names and IDs live in `screendrop.deploy.json`, which the template
never ships, so updates merge without conflicts. The token is kept.

## API

All API routes are CORS-enabled. Routes marked with a lock require a Bearer token (`UPLOAD_TOKEN`).

| Method   | Route                     | Auth   | Description                                                        |
| -------- | ------------------------- | ------ | ------------------------------------------------------------------ |
| `GET`    | `/api/version`            | Public | Returns the deployed worker version                                |
| `POST`   | `/api/setup`              | Bearer | Idempotently provision the D1 schema                               |
| `GET`    | `/api/ping`               | Bearer | Connection health check (returns `version`)                        |
| `POST`   | `/api/upload`             | Bearer | Multipart file upload                                              |
| `PUT`    | `/api/upload`             | Bearer | Streaming upload (raw bytes, metadata via headers)                 |
| `POST`   | `/api/upload/multipart`   | Bearer | Start an R2 multipart upload using the same metadata headers        |
| `PUT`    | `/api/upload/multipart/:id` | Bearer | Upload a part; query: `key`, `uploadId`, `partNumber`              |
| `POST`   | `/api/upload/multipart/:id` | Bearer | Complete with JSON `{ key, uploadId, parts: [{ partNumber, etag }] }` |
| `DELETE` | `/api/upload/multipart/:id` | Bearer | Abort unfinished parts; query: `key`, `uploadId`                  |
| `POST`   | `/api/register`           | Bearer | Register metadata for a file already uploaded to R2                |
| `POST`   | `/api/assets/:id`         | Bearer | Attach sidecars to an upload: poster, transcript, storyboard, title |
| `DELETE` | `/api/upload/:id`         | Bearer | Delete an upload permanently: R2 files, comments, likes, view events |
| `GET`    | `/api/media/:id`          | Public | Serve raw file from R2 (Range requests supported)                  |
| `GET`    | `/api/image/:id`          | Public | Serve a screenshot from R2                                         |
| `GET`    | `/api/poster/:id`         | Public | Poster frame for a recording                                       |
| `GET`    | `/api/captions/:id`       | Public | Captions as WebVTT, generated from the stored transcript           |
| `GET`    | `/api/storyboard/:id`     | Public | Scrub-preview sprite sheet                                         |
| `GET`    | `/api/storyboard-vtt/:id` | Public | Thumbnails WebVTT pointing at sprite tiles                         |
| `GET`    | `/api/comments/:id`       | Public | List comments for an upload (403 if the upload has comments off)   |
| `POST`   | `/api/comments/:id`       | Public | Post a comment — requires a signed-in session (401 otherwise)      |
| `PATCH`  | `/api/comments/:id`       | Public | Edit a comment (author only, signed in)                            |
| `DELETE` | `/api/comments/:id`       | Public | Delete a comment (author only, signed in)                          |
| `GET`    | `/api/likes/:id`          | Public | Like count, and whether the signed-in viewer already liked          |
| `POST`   | `/api/likes/:id`          | Public | Like an upload — requires a signed-in session (401 otherwise)      |
| `DELETE` | `/api/likes/:id`          | Public | Unlike an upload (signed in)                                       |
| `GET`    | `/api/auth/me`            | Public | Session probe: configured providers + signed-in user               |
| `GET`    | `/api/auth/login`         | Public | Start OAuth sign-in (`?provider=github\|google&redirect=/:id`)     |
| `GET`    | `/api/auth/callback/:provider` | Public | OAuth callback (register this URL on your OAuth app)          |
| `POST`   | `/api/auth/logout`        | Public | Clear the session cookie                                           |
| `POST`   | `/api/view/:id`           | Public | Increment the view counter (client-deduplicated)                   |
| `GET`    | `/:id`                    | Public | Share page (recordings) or viewer page (screenshots) with OG tags  |

### Upload (multipart)

```bash
curl -X POST https://your-worker.workers.dev/api/upload \
  -H "Authorization: Bearer YOUR_TOKEN" \
  -F "file=@screenshot.png" \
  -F "width=1920" \
  -F "height=1080" \
  -F "title=Onboarding walkthrough" \
  -F "social_enabled=false"
```

`title` and `social_enabled` are both optional. `social_enabled` defaults to `true`; pass `false` (or `0`) to turn off comments and likes for this upload.

### Upload (streaming)

For large files. The request body is the raw file — no buffering in Worker memory.

```bash
curl -X PUT https://your-worker.workers.dev/api/upload \
  -H "Authorization: Bearer YOUR_TOKEN" \
  -H "Content-Type: image/png" \
  -H "X-Filename: screenshot.png" \
  -H "X-Width: 1920" \
  -H "X-Height: 1080" \
  -H "X-Title: Onboarding walkthrough" \
  -H "X-Social-Enabled: false" \
  --data-binary @screenshot.png
```

`X-Title` and `X-Social-Enabled` are both optional, with the same defaults as the multipart form above.

For large recordings, start a multipart upload to receive `{ id, key, uploadId }`, send consecutive 16 MiB parts, then complete to receive the usual share URL. The last part may be smaller. Metadata is saved at initiation; the share is created only after R2 has assembled the file. Completion can be repeated after a lost response. Existing single-request uploads continue to work, so deploy the Worker update before the app update.

### Response

```json
{
  "id": "a1b2c3d4",
  "url": "https://your-worker.workers.dev/a1b2c3d4",
  "filename": "screenshot.png",
  "size": 204800
}
```

### Sidecar assets

After a video upload, the Screendrop app enriches the share page with a second, best-effort request. Every part is optional — the page works without them and upgrades as they land.

```bash
curl -X POST https://your-worker.workers.dev/api/assets/a1b2c3d4 \
  -H "Authorization: Bearer YOUR_TOKEN" \
  -F "poster=@poster.jpg;type=image/jpeg" \
  -F "title=Onboarding walkthrough" \
  -F "transcript=@transcript.json" \
  -F "storyboard=@storyboard.jpg;type=image/jpeg" \
  -F 'storyboard_meta={"tileWidth":160,"tileHeight":104,"columns":6,"interval":2,"count":37}'
```

- `transcript` is JSON: `{ "cues": [{ "start", "end", "text" }], "words": [{ "text", "start", "end" }] }`. Cues drive the captions and transcript panel; word timings are optional.
- `storyboard` is a sprite-sheet JPEG; `storyboard_meta` describes its grid. The worker generates the thumbnails WebVTT from it at request time.

## Configuration

### Secrets

`pnpm run deploy` sets `UPLOAD_TOKEN`. Set the others with `pnpm exec cf workers secrets update <NAME> --worker <worker-name> --text '<value>'` (the worker name is in `screendrop.deploy.json`):

| Secret          | Description                                                         | Required |
| --------------- | ------------------------------------------------------------------- | -------- |
| `UPLOAD_TOKEN`  | Shared token for authenticating uploads (generated by `pnpm run deploy`) | Yes      |
| `AUTHOR_NAME`   | Display name shown on shared pages (falls back to `Anonymous`)      | No       |
| `AUTHOR_AVATAR` | Avatar URL shown on shared pages (falls back to a generated avatar) | No       |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | GitHub OAuth app credentials — enables "Sign in with GitHub" for comments | No |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth client credentials — enables "Sign in with Google" for comments | No |
| `AUTH_SECRET`   | Overrides the session-cookie signing key (defaults to `UPLOAD_TOKEN`) | No     |

### Comment sign-in (required OAuth)

Comments and likes always require a signed-in viewer — there is no anonymous/guest path. Configure GitHub and/or Google OAuth to turn the features on; without at least one provider configured, the comment box and like button simply don't appear on share pages, since there'd be no way to sign in. Comments carry the signed-in account's name and avatar.

There is no central auth service: you register your own OAuth app, and viewers sign in against your deployment only. Sessions are stateless HMAC-signed cookies — no extra tables, nothing to manage.

Deploy first, then create the OAuth app (the callback URL needs your worker's URL):

**GitHub** (~2 minutes): [github.com/settings/developers](https://github.com/settings/developers) → New OAuth App → set the authorization callback URL to `https://<your-worker>/api/auth/callback/github`. Only the public profile (id, username, avatar) is requested.

**Google**: [console.cloud.google.com/apis/credentials](https://console.cloud.google.com/apis/credentials) → Create OAuth client ID (Web application) → add `https://<your-worker>/api/auth/callback/google` as an authorized redirect URI. You'll need to configure the consent screen first; only the `openid profile` scope is requested, so no verification is required. Publish the consent screen (Audience → In production), otherwise only test users can sign in.

Then set the secrets:

```bash
pnpm exec cf workers secrets update GITHUB_CLIENT_ID --worker <worker-name> --text '<value>'
pnpm exec cf workers secrets update GITHUB_CLIENT_SECRET --worker <worker-name> --text '<value>'
pnpm exec cf workers secrets update GOOGLE_CLIENT_ID --worker <worker-name> --text '<value>'
pnpm exec cf workers secrets update GOOGLE_CLIENT_SECRET --worker <worker-name> --text '<value>'
```

Configure one provider or both — only configured providers show up as sign-in buttons. Removing both secrets turns off comments and likes entirely (no anonymous fallback).

### Bindings

Declared in [`cloudflare.config.ts`](cloudflare.config.ts), which reads your
names and IDs from `screendrop.deploy.json`:

| Type   | Binding        | Purpose                                     |
| ------ | -------------- | ------------------------------------------- |
| R2     | `BUCKET`       | File storage for screenshots and recordings |
| D1     | `DB`           | SQLite database for upload metadata         |
| Secret | `UPLOAD_TOKEN` | The token Screendrop sends                  |

## Development

```bash
pnpm install
cp .dev.vars.example .dev.vars   # set UPLOAD_TOKEN to anything for local use
pnpm run dev
```

This starts a local dev server at `http://localhost:3000` with hot reload,
running on workerd through the [`cf` CLI](https://developers.cloudflare.com/cf/).
Local R2 and D1 are simulated under `.cloudflare/state/` and persist between
runs. Point Screendrop's Worker URL at `http://localhost:3000` to test uploads.

`pnpm typecheck` regenerates the binding types from `cloudflare.config.ts` and
runs `tsc`.

## License

MIT
