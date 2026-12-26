import { env } from "cloudflare:workers";
import { Client } from "pg";
import migration1 from "../db/migrations/0001_runner_smoke.sql?raw";
import migration2 from "../db/migrations/0002_staging_flat_sales.sql?raw";
import migration3 from "../db/migrations/0003_1nf_order_lines.sql?raw";
import migration4 from "../db/migrations/0004_2nf_orders_products.sql?raw";
import migration5 from "../db/migrations/0005_3nf_final_schema.sql?raw";
import migration6 from "../db/migrations/0006_connector_role.sql?raw";
import migration7 from "../db/migrations/0007_row_level_security.sql?raw";
import migration8 from "../db/migrations/0008_grant_connector_role.sql?raw";
import migration9 from "../db/migrations/0009_product_price.sql?raw";
import { runMigrations, type Migration } from "../scripts/migrate-core.ts";
import { seedDemoCompany, type SeedSummary } from "../scripts/seed-core.ts";
import { TEST_ORG_A, TEST_ORG_B } from "./auth-test-identity";

type TestEnv = Env & {
  DATABASE_URL?: string;
  TEST_DATABASE_URL?: string;
};

const REPO_MIGRATIONS: Migration[] = [
  { name: "0001_runner_smoke.sql", sql: migration1 },
  { name: "0002_staging_flat_sales.sql", sql: migration2 },
  { name: "0003_1nf_order_lines.sql", sql: migration3 },
  { name: "0004_2nf_orders_products.sql", sql: migration4 },
  { name: "0005_3nf_final_schema.sql", sql: migration5 },
  { name: "0006_connector_role.sql", sql: migration6 },
  { name: "0007_row_level_security.sql", sql: migration7 },
  { name: "0008_grant_connector_role.sql", sql: migration8 },
  { name: "0009_product_price.sql", sql: migration9 },
];

export const TEST_BRANCH_MARKER = "step-06-test";

export function testDatabaseUrl(): string {
  const url = (env as TestEnv).TEST_DATABASE_URL?.trim();
  if (!url) {
    throw new Error(
      "TEST_DATABASE_URL is not bound in the test Worker. Set it before running npm test.",
    );
  }
  return url;
}

export async function withTestClient<T>(run: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: testDatabaseUrl() });
  let closing = false;
  client.on("error", (error) => {
    if (!closing) console.error("Test Postgres client error:", error);
  });
  await client.connect();
  try {
    return await run(client);
  } finally {
    closing = true;
    try {
      await client.end();
    } catch (error) {
      console.error("Failed to close test Postgres client:", error);
    }
  }
}

/**
 * Refuse any database that is not the disposable step-06-test Neon branch.
 * The guard row is created only on that branch, so the dev branch, the shared
 * step-06 branch or any other database fails before a test can touch it.
 */
export async function assertDisposableTestBranch(client: Client): Promise<{ branchId: string }> {
  let token: string | undefined;
  try {
    const marker = await client.query<{ token: string }>(
      "SELECT token FROM public.test_branch_guard WHERE token = $1",
      [TEST_BRANCH_MARKER],
    );
    token = marker.rows[0]?.token;
  } catch {
    token = undefined;
  }
  if (token !== TEST_BRANCH_MARKER) {
    throw new Error(
      "Refusing to run tests: TEST_DATABASE_URL must point at the disposable Neon branch named step-06-test (the public.test_branch_guard marker is missing).",
    );
  }

  const branch = await client.query<{ branch_id: string | null; endpoint_id: string | null }>(
    "SELECT current_setting('neon.branch_id', true) AS branch_id, current_setting('neon.endpoint_id', true) AS endpoint_id",
  );
  const branchId = branch.rows[0]?.branch_id;
  if (!branchId) {
    throw new Error(
      "Refusing to run tests: TEST_DATABASE_URL must point at the Neon step-06-test branch, not another Postgres database.",
    );
  }
  return { branchId };
}

let schemaReady: Promise<void> | undefined;

/** Verify the test branch guard and apply the repo migrations to it once. */
export function ensureTestSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = withTestClient(async (client) => {
      await assertDisposableTestBranch(client);
      await runMigrations(client, REPO_MIGRATIONS);
    }).catch((error) => {
      schemaReady = undefined;
      throw error;
    });
  }
  return schemaReady;
}

const TEST_ORGS = [TEST_ORG_A, TEST_ORG_B] as const;

export async function clearTestSalesData(client: Client, orgIds: readonly string[] = TEST_ORGS): Promise<void> {
  for (const orgId of orgIds) {
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    await client.query("DELETE FROM public.order_items WHERE org_id = $1", [orgId]);
    await client.query("DELETE FROM public.orders WHERE org_id = $1", [orgId]);
    await client.query("DELETE FROM public.products WHERE org_id = $1", [orgId]);
    await client.query("DELETE FROM public.categories WHERE org_id = $1", [orgId]);
    await client.query("DELETE FROM public.customers WHERE org_id = $1", [orgId]);
    await client.query("DELETE FROM staging.flat_sales WHERE org_id = $1", [orgId]);
  }
}

/** Reset both test companies and seed each with the demo data. */
export async function seedTestSalesData(): Promise<Record<string, SeedSummary>> {
  await ensureTestSchema();
  return withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    await client.query("BEGIN");
    try {
      await clearTestSalesData(client, TEST_ORGS);
      const summaries: Record<string, SeedSummary> = {};
      for (const orgId of TEST_ORGS) {
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
        summaries[orgId] = await seedDemoCompany(client, orgId);
      }
      await client.query("COMMIT");
      return summaries;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
}
