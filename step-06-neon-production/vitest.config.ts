import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";
import { resolveTestDatabaseUrl } from "./scripts/test-branch.ts";

const testDatabaseUrl = resolveTestDatabaseUrl();

export default defineConfig({
  plugins: [
    cloudflareTest({
      config: true,
      miniflare: {
        bindings: {
          TEST_DATABASE_URL: testDatabaseUrl,
        },
        hyperdrives: {
          HYPERDRIVE: testDatabaseUrl,
        },
      },
    }),
  ],
  test: {
    isolate: false,
    maxWorkers: 1,
    testTimeout: 45_000,
    hookTimeout: 60_000,
  },
});
