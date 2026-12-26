import { Client } from "pg";
import { resolveDatabaseUrl } from "./env.ts";
import { seedDemoCompany } from "./seed-core.ts";

function parseOrgId(argv: string[]): string {
  const index = argv.indexOf("--org-id");
  const fromFlag = index !== -1 ? argv[index + 1]?.trim() : undefined;
  const orgId = fromFlag || process.env.SEED_ORG_ID?.trim();
  if (!orgId) {
    throw new Error(
      "Pass --org-id <company-id> or set SEED_ORG_ID. Find your company ID in the auth D1 database's organization table (joined to member and user by your email).",
    );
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
      const summary = await seedDemoCompany(client, orgId);
      await client.query("COMMIT");
      console.log(
        `Seeded company ${orgId}: customers ${summary.customers}, categories ${summary.categories}, products ${summary.products}, orders ${summary.orders}, order_items ${summary.orderItems}, staging.flat_sales ${summary.flatSales} row(s) copied.`,
      );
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
