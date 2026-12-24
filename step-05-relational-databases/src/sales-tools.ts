import type { McpServer } from "@modelcontextprotocol/server";
import type { Client, QueryResult, QueryResultRow } from "pg";
import { z } from "zod";
import { withTenantTransaction } from "./db";
import {
  BUSINESS_QUESTIONS,
  businessQuestionSchema,
  type BusinessQuestionName,
} from "./sales";

type SalesPrincipal = {
  orgId: string;
  currentRole: () => Promise<string | null>;
};

const BUSINESS_TABLES = ["customers", "categories", "products", "orders", "order_items"] as const;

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
        const tables = await withTenantTransaction(principal.orgId, async (client) => {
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

        const columnCount = tables.reduce((sum, table) => sum + table.columns.length, 0);
        return {
          content: [
            {
              type: "text" as const,
              text: `Sales schema has ${tables.length} normalized table(s) and ${columnCount} column(s): ${tables
                .map((table) => table.name)
                .join(", ")}.`,
            },
          ],
          structuredContent: { tables },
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
        const result = await withTenantTransaction(principal.orgId, (client) =>
          runQuery(client, definition.normalizedSql, principal.orgId),
        );
        return {
          content: [
            {
              type: "text" as const,
              text: `${definition.label} (${question}) returned ${result.rowCount} row(s) for the signed-in company.`,
            },
          ],
          structuredContent: {
            question,
            columns: result.columns,
            rows: result.rows,
            rowCount: result.rowCount,
          },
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
        const data = await withTenantTransaction(principal.orgId, async (client) => {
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

        return {
          content: [
            {
              type: "text" as const,
              text: `${definition.label}: normalized and flat results ${
                matches ? "match" : `differ in ${differences.length} row(s)`
              }. Found ${multiValueCells.length} multi-value cell row(s) and ${
                customerCityConflicts.length
              } customer city conflict(s).`,
            },
          ],
          structuredContent: {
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
          },
        };
      } catch (error) {
        return toolError(`compare the flat and normalized designs for ${question}`, error);
      }
    },
  );
}

function deniedResponse(message: string) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: `HTTP 403: ${message}` }],
  };
}
