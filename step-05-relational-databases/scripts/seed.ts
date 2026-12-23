import { Client } from "pg";
import { resolveDatabaseUrl } from "./env.ts";

function parseOrgId(argv: string[]): string {
  const index = argv.indexOf("--org-id");
  const fromFlag = index !== -1 ? argv[index + 1]?.trim() : undefined;
  const orgId = fromFlag || process.env.SEED_ORG_ID?.trim();
  if (!orgId) {
    throw new Error("Pass --org-id <company-id> or set SEED_ORG_ID.");
  }
  return orgId;
}

async function main(): Promise<void> {
  const orgId = parseOrgId(process.argv.slice(2));
  const client = new Client({ connectionString: resolveDatabaseUrl() });
  client.on("error", (error) => console.error("Postgres client error:", error));

  await client.connect();
  try {
    await client.query("BEGIN");
    try {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      const installed = await client.query<{ name: string | null }>(
        "SELECT to_regprocedure('seed_demo_company(text)')::text AS name",
      );
      if (!installed.rows[0]?.name) {
        throw new Error(
          "seed_demo_company(text) is not installed yet. Apply the sales migrations before running db:seed.",
        );
      }
      const result = await client.query<{ result: string }>(
        "SELECT seed_demo_company($1) AS result",
        [orgId],
      );
      await client.query("COMMIT");
      console.log(result.rows[0]?.result ?? `Seeded company ${orgId}.`);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  } finally {
    try {
      await client.end();
    } catch (error) {
      console.error("Failed to close Postgres client:", error);
    }
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
