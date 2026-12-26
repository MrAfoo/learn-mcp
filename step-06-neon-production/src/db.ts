import { env } from "cloudflare:workers";
import { Client } from "pg";

type DatabaseEnv = Env & { HYPERDRIVE?: Hyperdrive };

export type TenantPrincipal = {
  orgId: string;
};

function databaseConnectionString(): string {
  const configured = (env as DatabaseEnv).HYPERDRIVE?.connectionString?.trim();
  if (!configured) {
    throw new Error(
      "HYPERDRIVE binding is not configured. Bind a Hyperdrive config for deployed runs and set the local Hyperdrive connection string for local development.",
    );
  }
  return configured;
}

function createClient(): Client {
  return new Client({ connectionString: databaseConnectionString() });
}

async function withDatabaseClient<T>(run: (client: Client) => Promise<T>): Promise<T> {
  const client = createClient();
  let closing = false;
  client.on("error", (error) => {
    // The Workers socket wrapper can report a closed socket while we end a
    // finished client; only real connection failures need to be logged.
    if (!closing) console.error("Postgres client error:", error);
  });
  await client.connect();

  try {
    return await run(client);
  } finally {
    closing = true;
    try {
      await client.end();
    } catch (error) {
      console.error("Failed to close Postgres client:", error);
    }
  }
}

/**
 * Run a transaction scoped to the verified company. The company comes from the
 * verified token (principal), never from tool input. set_config(..., true)
 * makes the setting local to this transaction so a pooled connection cannot
 * leak one company's context to the next request.
 *
 * The transaction also drops to the least-privilege connector role so RLS and
 * privilege limits apply even when the underlying connection is owned by a more
 * powerful role (defense in depth).
 */
export async function forTenant<T>(
  principal: TenantPrincipal,
  run: (client: Client) => Promise<T>,
): Promise<T> {
  const tenantId = principal.orgId.trim();
  if (!tenantId) {
    throw new Error("A verified company is required for database access.");
  }

  return withDatabaseClient(async (client) => {
    await client.query("BEGIN");
    try {
      // Drop to the connector role first (least privilege, NOBYPASSRLS), then
      // set the tenant. Both are LOCAL to this transaction.
      await client.query("SET LOCAL ROLE step06_app");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
      const result = await run(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Postgres rollback failed:", rollbackError);
      }
      throw error;
    }
  });
}
