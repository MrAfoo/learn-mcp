import { bindings, defineConfig } from "cf/config";
import { resolveHyperdriveLocalConnectionString } from "./scripts/env.ts";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Hyperdrive config learn-mcp-step-06, created with query caching disabled
// (caching.disabled: true). Query caching is configured on the Hyperdrive
// resource itself, not on this binding.
const HYPERDRIVE_ID = "587550b396fa4e99942003079262c6ed";

export default defineConfig({
  worker: {
    name: "learn-mcp-step-06",
    // 2026-12-21 is the newest date supported by the installed workerd binary.
    compatibilityDate: "2026-12-21",
    entrypoint,
    env: {
      // Replace with the database id from: npx cf d1 create learn-mcp-step-06-auth
      AUTH_DB: bindings.d1({ id: "3f7ef59f-711f-4175-8d25-3bbf22081f04" }),
      // Query caching is disabled on the Hyperdrive resource itself
      // (caching.disabled: true when created), not on this binding.
      // Local development reads HYPERDRIVE_LOCAL_CONNECTION_STRING from the
      // environment (falling back to the git-ignored .dev.vars file); the
      // committed config never contains the connection string.
      HYPERDRIVE: bindings.hyperdrive({
        id: HYPERDRIVE_ID,
        dev: { connectionString: resolveHyperdriveLocalConnectionString() },
      }),
    },
  },
});
