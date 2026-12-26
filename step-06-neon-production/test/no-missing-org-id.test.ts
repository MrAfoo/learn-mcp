import salesSource from "../src/sales.ts?raw";
import salesToolsSource from "../src/sales-tools.ts?raw";
import {
  CREATE_ORDER_FIND_CUSTOMER_SQL,
  CREATE_ORDER_FIND_PRODUCTS_SQL,
  CREATE_ORDER_HEADER_SQL,
  CREATE_ORDER_INSERT_SQL,
  CREATE_ORDER_ITEMS_READ_SQL,
  CREATE_ORDER_ITEMS_SQL,
  LIST_ORDERS_COUNT_SQL,
  LIST_ORDERS_SQL,
  SALES_SUMMARY_SQL,
} from "../src/sales";
import { expect, test } from "vitest";

function businessSql(source: string): string[] {
  const sqlStrings = [...source.matchAll(/`([\s\S]*?)`/g)].map((m) => m[1]);
  return sqlStrings.filter((s) => /\bFROM\b/i.test(s) && /\b(public|staging)\./.test(s));
}

test("every business-table SQL query in the server includes an org_id predicate", () => {
  const salesSql = businessSql(salesSource);
  expect(salesSql.length).toBeGreaterThan(0);
  for (const sql of salesSql) {
    expect(sql, `sales.ts business query missing org_id predicate:\n${sql.slice(0, 160)}`).toMatch(/\borg_id\b/);
  }

  const toolSql = businessSql(salesToolsSource);
  expect(toolSql.length).toBeGreaterThan(0);
  for (const sql of toolSql) {
    expect(sql, `sales-tools.ts business query missing org_id predicate:\n${sql.slice(0, 160)}`).toMatch(/\borg_id\b/);
  }
});

test("the Stage 3 tools (list_orders, get_sales_summary, create_order) every query includes org_id", () => {
  const queries: Record<string, string> = {
    "list_orders page": LIST_ORDERS_SQL,
    "list_orders count": LIST_ORDERS_COUNT_SQL,
    "get_sales_summary month": SALES_SUMMARY_SQL.month,
    "get_sales_summary product": SALES_SUMMARY_SQL.product,
    "get_sales_summary customer": SALES_SUMMARY_SQL.customer,
    "create_order find customer": CREATE_ORDER_FIND_CUSTOMER_SQL,
    "create_order find products": CREATE_ORDER_FIND_PRODUCTS_SQL,
    "create_order insert order": CREATE_ORDER_INSERT_SQL,
    "create_order insert items": CREATE_ORDER_ITEMS_SQL,
    "create_order read header": CREATE_ORDER_HEADER_SQL,
    "create_order read items": CREATE_ORDER_ITEMS_READ_SQL,
  };
  for (const [name, sql] of Object.entries(queries)) {
    expect(sql, `${name} query missing org_id`).toMatch(/\borg_id\b/);
  }
});