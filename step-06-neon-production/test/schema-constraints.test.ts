import { afterAll, beforeAll, expect, test } from "vitest";
import type { Client } from "pg";
import { assertDisposableTestBranch, ensureTestSchema, withTestClient } from "./db-test-utils";

const ORG_A = "schema-test-org-a";
const ORG_B = "schema-test-org-b";
const ORGS = [ORG_A, ORG_B];

async function setTenant(client: Client, orgId: string): Promise<void> {
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
}

async function clearOrgs(client: Client): Promise<void> {
  for (const orgId of ORGS) {
    await setTenant(client, orgId);
    await client.query("DELETE FROM public.order_items WHERE org_id = $1", [orgId]);
    await client.query("DELETE FROM public.orders WHERE org_id = $1", [orgId]);
    await client.query("DELETE FROM public.products WHERE org_id = $1", [orgId]);
    await client.query("DELETE FROM public.categories WHERE org_id = $1", [orgId]);
    await client.query("DELETE FROM public.customers WHERE org_id = $1", [orgId]);
  }
}

async function insertBaseOrg(client: Client, orgId: string, label: string): Promise<void> {
  await setTenant(client, orgId);
  await client.query(
    "INSERT INTO public.customers (org_id, customer_id, customer_name, customer_email, customer_city) VALUES ($1, 'C-001', $2, $3, 'Portland')",
    [orgId, `${label} Customer`, `customer@${orgId}.example`],
  );
  await client.query(
    "INSERT INTO public.categories (org_id, category_id, category_name) VALUES ($1, 'CAT-TEST', 'Test Category')",
    [orgId],
  );
  await client.query(
    "INSERT INTO public.products (org_id, product_id, product_name, category_id) VALUES ($1, 'P-001', 'Test Product', 'CAT-TEST')",
    [orgId],
  );
  await client.query(
    "INSERT INTO public.orders (org_id, order_id, order_date, customer_id) VALUES ($1, 'SO-001', '2026-01-01', 'C-001')",
    [orgId],
  );
  await client.query(
    "INSERT INTO public.orders (org_id, order_id, order_date, customer_id) VALUES ($1, 'SO-002', '2026-01-02', 'C-001')",
    [orgId],
  );
  await client.query(
    "INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 'SO-001', 'P-001', 2, 10.00)",
    [orgId],
  );
}

async function expectPgCode(promise: Promise<unknown>, code: string): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught, "the query should have been refused by a Postgres constraint").toBeDefined();
  expect((caught as { code?: string }).code).toBe(code);
}

beforeAll(async () => {
  await ensureTestSchema();
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    await clearOrgs(client);
    await insertBaseOrg(client, ORG_A, "Company A");
    await insertBaseOrg(client, ORG_B, "Company B");
    // Rows that exist only in company B, for cross-company foreign key tests.
    await setTenant(client, ORG_B);
    await client.query(
      "INSERT INTO public.customers (org_id, customer_id, customer_name, customer_email, customer_city) VALUES ($1, 'C-B-ONLY', 'B Only Customer', 'b-only@example.test', 'Denver')",
      [ORG_B],
    );
    await client.query(
      "INSERT INTO public.categories (org_id, category_id, category_name) VALUES ($1, 'CAT-B-ONLY', 'B Only Category')",
      [ORG_B],
    );
    await client.query(
      "INSERT INTO public.products (org_id, product_id, product_name, category_id) VALUES ($1, 'P-B-ONLY', 'B Only Product', 'CAT-B-ONLY')",
      [ORG_B],
    );
    await client.query(
      "INSERT INTO public.orders (org_id, order_id, order_date, customer_id) VALUES ($1, 'SO-B-ONLY', '2026-02-01', 'C-B-ONLY')",
      [ORG_B],
    );
  });
});

afterAll(async () => {
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    await clearOrgs(client);
  });
});

test("Postgres refuses a negative or zero quantity in order_items", async () => {
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    await setTenant(client, ORG_A);
    await expectPgCode(
      client.query(
        "INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 'SO-002', 'P-001', -3, 10.00)",
        [ORG_A],
      ),
      "23514",
    );
    await expectPgCode(
      client.query(
        "INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 'SO-002', 'P-001', 0, 10.00)",
        [ORG_A],
      ),
      "23514",
    );
  });
});

test("Postgres refuses a negative unit price in order_items", async () => {
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    await setTenant(client, ORG_A);
    await expectPgCode(
      client.query(
        "INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 'SO-002', 'P-001', 1, -0.01)",
        [ORG_A],
      ),
      "23514",
    );
  });
});

test("unique constraints refuse duplicate customer emails, category names and product names within one company", async () => {
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    await setTenant(client, ORG_A);
    await expectPgCode(
      client.query(
        "INSERT INTO public.customers (org_id, customer_id, customer_name, customer_email, customer_city) VALUES ($1, 'C-002', 'Duplicate Email', 'customer@schema-test-org-a.example', 'Portland')",
        [ORG_A],
      ),
      "23505",
    );
    await expectPgCode(
      client.query(
        "INSERT INTO public.categories (org_id, category_id, category_name) VALUES ($1, 'CAT-OTHER', 'Test Category')",
        [ORG_A],
      ),
      "23505",
    );
    await expectPgCode(
      client.query(
        "INSERT INTO public.products (org_id, product_id, product_name, category_id) VALUES ($1, 'P-002', 'Test Product', 'CAT-TEST')",
        [ORG_A],
      ),
      "23505",
    );
    await expectPgCode(
      client.query(
        "INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 'SO-001', 'P-001', 1, 10.00)",
        [ORG_A],
      ),
      "23505",
    );
  });
});

test("the same IDs, email and names are allowed in another company", async () => {
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    await client.query("BEGIN");
    try {
      await setTenant(client, ORG_A);
      await client.query(
        "INSERT INTO public.customers (org_id, customer_id, customer_name, customer_email, customer_city) VALUES ($1, 'C-SHARED', 'Shared Customer A', 'shared@example.test', 'Portland')",
        [ORG_A],
      );
      await client.query(
        "INSERT INTO public.categories (org_id, category_id, category_name) VALUES ($1, 'CAT-SHARED', 'Shared Category')",
        [ORG_A],
      );
      await client.query(
        "INSERT INTO public.products (org_id, product_id, product_name, category_id) VALUES ($1, 'P-SHARED', 'Shared Product', 'CAT-SHARED')",
        [ORG_A],
      );

      await setTenant(client, ORG_B);
      await client.query(
        "INSERT INTO public.customers (org_id, customer_id, customer_name, customer_email, customer_city) VALUES ($1, 'C-SHARED', 'Shared Customer B', 'shared@example.test', 'Portland')",
        [ORG_B],
      );
      await client.query(
        "INSERT INTO public.categories (org_id, category_id, category_name) VALUES ($1, 'CAT-SHARED', 'Shared Category')",
        [ORG_B],
      );
      await client.query(
        "INSERT INTO public.products (org_id, product_id, product_name, category_id) VALUES ($1, 'P-SHARED', 'Shared Product', 'CAT-SHARED')",
        [ORG_B],
      );
      await client.query(
        "UPDATE public.customers SET customer_name = 'Company B Updated' WHERE org_id = $1 AND customer_id = 'C-001'",
        [ORG_B],
      );

      // Verify isolation per tenant (RLS allows seeing only the current company).
      await client.query("SET LOCAL ROLE step06_app");
      await setTenant(client, ORG_A);
      const aRows = await client.query<{ org_id: string; customer_name: string }>(
        "SELECT org_id, customer_name FROM public.customers WHERE customer_id = 'C-001' ORDER BY org_id",
      );
      expect(aRows.rows).toEqual([{ org_id: ORG_A, customer_name: "Company A Customer" }]);

      await setTenant(client, ORG_B);
      const bRows = await client.query<{ org_id: string; customer_name: string }>(
        "SELECT org_id, customer_name FROM public.customers WHERE customer_id = 'C-001' ORDER BY org_id",
      );
      expect(bRows.rows).toEqual([{ org_id: ORG_B, customer_name: "Company B Updated" }]);
      await client.query("ROLLBACK"); // leave shared test rows out of other tests
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
});

test("composite foreign keys refuse rows pointing at another company's records", async () => {
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    await setTenant(client, ORG_A);
    // A's product cannot use B's category.
    await expectPgCode(
      client.query(
        "INSERT INTO public.products (org_id, product_id, product_name, category_id) VALUES ($1, 'P-CROSS-CAT', 'Cross Category Product', 'CAT-B-ONLY')",
        [ORG_A],
      ),
      "23503",
    );
    // A's order cannot use B's customer.
    await expectPgCode(
      client.query(
        "INSERT INTO public.orders (org_id, order_id, order_date, customer_id) VALUES ($1, 'SO-CROSS-CUST', '2026-03-01', 'C-B-ONLY')",
        [ORG_A],
      ),
      "23503",
    );
    // A's order item cannot use B's order.
    await expectPgCode(
      client.query(
        "INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 'SO-B-ONLY', 'P-001', 1, 10.00)",
        [ORG_A],
      ),
      "23503",
    );
    // A's order item cannot use B's product.
    await expectPgCode(
      client.query(
        "INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 'SO-002', 'P-B-ONLY', 1, 10.00)",
        [ORG_A],
      ),
      "23503",
    );
  });
});