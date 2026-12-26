// This file and the specs next to it use the .mts extension on purpose: tsconfig.json includes **/*.ts, and the production Docker
// build (which does not install @playwright/test) type-checks every included file.
import { defineConfig } from "@playwright/test";

// Browser tests run against an already running Hookbin web + API stack (see README of the PR).
// @playwright/test is resolved from the workspace root node_modules (hoisted from apps/website).
export default defineConfig({
  testDir: ".",
  fullyParallel: false,
  workers: Number(process.env.HOOKBIN_WORKERS ?? 4),
  timeout: 60000,
  outputDir: process.env.HOOKBIN_TEST_OUTPUT ?? "/tmp/hookbin-pw",
  use: { baseURL: process.env.HOOKBIN_BASE_URL ?? "http://127.0.0.1:13000", trace: "retain-on-failure" },
  reporter: [["list"]],
  projects: [
    {
      name: "chromium",
      // Set HOOKBIN_CHROMIUM_PATH to reuse an already installed Chromium instead of downloading the pinned one.
      use: { browserName: "chromium", launchOptions: { executablePath: process.env.HOOKBIN_CHROMIUM_PATH || undefined } },
    },
  ],
});
