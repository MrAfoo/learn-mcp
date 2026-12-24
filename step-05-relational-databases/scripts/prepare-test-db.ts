import { Client } from "pg";
import { resolveTestDatabaseUrl } from "./test-branch.ts";

/**
 * Put the safety marker on the disposable step-05-test Neon branch. The test
 * suite refuses every database that does not carry this marker, so the dev
 * branch and step-05 branch can never be touched by a test run.
 */
async function main(): Promise<void> {
  const connectionString = resolveTestDatabaseUrl();
  const client = new Client({ connectionString });
  client.on("error", (error) => console.error("Postgres client error:", error));

  await client.connect();
  try {
    const branch = await client.query<{ branch_id: string | null }>(
      "SELECT current_setting('neon.branch_id', true) AS branch_id",
    );
    const branchId = branch.rows[0]?.branch_id;
    if (!branchId) {
      throw new Error(
        "TEST_DATABASE_URL must point at a Neon branch (the neon.branch_id setting is missing).",
      );
    }

    await client.query(`
      CREATE TABLE IF NOT EXISTS public.test_branch_guard (
        token text PRIMARY KEY CHECK (token = 'step-05-test'),
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await client.query(
      "INSERT INTO public.test_branch_guard (token) VALUES ('step-05-test') ON CONFLICT (token) DO NOTHING",
    );
    console.log(
      `Prepared disposable test branch ${branchId}. Run npm test with TEST_DATABASE_URL pointing at it.`,
    );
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
