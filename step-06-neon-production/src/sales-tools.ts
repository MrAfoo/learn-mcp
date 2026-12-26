import type { McpServer } from "@modelcontextprotocol/server";
import type { Client, QueryResult, QueryResultRow } from "pg";
import { z } from "zod";
import { forTenant } from "./db";
import {
  BUSINESS_QUESTIONS,
  businessQuestionSchema,
  CREATE_ORDER_FIND_CUSTOMER_SQL,
  CREATE_ORDER_FIND_PRODUCTS_SQL,
  CREATE_ORDER_HEADER_SQL,
  CREATE_ORDER_INSERT_SQL,
  CREATE_ORDER_ITEMS_READ_SQL,
  CREATE_ORDER_ITEMS_SQL,
  LIST_ORDERS_COUNT_SQL,
  LIST_ORDERS_SQL,
  SALES_SUMMARY_ROW_CAP,
  SALES_SUMMARY_SQL,
  salesSummaryGroupSchema,
  type BusinessQuestionName,
} from "./sales";

type SalesPrincipal = {
  orgId: string;
  currentRole: () => Promise<string | null>;
};

const BUSINESS_TABLES = ["customers", "categories", "products", "orders", "order_items"] as const;

const LIST_ORDERS_DEFAULT_LIMIT = 20;
const LIST_ORDERS_MAX_LIMIT = 50;
const MAX_ORDER_LINES = 20;
const MAX_ORDER_QUANTITY = 10_000;
const MAX_ORDER_ID_ATTEMPTS = 5;
const ORDER_REFERENCE_NOT_FOUND_MESSAGE =
  "Customer or product not found for your company. Check the customer_id and product_id values and try again.";

function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  if (year < 1900 || year > 2200) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use an ISO date in YYYY-MM-DD format.")
  .refine(isValidIsoDate, "Use a real calendar date.");

const identifierSchema = (label: string) =>
  z
    .string()
    .min(1, `${label} is required.`)
    .max(64, `${label} must be at most 64 characters.`)
    .regex(/\S/, `${label} must not be blank.`);

type OrderCursor = { orderDate: string; orderId: string };

function encodeOrderCursor(cursor: OrderCursor): string {
  const bytes = new TextEncoder().encode(
    JSON.stringify({ v: 1, d: cursor.orderDate, o: cursor.orderId }),
  );
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decodeOrderCursor(raw: string): OrderCursor | null {
  if (!/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  try {
    const remainder = raw.length % 4;
    if (remainder === 1) return null;
    const padded = raw.replace(/-/g, "+").replace(/_/g, "/") + (remainder === 2 ? "==" : remainder === 3 ? "=" : "");
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as {
      v?: unknown;
      d?: unknown;
      o?: unknown;
    };
    if (parsed.v !== 1) return null;
    if (typeof parsed.d !== "string" || !isValidIsoDate(parsed.d)) return null;
    if (typeof parsed.o !== "string" || parsed.o.trim().length === 0 || parsed.o.length > 128) return null;
    return { orderDate: parsed.d, orderId: parsed.o };
  } catch {
    return null;
  }
}

function inputError(message: string) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: message }],
  };
}

class OrderIdCollisionError extends Error {}
class OrderReferenceNotFoundError extends Error {}

function isUniqueViolation(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && (error as { code?: string }).code === "23505");
}

function generateOrderId(orderDate: string): string {
  const year = orderDate.slice(0, 4);
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const suffix = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
  return `SO-${year}-${suffix}`;
}

const queryResultSchema = z.object({
  columns: z.array(z.string()),
  rows: z.array(z.record(z.string(), z.unknown())),
  rowCount: z.number().int(),
});

type QueryOutput = z.infer<typeof queryResultSchema>;

function toQueryResult(result: QueryResult<QueryResultRow>): QueryOutput {
  return {
    columns: result.fields.map((field) => field.name),
    rows: result.rows,
    rowCount: result.rows.length,
  };
}

async function runQuery(
  client: Client,
  sql: string,
  orgId: string,
): Promise<QueryOutput> {
  const result = await client.query(sql, [orgId]);
  return toQueryResult(result);
}

function toolError(action: string, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Sales tool failed while trying to ${action}:`, error);
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: `Could not ${action}: ${message}` }],
  };
}

function stableRowKey(row: Record<string, unknown>, keyColumns: readonly string[]): string {
  if (keyColumns.length === 0) return "summary";
  return keyColumns.map((column) => String(row[column] ?? "")).join("|");
}

function canonicalRow(row: Record<string, unknown> | undefined): string {
  if (!row) return "<missing>";
  const sorted = Object.fromEntries(
    Object.entries(row).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
  );
  return JSON.stringify(sorted);
}

function compareRows(
  question: BusinessQuestionName,
  normalized: Record<string, unknown>[],
  flat: Record<string, unknown>[],
): Array<{ key: string; normalized: Record<string, unknown> | null; flat: Record<string, unknown> | null }> {
  const keyColumns = BUSINESS_QUESTIONS[question].keyColumns;
  const normalizedByKey = new Map<string, Record<string, unknown>>();
  const flatByKey = new Map<string, Record<string, unknown>>();
  for (const row of normalized) normalizedByKey.set(stableRowKey(row, keyColumns), row);
  for (const row of flat) flatByKey.set(stableRowKey(row, keyColumns), row);

  const keys = [...new Set([...normalizedByKey.keys(), ...flatByKey.keys()])].sort();
  const differences: Array<{
    key: string;
    normalized: Record<string, unknown> | null;
    flat: Record<string, unknown> | null;
  }> = [];
  for (const key of keys) {
    const left = normalizedByKey.get(key);
    const right = flatByKey.get(key);
    if (canonicalRow(left) === canonicalRow(right)) continue;
    differences.push({ key, normalized: left ?? null, flat: right ?? null });
  }
  return differences;
}

export function registerSalesTools(server: McpServer, principal: SalesPrincipal): void {
  server.registerTool(
    "describe_schema",
    {
      title: "Describe Sales Schema",
      description:
        "Use when the user asks how the sales database is designed, what tables or columns exist, or which keys link the tables. Reads the Postgres catalog and returns each table's columns, primary key, unique constraints and foreign keys. It does not return business rows.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({
        tables: z.array(
          z.object({
            name: z.string(),
            columns: z.array(
              z.object({
                name: z.string(),
                dataType: z.string(),
                nullable: z.boolean(),
                defaultValue: z.string().nullable(),
              }),
            ),
            primaryKey: z.array(z.string()),
            uniqueConstraints: z.array(
              z.object({ name: z.string(), columns: z.array(z.string()) }),
            ),
            foreignKeys: z.array(
              z.object({
                name: z.string(),
                columns: z.array(z.string()),
                referencesTable: z.string(),
                referencesColumns: z.array(z.string()),
              }),
            ),
          }),
        ),
      }),
      annotations: {
        title: "Describe Sales Schema",
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async () => {
      const role = await principal.currentRole();
      if (!role) return deniedResponse("Company membership is required.");

      try {
        const tables = await forTenant(principal, async (client) => {
          const tableOrder = BUSINESS_TABLES.map((name) => `'${name}'`).join(", ");
          const tableRows = await client.query<{ table_name: string }>(
            `SELECT c.relname AS table_name
             FROM pg_catalog.pg_class AS c
             JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public'
               AND c.relkind = 'r'
               AND c.relname IN (${tableOrder})
             ORDER BY c.relname`,
          );
          const columnRows = await client.query<{
            table_name: string;
            column_name: string;
            data_type: string;
            is_nullable: boolean;
            default_value: string | null;
          }>(
            `SELECT
               c.relname AS table_name,
               a.attname AS column_name,
               pg_catalog.format_type(a.atttypid, a.atttypmod) AS data_type,
               NOT a.attnotnull AS is_nullable,
               pg_catalog.pg_get_expr(d.adbin, d.adrelid) AS default_value
             FROM pg_catalog.pg_attribute AS a
             JOIN pg_catalog.pg_class AS c ON c.oid = a.attrelid
             JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
             LEFT JOIN pg_catalog.pg_attrdef AS d
               ON d.adrelid = a.attrelid
              AND d.adnum = a.attnum
             WHERE n.nspname = 'public'
               AND c.relname IN (${tableOrder})
               AND a.attnum > 0
               AND NOT a.attisdropped
             ORDER BY c.relname, a.attnum`,
          );
          const constraintRows = await client.query<{
            table_name: string;
            constraint_name: string;
            constraint_type: string;
            columns: string[];
          }>(
            `SELECT
               c.relname AS table_name,
               con.conname AS constraint_name,
               con.contype::text AS constraint_type,
               array_agg(a.attname::text ORDER BY key_column.position) AS columns
             FROM pg_catalog.pg_constraint AS con
             JOIN pg_catalog.pg_class AS c ON c.oid = con.conrelid
             JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
             CROSS JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS key_column(attnum, position)
             JOIN pg_catalog.pg_attribute AS a
               ON a.attrelid = con.conrelid
              AND a.attnum = key_column.attnum
             WHERE n.nspname = 'public'
               AND con.contype IN ('p', 'u')
               AND c.relname IN (${tableOrder})
             GROUP BY c.relname, con.conname, con.contype
             ORDER BY c.relname, con.conname`,
          );
          const foreignKeyRows = await client.query<{
            table_name: string;
            constraint_name: string;
            references_table: string;
            columns: string[];
            references_columns: string[];
          }>(
            `SELECT
               c.relname AS table_name,
               con.conname AS constraint_name,
               ref.relname AS references_table,
               array_agg(a.attname::text ORDER BY key_column.position) AS columns,
               array_agg(ref_a.attname::text ORDER BY key_column.position) AS references_columns
             FROM pg_catalog.pg_constraint AS con
             JOIN pg_catalog.pg_class AS c ON c.oid = con.conrelid
             JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
             JOIN pg_catalog.pg_class AS ref ON ref.oid = con.confrelid
             CROSS JOIN LATERAL unnest(con.conkey, con.confkey)
               WITH ORDINALITY AS key_column(attnum, ref_attnum, position)
             JOIN pg_catalog.pg_attribute AS a
               ON a.attrelid = con.conrelid
              AND a.attnum = key_column.attnum
             JOIN pg_catalog.pg_attribute AS ref_a
               ON ref_a.attrelid = con.confrelid
              AND ref_a.attnum = key_column.ref_attnum
             WHERE n.nspname = 'public'
               AND con.contype = 'f'
               AND c.relname IN (${tableOrder})
             GROUP BY c.relname, con.conname, ref.relname
             ORDER BY c.relname, con.conname`,
          );

          const present = new Set(tableRows.rows.map((row) => row.table_name));
          return BUSINESS_TABLES.filter((name) => present.has(name)).map((name) => {
            const constraints = constraintRows.rows.filter((row) => row.table_name === name);
            return {
              name,
              columns: columnRows.rows
                .filter((row) => row.table_name === name)
                .map((row) => ({
                  name: row.column_name,
                  dataType: row.data_type,
                  nullable: row.is_nullable,
                  defaultValue: row.default_value,
                })),
              primaryKey:
                constraints.find((row) => row.constraint_type === "p")?.columns ?? [],
              uniqueConstraints: constraints
                .filter((row) => row.constraint_type === "u")
                .map((row) => ({ name: row.constraint_name, columns: row.columns })),
              foreignKeys: foreignKeyRows.rows
                .filter((row) => row.table_name === name)
                .map((row) => ({
                  name: row.constraint_name,
                  columns: row.columns,
                  referencesTable: row.references_table,
                  referencesColumns: row.references_columns,
                })),
            };
          });
        });

        const structuredContent = { tables };
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(structuredContent),
            },
          ],
          structuredContent,
        };
      } catch (error) {
        return toolError("describe the sales schema", error);
      }
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a Sales Business Question",
      description:
        "Use when the user asks a sales question about their company: monthly revenue, revenue by category, top products, top customers, sales by customer city, average order value, category share, largest orders, top product in each category, or repeat customer rate. Choose exactly one question name; the server runs its fixed, reviewed SQL for the signed-in user's company. It never accepts SQL, table names or column names from the model.",
      inputSchema: z.object({ question: businessQuestionSchema }).strict(),
      outputSchema: z.object({
        question: businessQuestionSchema,
        columns: z.array(z.string()),
        rows: z.array(z.record(z.string(), z.unknown())),
        rowCount: z.number().int(),
      }),
      annotations: {
        title: "Answer a Sales Business Question",
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ question }) => {
      const role = await principal.currentRole();
      if (!role) return deniedResponse("Company membership is required.");

      const definition = BUSINESS_QUESTIONS[question];
      try {
        const result = await forTenant(principal, (client) =>
          runQuery(client, definition.normalizedSql, principal.orgId),
        );
        const structuredContent = {
          question,
          columns: result.columns,
          rows: result.rows,
          rowCount: result.rowCount,
        };
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify({
                question,
                description: definition.label,
                rowCount: result.rowCount,
                columns: result.columns,
                rows: result.rows,
              }),
            },
          ],
          structuredContent,
        };
      } catch (error) {
        return toolError(`answer ${question}`, error);
      }
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare Flat and Normalized Designs",
      description:
        "Use when the user asks why normalization matters, how the old flat spreadsheet differs from the normalized schema, or about anomalies such as one customer recorded in two cities. Runs one named question (default sales_by_customer_city) against staging.flat_sales and the normalized tables for the signed-in user's company, then reports row differences, multi-value cells and customer city conflicts. It never accepts SQL.",
      inputSchema: z
        .object({
          question: businessQuestionSchema.optional(),
        })
        .strict(),
      outputSchema: z.object({
        question: businessQuestionSchema,
        normalized: queryResultSchema,
        flat: queryResultSchema,
        matches: z.boolean(),
        differences: z.array(
          z.object({
            key: z.string(),
            normalized: z.record(z.string(), z.unknown()).nullable(),
            flat: z.record(z.string(), z.unknown()).nullable(),
          }),
        ),
        anomalies: z.object({
          multiValueCells: z.array(
            z.object({
              orderId: z.string(),
              productId: z.string(),
              quantity: z.string(),
              unitPrice: z.string(),
            }),
          ),
          customerCityConflicts: z.array(
            z.object({
              customerId: z.string(),
              customerName: z.string(),
              flatCities: z.array(z.string()),
              normalizedCity: z.string().nullable(),
            }),
          ),
          rowCounts: z.object({
            flatSalesRows: z.number().int(),
            normalizedOrderItems: z.number().int(),
            normalizedCustomers: z.number().int(),
          }),
        }),
      }),
      annotations: {
        title: "Compare Flat and Normalized Designs",
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const role = await principal.currentRole();
      if (!role) return deniedResponse("Company membership is required.");

      const question: BusinessQuestionName = args.question ?? "sales_by_customer_city";
      const definition = BUSINESS_QUESTIONS[question];
      try {
        const data = await forTenant(principal, async (client) => {
          const normalized = await runQuery(client, definition.normalizedSql, principal.orgId);
          const flat = await runQuery(client, definition.flatSql, principal.orgId);

          const multiValueRows = await client.query<{
            order_id: string;
            product_id: string;
            quantity: string;
            unit_price: string;
          }>(
            `SELECT order_id, product_id, quantity, unit_price
             FROM staging.flat_sales
             WHERE org_id = $1
               AND (
                 product_id LIKE '%;%'
                 OR product_name LIKE '%;%'
                 OR category_name LIKE '%;%'
                 OR quantity LIKE '%;%'
                 OR unit_price LIKE '%;%'
               )
             ORDER BY order_id
             LIMIT 10`,
            [principal.orgId],
          );

          const cityConflictRows = await client.query<{
            customer_id: string;
            customer_name: string;
            flat_cities: string[];
            normalized_city: string | null;
          }>(
            `SELECT
               f.customer_id,
               max(f.customer_name) AS customer_name,
               array_agg(DISTINCT f.customer_city ORDER BY f.customer_city) AS flat_cities,
               c.customer_city AS normalized_city
             FROM staging.flat_sales AS f
             LEFT JOIN public.customers AS c
               ON c.org_id = f.org_id
              AND c.customer_id = f.customer_id
             WHERE f.org_id = $1
             GROUP BY f.customer_id, c.customer_city
             HAVING count(DISTINCT f.customer_city) > 1
             ORDER BY f.customer_id
             LIMIT 10`,
            [principal.orgId],
          );

          const countRows = await client.query<{
            flat_sales_rows: number;
            normalized_order_items: number;
            normalized_customers: number;
          }>(
            `SELECT
               (SELECT count(*)::int FROM staging.flat_sales WHERE org_id = $1) AS flat_sales_rows,
               (SELECT count(*)::int FROM public.order_items WHERE org_id = $1) AS normalized_order_items,
               (SELECT count(*)::int FROM public.customers WHERE org_id = $1) AS normalized_customers`,
            [principal.orgId],
          );

          return { normalized, flat, multiValueRows: multiValueRows.rows, cityConflictRows: cityConflictRows.rows, countRow: countRows.rows[0] };
        });

        const differences = compareRows(question, data.normalized.rows, data.flat.rows);
        const multiValueCells = data.multiValueRows.map((row) => ({
          orderId: row.order_id,
          productId: row.product_id,
          quantity: row.quantity,
          unitPrice: row.unit_price,
        }));
        const customerCityConflicts = data.cityConflictRows.map((row) => ({
          customerId: row.customer_id,
          customerName: row.customer_name,
          flatCities: row.flat_cities,
          normalizedCity: row.normalized_city,
        }));
        const rowCounts = {
          flatSalesRows: data.countRow?.flat_sales_rows ?? 0,
          normalizedOrderItems: data.countRow?.normalized_order_items ?? 0,
          normalizedCustomers: data.countRow?.normalized_customers ?? 0,
        };
        const matches =
          differences.length === 0 && data.normalized.rowCount === data.flat.rowCount;

        const structuredContent = {
          question,
          normalized: data.normalized,
          flat: data.flat,
          matches,
          differences: differences.slice(0, 10),
          anomalies: {
            multiValueCells,
            customerCityConflicts,
            rowCounts,
          },
        };
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(structuredContent),
            },
          ],
          structuredContent,
        };
      } catch (error) {
        return toolError(`compare the flat and normalized designs for ${question}`, error);
      }
    },
  );

  server.registerTool(
    "list_orders",
    {
      title: "List Orders",
      description:
        "Use when the user wants to browse, search or page through their company's sales orders, for example recent orders, orders in a date range, one customer's orders, or orders containing a product. Returns one page of orders newest first, each with its customer, units sold and order total, plus a short page summary and an opaque nextCursor. Pass nextCursor back unchanged to fetch the next page; omit it to start from the first page. Page size defaults to 20 and is capped at 50, so it never returns a whole table. Read-only; it never accepts SQL.",
      inputSchema: z
        .object({
          date_from: isoDateSchema.optional(),
          date_to: isoDateSchema.optional(),
          customer_id: identifierSchema("customer_id").optional(),
          product_id: identifierSchema("product_id").optional(),
          limit: z
            .number()
            .int("limit must be a whole number.")
            .min(1, "limit must be at least 1.")
            .max(LIST_ORDERS_MAX_LIMIT, `limit must be at most ${LIST_ORDERS_MAX_LIMIT}.`)
            .default(LIST_ORDERS_DEFAULT_LIMIT),
          cursor: z
            .string()
            .min(1, "cursor must not be empty.")
            .max(512, "cursor is too long.")
            .optional(),
        })
        .strict(),
      outputSchema: z.object({
        orders: z.array(
          z.object({
            order_id: z.string(),
            order_date: z.string(),
            customer_id: z.string(),
            customer_name: z.string(),
            units_sold: z.number().int(),
            order_total: z.number(),
          }),
        ),
        summary: z.object({
          returned: z.number().int(),
          hasMore: z.boolean(),
          totalMatching: z.number().int(),
          pageUnits: z.number().int(),
          pageRevenue: z.number(),
        }),
        nextCursor: z.string().nullable(),
      }),
      annotations: {
        title: "List Orders",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const role = await principal.currentRole();
      if (!role) return deniedResponse("Company membership is required.");

      const dateFrom = args.date_from;
      const dateTo = args.date_to;
      if (dateFrom && dateTo && dateFrom > dateTo) {
        return inputError("date_from must be on or before date_to. Fix the dates and try again.");
      }

      let cursor: OrderCursor | undefined;
      if (args.cursor !== undefined) {
        const decoded = decodeOrderCursor(args.cursor);
        if (!decoded) {
          return inputError(
            "Invalid cursor. Omit cursor to start from the first page, or pass back the nextCursor from a previous list_orders result.",
          );
        }
        cursor = decoded;
      }

      const limit = args.limit ?? LIST_ORDERS_DEFAULT_LIMIT;
      const customerId = args.customer_id?.trim() ?? null;
      const productId = args.product_id?.trim() ?? null;
      const filterParams = [principal.orgId, dateFrom ?? null, dateTo ?? null, customerId, productId];

      try {
        const data = await forTenant(principal, async (client) => {
          const pageResult = await client.query<{
            order_id: string;
            order_date: string;
            customer_id: string;
            customer_name: string;
            units_sold: number;
            order_total: number;
          }>(LIST_ORDERS_SQL, [
            ...filterParams,
            cursor?.orderDate ?? null,
            cursor?.orderId ?? null,
            limit + 1,
          ]);
          const countResult = await client.query<{ total: number }>(
            LIST_ORDERS_COUNT_SQL,
            filterParams,
          );
          return {
            rows: pageResult.rows,
            totalMatching: Number(countResult.rows[0]?.total ?? 0),
          };
        });

        const hasMore = data.rows.length > limit;
        const orders = hasMore ? data.rows.slice(0, limit) : data.rows;
        const lastOrder = orders[orders.length - 1];
        const nextCursor =
          hasMore && lastOrder
            ? encodeOrderCursor({ orderDate: lastOrder.order_date, orderId: lastOrder.order_id })
            : null;
        const pageUnits = orders.reduce((sum, order) => sum + order.units_sold, 0);
        const pageRevenue =
          Math.round(orders.reduce((sum, order) => sum + order.order_total, 0) * 100) / 100;
        const structuredContent = {
          orders,
          summary: {
            returned: orders.length,
            hasMore,
            totalMatching: data.totalMatching,
            pageUnits,
            pageRevenue,
          },
          nextCursor,
        };
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(structuredContent),
            },
          ],
          structuredContent,
        };
      } catch (error) {
        return toolError("list orders", error);
      }
    },
  );

  server.registerTool(
    "get_sales_summary",
    {
      title: "Get Sales Summary",
      description:
        "Use when the user asks for a high-level summary of sales rather than individual orders: totals by month, by product or by customer, optionally limited to an order date range. Returns aggregated orders, units sold and revenue, capped at 50 rows (truncated tells you to narrow the date range). Read-only; it never accepts SQL.",
      inputSchema: z
        .object({
          group_by: salesSummaryGroupSchema,
          date_from: isoDateSchema.optional(),
          date_to: isoDateSchema.optional(),
        })
        .strict(),
      outputSchema: z.object({
        group_by: salesSummaryGroupSchema,
        date_from: z.string().nullable(),
        date_to: z.string().nullable(),
        rowCap: z.number().int(),
        rowCount: z.number().int(),
        truncated: z.boolean(),
        rows: z.array(z.record(z.string(), z.unknown())),
      }),
      annotations: {
        title: "Get Sales Summary",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const role = await principal.currentRole();
      if (!role) return deniedResponse("Company membership is required.");

      const dateFrom = args.date_from;
      const dateTo = args.date_to;
      if (dateFrom && dateTo && dateFrom > dateTo) {
        return inputError("date_from must be on or before date_to. Fix the dates and try again.");
      }

      try {
        const result = await forTenant(principal, (client) =>
          client.query<Record<string, unknown>>(SALES_SUMMARY_SQL[args.group_by], [
            principal.orgId,
            dateFrom ?? null,
            dateTo ?? null,
          ]),
        );
        const truncated = result.rows.length > SALES_SUMMARY_ROW_CAP;
        const rows = truncated ? result.rows.slice(0, SALES_SUMMARY_ROW_CAP) : result.rows;
        const structuredContent = {
          group_by: args.group_by,
          date_from: dateFrom ?? null,
          date_to: dateTo ?? null,
          rowCap: SALES_SUMMARY_ROW_CAP,
          rowCount: rows.length,
          truncated,
          rows,
        };
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(structuredContent),
            },
          ],
          structuredContent,
        };
      } catch (error) {
        return toolError(`summarize sales by ${args.group_by}`, error);
      }
    },
  );

  server.registerTool(
    "create_order",
    {
      title: "Create Order",
      description:
        "Use when the user asks to record a new order for one of their company's customers. Supply customer_id, order_date (YYYY-MM-DD) and 1 to 20 order lines, each with product_id and a positive whole quantity. The server checks that the customer and every product exist for the signed-in company, copies each product's current price into the order line, and saves the order and all lines in one transaction: if any line is invalid or unknown, nothing is saved. Returns the saved order with its line prices and total. Not idempotent: calling it twice creates two orders.",
      inputSchema: z
        .object({
          customer_id: identifierSchema("customer_id"),
          order_date: isoDateSchema,
          items: z
            .array(
              z
                .object({
                  product_id: identifierSchema("product_id"),
                  quantity: z
                    .number()
                    .int("quantity must be a whole number.")
                    .min(1, "quantity must be at least 1.")
                    .max(MAX_ORDER_QUANTITY, `quantity must be at most ${MAX_ORDER_QUANTITY}.`),
                })
                .strict(),
            )
            .min(1, "An order needs at least one item.")
            .max(MAX_ORDER_LINES, `An order can have at most ${MAX_ORDER_LINES} items.`),
        })
        .strict(),
      outputSchema: z.object({
        order_id: z.string(),
        order_date: z.string(),
        customer_id: z.string(),
        customer_name: z.string(),
        items: z.array(
          z.object({
            product_id: z.string(),
            product_name: z.string(),
            quantity: z.number().int(),
            unit_price: z.number(),
            line_total: z.number(),
          }),
        ),
        units_sold: z.number().int(),
        total: z.number(),
      }),
      annotations: {
        title: "Create Order",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const role = await principal.currentRole();
      if (!role) return deniedResponse("Company membership is required.");

      const customerId = args.customer_id.trim();
      const orderDate = args.order_date;
      const items = args.items.map((item) => ({
        productId: item.product_id.trim(),
        quantity: item.quantity,
      }));
      const seenProducts = new Set<string>();
      for (const item of items) {
        if (seenProducts.has(item.productId)) {
          return inputError(
            `Each product can appear only once per order. Duplicate product_id: ${item.productId}. Remove the duplicate line and try again.`,
          );
        }
        seenProducts.add(item.productId);
      }
      const productIds = [...seenProducts];
      const quantities = items.map((item) => item.quantity);

      for (let attempt = 0; attempt < MAX_ORDER_ID_ATTEMPTS; attempt++) {
        const orderId = generateOrderId(orderDate);
        try {
          const created = await forTenant(principal, async (client) => {
            const customer = await client.query<{ customer_id: string; customer_name: string }>(
              CREATE_ORDER_FIND_CUSTOMER_SQL,
              [principal.orgId, customerId],
            );
            if (customer.rows.length === 0) throw new OrderReferenceNotFoundError();

            const catalog = await client.query<{ product_id: string; unit_price: number }>(
              CREATE_ORDER_FIND_PRODUCTS_SQL,
              [principal.orgId, productIds],
            );
            if (catalog.rows.length !== productIds.length) throw new OrderReferenceNotFoundError();

            try {
              await client.query(CREATE_ORDER_INSERT_SQL, [
                principal.orgId,
                orderId,
                orderDate,
                customerId,
              ]);
            } catch (error) {
              if (isUniqueViolation(error)) throw new OrderIdCollisionError();
              throw error;
            }

            const inserted = await client.query(CREATE_ORDER_ITEMS_SQL, [
              principal.orgId,
              orderId,
              productIds,
              quantities,
            ]);
            if (inserted.rowCount !== items.length) throw new OrderReferenceNotFoundError();

            const header = await client.query<{
              order_id: string;
              order_date: string;
              customer_id: string;
              customer_name: string;
            }>(CREATE_ORDER_HEADER_SQL, [principal.orgId, orderId]);
            const lines = await client.query<{
              product_id: string;
              product_name: string;
              quantity: number;
              unit_price: number;
              line_total: number;
            }>(CREATE_ORDER_ITEMS_READ_SQL, [principal.orgId, orderId]);
            const headerRow = header.rows[0];
            if (!headerRow) throw new Error("Created order could not be read back.");

            const unitsSold = lines.rows.reduce((sum, line) => sum + line.quantity, 0);
            const total =
              Math.round(lines.rows.reduce((sum, line) => sum + line.line_total, 0) * 100) / 100;
            return {
              order_id: headerRow.order_id,
              order_date: headerRow.order_date,
              customer_id: headerRow.customer_id,
              customer_name: headerRow.customer_name,
              items: lines.rows,
              units_sold: unitsSold,
              total,
            };
          });
          const structuredContent = created;
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify(structuredContent),
              },
            ],
            structuredContent,
          };
        } catch (error) {
          if (error instanceof OrderIdCollisionError) continue;
          if (error instanceof OrderReferenceNotFoundError) {
            return inputError(ORDER_REFERENCE_NOT_FOUND_MESSAGE);
          }
          const code =
            error && typeof error === "object" ? (error as { code?: string }).code : undefined;
          console.error("Create order failed with database error code:", code ?? "unknown");
          return inputError("Could not create the order; nothing was saved. Please try again.");
        }
      }

      return inputError(
        "Could not create the order because the generated order id collided repeatedly. Please try again.",
      );
    },
  );
}

function deniedResponse(message: string) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: `HTTP 403: ${message}` }],
  };
}
