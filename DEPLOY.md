# Deploying the Screendrop share worker

These are the steps for a coding agent (Claude Code, Codex, OpenCode, …)
setting up the Screendrop share worker on its user's own Cloudflare account,
or updating a copy that's already deployed. Follow them in order. Each step
says what to do if something goes wrong.

The share worker is a Cloudflare Worker that hosts the screenshots and
recordings shared from the [Screendrop](https://github.com/fayazara/screendrop)
Mac app. Files go in an R2 bucket, and their details (titles, comments, likes,
views) go in a D1 database. The app talks to the worker with one shared token,
kept as the Worker secret `UPLOAD_TOKEN`.

Everything runs on the **user's** account, and fits the Workers free plan.

## 0. Which case is this?

- **Update:** you're inside a clone of this repo and `screendrop.deploy.json`
  exists. Go to [Updating](#updating).
- **Existing worker, new to this flow:** the user already has a Screendrop
  worker (for example one made with the old *Deploy to Cloudflare* button) and
  gave you its URL, or Screendrop's setup prompt included one. Do steps 1–3,
  then [Take over an existing worker](#4b-take-over-an-existing-worker).
- **New setup:** otherwise. Start at step 1.

## 1. Get the code

Requirements: `git`, Node.js 22.23+ or 24.22+, and `pnpm` (if it's missing, run
`corepack enable`, or `npm install -g pnpm`).

Ask the user whether they want a **fork** on their GitHub account (recommended:
their deployment's settings get committed, and updating is a merge) or just a
local **clone**.

**Fork**, with the GitHub CLI (`gh`):

```bash
gh repo fork fayazara/screendrop-worker --clone
cd screendrop-worker
```

`gh` names the user's fork `origin` and this template `upstream`. If they
already have a fork, `gh` reuses it.

**Clone**, with no GitHub account needed:

```bash
git clone https://github.com/fayazara/screendrop-worker.git
cd screendrop-worker
git remote rename origin upstream
```

Either way, `upstream` must point at `https://github.com/fayazara/screendrop-worker`.
Check with `git remote -v`. Updates come from there.

A repository the old Deploy button made in the user's GitHub account is **not**
a fork of this one and doesn't share its history. Don't reuse it; start fresh
as above.

## 2. Install

```bash
pnpm install
```

## 3. Sign in to Cloudflare

```bash
pnpm exec cf auth whoami
```

If this doesn't show `"authenticated": true`, ask the user to run
`pnpm exec cf auth login` themselves (it opens a browser), then check again. If
they don't have a Cloudflare account yet, the sign-in page lets them make one,
free.

## 4a. Deploy a new worker

```bash
pnpm run deploy
```

This one command does everything, and is safe to run again:

- creates the D1 database and R2 bucket (or reuses them if they exist)
- writes their names and IDs to `screendrop.deploy.json`
- creates a random token and saves it as the Worker secret `UPLOAD_TOKEN`
- deploys the worker and prints its URL and the token

The worker creates its own database tables the first time Screendrop connects,
so there's no migration step.

Options:

- `-- --name <worker-name>`: on the first run only, to call the worker
  something other than `screendrop`. The name becomes part of its URL.
- `-- --account <account-id>`: if the login has more than one account, the
  script stops and lists them. **Ask the user which one to use**, then run
  again with this option. It's remembered after that.

Use `pnpm run deploy`. `pnpm deploy` is a different, built-in pnpm command.

## 4b. Take over an existing worker

When the user already has a Screendrop worker, take it over instead of
making a second one. Their shared links, database, bucket and token all stay
as they are:

```bash
pnpm run deploy -- --adopt <worker URL or worker name>
```

The script finds the worker by its name, its `workers.dev` address, or a
custom domain on it, reads which D1 database and R2 bucket it uses, records
them in `screendrop.deploy.json`, and redeploys it with this code. It keeps
the existing `UPLOAD_TOKEN`, so Screendrop stays connected and there's nothing
to paste again. Other secrets the worker has (`AUTHOR_NAME`, OAuth keys, …)
are kept too.

If the user has more than one Cloudflare account, pass `--account` as in 4a.
If the script can't find the worker, ask the user for its name (it's listed
under Workers & Pages in the Cloudflare dashboard).

A worker made with the Deploy button is also connected to Workers Builds,
which redeploys it whenever its old GitHub repository changes. Tell the user
to disconnect that, so an old commit can't overwrite this deployment: in the
dashboard, open the worker → **Settings** → **Build** → **Disconnect**.

## If a step fails

Read the error. Most failures are one of these:

| Error | What to do |
| --- | --- |
| Not signed in | Step 3. |
| More than one account | Ask the user, then pass `--account`. |
| A `workers.dev` subdomain isn't set up | Ask the user to open Workers & Pages in the Cloudflare dashboard once, which sets one up, then run again. |
| A worker with that name already exists | If it's their Screendrop worker, use 4b. Otherwise run again with `-- --name <another-name>`. |
| The remote worker has changes that conflict (it was last changed in the dashboard) | Tell the user what changed, and with their OK run again with `-- --force`. |

## 5. Hand over the URL and token

The script ends by printing:

```
  Worker URL  https://screendrop.<subdomain>.workers.dev
  Token       <a long random string>
```

Give both to the user and tell them:

> In Screendrop, open **Settings → Cloud**, paste the Worker URL and the
> token, and click **Verify Connection**.

When the token was kept (4b, or any update), the script says so instead, and
there's nothing to paste.

A new token is shown only once and isn't saved anywhere on disk. Don't write
it to a file, a commit or a log. If it's lost, make a new one with
`pnpm run deploy -- --rotate-token`; the old one stops working, so the user
pastes the new one into Screendrop.

## 6. Save the deployment (forks)

If the user has a fork, commit `screendrop.deploy.json` and push:

```bash
git add -f screendrop.deploy.json
git commit -m "Add my Screendrop worker deployment"
git push origin main
```

It holds only names and IDs, no secrets. The template ignores this file (hence
`-f`) and never ships one, so updates won't conflict with it.

## Updating

When Screendrop says the worker is out of date, or the user asks to update:

```bash
git fetch upstream
git merge upstream/main
pnpm install
pnpm run deploy
```

If the merge has conflicts, keep the user's `screendrop.deploy.json` and any
changes they've made deliberately, and take upstream's version of everything
else. If the user has a fork, push afterwards (`git push origin main`).

`pnpm run deploy` keeps the existing token, so Screendrop stays connected.
There's nothing to paste again.

## Optional settings

These are Worker secrets the user can add any time. Set one with:

```bash
pnpm exec cf workers secrets update <NAME> --worker <worker-name> --text '<value>'
```

(`<worker-name>` is `workerName` in `screendrop.deploy.json`.) Ask the user for
each value; don't make them up.

| Secret | What it does |
| --- | --- |
| `AUTHOR_NAME` | Name shown on shared pages (otherwise `Anonymous`). |
| `AUTHOR_AVATAR` | Avatar image URL shown on shared pages. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | "Sign in with GitHub" for comments and likes. See the README's *Comment sign-in*. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | "Sign in with Google" for comments and likes. |

Without a GitHub or Google sign-in, share pages show no comments or likes.

## Optional: a custom domain

To share links under the user's own domain (it must already be on their
Cloudflare account), the simplest way is the dashboard: open the worker →
**Settings** → **Domains & Routes** → **Add** → **Custom domain**. Deploys
leave a domain added there alone. Then give the user the new URL to paste
into Screendrop.

## What's deployed

| Resource | Name (new setups) | Holds |
| --- | --- | --- |
| Worker | `screendrop` | the upload API and the share pages |
| D1 database | `screendrop-db` | upload details, comments, likes and views |
| R2 bucket | `screendrop-files` | screenshots, recordings, posters and transcripts |
| Secret | `UPLOAD_TOKEN` | the shared token |

To remove everything, delete those from the Cloudflare dashboard.
