/**
 * Vite+ config for formatting, type-aware linting, tests and the action bundle.
 * All three actions share `dist/index.js`, which inlines every dependency. Tests
 * clear the proxy variables so a local proxy can't intercept test traffic.
 */

import { defineConfig } from "vite-plus";

const generated = ["src/schemas/**", "dist/**", "*/index.js", "pnpm-lock.yaml"];

export default defineConfig({
  fmt: {
    ignorePatterns: generated,
  },
  lint: {
    ignorePatterns: generated,
    options: {
      typeAware: true,
      typeCheck: true,
    },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    env: {
      HTTPS_PROXY: "",
      https_proxy: "",
      HTTP_PROXY: "",
      http_proxy: "",
      NO_PROXY: "",
      no_proxy: "",
    },
  },
  pack: {
    entry: { index: "src/index.ts" },
    outDir: "dist",
    format: "esm" as const,
    platform: "node" as const,
    target: "node24",
    fixedExtension: false,
    clean: true,
    sourcemap: false,
    deps: { alwaysBundle: [/.*/], onlyBundle: false },
  },
});
