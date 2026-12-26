import { afterAll, beforeAll, expect, test } from "vitest";
import { env } from "cloudflare:workers";
import { Client } from "pg";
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

type Row = Record<string, unknown>;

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

function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) collectStrings(v, out);
  else if (value && typeof value === "object") for (const v of Object.values(value as Record<string, unknown>)) collectStrings(v, out);
  return out;
}

beforeAll(async () => {
  await seedTestIdentity(env.AUTH_DB);
  await seedTestSalesData();
  // Give company B marker rows that exist only in B, so company A's tools can
  // be checked for leaks with unmistakable values.
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    await client.query("BEGIN");
    try {
      await setTenant(client, TEST_ORG_B);
      await client.query(
        "INSERT INTO public.customers (org_id, customer_id, customer_name, customer_email, customer_city) VALUES ($1, 'C-B-ONLY', 'B Only Customer', 'b-only-matrix@example.test', 'B Only City')",
        [TEST_ORG_B],
      );
      await client.query(
        "INSERT INTO public.categories (org_id, category_id, category_name) VALUES ($1, 'CAT-B-ONLY', 'B Only Category')",
        [TEST_ORG_B],
      );
      await client.query(
        "INSERT INTO public.products (org_id, product_id, product_name, category_id, unit_price) VALUES ($1, 'P-B-ONLY', 'B Only Product', 'CAT-B-ONLY', 12.50)",
        [TEST_ORG_B],
      );
      await client.query(
        "INSERT INTO public.orders (org_id, order_id, order_date, customer_id) VALUES ($1, 'SO-B-ONLY', '2026-12-20', 'C-B-ONLY')",
        [TEST_ORG_B],
      );
      await client.query(
        "INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 'SO-B-ONLY', 'P-B-ONLY', 2, 12.50)",
        [TEST_ORG_B],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
});

afterAll(async () => {
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    await clearTestSalesData(client);
  });
});

test("data matrix: company A sees none of company B's rows across every table and every tool", { timeout: 120_000 }, async () => {
  // Ground truth: B has rows, A is a different company.
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    await setTenant(client, TEST_ORG_B);
    const bCustomers = await client.query<Row>("SELECT customer_name, customer_email, customer_id FROM public.customers");
    expect(bCustomers.rowCount).toBeGreaterThan(0);
  });

  // Table matrix: acting as company A, every business table returns only A rows.
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    await client.query("BEGIN");
    try {
      await client.query("SET LOCAL ROLE step06_app");
      await setTenant(client, TEST_ORG_A);
      for (const table of BUSINESS_TABLES) {
        const rows = await client.query<Row>(`SELECT * FROM ${table}`);
        for (const row of rows.rows) {
          expect(row.org_id, `${table} leaked a non-A org_id`).toBe(TEST_ORG_A);
        }
        // No B-only marker values.
        const text = JSON.stringify(rows.rows);
        expect(text).not.toContain("B Only");
        expect(text).not.toContain("b-only");
      }
    } finally {
      await client.query("ROLLBACK");
    }
  });

  // Tool matrix: every tool, acting as company A, returns no B data.
  const orgA = { userId: TEST_ADMIN.userId, orgId: TEST_ORG_A };

  const schema = structured<{ tables: Array<{ name: string; columns: Array<{ name: string }>; rowCount: number }> }>(
    (await callTool("describe_schema", {}, orgA)).result,
  );
  for (const t of schema.tables) {
    expect(["customers", "categories", "products", "orders", "order_items"]).toContain(t.name);
  }
  expect(JSON.stringify(schema)).not.toContain("B Only");

  for (const question of QUESTION_NAMES) {
    const out = structured<{ rows: Row[]; rowCount: number }>(
      (await callTool("answer_business_question", { question }, orgA)).result,
    );
    for (const row of out.rows) {
      if ("org_id" in row) expect(row.org_id).toBe(TEST_ORG_A);
    }
    const text = JSON.stringify(out);
    expect(text).not.toContain("B Only");
    expect(text).not.toContain("b-only-customer");
  }

  const compare = structured<{ normalized: { rows: Row[] }; flat: { rows: Row[] }; differences: Row[]; anomalies: unknown }>(
    (await callTool("compare_designs", {}, orgA)).result,
  );
  const compareText = JSON.stringify(compare);
  expect(compareText).not.toContain("B Only");
  expect(compareText).not.toContain("b-only");
  for (const row of [...compare.normalized.rows, ...compare.flat.rows]) {
    if ("org_id" in row) expect(row.org_id).toBe(TEST_ORG_A);
  }

  // Stage 3 list and summary tools, acting as company A, return no B-only rows.
  const orders = structured<{
    orders: Row[];
    summary: { totalMatching: number; hasMore: boolean };
    nextCursor: string | null;
  }>((await callTool("list_orders", { limit: 50 }, orgA)).result);
  expect(orders.orders.length).toBeGreaterThan(0);
  const ordersText = JSON.stringify(orders);
  expect(ordersText).not.toContain("B Only");
  expect(ordersText).not.toContain("SO-B-ONLY");
  expect(ordersText).not.toContain("C-B-ONLY");
  for (const order of orders.orders) {
    expect(order.order_id).not.toBe("SO-B-ONLY");
    expect(order.customer_id).not.toBe("C-B-ONLY");
  }

  for (const groupBy of ["month", "product", "customer"] as const) {
    const summary = structured<{ rows: Row[] }>(
      (await callTool("get_sales_summary", { group_by: groupBy }, orgA)).result,
    );
    const summaryText = JSON.stringify(summary);
    expect(summaryText).not.toContain("B Only");
    expect(summaryText).not.toContain("P-B-ONLY");
    expect(summaryText).not.toContain("C-B-ONLY");
  }

  // Stage 3 create_order as A cannot use B-only references; both attempts get
  // the same not-found error and save nothing.
  const otherCompanyCustomer = await callTool(
    "create_order",
    {
      customer_id: "C-B-ONLY",
      order_date: "2026-12-24",
      items: [{ product_id: "P-101", quantity: 1 }],
    },
    orgA,
  );
  const otherCompanyProduct = await callTool(
    "create_order",
    {
      customer_id: "C-001",
      order_date: "2026-12-24",
      items: [{ product_id: "P-B-ONLY", quantity: 1 }],
    },
    orgA,
  );
  expect(otherCompanyCustomer.result.isError).toBe(true);
  expect(otherCompanyProduct.result.isError).toBe(true);
  expect(otherCompanyProduct.result.content[0]?.text).toBe(
    otherCompanyCustomer.result.content[0]?.text,
  );
  expect(otherCompanyCustomer.result.content[0]?.text).toContain("not found");

  const ordersAfter = structured<{
    orders: Row[];
    summary: { totalMatching: number };
  }>((await callTool("list_orders", { limit: 50 }, orgA)).result);
  expect(ordersAfter.summary.totalMatching).toBe(orders.summary.totalMatching);

  // Company B still has only its marker order for that customer; no order was
  // created for either company by the rejected cross-company attempts.
  const bCustomerOrders = await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    await client.query("BEGIN");
    try {
      await setTenant(client, TEST_ORG_B);
      const result = await client.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM public.orders WHERE org_id = $1 AND customer_id = 'C-B-ONLY'",
        [TEST_ORG_B],
      );
      return Number(result.rows[0]?.count ?? 0);
    } finally {
      await client.query("ROLLBACK");
    }
  });
  expect(bCustomerOrders).toBe(1);
});

test("matrix catches a query run outside forTenant (no tenant set => no rows)", async () => {
  // Simulates the planted bug "a query outside forTenant": no set_config call.
  // We run as the connector role (NOBYPASSRLS) to match the real app path.
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    await client.query("BEGIN");
    try {
      await client.query("SET LOCAL ROLE step06_app");
      // Deliberately NO set_config('app.tenant_id', ...).
      const rows = await client.query<Row>("SELECT * FROM public.orders");
      // Under FORCE RLS + fail-closed policy this returns nothing, so a matrix
      // that expects A's data would catch the bug.
      expect(rows.rows).toEqual([]);
    } finally {
      await client.query("ROLLBACK");
    }
  });
});

test("matrix catches a policy whose WITH CHECK is true (would allow cross-tenant write)", async () => {
  // Simulate the planted bad policy inside a rolled-back transaction so the
  // real policy is restored. DDL runs as owner; the leak check runs as the
  // connector role (NOBYPASSRLS) to match the real app.
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    await client.query("BEGIN");
    try {
      await client.query("DROP POLICY tenant_isolation ON public.customers");
      await client.query(`CREATE POLICY tenant_isolation ON public.customers
        FOR ALL TO PUBLIC
        USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
        WITH CHECK (true)`); // BUG: allows writing any org_id

      // As connector role (A), inserting a row tagged as B wrongly succeeds.
      await client.query("SET LOCAL ROLE step06_app");
      await setTenant(client, TEST_ORG_A);
      let caught: unknown;
      try {
        await client.query(
          "INSERT INTO public.customers (org_id, customer_id, customer_name, customer_email, customer_city) VALUES ($1, 'C-LEAK', 'Leak', 'leak@example.test', 'Nowhere')",
          [TEST_ORG_B],
        );
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeUndefined(); // bug manifests: insert wrongly succeeds

      // Confirm the leaked row would be visible to B (cross-tenant pollution).
      await setTenant(client, TEST_ORG_B);
      const leak = await client.query<Row>(
        "SELECT customer_id FROM public.customers WHERE customer_id = 'C-LEAK'",
      );
      expect(leak.rows.map((r) => r.customer_id)).toContain("C-LEAK");
    } finally {
      await client.query("ROLLBACK"); // remove planted bug
    }
  });

  // Real policy (after rollback) must block it (as connector role).
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    await client.query("BEGIN");
    try {
      await client.query("SET LOCAL ROLE step06_app");
      await setTenant(client, TEST_ORG_A);
      let caught: unknown;
      try {
        await client.query(
          "INSERT INTO public.customers (org_id, customer_id, customer_name, customer_email, customer_city) VALUES ($1, 'C-LEAK', 'Leak', 'leak@example.test', 'Nowhere')",
          [TEST_ORG_B],
        );
      } catch (error) {
        caught = error;
      }
      expect((caught as { code?: string }).code).toBe("42501");
    } finally {
      await client.query("ROLLBACK");
    }
  });
});
test("third bug (missing org_id in WHERE) is NOT caught by the RLS matrix but IS caught by owner-bypass + predicate checks", async () => {
  // The RLS matrix above runs through forTenant as the normal (NOBYPASSRLS)
  // connector context, so RLS still hides other companies' rows even when a
  // query forgets `WHERE org_id = $1`. That means the matrix passes.
  // This test proves the gap and then proves the two checks that catch it.

  const missingOrgIdSql = `
    SELECT customer_id, customer_name, customer_email, customer_city
    FROM public.customers
    ORDER BY customer_id
    LIMIT 20
  `;

  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);

    // --- Matrix miss: under RLS (normal path) the bad query still returns only A.
    await client.query("BEGIN");
    try {
      await setTenant(client, TEST_ORG_A);
      const rows = await client.query<Row>(missingOrgIdSql);
      expect(rows.rows.length).toBeGreaterThan(0);
      // RLS masks the bug: every row is A's.
      for (const row of rows.rows) expect(row.customer_id).not.toContain("B-ONLY");
      // But the query itself has no org_id predicate — defense in depth is missing.
      expect(missingOrgIdSql).not.toMatch(/\borg_id\b/);
    } finally {
      await client.query("ROLLBACK");
    }

    // --- Catch 1: run as owner with RLS bypassed, tenant A set.
    // The owner role has BYPASSRLS. With row_security off, only the query's own
    // WHERE clause protects company B — so the missing org_id predicate leaks B rows.
    const role = await client.query<{ rolbypassrls: boolean; rolsuper: boolean }>(
      "SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = current_user",
    );
    const canBypass = Boolean(role.rows[0]?.rolbypassrls || role.rows[0]?.rolsuper);
    expect(canBypass, "test owner role must have BYPASSRLS to prove the owner-bypass check").toBe(true);

    await client.query("BEGIN");
    try {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [TEST_ORG_A]);
      await client.query("SET LOCAL row_security = off");
      // Sanity: without RLS we can see both companies.
      const all = await client.query<Row>("SELECT DISTINCT org_id FROM public.customers ORDER BY org_id");
      expect(all.rows.map((r) => r.org_id)).toEqual(expect.arrayContaining([TEST_ORG_A, TEST_ORG_B]));

      // The bad query (no org_id filter) returns rows from BOTH companies.
      const leaked = await client.query<Row>(`SELECT count(*)::int AS count FROM (` + missingOrgIdSql + `) q`);
      const aOnly = await client.query<Row>(`SELECT count(*)::int AS count FROM public.customers WHERE org_id = $1`, [TEST_ORG_A]);
      // Without RLS and without an org_id WHERE, the query sees both companies.
      expect(Number(leaked.rows[0]?.count ?? 0)).toBeGreaterThan(Number(aOnly.rows[0]?.count ?? 0));
    } finally {
      await client.query("ROLLBACK");
    }
  });

  // Static org_id predicate check is enforced in test/no-missing-org-id.test.ts.
});