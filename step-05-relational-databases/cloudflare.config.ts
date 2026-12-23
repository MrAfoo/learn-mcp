import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "learn-mcp-step-05",
    compatibilityDate: "2026-12-21",
    entrypoint,
    env: {
      AUTH_DB: bindings.d1({ id : "cd7af55a-1033-49a9-ae6a-cd56ce23b1dc"}),
    },
  },
});
