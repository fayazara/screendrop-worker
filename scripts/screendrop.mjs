#!/usr/bin/env node
/**
 * Sets up and deploys the Screendrop share worker on your own Cloudflare
 * account, or updates an existing deployment. Safe to run any number of times:
 * it reuses what already exists and only creates what's missing.
 *
 *   pnpm run deploy                          set up, or update and redeploy
 *   pnpm run deploy -- --account <id>        pick the account, if you have several
 *   pnpm run deploy -- --name <worker-name>  first run only: name the worker
 *   pnpm run deploy -- --adopt <url|name>    first run only: take over a worker
 *                                            that's already deployed (for example
 *                                            one made with the old Deploy button)
 *   pnpm run deploy -- --rotate-token        make a new token (the old one stops working)
 *   pnpm run deploy -- --force               deploy even though the worker was last
 *                                            changed in the dashboard
 *
 * Names, IDs and the account are kept in `screendrop.deploy.json`. Commit it
 * in your fork; the upstream template never touches it, so updates merge
 * cleanly. The token is never written to disk.
 */
import { spawnSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const root = resolve(import.meta.dirname, "..")
const deploymentFile = join(root, "screendrop.deploy.json")
const cfBin = join(root, "node_modules", ".bin", "cf")
const DEFAULT_NAME = "screendrop"

// MARK: Arguments

const argv = process.argv.slice(2)
const command = argv[0] && !argv[0].startsWith("--") ? argv.shift() : "deploy"
function option(name) {
  const index = argv.indexOf(`--${name}`)
  if (index < 0) return undefined
  const value = argv[index + 1]
  return value && !value.startsWith("--") ? value : true
}
function stringOption(name) {
  const value = option(name)
  if (value === true) fail(`--${name} needs a value.`)
  return value
}

// MARK: Output

const bold = (text) => `\x1b[1m${text}\x1b[0m`
const dim = (text) => `\x1b[2m${text}\x1b[0m`
const green = (text) => `\x1b[32m${text}\x1b[0m`
const step = (text) => console.log(`${green("→")} ${text}`)

function fail(message, hint) {
  console.error(`\n\x1b[31m✗ ${message}\x1b[0m`)
  if (hint) console.error(`\n${hint}`)
  process.exit(1)
}

// MARK: cf

/** Runs the cf CLI and returns its stdout, parsed as JSON when asked. */
function cf(args, { json = true, env = {}, allowFailure = false, inherit = false } = {}) {
  if (!existsSync(cfBin)) fail("The cf CLI isn't installed here.", "Run `pnpm install` first.")
  const result = spawnSync(cfBin, args, {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, ...env },
    // No stdin: cf then answers its own prompts the non-interactive way, instead of waiting.
    stdio: inherit ? ["ignore", "pipe", "inherit"] : ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  })
  if (inherit && result.stdout) process.stdout.write(result.stdout)
  if (result.status !== 0) {
    if (allowFailure) return null
    fail(`\`cf ${args.join(" ")}\` failed.`, (result.stderr || result.stdout || "").trim())
  }
  if (!json) return result.stdout
  try {
    return JSON.parse(result.stdout)
  } catch {
    return result.stdout
  }
}

/** `cf` list commands answer with a bare array or `{ result: [...] }`. */
const asList = (value) => (Array.isArray(value) ? value : (value?.result ?? []))

// MARK: Deployment file

function readDeployment() {
  if (!existsSync(deploymentFile)) return null
  try {
    return JSON.parse(readFileSync(deploymentFile, "utf8"))
  } catch {
    fail("screendrop.deploy.json isn't valid JSON.", "Fix it or delete it, then run this again.")
  }
}

function writeDeployment(deployment) {
  writeFileSync(deploymentFile, JSON.stringify(deployment, null, 2) + "\n")
}

// MARK: Account

function chooseAccount(deployment) {
  const whoami = cf(["auth", "whoami"], { allowFailure: true })
  if (!whoami?.authenticated) {
    fail("You're not signed in to Cloudflare.", "Run `pnpm exec cf auth login` (it opens a browser), then run this again.")
  }
  const accounts = whoami.accounts ?? []
  const wanted = stringOption("account") ?? deployment.accountId ?? process.env.CLOUDFLARE_ACCOUNT_ID
  if (wanted) {
    const account = accounts.find((item) => item.id === wanted)
    if (!account) fail(`No account with the ID ${wanted} is available to this login.`, listAccounts(accounts))
    return account
  }
  if (accounts.length === 1) return accounts[0]
  if (!accounts.length) fail("This login has no Cloudflare accounts.")
  fail(
    "This login has more than one Cloudflare account.",
    `${listAccounts(accounts)}\n\nAsk which one to use, then run: pnpm run deploy -- --account <id>`
  )
}

function listAccounts(accounts) {
  return ["Accounts:", ...accounts.map((item) => `  ${item.name}  ${dim(item.id)}`)].join("\n")
}

// MARK: Workers

function listWorkers(env) {
  const workers = []
  for (let page = 1; page < 50; page++) {
    const batch = asList(cf(["workers", "list", "--per-page", "100", "--page", String(page)], { env }))
    workers.push(...batch)
    if (batch.length < 100) break
  }
  return workers
}

/** Finds a deployed worker from its name, its workers.dev URL or a custom domain on it. */
function findWorker(reference, env) {
  const workers = listWorkers(env)
  const byName = workers.find((worker) => worker.name === reference)
  if (byName) return byName

  let host
  try {
    host = new URL(reference.includes("://") ? reference : `https://${reference}`).hostname.toLowerCase()
  } catch {
    return null
  }
  const onDomain = workers.find((worker) =>
    (worker.references?.domains ?? []).some((domain) => domain.hostname?.toLowerCase() === host)
  )
  if (onDomain) return onDomain
  if (host.endsWith(".workers.dev")) {
    const name = host.split(".")[0]
    return workers.find((worker) => worker.name === name) ?? null
  }
  return null
}

/** The D1 database and R2 bucket bound to a deployed worker, as DB and BUCKET. */
function readDeployedBindings(workerName, env) {
  const version = cf(["workers", "versions", "get", "latest", "--worker", workerName], { env })
  const list = Array.isArray(version?.bindings) ? version.bindings : []
  const fromEnv = version?.env && typeof version.env === "object" ? version.env : {}
  const binding = (name) => list.find((item) => item.name === name) ?? fromEnv[name]
  const database = binding("DB")
  const bucket = binding("BUCKET")
  return {
    databaseId: database?.database_id ?? database?.id,
    bucketName: bucket?.bucket_name,
  }
}

function hasTokenSecret(worker, env) {
  const secrets = asList(cf(["workers", "secrets", "list", "--worker", worker], { env, allowFailure: true }))
  return secrets.some((secret) => secret.name === "UPLOAD_TOKEN")
}

// MARK: Resources

function findDatabase(predicate, env) {
  return asList(cf(["d1", "list"], { env })).find(predicate) ?? null
}

function findOrCreateDatabase(name, env) {
  const existing = asList(cf(["d1", "list", "--name", name], { env })).find((item) => item.name === name)
  if (existing) {
    step(`Using the D1 database ${bold(name)}`)
    return existing.uuid
  }
  step(`Creating the D1 database ${bold(name)}`)
  const created = cf(["d1", "create", "--name", name], { env })
  const id = created?.uuid ?? created?.result?.uuid
  if (!id) fail("Created the database, but couldn't read its ID.", JSON.stringify(created, null, 2))
  return id
}

function findOrCreateBucket(name, env) {
  const listing = cf(["r2", "buckets", "list", "--name-contains", name], { env })
  if ((listing?.buckets ?? listing?.result?.buckets ?? []).some((bucket) => bucket.name === name)) {
    step(`Using the R2 bucket ${bold(name)}`)
    return
  }
  step(`Creating the R2 bucket ${bold(name)}`)
  cf(["r2", "buckets", "create", "--name", name], { env })
}

// MARK: First run

/** Takes over a worker that's already deployed, keeping its database, bucket and token. */
function adopt(deployment, reference, env) {
  const worker = findWorker(reference, env)
  if (!worker) {
    fail(
      `Couldn't find a deployed worker for ${reference} on this account.`,
      "Pass the worker's name (from Workers & Pages in the Cloudflare dashboard), or check --account."
    )
  }
  const { databaseId, bucketName } = readDeployedBindings(worker.name, env)
  if (!databaseId || !bucketName) {
    fail(
      `The worker ${worker.name} doesn't have the DB and BUCKET bindings a Screendrop worker has.`,
      "Check this is the right worker."
    )
  }
  step(`Taking over the deployed worker ${bold(worker.name)}`)
  deployment.workerName = worker.name
  deployment.databaseId = databaseId
  deployment.databaseName = findDatabase((item) => item.uuid === databaseId, env)?.name
  deployment.bucketName = bucketName
  const domain = worker.references?.domains?.[0]?.hostname
  if (domain) deployment.url = `https://${domain}`
  step(`Using the D1 database ${bold(deployment.databaseName ?? databaseId)}`)
  step(`Using the R2 bucket ${bold(bucketName)}`)
}

/** Sets up names for a new deployment, and refuses to quietly take over a worker that exists. */
function startNew(deployment, env) {
  const name = stringOption("name") ?? DEFAULT_NAME
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(name)) fail("Worker names are lowercase letters, digits and dashes.")
  if (listWorkers(env).some((worker) => worker.name === name)) {
    fail(
      `A worker called ${name} already exists on this account.`,
      `If it's an existing Screendrop worker, run: pnpm run deploy -- --adopt ${name}\nOtherwise pick another name: pnpm run deploy -- --name <worker-name>`
    )
  }
  deployment.workerName = name
  deployment.databaseName = `${name}-db`
  deployment.bucketName = `${name}-files`
  deployment.databaseId = findOrCreateDatabase(deployment.databaseName, env)
  findOrCreateBucket(deployment.bucketName, env)
}

// MARK: Deploy

function deploy() {
  const previous = readDeployment()
  const deployment = previous ?? {}
  const account = chooseAccount(deployment)
  const env = { CLOUDFLARE_ACCOUNT_ID: account.id }
  console.log(`\n${bold("Screendrop share worker")} on ${bold(account.name)} ${dim(account.id)}\n`)
  deployment.accountId = account.id

  const adoptReference = stringOption("adopt")
  if (previous?.workerName) {
    if (adoptReference || option("name")) {
      console.log(dim("screendrop.deploy.json already names a worker, so --adopt and --name are ignored."))
    }
    // Recreates either resource if it was deleted since.
    if (!findDatabase((item) => item.uuid === deployment.databaseId, env)) {
      deployment.databaseName ??= `${deployment.workerName}-db`
      deployment.databaseId = findOrCreateDatabase(deployment.databaseName, env)
    } else {
      step(`Using the D1 database ${bold(deployment.databaseName ?? deployment.databaseId)}`)
    }
    findOrCreateBucket(deployment.bucketName, env)
  } else if (adoptReference) {
    adopt(deployment, adoptReference, env)
  } else {
    startNew(deployment, env)
  }
  writeDeployment(deployment)

  const rotate = option("rotate-token") === true
  const newToken = rotate || !hasTokenSecret(deployment.workerName, env) ? randomBytes(32).toString("hex") : null

  step(`Deploying the worker ${bold(deployment.workerName)}`)
  // --no-provision: every resource exists by now, so cf must never make a new one.
  const deployArgs = ["deploy", "--no-provision", "--message", `screendrop-worker ${readPackageVersion()}`]
  if (option("force") === true) deployArgs.push("--force")
  let secretsDir
  if (newToken) {
    // Uploaded with this version, from a file only this user can read, deleted right after.
    secretsDir = mkdtempSync(join(tmpdir(), "screendrop-worker-"))
    const secretsFile = join(secretsDir, "secrets.json")
    writeFileSync(secretsFile, JSON.stringify({ UPLOAD_TOKEN: newToken }), { mode: 0o600 })
    deployArgs.push("--secrets-file", secretsFile)
  }
  let output
  try {
    output = cf(deployArgs, { env, json: false, inherit: true })
  } finally {
    if (secretsDir) rmSync(secretsDir, { recursive: true, force: true })
  }

  const workersDev = /https:\/\/[\w.-]+\.workers\.dev/.exec(output ?? "")?.[0]
  // A custom domain found while adopting stays the URL to use.
  const onCustomDomain = deployment.url && !deployment.url.endsWith(".workers.dev")
  if (workersDev && !onCustomDomain) deployment.url = workersDev
  writeDeployment(deployment)

  const url = deployment.url
  const done = previous ? "The share worker is up to date." : adoptReference ? "The share worker is taken over and up to date." : "The share worker is deployed."
  console.log(`\n${green("✓")} ${bold(done)}\n`)
  console.log(`  Worker URL  ${bold(url ?? "(see the deploy output above)")}`)
  if (newToken) {
    console.log(`  Token       ${bold(newToken)}`)
    console.log(dim("              Shown once. Paste it into Screendrop now; it isn't saved anywhere else."))
  } else {
    console.log(`  Token       ${dim("unchanged — Screendrop stays connected. `pnpm run deploy -- --rotate-token` makes a new one.")}`)
  }
  console.log(`\nIn Screendrop: Settings → Cloud → paste the URL${newToken ? " and token" : ""} → Verify Connection.`)
  if (!previous) {
    console.log(dim(`\nIn a fork, commit screendrop.deploy.json (git add -f) so the next deploy reuses these resources.`))
  }
}

function readPackageVersion() {
  return JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version
}

switch (command) {
  case "deploy":
    deploy()
    break
  default:
    fail(`Unknown command: ${command}`, "Use `deploy`.")
}
