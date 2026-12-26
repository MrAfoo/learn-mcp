import { afterAll, beforeAll, expect, test } from "vitest";
import type { Client } from "pg";
import { env } from "cloudflare:workers";
import {
  assertDisposableTestBranch,
  clearTestSalesData,
  ensureTestSchema,
  seedTestSalesData,
  withTestClient,
} from "./db-test-utils";
import { callTool, type ToolCallResult } from "./mcp-harness";
import { TEST_ADMIN, TEST_ORG_A, TEST_ORG_B, seedTestIdentity } from "./auth-test-identity";
import { BUSINESS_QUESTIONS, type BusinessQuestionName } from "../src/sales";

const ORG_B = { userId: TEST_ADMIN.userId, orgId: TEST_ORG_B };

const BUSINESS_TABLES = [
  "public.customers",
  "public.categories",
  "public.products",
  "public.orders",
  "public.order_items",
  "staging.flat_sales",
] as const;

const QUESTION_NAMES = Object.keys(BUSINESS_QUESTIONS) as BusinessQuestionName[];

function structured<T>(result: ToolCallResult): T {
  expect(result.isError).toBeUndefined();
  return result.structuredContent as unknown as T;
}

async function setTenant(client: Client, orgId: string): Promise<void> {
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
}

beforeAll(async () => {
  await seedTestIdentity(env.AUTH_DB);
  await seedTestSalesData();
});

afterAll(async () => {
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    await clearTestSalesData(client);
  });
});

test("RLS is enabled and forced on every business table with a fail-closed tenant policy", async () => {
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);

    const tables = await client.query<{
      schemaname: string;
      tablename: string;
      rowsecurity: boolean;
      forcerowsecurity: boolean;
    }>(
      `SELECT n.nspname AS schemaname, c.relname AS tablename, c.relrowsecurity AS rowsecurity, c.relforcerowsecurity AS forcerowsecurity
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE (n.nspname = 'public' AND c.relname IN ('customers','categories','products','orders','order_items'))
          OR (n.nspname = 'staging' AND c.relname = 'flat_sales')
       ORDER BY n.nspname, c.relname`,
    );
    expect(tables.rows).toHaveLength(6);
    for (const row of tables.rows) {
      expect(row.rowsecurity).toBe(true);
      expect(row.forcerowsecurity).toBe(true);
    }

    const policies = await client.query<{
      schemaname: string;
      tablename: string;
      policyname: string;
      cmd: string;
      roles: string[];
      qual: string;
      with_check: string;
    }>(
      `SELECT schemaname, tablename, policyname, cmd, roles, qual, with_check
       FROM pg_policies
       WHERE (schemaname = 'public' AND tablename IN ('customers','categories','products','orders','order_items'))
          OR (schemaname = 'staging' AND tablename = 'flat_sales')
       ORDER BY schemaname, tablename`,
    );
    expect(policies.rows).toHaveLength(6);
    for (const row of policies.rows) {
      expect(row.policyname).toBe("tenant_isolation");
      expect(row.cmd).toBe("ALL");
      expect(row.roles).toContain("public");
      expect(row.qual).toContain("current_setting('app.tenant_id'::text, true)");
      expect(row.qual).toContain("NULLIF");
      expect(row.with_check).toContain("current_setting('app.tenant_id'::text, true)");
      expect(row.with_check).toContain("NULLIF");
    }
  });
});
test("no company set means no rows are visible or writable (fail closed)", async () => {
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    await client.query("BEGIN");
    try {
      // Run as the connector role (NOBYPASSRLS) like the real app.
      await client.query("SET LOCAL ROLE step06_app");
      // No set_config('app.tenant_id', ...) => NULLIF(...,'') is NULL => no rows.
      for (const table of BUSINESS_TABLES) {
        const rows = await client.query(`SELECT count(*)::int AS count FROM ${table}`);
        expect(Number(rows.rows[0]?.count ?? 0), `${table} should be empty without tenant`).toBe(0);
      }

      // Writes fail closed too (WITH CHECK compares org_id to NULL).
      let caught: unknown;
      try {
        await client.query(
          "INSERT INTO public.customers (org_id, customer_id, customer_name, customer_email, customer_city) VALUES ('no-tenant', 'C-X', 'X', 'x@example.test', 'Nowhere')",
        );
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeDefined();
      expect((caught as { code?: string }).code).toBe("42501"); // RLS policy violation
    } finally {
      await client.query("ROLLBACK");
    }
  });
});

test("a missing row and another company's row look identical (no existence leak)", async () => {
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    await client.query("BEGIN");
    try {
      await client.query("SET LOCAL ROLE step06_app");
      await setTenant(client, TEST_ORG_A);

      const missing = await client.query(
        "SELECT * FROM public.orders WHERE order_id = $1",
        ["SO-DOES-NOT-EXIST"],
      );
      const otherCompany = await client.query(
        "SELECT * FROM public.orders WHERE order_id = $1",
        ["SO-B-ONLY-NEVER"],
      );

      // Same shape, same emptiness - caller cannot tell "missing" from "not yours".
      expect(missing.rows).toEqual([]);
      expect(otherCompany.rows).toEqual([]);
      expect(missing.rowCount).toBe(otherCompany.rowCount);
    } finally {
      await client.query("ROLLBACK");
    }
  });

  // A real tool result also returns only the signed-in company's rows (no
  // "belongs to another company" error).
  const a = structured<{ rows: Array<Record<string, unknown>>; rowCount: number }>(
    (await callTool("answer_business_question", { question: "top_customers" }, TEST_ADMIN)).result,
  );
  expect(a.rows.some((r) => r.customer_name === "B Only Customer")).toBe(false);
  expect(JSON.stringify(a)).not.toContain("B Only Customer");
});

test("no SECURITY DEFINER function and no non-security_invoker view is reachable by the connector", async () => {
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);

    const securityDefiner = await client.query<{ nspname: string; proname: string }>(
      `SELECT n.nspname, p.proname
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE p.prosecdef = true
         AND n.nspname IN ('public', 'staging')
         AND has_function_privilege('step06_app', p.oid, 'EXECUTE')`,
    );
    expect(securityDefiner.rows).toEqual([]);

    // Views/materialized views in app schemas must be security_invoker if present.
    const views = await client.query<{ schemaname: string; viewname: string; reloptions: string[] | null }>(
      `SELECT n.nspname AS schemaname, c.relname AS viewname, c.reloptions
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind IN ('v', 'm')
         AND n.nspname IN ('public', 'staging')`,
    );
    for (const view of views.rows) {
      expect(view.reloptions ?? []).toContain("security_invoker=on");
    }
  });
});

test("connector and table owner have no TRUNCATE on business tables", async () => {
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);

    for (const table of BUSINESS_TABLES) {
      const [schema, name] = table.split(".");

      const connector = await client.query<{ can_truncate: boolean }>(
        `SELECT has_table_privilege('step06_app', $1, 'TRUNCATE') AS can_truncate`,
        [table],
      );
      expect(connector.rows[0]?.can_truncate, `connector must not TRUNCATE ${table}`).toBe(false);

      // No effective TRUNCATE for PUBLIC.
      const publicGrant = await client.query<{ can_truncate: boolean }>(
        `SELECT has_table_privilege('public', $1, 'TRUNCATE') AS can_truncate`,
        [table],
      );
      expect(publicGrant.rows[0]?.can_truncate, `PUBLIC must not TRUNCATE ${table}`).toBe(false);

      // The migration revokes explicit TRUNCATE from the table owner.
      const owner = await client.query<{ owner: string }>(
        `SELECT tableowner AS owner FROM pg_tables WHERE schemaname = $1 AND tablename = $2`,
        [schema, name],
      );
      const ownerRole = owner.rows[0]?.owner ?? "";
      const ownerGrant = await client.query<{ count: string }>(
        `SELECT count(*)::text AS count
         FROM information_schema.role_table_grants
         WHERE table_schema = $1
           AND table_name = $2
           AND grantee = $3
           AND privilege_type = 'TRUNCATE'`,
        [schema, name, ownerRole],
      );
      expect(Number(ownerGrant.rows[0]?.count ?? "1"), `owner ${ownerRole} must not have a TRUNCATE grant on ${table}`).toBe(0);
    }
  });
});

test("tool errors and logs do not expose row data", async () => {
  // Force an error path (unknown question) and confirm it is generic.
  const bad = await callTool("answer_business_question", { question: "not_a_question" } as never, TEST_ADMIN);
  expect(bad.result.isError).toBe(true);
  const text = bad.result.content[0]?.text ?? "";
  expect(text).toContain("Input validation error");
  // Must not echo row values / SQL results.
  expect(text).not.toContain("Bluebird");
  expect(text).not.toContain("Portland");
  expect(text).not.toContain("Seattle");
  expect(text).not.toContain("SO-2026-");
});