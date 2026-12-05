import { tanstackConfig } from "@tanstack/eslint-config"

export default [
  // Generated output: build artifacts, binding types, the route tree.
  { ignores: [".cloudflare/**", "dist/**", "src/routeTree.gen.ts"] },
  ...tanstackConfig,
]
