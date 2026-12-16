import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "learn-mcp-step-03",
    compatibilityDate: "2026-12-16",
    entrypoint,
    env: {
      NOTES: bindings.kv({id: "9dc4696f91874b459855e2ad2b5343e7"}),
    },
  },
});
