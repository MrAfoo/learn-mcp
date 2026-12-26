import { env } from "cloudflare:workers";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  seedTestIdentity,
  setTestRole,
  TEST_ADMIN,
  TEST_MEMBER,
  TEST_ORG_A,
  TEST_ORG_B,
  TEST_USER_B,
} from "./auth-test-identity";
import {
  assertDisposableTestBranch,
  clearTestSalesData,
  seedTestSalesData,
  withTestClient,
} from "./db-test-utils";
import { callRpc, callTool, type ToolCallResult } from "./mcp-harness";
import { seedDemoCompany, type SeedSummary } from "../scripts/seed-core.ts";

const QUESTION_NAMES = [
  "monthly_revenue",
  "revenue_by_category",
  "top_products",
  "top_customers",
  "sales_by_customer_city",
  "average_order_value",
  "category_share",
  "largest_orders",
  "top_product_per_category",
  "repeat_customer_rate",
] as const;

type Row = Record<string, unknown>;

type QueryOutput = {
  columns: string[];
  rows: Row[];
  rowCount: number;
};

type AnswerOutput = {
  question: string;
  columns: string[];
  rows: Row[];
  rowCount: number;
};

type CompareOutput = {
  question: string;
  normalized: QueryOutput;
  flat: QueryOutput;
  matches: boolean;
  differences: Array<{ key: string; normalized: Row | null; flat: Row | null }>;
  anomalies: {
    multiValueCells: Array<{
      orderId: string;
      productId: string;
      quantity: string;
      unitPrice: string;
    }>;
    customerCityConflicts: Array<{
      customerId: string;
      customerName: string;
      flatCities: string[];
      normalizedCity: string | null;
    }>;
    rowCounts: {
      flatSalesRows: number;
      normalizedOrderItems: number;
      normalizedCustomers: number;
    };
  };
};

type DescribeOutput = {
  tables: Array<{
    name: string;
    columns: Array<{
      name: string;
      dataType: string;
      nullable: boolean;
      defaultValue: string | null;
    }>;
    primaryKey: string[];
    uniqueConstraints: Array<{ name: string; columns: string[] }>;
    foreignKeys: Array<{
      name: string;
      columns: string[];
      referencesTable: string;
      referencesColumns: string[];
    }>;
  }>;
};

type ToolsListOutput = {
  tools: Array<{
    name: string;
    description?: string;
    annotations?: Record<string, unknown>;
    inputSchema?: {
      type?: string;
      properties?: Record<string, unknown>;
      required?: string[];
      additionalProperties?: boolean;
    };
  }>;
};

// Expected values worked out from the 42 demo spreadsheet rows (or the same
// figures computed separately from the raw data), not from the tool queries.
const EXPECTED: Record<(typeof QUESTION_NAMES)[number], Row[]> = {
  monthly_revenue: [
    { month: "2026-01", orders: 3, units_sold: 6, revenue: 2394 },
    { month: "2026-02", orders: 3, units_sold: 8, revenue: 2132 },
    { month: "2026-03", orders: 4, units_sold: 11, revenue: 1045 },
    { month: "2026-04", orders: 3, units_sold: 14, revenue: 373 },
    { month: "2026-05", orders: 3, units_sold: 6, revenue: 876 },
    { month: "2026-06", orders: 4, units_sold: 9, revenue: 2091 },
    { month: "2026-07", orders: 3, units_sold: 9, revenue: 1251 },
    { month: "2026-08", orders: 3, units_sold: 9, revenue: 1031 },
    { month: "2026-09", orders: 4, units_sold: 9, revenue: 1641 },
    { month: "2026-10", orders: 4, units_sold: 11, revenue: 1327 },
    { month: "2026-11", orders: 3, units_sold: 7, revenue: 1555 },
    { month: "2026-12", orders: 5, units_sold: 12, revenue: 816 },
  ],
  revenue_by_category: [
    { category_name: "Furniture", units_sold: 23, revenue: 9287 },
    { category_name: "Technology", units_sold: 23, revenue: 3707 },
    { category_name: "Accessories", units_sold: 53, revenue: 3377 },
    { category_name: "Supplies", units_sold: 12, revenue: 161 },
  ],
  top_products: [
    { product_id: "P-101", product_name: "Standing Desk", category_name: "Furniture", units_sold: 10, revenue: 4990 },
    { product_id: "P-102", product_name: "Ergonomic Chair", category_name: "Furniture", units_sold: 11, revenue: 3839 },
    { product_id: "P-108", product_name: "Docking Station", category_name: "Technology", units_sold: 10, revenue: 1790 },
    { product_id: "P-109", product_name: "Wireless Headset", category_name: "Technology", units_sold: 11, revenue: 1419 },
    { product_id: "P-104", product_name: "Monitor Arm", category_name: "Accessories", units_sold: 17, revenue: 1343 },
  ],
  top_customers: [
    { customer_id: "C-005", customer_name: "Elmwood Architects", customer_city: "Chicago", orders: 5, units_sold: 13, revenue: 3949 },
    { customer_id: "C-003", customer_name: "Cedar Ridge Legal", customer_city: "Denver", orders: 4, units_sold: 12, revenue: 2598 },
    { customer_id: "C-001", customer_name: "Alder & Finch Design", customer_city: "Portland", orders: 5, units_sold: 12, revenue: 2248 },
    { customer_id: "C-009", customer_name: "Indigo Marketing", customer_city: "New York", orders: 5, units_sold: 15, revenue: 2065 },
    { customer_id: "C-007", customer_name: "Greenline Logistics", customer_city: "Atlanta", orders: 4, units_sold: 10, revenue: 1560 },
  ],
  sales_by_customer_city: [
    { customer_city: "Chicago", orders: 5, units_sold: 13, revenue: 3949 },
    { customer_city: "Denver", orders: 4, units_sold: 12, revenue: 2598 },
    { customer_city: "Portland", orders: 5, units_sold: 12, revenue: 2248 },
    { customer_city: "New York", orders: 5, units_sold: 15, revenue: 2065 },
    { customer_city: "Atlanta", orders: 4, units_sold: 10, revenue: 1560 },
    { customer_city: "Boston", orders: 5, units_sold: 12, revenue: 1450 },
    { customer_city: "Austin", orders: 4, units_sold: 17, revenue: 976 },
    { customer_city: "Seattle", orders: 5, units_sold: 9, revenue: 873 },
    { customer_city: "San Diego", orders: 4, units_sold: 9, revenue: 777 },
    { customer_city: "Minneapolis", orders: 1, units_sold: 2, revenue: 36 },
  ],
  average_order_value: [
    { orders: 42, units_sold: 111, revenue: 16532, average_order_value: 393.62 },
  ],
  category_share: [
    { category_name: "Furniture", revenue: 9287, share_percent: 56.18 },
    { category_name: "Technology", revenue: 3707, share_percent: 22.42 },
    { category_name: "Accessories", revenue: 3377, share_percent: 20.43 },
    { category_name: "Supplies", revenue: 161, share_percent: 0.97 },
  ],
  largest_orders: [
    { order_id: "SO-2026-005", order_date: "2026-02-12", customer_name: "Elmwood Architects", units_sold: 3, revenue: 1497 },
    { order_id: "SO-2026-003", order_date: "2026-01-27", customer_name: "Cedar Ridge Legal", units_sold: 3, revenue: 1047 },
    { order_id: "SO-2026-001", order_date: "2026-01-08", customer_name: "Alder & Finch Design", units_sold: 2, revenue: 998 },
    { order_id: "SO-2026-017", order_date: "2026-06-03", customer_name: "Elmwood Architects", units_sold: 2, revenue: 998 },
    { order_id: "SO-2026-035", order_date: "2026-11-04", customer_name: "Indigo Marketing", units_sold: 2, revenue: 998 },
  ],
  top_product_per_category: [
    { category_name: "Accessories", product_id: "P-104", product_name: "Monitor Arm", units_sold: 17, revenue: 1343, rank: 1 },
    { category_name: "Furniture", product_id: "P-101", product_name: "Standing Desk", units_sold: 10, revenue: 4990, rank: 1 },
    { category_name: "Supplies", product_id: "P-111", product_name: "Recycled Paper Pack", units_sold: 10, revenue: 125, rank: 1 },
    { category_name: "Technology", product_id: "P-108", product_name: "Docking Station", units_sold: 10, revenue: 1790, rank: 1 },
  ],
  repeat_customer_rate: [
    { customers: 10, repeat_customers: 9, repeat_rate_percent: 90 },
  ],
};

const FLAT_SALES_BY_CITY: Row[] = [
  { customer_city: "Chicago", orders: 5, units_sold: 13, revenue: 3949 },
  { customer_city: "Portland", orders: 7, units_sold: 15, revenue: 2687 },
  { customer_city: "Denver", orders: 4, units_sold: 12, revenue: 2598 },
  { customer_city: "New York", orders: 5, units_sold: 15, revenue: 2065 },
  { customer_city: "Atlanta", orders: 4, units_sold: 10, revenue: 1560 },
  { customer_city: "Boston", orders: 5, units_sold: 12, revenue: 1450 },
  { customer_city: "Austin", orders: 4, units_sold: 17, revenue: 976 },
  { customer_city: "San Diego", orders: 4, units_sold: 9, revenue: 777 },
  { customer_city: "Seattle", orders: 3, units_sold: 6, revenue: 434 },
  { customer_city: "Minneapolis", orders: 1, units_sold: 2, revenue: 36 },
];

let seedSummaries: Record<string, SeedSummary> = {};

beforeAll(async () => {
  await seedTestIdentity(env.AUTH_DB);
  seedSummaries = await seedTestSalesData();
});

afterAll(async () => {
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    await clearTestSalesData(client);
  });
});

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

test("tools/list exposes the three sales tools as read-only with strict inputs", async () => {
  const response = await callRpc<ToolsListOutput>("tools/list", {});
  expect(response.error).toBeUndefined();
  const tools = response.result?.tools ?? [];

  for (const name of ["describe_schema", "answer_business_question", "compare_designs"]) {
    const tool = tools.find((candidate) => candidate.name === name);
    expect(tool, `missing tool ${name}`).toBeDefined();
    expect(tool?.description?.length ?? 0).toBeGreaterThan(40);
    expect(tool?.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
    });
  }

  const answerTool = tools.find((tool) => tool.name === "answer_business_question");
  expect(Object.keys(answerTool?.inputSchema?.properties ?? {})).toEqual(["question"]);
  expect((answerTool?.inputSchema?.properties?.question as { enum?: string[] })?.enum).toEqual([
    ...QUESTION_NAMES,
  ]);
  expect(answerTool?.inputSchema?.additionalProperties).toBe(false);
  expect(answerTool?.inputSchema?.required).toEqual(["question"]);

  const compareTool = tools.find((tool) => tool.name === "compare_designs");
  expect(Object.keys(compareTool?.inputSchema?.properties ?? {})).toEqual(["question"]);
  expect(compareTool?.inputSchema?.additionalProperties).toBe(false);

  const describeTool = tools.find((tool) => tool.name === "describe_schema");
  expect(Object.keys(describeTool?.inputSchema?.properties ?? {})).toEqual([]);
  expect(describeTool?.inputSchema?.additionalProperties).toBe(false);
});

test("describe_schema reads tables, columns, primary keys and foreign keys from the Postgres catalog", async () => {
  const response = await callTool("describe_schema", {}, TEST_ADMIN);
  const output = structured<DescribeOutput>(response.result);
  const text = rawText(response.result);
  const textOutput = textJson<DescribeOutput>(response.result);
  expect(text).toBe(JSON.stringify(response.result.structuredContent));
  expect(textOutput).toEqual(output);
  for (const table of output.tables) {
    expect(text).toContain(`"name":"${table.name}"`);
    expect(text).toContain(`"primaryKey":${JSON.stringify(table.primaryKey)}`);
    for (const column of table.columns) {
      expect(text).toContain(`"name":"${column.name}","dataType":"${column.dataType}"`);
    }
    for (const constraint of table.uniqueConstraints) {
      expect(text).toContain(JSON.stringify(constraint));
    }
    for (const foreignKey of table.foreignKeys) {
      expect(text).toContain(JSON.stringify(foreignKey));
    }
  }
  expect(output.tables.map((table) => table.name)).toEqual([
    "customers",
    "categories",
    "products",
    "orders",
    "order_items",
  ]);

  const customers = output.tables.find((table) => table.name === "customers");
  expect(customers?.primaryKey).toEqual(["org_id", "customer_id"]);
  expect(customers?.columns.map((column) => column.name)).toEqual([
    "org_id",
    "customer_id",
    "customer_name",
    "customer_email",
    "customer_city",
  ]);
  expect(customers?.uniqueConstraints.some((constraint) => constraint.columns.join(",") === "org_id,customer_email")).toBe(true);

  const products = output.tables.find((table) => table.name === "products");
  expect(products?.primaryKey).toEqual(["org_id", "product_id"]);
  expect(products?.foreignKeys).toContainEqual(
    expect.objectContaining({
      columns: ["org_id", "category_id"],
      referencesTable: "categories",
      referencesColumns: ["org_id", "category_id"],
    }),
  );

  const orderItems = output.tables.find((table) => table.name === "order_items");
  expect(orderItems?.primaryKey).toEqual(["org_id", "order_id", "product_id"]);
  expect(orderItems?.columns.find((column) => column.name === "unit_price")?.dataType).toBe("numeric(10,2)");
  expect(orderItems?.foreignKeys.map((key) => key.referencesTable).sort()).toEqual(["orders", "products"]);
  expect(JSON.stringify(output)).not.toContain("Bluebird");
});

test("seed copy fills the dependency order once and a rerun copies nothing", async () => {
  expect(seedSummaries[TEST_ORG_A]).toEqual({
    customers: 10,
    categories: 4,
    products: 12,
    orders: 42,
    orderItems: 45,
    flatSales: 42,
  });

  const rerun = await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    await client.query("BEGIN");
    try {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [TEST_ORG_A]);
      const summary = await seedDemoCompany(client, TEST_ORG_A);
      await client.query("COMMIT");
      return summary;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
  expect(rerun).toEqual({
    customers: 0,
    categories: 0,
    products: 0,
    orders: 0,
    orderItems: 0,
    flatSales: 0,
  });

  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [TEST_ORG_A]);
    const counts = await client.query<{
      customers: number;
      categories: number;
      products: number;
      orders: number;
      order_items: number;
      flat_sales: number;
    }>(
      `SELECT
         (SELECT count(*)::int FROM public.customers WHERE org_id = $1) AS customers,
         (SELECT count(*)::int FROM public.categories WHERE org_id = $1) AS categories,
         (SELECT count(*)::int FROM public.products WHERE org_id = $1) AS products,
         (SELECT count(*)::int FROM public.orders WHERE org_id = $1) AS orders,
         (SELECT count(*)::int FROM public.order_items WHERE org_id = $1) AS order_items,
         (SELECT count(*)::int FROM staging.flat_sales WHERE org_id = $1) AS flat_sales`,
      [TEST_ORG_A],
    );
    expect(counts.rows[0]).toEqual({
      customers: 10,
      categories: 4,
      products: 12,
      orders: 42,
      order_items: 45,
      flat_sales: 42,
    });
  });
});

test.each(QUESTION_NAMES)("answer_business_question returns independently expected rows for %s", async (question) => {
  const response = await callTool("answer_business_question", { question }, TEST_ADMIN);
  const output = structured<AnswerOutput>(response.result);
  const text = rawText(response.result);
  const textOutput = textJson<AnswerOutput & { description: string }>(response.result);
  const expectedRows = EXPECTED[question];

  expect(output.question).toBe(question);
  expect(output.rows).toEqual(expectedRows);
  expect(output.rowCount).toBe(expectedRows.length);
  expect(output.columns).toEqual(Object.keys(expectedRows[0]));

  expect(textOutput.question).toBe(question);
  expect(textOutput.description.length).toBeGreaterThan(0);
  expect(textOutput.description).not.toContain("\n");
  expect(textOutput.rowCount).toBe(expectedRows.length);
  expect(textOutput.columns).toEqual(Object.keys(expectedRows[0]));
  expect(textOutput.rows).toEqual(expectedRows);

  if (question === "average_order_value") {
    expect(text).toContain('"revenue":16532');
    expect(text).toContain('"average_order_value":393.62');
  }
});

test("members, not only admins, can use the read-only sales tools", async () => {
  const response = await callTool("describe_schema", {}, TEST_MEMBER);
  expect(response.result.isError).toBeUndefined();
});

test("answer_business_question rejects unknown questions and SQL or extra arguments", async () => {
  for (const args of [
    { question: "drop_table" },
    { question: "monthly_revenue; DROP TABLE customers" },
    { question: "monthly_revenue", sql: "SELECT * FROM customers" },
    { question: "monthly_revenue", table: "customers" },
    { question: "monthly_revenue", column: "customer_city" },
  ]) {
    const response = await callRpc<ToolCallResult>(
      "tools/call",
      { name: "answer_business_question", arguments: args },
      "answer_business_question",
    );
    expect(response.error).toBeUndefined();
    expect(response.result?.isError).toBe(true);
    expect(response.result?.structuredContent).toBeUndefined();
    expect(response.result?.content[0]?.text).toContain("Input validation error");
  }

  const compareBad = await callRpc<ToolCallResult>(
    "tools/call",
    { name: "compare_designs", arguments: { question: "monthly_revenue", sql: "SELECT 1" } },
    "compare_designs",
  );
  expect(compareBad.error).toBeUndefined();
  expect(compareBad.result?.isError).toBe(true);
  expect(compareBad.result?.content[0]?.text).toContain("Input validation error");
});

test("compare_designs reports differences and anomalies such as C-002's two cities", async () => {
  const response = await callTool("compare_designs", {}, TEST_ADMIN);
  const output = structured<CompareOutput>(response.result);
  const text = rawText(response.result);
  const textOutput = textJson<CompareOutput>(response.result);

  expect(text).toBe(JSON.stringify(response.result.structuredContent));
  expect(textOutput).toEqual(output);
  expect(textOutput.normalized.rows).toEqual(EXPECTED.sales_by_customer_city);
  expect(textOutput.flat.rows).toEqual(FLAT_SALES_BY_CITY);
  expect(textOutput.differences).toEqual(output.differences);
  expect(textOutput.anomalies).toEqual(output.anomalies);

  expect(output.question).toBe("sales_by_customer_city");
  expect(output.matches).toBe(false);
  expect(output.normalized.rows).toEqual(EXPECTED.sales_by_customer_city);
  expect(output.flat.rows).toEqual(FLAT_SALES_BY_CITY);
  expect(output.differences).toEqual([
    {
      key: "Portland",
      normalized: { customer_city: "Portland", orders: 5, units_sold: 12, revenue: 2248 },
      flat: { customer_city: "Portland", orders: 7, units_sold: 15, revenue: 2687 },
    },
    {
      key: "Seattle",
      normalized: { customer_city: "Seattle", orders: 5, units_sold: 9, revenue: 873 },
      flat: { customer_city: "Seattle", orders: 3, units_sold: 6, revenue: 434 },
    },
  ]);

  expect(output.anomalies.multiValueCells).toEqual([
    { orderId: "SO-2026-018", productId: "P-101;P-104", quantity: "1;2", unitPrice: "499.00;79.00" },
    { orderId: "SO-2026-030", productId: "P-102;P-107", quantity: "2;2", unitPrice: "349.00;89.00" },
    { orderId: "SO-2026-037", productId: "P-102;P-105", quantity: "1;2", unitPrice: "349.00;45.00" },
  ]);
  expect(output.anomalies.customerCityConflicts).toEqual([
    {
      customerId: "C-002",
      customerName: "Bluebird Cafe",
      flatCities: ["Portland", "Seattle"],
      normalizedCity: "Seattle",
    },
  ]);
  expect(output.anomalies.rowCounts).toEqual({
    flatSalesRows: 42,
    normalizedOrderItems: 45,
    normalizedCustomers: 10,
  });

  expect(text).toContain('"customerId":"C-002"');
  expect(text).toContain('"customerName":"Bluebird Cafe"');
  expect(text).toContain('"flatCities":["Portland","Seattle"]');
  expect(text).toContain('"normalizedCity":"Seattle"');
  expect(text).toContain('"orderId":"SO-2026-018"');
  expect(text).toContain('"productId":"P-101;P-104"');
  expect(text).toContain('"orderId":"SO-2026-030"');
  expect(text).toContain('"productId":"P-102;P-107"');
  expect(text).toContain('"orderId":"SO-2026-037"');
  expect(text).toContain('"productId":"P-102;P-105"');
  expect(text).toContain('"key":"Portland"');
  expect(text).toContain('"key":"Seattle"');
  expect(text).toContain('"flatSalesRows":42');
});

test("compare_designs reports matching results for a question without a city split", async () => {
  const response = await callTool("compare_designs", { question: "monthly_revenue" }, TEST_ADMIN);
  const output = structured<CompareOutput>(response.result);
  const textOutput = textJson<CompareOutput>(response.result);
  expect(output.question).toBe("monthly_revenue");
  expect(output.matches).toBe(true);
  expect(output.differences).toEqual([]);
  expect(output.normalized.rows).toEqual(EXPECTED.monthly_revenue);
  expect(output.flat.rows).toEqual(EXPECTED.monthly_revenue);
  expect(output.anomalies.customerCityConflicts).toHaveLength(1);
  expect(textOutput.normalized.rows).toEqual(EXPECTED.monthly_revenue);
  expect(textOutput.flat.rows).toEqual(EXPECTED.monthly_revenue);
  expect(textOutput.differences).toEqual([]);
  expect(textOutput.anomalies.customerCityConflicts).toHaveLength(1);
});

test("the same IDs in two companies stay isolated and changes in one company do not leak", async () => {
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [TEST_ORG_B]);
    await client.query(
      "UPDATE public.customers SET customer_city = 'Miami' WHERE org_id = $1 AND customer_id = 'C-001'",
      [TEST_ORG_B],
    );
    await client.query(
      "UPDATE public.products SET product_name = 'B Only Standing Desk' WHERE org_id = $1 AND product_id = 'P-101'",
      [TEST_ORG_B],
    );
    await client.query(
      "INSERT INTO public.customers (org_id, customer_id, customer_name, customer_email, customer_city) VALUES ($1, 'C-B-ONLY', 'B Only Customer', 'b-only-customer@example.test', 'Miami')",
      [TEST_ORG_B],
    );
    await client.query(
      "INSERT INTO public.orders (org_id, order_id, order_date, customer_id) VALUES ($1, 'SO-B-ONLY', '2026-12-20', 'C-B-ONLY')",
      [TEST_ORG_B],
    );
    await client.query(
      "INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 'SO-B-ONLY', 'P-101', 100, 499.00)",
      [TEST_ORG_B],
    );
  });

  const orgB = { userId: TEST_ADMIN.userId, orgId: TEST_ORG_B };

  // Company A keeps its own data despite the same customer, product and order IDs in B.
  const aTopProducts = structured<AnswerOutput>(
    (await callTool("answer_business_question", { question: "top_products" }, TEST_ADMIN)).result,
  );
  expect(aTopProducts.rows).toEqual(EXPECTED.top_products);
  const aTopCustomers = structured<AnswerOutput>(
    (await callTool("answer_business_question", { question: "top_customers" }, TEST_ADMIN)).result,
  );
  expect(aTopCustomers.rows).toEqual(EXPECTED.top_customers);
  const aCities = structured<AnswerOutput>(
    (await callTool("answer_business_question", { question: "sales_by_customer_city" }, TEST_ADMIN)).result,
  );
  expect(aCities.rows).toEqual(EXPECTED.sales_by_customer_city);
  expect(JSON.stringify(aTopCustomers.rows)).not.toContain("B Only");

  // Company B sees only its own changed rows and its new high-revenue order.
  const bTopProducts = structured<AnswerOutput>(
    (await callTool("answer_business_question", { question: "top_products" }, orgB)).result,
  );
  expect(bTopProducts.rows).toContainEqual(
    expect.objectContaining({ product_id: "P-101", product_name: "B Only Standing Desk" }),
  );
  const bTopCustomers = structured<AnswerOutput>(
    (await callTool("answer_business_question", { question: "top_customers" }, orgB)).result,
  );
  expect(bTopCustomers.rows).toContainEqual(
    expect.objectContaining({ customer_id: "C-B-ONLY", customer_name: "B Only Customer", revenue: 49900 }),
  );
  expect(bTopCustomers.rows).toContainEqual(
    expect.objectContaining({ customer_id: "C-001", customer_city: "Miami" }),
  );
  const bCities = structured<AnswerOutput>(
    (await callTool("answer_business_question", { question: "sales_by_customer_city" }, orgB)).result,
  );
  expect(bCities.rows).toContainEqual(expect.objectContaining({ customer_city: "Miami" }));

  // The tools ignore any company ID in arguments; company A cannot ask for B's data.
  const ignoredOrgArg = await callRpc<ToolCallResult>(
    "tools/call",
    {
      name: "answer_business_question",
      arguments: { question: "top_customers", orgId: TEST_ORG_B },
    },
    "answer_business_question",
  );
  expect(ignoredOrgArg.error).toBeUndefined();
  expect(ignoredOrgArg.result?.isError).toBe(true);
  expect(ignoredOrgArg.result?.content[0]?.text).toContain("Unrecognized key");
});

test("company membership is re-checked before a sales tool call", async () => {
  await setTestRole(env.AUTH_DB, TEST_USER_B, null);
  try {
    const response = await callTool("answer_business_question", { question: "monthly_revenue" }, TEST_USER_B);
    expect(response.result.isError).toBe(true);
    expect(response.result.content[0]?.text).toContain("Company membership is required");
  } finally {
    await setTestRole(env.AUTH_DB, TEST_USER_B, "member");
  }
});
