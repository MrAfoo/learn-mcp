import { afterAll, beforeAll, expect, test } from "vitest";
import {
  assertDisposableTestBranch,
  ensureTestSchema,
  withTestClient,
} from "./db-test-utils";

const CONNECTOR_ROLE = "step06_app";
const BUSINESS_TABLES = [
  "public.customers",
  "public.categories",
  "public.products",
  "public.orders",
  "public.order_items",
] as const;

beforeAll(async () => {
  await ensureTestSchema();
});

afterAll(async () => {
  // No test data created by this file.
});

test("step06_app exists as a least-privilege login role without BYPASSRLS or superuser", async () => {
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    const role = await client.query<{
      rolname: string;
      rolcanlogin: boolean;
      rolsuper: boolean;
      rolcreatedb: boolean;
      rolcreaterole: boolean;
      rolbypassrls: boolean;
    }>(
      `SELECT rolname, rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls
       FROM pg_roles
       WHERE rolname = $1`,
      [CONNECTOR_ROLE],
    );

    expect(role.rows).toHaveLength(1);
    expect(role.rows[0]).toMatchObject({
      rolname: CONNECTOR_ROLE,
      rolcanlogin: true,
      rolsuper: false,
      rolcreatedb: false,
      rolcreaterole: false,
      rolbypassrls: false,
    });
  });
});

test("step06_app cannot bypass RLS, truncate, or create", async () => {
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);

    // No dangerous role flags.
    const flags = await client.query<{
      rolsuper: boolean;
      rolbypassrls: boolean;
      rolcreatedb: boolean;
      rolcreaterole: boolean;
    }>(
      `SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole
       FROM pg_roles
       WHERE rolname = $1`,
      [CONNECTOR_ROLE],
    );
    expect(flags.rows[0]).toEqual({
      rolsuper: false,
      rolbypassrls: false,
      rolcreatedb: false,
      rolcreaterole: false,
    });

    // Database privileges: CONNECT yes, CREATE no.
    const dbPrivs = await client.query<{
      can_connect: boolean;
      can_create: boolean;
    }>(
      `SELECT
         has_database_privilege($1, current_database(), 'CONNECT') AS can_connect,
         has_database_privilege($1, current_database(), 'CREATE') AS can_create`,
      [CONNECTOR_ROLE],
    );
    expect(dbPrivs.rows[0]).toEqual({
      can_connect: true,
      can_create: false,
    });

    // Schema privileges: USAGE only (no CREATE).
    for (const schema of ["public", "staging"]) {
      const schemaPrivs = await client.query<{
        can_usage: boolean;
        can_create: boolean;
      }>(
        `SELECT
           has_schema_privilege($1, $2, 'USAGE') AS can_usage,
           has_schema_privilege($1, $2, 'CREATE') AS can_create`,
        [CONNECTOR_ROLE, schema],
      );
      expect(schemaPrivs.rows[0]).toEqual({
        can_usage: true,
        can_create: false,
      });
    }

    // Business tables: read/write data, but no TRUNCATE/REFERENCES/TRIGGER.
    for (const table of BUSINESS_TABLES) {
      const tablePrivs = await client.query<{
        can_select: boolean;
        can_insert: boolean;
        can_update: boolean;
        can_delete: boolean;
        can_truncate: boolean;
        can_references: boolean;
        can_trigger: boolean;
      }>(
        `SELECT
           has_table_privilege($1, $2, 'SELECT') AS can_select,
           has_table_privilege($1, $2, 'INSERT') AS can_insert,
           has_table_privilege($1, $2, 'UPDATE') AS can_update,
           has_table_privilege($1, $2, 'DELETE') AS can_delete,
           has_table_privilege($1, $2, 'TRUNCATE') AS can_truncate,
           has_table_privilege($1, $2, 'REFERENCES') AS can_references,
           has_table_privilege($1, $2, 'TRIGGER') AS can_trigger`,
        [CONNECTOR_ROLE, table],
      );
      expect(tablePrivs.rows[0]).toEqual({
        can_select: true,
        can_insert: true,
        can_update: true,
        can_delete: true,
        can_truncate: false,
        can_references: false,
        can_trigger: false,
      });
    }

    // staging.flat_sales: read-only, no write/truncate/create-like table powers.
    const stagingPrivs = await client.query<{
      can_select: boolean;
      can_insert: boolean;
      can_update: boolean;
      can_delete: boolean;
      can_truncate: boolean;
      can_references: boolean;
      can_trigger: boolean;
    }>(
      `SELECT
         has_table_privilege($1, 'staging.flat_sales', 'SELECT') AS can_select,
         has_table_privilege($1, 'staging.flat_sales', 'INSERT') AS can_insert,
         has_table_privilege($1, 'staging.flat_sales', 'UPDATE') AS can_update,
         has_table_privilege($1, 'staging.flat_sales', 'DELETE') AS can_delete,
         has_table_privilege($1, 'staging.flat_sales', 'TRUNCATE') AS can_truncate,
         has_table_privilege($1, 'staging.flat_sales', 'REFERENCES') AS can_references,
         has_table_privilege($1, 'staging.flat_sales', 'TRIGGER') AS can_trigger`,
      [CONNECTOR_ROLE],
    );
    expect(stagingPrivs.rows[0]).toEqual({
      can_select: true,
      can_insert: false,
      can_update: false,
      can_delete: false,
      can_truncate: false,
      can_references: false,
      can_trigger: false,
    });
  });
});