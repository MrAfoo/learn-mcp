import { env } from "cloudflare:workers";
import { Client } from "pg";

type DatabaseEnv = Env & { DATABASE_URL?: string };

function databaseUrl(): string {
  const configured = (env as DatabaseEnv).DATABASE_URL?.trim();
  if (!configured) {
    throw new Error(
      "DATABASE_URL is not configured. Add it to .dev.vars for local runs or set the deployed Worker secret.",
    );
  }
  return configured;
}

function createClient(): Client {
  return new Client({ connectionString: databaseUrl() });
}

/**
 * Run a unit of work on a short-lived, direct Postgres connection.
 * Step 6 will swap this connection source to Hyperdrive without changing callers.
 */
export async function withDatabaseClient<T>(run: (client: Client) => Promise<T>): Promise<T> {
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
 * Run a transaction scoped to the verified company. Tools never pass a company
 * ID from their own input; callers supply the orgId from the verified token.
 */
export async function withTenantTransaction<T>(
  orgId: string,
  run: (client: Client) => Promise<T>,
): Promise<T> {
  const tenantId = orgId.trim();
  if (!tenantId) {
    throw new Error("A verified company ID is required for database access.");
  }

  return withDatabaseClient(async (client) => {
    await client.query("BEGIN");
    try {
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
