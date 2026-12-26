import type { Client } from "pg";

export const DEMO_ORG_ID = "org_demo_stockroom";

export type SeedSummary = {
  customers: number;
  categories: number;
  products: number;
  orders: number;
  orderItems: number;
  flatSales: number;
};

async function insertCount(client: Client, sql: string, params: unknown[]): Promise<number> {
  const result = await client.query<{ count: number }>(sql, params);
  return result.rows[0]?.count ?? 0;
}

async function setTenant(client: Client, orgId: string): Promise<void> {
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
}

/**
 * Copy the demo company's rows into the caller's company in dependency order.
 * Run this inside a transaction (the seed script does). Every insert skips
 * rows the target company already has, so running it again changes nothing.
 *
 * The function sets the tenant explicitly (same as tools): it reads the demo
 * company as DEMO_ORG_ID, then writes the target company as targetOrgId. This
 * keeps the copy working under FORCE ROW LEVEL SECURITY.
 */
export async function seedDemoCompany(client: Client, orgId: string): Promise<SeedSummary> {
  const targetOrgId = orgId.trim();
  if (!targetOrgId) {
    throw new Error("A company ID is required to seed demo data.");
  }

  // Read demo rows under the demo tenant (RLS allows only that company).
  await setTenant(client, DEMO_ORG_ID);
  const demo = await client.query<{ customers: number; flat_sales: number }>(
    `SELECT
       (SELECT count(*)::int FROM public.customers WHERE org_id = $1) AS customers,
       (SELECT count(*)::int FROM staging.flat_sales WHERE org_id = $1) AS flat_sales`,
    [DEMO_ORG_ID],
  );
  if (!demo.rows[0]?.customers || !demo.rows[0]?.flat_sales) {
    throw new Error(
      `Demo company ${DEMO_ORG_ID} is not loaded. Apply the sales migrations (db:migrate) before seeding.`,
    );
  }

  // Stage demo rows in temp tables (temp tables are not RLS-protected).
  await client.query(`DROP TABLE IF EXISTS pg_temp.seed_customers`);
  await client.query(`DROP TABLE IF EXISTS pg_temp.seed_categories`);
  await client.query(`DROP TABLE IF EXISTS pg_temp.seed_products`);
  await client.query(`DROP TABLE IF EXISTS pg_temp.seed_orders`);
  await client.query(`DROP TABLE IF EXISTS pg_temp.seed_order_items`);
  await client.query(`DROP TABLE IF EXISTS pg_temp.seed_flat_sales`);

  await client.query(
    `CREATE TEMP TABLE pg_temp.seed_customers AS
     SELECT customer_id, customer_name, customer_email, customer_city
     FROM public.customers WHERE org_id = $1 ORDER BY customer_id`,
    [DEMO_ORG_ID],
  );
  await client.query(
    `CREATE TEMP TABLE pg_temp.seed_categories AS
     SELECT category_id, category_name
     FROM public.categories WHERE org_id = $1 ORDER BY category_id`,
    [DEMO_ORG_ID],
  );
  await client.query(
    `CREATE TEMP TABLE pg_temp.seed_products AS
     SELECT product_id, product_name, category_id, unit_price
     FROM public.products WHERE org_id = $1 ORDER BY product_id`,
    [DEMO_ORG_ID],
  );
  await client.query(
    `CREATE TEMP TABLE pg_temp.seed_orders AS
     SELECT order_id, order_date, customer_id
     FROM public.orders WHERE org_id = $1 ORDER BY order_id`,
    [DEMO_ORG_ID],
  );
  await client.query(
    `CREATE TEMP TABLE pg_temp.seed_order_items AS
     SELECT order_id, product_id, quantity, unit_price
     FROM public.order_items WHERE org_id = $1 ORDER BY order_id, product_id`,
    [DEMO_ORG_ID],
  );
  await client.query(
    `CREATE TEMP TABLE pg_temp.seed_flat_sales AS
     SELECT order_id, order_date, customer_id, customer_name, customer_email, customer_city,
            product_id, product_name, category_name, quantity, unit_price
     FROM staging.flat_sales WHERE org_id = $1 ORDER BY flat_sale_id`,
    [DEMO_ORG_ID],
  );

  // Write under the target tenant.
  await setTenant(client, targetOrgId);

  const customers = await insertCount(
    client,
    `WITH inserted AS (
       INSERT INTO public.customers (org_id, customer_id, customer_name, customer_email, customer_city)
       SELECT $1, customer_id, customer_name, customer_email, customer_city
       FROM pg_temp.seed_customers
       ORDER BY customer_id
       ON CONFLICT (org_id, customer_id) DO NOTHING
       RETURNING 1
     )
     SELECT count(*)::int AS count FROM inserted`,
    [targetOrgId],
  );

  const categories = await insertCount(
    client,
    `WITH inserted AS (
       INSERT INTO public.categories (org_id, category_id, category_name)
       SELECT $1, category_id, category_name
       FROM pg_temp.seed_categories
       ORDER BY category_id
       ON CONFLICT (org_id, category_id) DO NOTHING
       RETURNING 1
     )
     SELECT count(*)::int AS count FROM inserted`,
    [targetOrgId],
  );

  const products = await insertCount(
    client,
    `WITH inserted AS (
       INSERT INTO public.products (org_id, product_id, product_name, category_id, unit_price)
       SELECT $1, product_id, product_name, category_id, unit_price
       FROM pg_temp.seed_products
       ORDER BY product_id
       ON CONFLICT (org_id, product_id) DO NOTHING
       RETURNING 1
     )
     SELECT count(*)::int AS count FROM inserted`,
    [targetOrgId],
  );

  const orders = await insertCount(
    client,
    `WITH inserted AS (
       INSERT INTO public.orders (org_id, order_id, order_date, customer_id)
       SELECT $1, order_id, order_date, customer_id
       FROM pg_temp.seed_orders
       ORDER BY order_id
       ON CONFLICT (org_id, order_id) DO NOTHING
       RETURNING 1
     )
     SELECT count(*)::int AS count FROM inserted`,
    [targetOrgId],
  );

  const orderItems = await insertCount(
    client,
    `WITH inserted AS (
       INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT $1, order_id, product_id, quantity, unit_price
       FROM pg_temp.seed_order_items
       ORDER BY order_id, product_id
       ON CONFLICT (org_id, order_id, product_id) DO NOTHING
       RETURNING 1
     )
     SELECT count(*)::int AS count FROM inserted`,
    [targetOrgId],
  );

  // compare_designs reads staging.flat_sales for the caller's company too, so
  // copy the raw spreadsheet rows and skip any that are already there.
  const flatSales = await insertCount(
    client,
    `WITH inserted AS (
       INSERT INTO staging.flat_sales (
         org_id, order_id, order_date, customer_id, customer_name, customer_email,
         customer_city, product_id, product_name, category_name, quantity, unit_price
       )
       SELECT
         $1, source.order_id, source.order_date, source.customer_id, source.customer_name,
         source.customer_email, source.customer_city, source.product_id, source.product_name,
         source.category_name, source.quantity, source.unit_price
       FROM pg_temp.seed_flat_sales AS source
       WHERE NOT EXISTS (
         SELECT 1
         FROM staging.flat_sales AS existing
         WHERE existing.org_id = $1
           AND existing.order_id = source.order_id
           AND existing.product_id = source.product_id
       )
       ORDER BY source.order_id, source.product_id
       RETURNING 1
     )
     SELECT count(*)::int AS count FROM inserted`,
    [targetOrgId],
  );

  return { customers, categories, products, orders, orderItems, flatSales };
}