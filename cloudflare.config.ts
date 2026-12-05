import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { bindings, defineConfig } from "cf/config"

/**
 * Cloudflare project config, read by the `cf` CLI and the Cloudflare Vite
 * plugin. This replaces wrangler.jsonc.
 *
 * Your own worker name and resource IDs live in `screendrop.deploy.json`,
 * which `pnpm run deploy` writes. This file never holds them, so pulling
 * updates from the upstream template never conflicts with your deployment.
 */
type Deployment = {
  workerName: string
  databaseName?: string
  databaseId: string
  bucketName: string
}

const deploymentFile = resolve(process.cwd(), "screendrop.deploy.json")

/** Placeholders for local dev, before the first deploy. */
const localDefaults: Deployment = {
  workerName: "screendrop",
  databaseName: "screendrop-db",
  databaseId: "6a1f0c2e-8d3b-4f7a-9e5c-2b4d6f8a0c13",
  bucketName: "screendrop-files",
}

const deployment: Deployment = existsSync(deploymentFile)
  ? { ...localDefaults, ...JSON.parse(readFileSync(deploymentFile, "utf8")) }
  : localDefaults

export default defineConfig({
  worker: {
    name: deployment.workerName,
    compatibilityDate: "2026-07-17",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "@tanstack/react-start/server-entry",
    observability: {
      enabled: true,
    },
    env: {
      /** Upload metadata, comments, likes and views. The worker creates its own tables. */
      DB: bindings.d1({ name: deployment.databaseName, id: deployment.databaseId }),
      /** Screenshots, recordings, posters, transcripts and storyboards. */
      BUCKET: bindings.r2({ name: deployment.bucketName }),
      /** The token Screendrop sends as `Authorization: Bearer …`. */
      UPLOAD_TOKEN: bindings.secret(),
    },
  },
})
