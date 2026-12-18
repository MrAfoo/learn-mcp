import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "learn-mcp-step-04",
    compatibilityDate: "2026-12-17",
    entrypoint,
    env: {
      NOTES: bindings.kv({id: "3356729bc11649e6b532fa16d9b6257e"}),
      AUTH_DB: bindings.d1({ id : "1833d605-9c6f-4130-8963-ae976891701b"}),
    },
  },
});
