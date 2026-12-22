import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig({
  plugins: [cloudflareTest({ config: true })],
  test: {
    isolate: false,
    maxWorkers: 1,
    testTimeout: 45_000,
  },
});
