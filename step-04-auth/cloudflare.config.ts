import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "learn-mcp-step-04",
    compatibilityDate: "2026-12-17",
    entrypoint,
    env: {
      NOTES: bindings.kv({id: "3356729bc11649e6b532fa16d9b6257e"}),
    },
  },
});
