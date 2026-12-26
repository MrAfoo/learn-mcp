import { env } from "cloudflare:workers";
import { afterAll, beforeAll, expect, test } from "vitest";
import { Client } from "pg";
import {
  assertDisposableTestBranch,
  clearTestSalesData,
  seedTestSalesData,
  withTestClient,
} from "./db-test-utils";
import { seedTestIdentity, TEST_ADMIN, TEST_ORG_A, TEST_ORG_B } from "./auth-test-identity";
import { callRpc, callTool, type ToolCallResult } from "./mcp-harness";

type Row = Record<string, unknown>;

type OrderRow = {
  order_id: string;
  order_date: string;
  customer_id: string;
  customer_name: string;
  units_sold: number;
  order_total: number;
};

type ListOrdersOutput = {
  orders: OrderRow[];
  summary: {
    returned: number;
    hasMore: boolean;
    totalMatching: number;
    pageUnits: number;
    pageRevenue: number;
  };
  nextCursor: string | null;
};

type SalesSummaryOutput = {
  group_by: string;
  date_from: string | null;
  date_to: string | null;
  rowCap: number;
  rowCount: number;
  truncated: boolean;
  rows: Row[];
};

type CreatedOrderOutput = {
  order_id: string;
  order_date: string;
  customer_id: string;
  customer_name: string;
  items: Array<{
    product_id: string;
    product_name: string;
    quantity: number;
    unit_price: number;
    line_total: number;
  }>;
  units_sold: number;
  total: number;
};

type ToolsListOutput = {
  tools: Array<{
    name: string;
    description?: string;
    annotations?: Record<string, unknown>;
    inputSchema?: {
      type?: string;
      properties?: Record<string, Record<string, unknown>>;
      required?: string[];
      additionalProperties?: boolean;
    };
  }>;
};

const ORG_A_IDENTITY = TEST_ADMIN;
const ORG_B_IDENTITY = { userId: TEST_ADMIN.userId, orgId: TEST_ORG_B };

function structured<T>(result: ToolCallResult): T {
  expect(result.isError).toBeUndefined();
  return result.structuredContent as unknown as T;
}

function rawText(result: ToolCallResult): string {
  expect(result.isError).toBeUndefined();
  const text = result.content[0]?.text;
  expect(typeof text).toBe("string");
  expect(text).not.toContain("\n");
  return text!;
}

function textJson<T>(result: ToolCallResult): T {
  return JSON.parse(rawText(result)) as T;
}

function expectTextMatchesStructured<T>(result: ToolCallResult): T {
  const output = structured<T>(result);
  expect(rawText(result)).toBe(JSON.stringify(result.structuredContent));
  expect(textJson<T>(result)).toEqual(output);
  return output;
}

async function setTenant(client: Client, orgId: string): Promise<void> {
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
}

async function expectedOrderIds(orgId: string = TEST_ORG_A): Promise<string[]> {
  return withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    await client.query("BEGIN");
    try {
      await setTenant(client, orgId);
      const result = await client.query<{ order_id: string }>(
        "SELECT order_id FROM public.orders WHERE org_id = $1 ORDER BY order_date DESC, order_id DESC",
        [orgId],
      );
      return result.rows.map((row) => row.order_id);
    } finally {
      await client.query("ROLLBACK");
    }
  });
}

async function listAllOrders(limit: number, identity = ORG_A_IDENTITY): Promise<OrderRow[]> {
  const collected: OrderRow[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 100; page++) {
    const args: Record<string, unknown> = { limit };
    if (cursor !== undefined) args.cursor = cursor;
    const output = structured<ListOrdersOutput>((await callTool("list_orders", args, identity)).result);
    collected.push(...output.orders);
    if (!output.nextCursor) return collected;
    cursor = output.nextCursor;
  }
  throw new Error("list_orders did not finish paging");
}

async function deleteOrders(orgId: string, orderIds: string[]): Promise<void> {
  if (orderIds.length === 0) return;
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    await client.query("BEGIN");
    try {
      await setTenant(client, orgId);
      await client.query(
        "DELETE FROM public.order_items WHERE org_id = $1 AND order_id = ANY($2::text[])",
        [orgId, orderIds],
      );
      await client.query(
        "DELETE FROM public.orders WHERE org_id = $1 AND order_id = ANY($2::text[])",
        [orgId, orderIds],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
}

async function setProductPrice(orgId: string, productId: string, price: number): Promise<void> {
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    await client.query("BEGIN");
    try {
      await setTenant(client, orgId);
      await client.query(
        "UPDATE public.products SET unit_price = $1 WHERE org_id = $2 AND product_id = $3",
        [price, orgId, productId],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
}

async function orderLinePrices(
  orgId: string,
  orderId: string,
): Promise<Array<{ product_id: string; quantity: number; unit_price: number }>> {
  return withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    await client.query("BEGIN");
    try {
      await setTenant(client, orgId);
      const result = await client.query<{
        product_id: string;
        quantity: number;
        unit_price: number;
      }>(
        `SELECT product_id, quantity, unit_price::float8 AS unit_price
         FROM public.order_items
         WHERE org_id = $1 AND order_id = $2
         ORDER BY product_id`,
        [orgId, orderId],
      );
      return result.rows;
    } finally {
      await client.query("ROLLBACK");
    }
  });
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

test("tools/list exposes list_orders and get_sales_summary as read-only and create_order as a non-idempotent write with strict inputs", async () => {
  const response = await callRpc<ToolsListOutput>("tools/list", {});
  expect(response.error).toBeUndefined();
  const tools = response.result?.tools ?? [];

  const listTool = tools.find((tool) => tool.name === "list_orders");
  const summaryTool = tools.find((tool) => tool.name === "get_sales_summary");
  const createTool = tools.find((tool) => tool.name === "create_order");
  expect(listTool).toBeDefined();
  expect(summaryTool).toBeDefined();
  expect(createTool).toBeDefined();

  for (const tool of [listTool!, summaryTool!]) {
    expect(tool.description?.length ?? 0).toBeGreaterThan(40);
    expect(tool.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
    });
  }
  expect(createTool!.description?.length ?? 0).toBeGreaterThan(40);
  expect(createTool!.annotations).toMatchObject({
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  });

  expect(Object.keys(listTool!.inputSchema?.properties ?? {}).sort()).toEqual(
    ["cursor", "customer_id", "date_from", "date_to", "limit", "product_id"],
  );
  expect(listTool!.inputSchema?.additionalProperties).toBe(false);
  expect(listTool!.inputSchema?.properties?.limit?.maximum).toBe(50);
  expect(listTool!.inputSchema?.properties?.limit?.minimum).toBe(1);
  expect(listTool!.inputSchema?.properties?.limit?.default).toBe(20);

  expect(Object.keys(summaryTool!.inputSchema?.properties ?? {}).sort()).toEqual(
    ["date_from", "date_to", "group_by"],
  );
  expect(summaryTool!.inputSchema?.additionalProperties).toBe(false);
  expect(summaryTool!.inputSchema?.properties?.group_by?.enum).toEqual([
    "month",
    "product",
    "customer",
  ]);

  expect(Object.keys(createTool!.inputSchema?.properties ?? {}).sort()).toEqual(
    ["customer_id", "items", "order_date"],
  );
  expect(createTool!.inputSchema?.required?.sort()).toEqual(
    ["customer_id", "items", "order_date"],
  );
  expect(createTool!.inputSchema?.additionalProperties).toBe(false);
  const itemsSchema = createTool!.inputSchema?.properties?.items as
    | {
        type?: string;
        minItems?: number;
        maxItems?: number;
        items?: {
          properties?: Record<string, Record<string, unknown>>;
          required?: string[];
          additionalProperties?: boolean;
        };
      }
    | undefined;
  expect(itemsSchema?.type).toBe("array");
  expect(itemsSchema?.minItems).toBe(1);
  expect(itemsSchema?.maxItems).toBe(20);
  expect(Object.keys(itemsSchema?.items?.properties ?? {}).sort()).toEqual([
    "product_id",
    "quantity",
  ]);
  expect(itemsSchema?.items?.additionalProperties).toBe(false);
  expect(itemsSchema?.items?.properties?.quantity?.minimum).toBe(1);
  expect(itemsSchema?.items?.properties?.quantity?.maximum).toBe(10_000);
});

test("list_orders pages are complete and stable", { timeout: 120_000 }, async () => {
  const first = expectTextMatchesStructured<ListOrdersOutput>(
    (await callTool("list_orders", {}, ORG_A_IDENTITY)).result,
  );
  expect(first.orders).toHaveLength(20);
  expect(first.summary.returned).toBe(20);
  expect(first.summary.hasMore).toBe(true);
  expect(first.summary.totalMatching).toBe(42);
  expect(typeof first.nextCursor).toBe("string");
  expect(first.summary.pageUnits).toBeGreaterThan(0);
  expect(first.summary.pageRevenue).toBeGreaterThan(0);

  const secondIdenticalCall = structured<ListOrdersOutput>(
    (await callTool("list_orders", {}, ORG_A_IDENTITY)).result,
  );
  expect(secondIdenticalCall).toEqual(first);

  const maxPage = structured<ListOrdersOutput>(
    (await callTool("list_orders", { limit: 50 }, ORG_A_IDENTITY)).result,
  );
  expect(maxPage.orders).toHaveLength(42);
  expect(maxPage.summary).toMatchObject({ returned: 42, hasMore: false, totalMatching: 42 });
  expect(maxPage.nextCursor).toBeNull();
  expect(maxPage.orders.slice(0, 20)).toEqual(first.orders);

  const expected = await expectedOrderIds();
  expect(expected).toHaveLength(42);
  expect(expected[0]).toBe("SO-2026-042");
  expect(expected[41]).toBe("SO-2026-001");

  const paged = await listAllOrders(10);
  expect(paged.map((order) => order.order_id)).toEqual(expected);
  expect(new Set(paged.map((order) => order.order_id)).size).toBe(42);
  expect(paged).toEqual(maxPage.orders);

  expect(maxPage.orders[0]).toEqual({
    order_id: "SO-2026-042",
    order_date: "2026-12-18",
    customer_id: "C-009",
    customer_name: "Indigo Marketing",
    units_sold: 4,
    order_total: 236,
  });
  expect(maxPage.orders[1]).toMatchObject({
    order_id: "SO-2026-041",
    order_date: "2026-12-15",
    customer_id: "C-001",
    units_sold: 2,
    order_total: 158,
  });
});

test("list_orders filters by date range, customer and product, and rejects bad cursors or dates", { timeout: 120_000 }, async () => {
  const december = structured<ListOrdersOutput>(
    (
      await callTool(
        "list_orders",
        { date_from: "2026-12-01", date_to: "2026-12-31", limit: 50 },
        ORG_A_IDENTITY,
      )
    ).result,
  );
  expect(december.summary.totalMatching).toBe(5);
  expect(december.orders.map((order) => order.order_id)).toEqual([
    "SO-2026-042",
    "SO-2026-041",
    "SO-2026-040",
    "SO-2026-039",
    "SO-2026-038",
  ]);

  const bluebird = structured<ListOrdersOutput>(
    (await callTool("list_orders", { customer_id: "C-002", limit: 50 }, ORG_A_IDENTITY)).result,
  );
  expect(bluebird.summary.totalMatching).toBe(5);
  expect(bluebird.orders.map((order) => order.order_id)).toEqual([
    "SO-2026-038",
    "SO-2026-036",
    "SO-2026-027",
    "SO-2026-014",
    "SO-2026-002",
  ]);
  expect(bluebird.orders.every((order) => order.customer_id === "C-002")).toBe(true);

  const paperPack = structured<ListOrdersOutput>(
    (await callTool("list_orders", { product_id: "P-111", limit: 50 }, ORG_A_IDENTITY)).result,
  );
  expect(paperPack.summary.totalMatching).toBe(1);
  expect(paperPack.orders).toEqual([
    {
      order_id: "SO-2026-012",
      order_date: "2026-04-16",
      customer_id: "C-004",
      customer_name: "Delta Street Clinic",
      units_sold: 10,
      order_total: 125,
    },
  ]);

  const combined = structured<ListOrdersOutput>(
    (
      await callTool(
        "list_orders",
        {
          date_from: "2026-06-01",
          date_to: "2026-12-31",
          customer_id: "C-002",
          product_id: "P-106",
          limit: 50,
        },
        ORG_A_IDENTITY,
      )
    ).result,
  );
  expect(combined.summary.totalMatching).toBe(1);
  expect(combined.orders.map((order) => order.order_id)).toEqual(["SO-2026-036"]);

  const badRange = await callTool(
    "list_orders",
    { date_from: "2026-12-31", date_to: "2026-12-01" },
    ORG_A_IDENTITY,
  );
  expect(badRange.result.isError).toBe(true);
  expect(badRange.result.content[0]?.text).toContain("date_from must be on or before date_to");

  const badCursor = await callTool(
    "list_orders",
    { cursor: "not-a-real-cursor" },
    ORG_A_IDENTITY,
  );
  expect(badCursor.result.isError).toBe(true);
  expect(badCursor.result.content[0]?.text).toContain("Invalid cursor");

  for (const args of [
    { limit: 0 },
    { limit: 51 },
    { limit: 1.5 },
    { date_from: "2026-02-30" },
    { date_from: "12/01/2026" },
    { customer_id: "   " },
    { org_id: TEST_ORG_B },
    { unknown_filter: "x" },
  ]) {
    const invalid = await callRpc<ToolCallResult>(
      "tools/call",
      { name: "list_orders", arguments: args },
      "list_orders",
    );
    expect(invalid.error).toBeUndefined();
    expect(invalid.result?.isError).toBe(true);
    expect(invalid.result?.structuredContent).toBeUndefined();
    expect(invalid.result?.content[0]?.text).toContain("Input validation error");
  }
});

test("get_sales_summary groups by month, product and customer, filters by date, and caps rows", { timeout: 120_000 }, async () => {
  const monthly = expectTextMatchesStructured<SalesSummaryOutput>(
    (
      await callTool("get_sales_summary", { group_by: "month" }, ORG_A_IDENTITY)
    ).result,
  );
  expect(monthly.group_by).toBe("month");
  expect(monthly.rowCap).toBe(50);
  expect(monthly.rowCount).toBe(12);
  expect(monthly.truncated).toBe(false);
  expect(monthly.rows).toHaveLength(12);
  expect(monthly.rows[0]).toEqual({
    month: "2026-01",
    orders: 3,
    units_sold: 6,
    revenue: 2394,
  });
  expect(monthly.rows[11]).toEqual({
    month: "2026-12",
    orders: 5,
    units_sold: 12,
    revenue: 816,
  });
  expect(
    monthly.rows.reduce((sum, row) => sum + Number(row.revenue), 0),
  ).toBe(16532);

  const december = structured<SalesSummaryOutput>(
    (
      await callTool(
        "get_sales_summary",
        { group_by: "month", date_from: "2026-12-01", date_to: "2026-12-31" },
        ORG_A_IDENTITY,
      )
    ).result,
  );
  expect(december.date_from).toBe("2026-12-01");
  expect(december.date_to).toBe("2026-12-31");
  expect(december.rows).toEqual([
    { month: "2026-12", orders: 5, units_sold: 12, revenue: 816 },
  ]);

  const products = structured<SalesSummaryOutput>(
    (await callTool("get_sales_summary", { group_by: "product" }, ORG_A_IDENTITY)).result,
  );
  expect(products.rowCount).toBe(12);
  expect(products.truncated).toBe(false);
  expect(products.rows[0]).toEqual({
    product_id: "P-101",
    product_name: "Standing Desk",
    category_name: "Furniture",
    units_sold: 10,
    revenue: 4990,
  });

  const januaryCustomers = structured<SalesSummaryOutput>(
    (
      await callTool(
        "get_sales_summary",
        { group_by: "customer", date_from: "2026-01-01", date_to: "2026-01-31" },
        ORG_A_IDENTITY,
      )
    ).result,
  );
  expect(januaryCustomers.rows).toEqual([
    {
      customer_id: "C-003",
      customer_name: "Cedar Ridge Legal",
      customer_city: "Denver",
      orders: 1,
      units_sold: 3,
      revenue: 1047,
    },
    {
      customer_id: "C-001",
      customer_name: "Alder & Finch Design",
      customer_city: "Portland",
      orders: 1,
      units_sold: 2,
      revenue: 998,
    },
    {
      customer_id: "C-002",
      customer_name: "Bluebird Cafe",
      customer_city: "Seattle",
      orders: 1,
      units_sold: 1,
      revenue: 349,
    },
  ]);

  const badRange = await callTool(
    "get_sales_summary",
    { group_by: "month", date_from: "2026-12-31", date_to: "2026-12-01" },
    ORG_A_IDENTITY,
  );
  expect(badRange.result.isError).toBe(true);
  expect(badRange.result.content[0]?.text).toContain("date_from must be on or before date_to");

  for (const args of [
    { group_by: "year" },
    { group_by: "month", sql: "SELECT 1" },
    { group_by: "month", date_from: "2026-13-01" },
    { group_by: "month", org_id: TEST_ORG_B },
  ]) {
    const invalid = await callRpc<ToolCallResult>(
      "tools/call",
      { name: "get_sales_summary", arguments: args },
      "get_sales_summary",
    );
    expect(invalid.error).toBeUndefined();
    expect(invalid.result?.isError).toBe(true);
    expect(invalid.result?.structuredContent).toBeUndefined();
    expect(invalid.result?.content[0]?.text).toContain("Input validation error");
  }

  // Insert temporarily enough B-only customer groups to exceed the 50-row cap,
  // check the cap, then remove them so later tests see the seeded data again.
  try {
    await withTestClient(async (client) => {
      await assertDisposableTestBranch(client);
      await client.query("BEGIN");
      try {
        await setTenant(client, TEST_ORG_B);
        await client.query(
          `INSERT INTO public.customers (org_id, customer_id, customer_name, customer_email, customer_city)
           SELECT $1, 'C-CAP-' || lpad(n::text, 2, '0'), 'Cap Customer ' || n,
                  'cap-' || n || '@example.test', 'Captown'
           FROM generate_series(1, 55) AS n`,
          [TEST_ORG_B],
        );
        await client.query(
          `INSERT INTO public.orders (org_id, order_id, order_date, customer_id)
           SELECT $1, 'SO-CAP-' || lpad(n::text, 2, '0'), DATE '2026-06-15',
                  'C-CAP-' || lpad(n::text, 2, '0')
           FROM generate_series(1, 55) AS n`,
          [TEST_ORG_B],
        );
        await client.query(
          `INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price)
           SELECT $1, 'SO-CAP-' || lpad(n::text, 2, '0'), 'P-101', 1, 10.00
           FROM generate_series(1, 55) AS n`,
          [TEST_ORG_B],
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    });

    const capped = structured<SalesSummaryOutput>(
      (await callTool("get_sales_summary", { group_by: "customer" }, ORG_B_IDENTITY)).result,
    );
    expect(capped.rowCap).toBe(50);
    expect(capped.rowCount).toBe(50);
    expect(capped.rows).toHaveLength(50);
    expect(capped.truncated).toBe(true);
  } finally {
    await withTestClient(async (client) => {
      await assertDisposableTestBranch(client);
      await client.query("BEGIN");
      try {
        await setTenant(client, TEST_ORG_B);
        await client.query(
          "DELETE FROM public.order_items WHERE org_id = $1 AND order_id LIKE 'SO-CAP-%'",
          [TEST_ORG_B],
        );
        await client.query(
          "DELETE FROM public.orders WHERE org_id = $1 AND order_id LIKE 'SO-CAP-%'",
          [TEST_ORG_B],
        );
        await client.query(
          "DELETE FROM public.customers WHERE org_id = $1 AND customer_id LIKE 'C-CAP-%'",
          [TEST_ORG_B],
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    });
  }
});

test("create_order saves the order and copies the current product price, and bad lines save nothing", { timeout: 180_000 }, async () => {
  const createdIds: string[] = [];
  try {
    const created = expectTextMatchesStructured<CreatedOrderOutput>(
      (
        await callTool(
          "create_order",
          {
            customer_id: "C-001",
            order_date: "2026-12-22",
            items: [
              { product_id: "P-101", quantity: 2 },
              { product_id: "P-104", quantity: 3 },
            ],
          },
          ORG_A_IDENTITY,
        )
      ).result,
    );
    createdIds.push(created.order_id);
    expect(created.order_id).toMatch(/^SO-2026-[0-9A-F]{16}$/);
    expect(created.order_date).toBe("2026-12-22");
    expect(created.customer_id).toBe("C-001");
    expect(created.customer_name).toBe("Alder & Finch Design");
    expect(created.items).toEqual([
      {
        product_id: "P-101",
        product_name: "Standing Desk",
        quantity: 2,
        unit_price: 499,
        line_total: 998,
      },
      {
        product_id: "P-104",
        product_name: "Monitor Arm",
        quantity: 3,
        unit_price: 79,
        line_total: 237,
      },
    ]);
    expect(created.units_sold).toBe(5);
    expect(created.total).toBe(1235);
    expect(rawText((await callTool("list_orders", { date_from: "2026-12-22", date_to: "2026-12-22" }, ORG_A_IDENTITY)).result)).toContain(
      created.order_id,
    );

    expect(await orderLinePrices(TEST_ORG_A, created.order_id)).toEqual([
      { product_id: "P-101", quantity: 2, unit_price: 499 },
      { product_id: "P-104", quantity: 3, unit_price: 79 },
    ]);

    // Changing the catalog price must not rewrite the saved order line, and a
    // new order copies the new current price.
    await setProductPrice(TEST_ORG_A, "P-101", 525);
    const second = structured<CreatedOrderOutput>(
      (
        await callTool(
          "create_order",
          {
            customer_id: "C-001",
            order_date: "2026-12-22",
            items: [{ product_id: "P-101", quantity: 1 }],
          },
          ORG_A_IDENTITY,
        )
      ).result,
    );
    createdIds.push(second.order_id);
    expect(second.order_id).not.toBe(created.order_id);
    expect(second.items).toEqual([
      {
        product_id: "P-101",
        product_name: "Standing Desk",
        quantity: 1,
        unit_price: 525,
        line_total: 525,
      },
    ]);
    expect(second.total).toBe(525);
    expect(await orderLinePrices(TEST_ORG_A, created.order_id)).toEqual([
      { product_id: "P-101", quantity: 2, unit_price: 499 },
      { product_id: "P-104", quantity: 3, unit_price: 79 },
    ]);
    await setProductPrice(TEST_ORG_A, "P-101", 499);

    // A bad line (here one missing product) must roll back the whole order: no
    // order header and no lines are saved.
    const before = structured<ListOrdersOutput>(
      (await callTool("list_orders", { limit: 1 }, ORG_A_IDENTITY)).result,
    );
    const badLine = await callTool(
      "create_order",
      {
        customer_id: "C-001",
        order_date: "2026-12-23",
        items: [
          { product_id: "P-101", quantity: 1 },
          { product_id: "P-DOES-NOT-EXIST", quantity: 2 },
        ],
      },
      ORG_A_IDENTITY,
    );
    expect(badLine.result.isError).toBe(true);
    expect(badLine.result.structuredContent).toBeUndefined();
    expect(badLine.result.content[0]?.text).toContain("not found");

    const missingCustomer = await callTool(
      "create_order",
      {
        customer_id: "C-DOES-NOT-EXIST",
        order_date: "2026-12-23",
        items: [{ product_id: "P-101", quantity: 1 }],
      },
      ORG_A_IDENTITY,
    );
    expect(missingCustomer.result.isError).toBe(true);
    expect(missingCustomer.result.content[0]?.text).toBe(badLine.result.content[0]?.text);

    const after = structured<ListOrdersOutput>(
      (await callTool("list_orders", { limit: 1 }, ORG_A_IDENTITY)).result,
    );
    expect(after.summary.totalMatching).toBe(before.summary.totalMatching);
    const savedForBadDate = await withTestClient(async (client) => {
      await assertDisposableTestBranch(client);
      await client.query("BEGIN");
      try {
        await setTenant(client, TEST_ORG_A);
        const result = await client.query<{ orders: number; lines: number }>(
          `SELECT
             (SELECT count(*)::int FROM public.orders WHERE org_id = $1 AND order_date = DATE '2026-12-23') AS orders,
             (SELECT count(*)::int FROM public.order_items AS oi
              JOIN public.orders AS o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
              WHERE oi.org_id = $1 AND o.order_date = DATE '2026-12-23') AS lines`,
          [TEST_ORG_A],
        );
        return result.rows[0];
      } finally {
        await client.query("ROLLBACK");
      }
    });
    expect(savedForBadDate).toEqual({ orders: 0, lines: 0 });

    // Invalid inputs: duplicate products, empty lines, too many lines, bad
    // quantity or date, and extra arguments are rejected before writing.
    const twentyOneLines = Array.from({ length: 21 }, (_, index) => ({
      product_id: `P-${index}`,
      quantity: 1,
    }));
    for (const [args, expectedText] of [
      [
        {
          customer_id: "C-001",
          order_date: "2026-12-23",
          items: [{ product_id: "P-101", quantity: 1 }],
          org_id: TEST_ORG_B,
        },
        "Input validation error",
      ],
      [
        { customer_id: "C-001", order_date: "2026-12-23", items: [] },
        "Input validation error",
      ],
      [
        { customer_id: "C-001", order_date: "2026-12-23", items: twentyOneLines },
        "Input validation error",
      ],
      [
        {
          customer_id: "C-001",
          order_date: "2026-12-23",
          items: [{ product_id: "P-101", quantity: 0 }],
        },
        "Input validation error",
      ],
      [
        {
          customer_id: "C-001",
          order_date: "2026-12-23",
          items: [{ product_id: "P-101", quantity: 1.5 }],
        },
        "Input validation error",
      ],
      [
        { customer_id: "C-001", order_date: "2026-02-30", items: [{ product_id: "P-101", quantity: 1 }] },
        "Input validation error",
      ],
      [
        {
          customer_id: "C-001",
          order_date: "2026-12-23",
          items: [
            { product_id: "P-101", quantity: 1 },
            { product_id: "P-101", quantity: 2 },
          ],
        },
        "Each product can appear only once",
      ],
    ] as Array<[Record<string, unknown>, string]>) {
      const invalid = await callRpc<ToolCallResult>(
        "tools/call",
        { name: "create_order", arguments: args },
        "create_order",
      );
      expect(invalid.error).toBeUndefined();
      expect(invalid.result?.isError).toBe(true);
      expect(invalid.result?.structuredContent).toBeUndefined();
      expect(invalid.result?.content[0]?.text).toContain(expectedText);
    }

    // Two simultaneous orders get different IDs and are both saved.
    const simultaneous = await Promise.all([
      callTool(
        "create_order",
        {
          customer_id: "C-002",
          order_date: "2026-12-21",
          items: [{ product_id: "P-105", quantity: 1 }],
        },
        ORG_A_IDENTITY,
      ),
      callTool(
        "create_order",
        {
          customer_id: "C-002",
          order_date: "2026-12-21",
          items: [{ product_id: "P-105", quantity: 2 }],
        },
        ORG_A_IDENTITY,
      ),
    ]);
    const simultaneousOrders = simultaneous.map((response) =>
      structured<CreatedOrderOutput>(response.result),
    );
    for (const order of simultaneousOrders) createdIds.push(order.order_id);
    expect(new Set(simultaneousOrders.map((order) => order.order_id)).size).toBe(2);
    expect(simultaneousOrders.map((order) => order.units_sold).sort()).toEqual([1, 2]);

    const savedOnDate = structured<ListOrdersOutput>(
      (
        await callTool(
          "list_orders",
          { date_from: "2026-12-21", date_to: "2026-12-21", limit: 50 },
          ORG_A_IDENTITY,
        )
      ).result,
    );
    expect(savedOnDate.summary.totalMatching).toBe(2);
    expect(savedOnDate.orders.map((order) => order.order_id).sort()).toEqual(
      simultaneousOrders.map((order) => order.order_id).sort(),
    );
  } finally {
    await setProductPrice(TEST_ORG_A, "P-101", 499);
    await deleteOrders(TEST_ORG_A, createdIds);
  }
});
