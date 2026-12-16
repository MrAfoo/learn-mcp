import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "learn-mcp-step-02",
    compatibilityDate: "2026-12-16",
    entrypoint,
    env: {
      NOTES: bindings.kv({id: "4ad5c1d1c4a84c02ac5d865bffc83571"}),
    },
  },
});
