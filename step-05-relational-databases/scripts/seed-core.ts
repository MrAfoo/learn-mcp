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

/**
 * Copy the demo company's rows into the caller's company in dependency order.
 * Run this inside a transaction (the seed script does). Every insert skips
 * rows the target company already has, so running it again changes nothing.
 */
export async function seedDemoCompany(client: Client, orgId: string): Promise<SeedSummary> {
  const targetOrgId = orgId.trim();
  if (!targetOrgId) {
    throw new Error("A company ID is required to seed demo data.");
  }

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

  const customers = await insertCount(
    client,
    `WITH inserted AS (
       INSERT INTO public.customers (org_id, customer_id, customer_name, customer_email, customer_city)
       SELECT $1, customer_id, customer_name, customer_email, customer_city
       FROM public.customers
       WHERE org_id = $2
       ORDER BY customer_id
       ON CONFLICT (org_id, customer_id) DO NOTHING
       RETURNING 1
     )
     SELECT count(*)::int AS count FROM inserted`,
    [targetOrgId, DEMO_ORG_ID],
  );

  const categories = await insertCount(
    client,
    `WITH inserted AS (
       INSERT INTO public.categories (org_id, category_id, category_name)
       SELECT $1, category_id, category_name
       FROM public.categories
       WHERE org_id = $2
       ORDER BY category_id
       ON CONFLICT (org_id, category_id) DO NOTHING
       RETURNING 1
     )
     SELECT count(*)::int AS count FROM inserted`,
    [targetOrgId, DEMO_ORG_ID],
  );

  const products = await insertCount(
    client,
    `WITH inserted AS (
       INSERT INTO public.products (org_id, product_id, product_name, category_id)
       SELECT $1, product_id, product_name, category_id
       FROM public.products
       WHERE org_id = $2
       ORDER BY product_id
       ON CONFLICT (org_id, product_id) DO NOTHING
       RETURNING 1
     )
     SELECT count(*)::int AS count FROM inserted`,
    [targetOrgId, DEMO_ORG_ID],
  );

  const orders = await insertCount(
    client,
    `WITH inserted AS (
       INSERT INTO public.orders (org_id, order_id, order_date, customer_id)
       SELECT $1, order_id, order_date, customer_id
       FROM public.orders
       WHERE org_id = $2
       ORDER BY order_id
       ON CONFLICT (org_id, order_id) DO NOTHING
       RETURNING 1
     )
     SELECT count(*)::int AS count FROM inserted`,
    [targetOrgId, DEMO_ORG_ID],
  );

  const orderItems = await insertCount(
    client,
    `WITH inserted AS (
       INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT $1, order_id, product_id, quantity, unit_price
       FROM public.order_items
       WHERE org_id = $2
       ORDER BY order_id, product_id
       ON CONFLICT (org_id, order_id, product_id) DO NOTHING
       RETURNING 1
     )
     SELECT count(*)::int AS count FROM inserted`,
    [targetOrgId, DEMO_ORG_ID],
  );

  // compare_designs reads staging.flat_sales for the caller's company too, so
  // copy the raw spreadsheet rows and skip any that are already there.
  const flatSales = await insertCount(
    client,
    `WITH inserted AS (
       INSERT INTO staging.flat_sales (
         org_id,
         order_id,
         order_date,
         customer_id,
         customer_name,
         customer_email,
         customer_city,
         product_id,
         product_name,
         category_name,
         quantity,
         unit_price
       )
       SELECT
         $1,
         source.order_id,
         source.order_date,
         source.customer_id,
         source.customer_name,
         source.customer_email,
         source.customer_city,
         source.product_id,
         source.product_name,
         source.category_name,
         source.quantity,
         source.unit_price
       FROM staging.flat_sales AS source
       WHERE source.org_id = $2
         AND NOT EXISTS (
           SELECT 1
           FROM staging.flat_sales AS existing
           WHERE existing.org_id = $1
             AND existing.order_id = source.order_id
             AND existing.product_id = source.product_id
         )
       ORDER BY source.flat_sale_id
       RETURNING 1
     )
     SELECT count(*)::int AS count FROM inserted`,
    [targetOrgId, DEMO_ORG_ID],
  );

  return { customers, categories, products, orders, orderItems, flatSales };
}
