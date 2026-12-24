import { afterAll, beforeAll, expect, test } from "vitest";
import {
  migrationChecksum,
  normalizeLineEndings,
  runMigrations,
} from "../scripts/migrate-core.ts";
import {
  assertDisposableTestBranch,
  ensureTestSchema,
  withTestClient,
} from "./db-test-utils";

const CLEANUP_TABLES = [
  "runner_order_lines",
  "runner_order",
  "runner_checksum_table",
  "runner_failed_ok",
  "runner_failed_bad",
  "runner_migrations_order",
  "runner_migrations_checksum",
  "runner_migrations_failed",
];

beforeAll(async () => {
  await ensureTestSchema();
});

afterAll(async () => {
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    for (const table of CLEANUP_TABLES) {
      await client.query(`DROP TABLE IF EXISTS public.${table}`);
    }
  });
});

test("migration checksums ignore line-ending differences", async () => {
  const lf = "CREATE TABLE example (\n  id integer\n);\n";
  const crlf = lf.replace(/\n/g, "\r\n");
  expect(normalizeLineEndings(crlf)).toBe(lf);
  expect(await migrationChecksum(crlf)).toBe(await migrationChecksum(lf));
});

test("the test database guard refuses any database without the step-05-test marker", async () => {
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    await client.query("DROP TABLE public.test_branch_guard");
    try {
      await expect(assertDisposableTestBranch(client)).rejects.toThrow(/step-05-test/);
    } finally {
      await client.query(`
        CREATE TABLE IF NOT EXISTS public.test_branch_guard (
          token text PRIMARY KEY CHECK (token = 'step-05-test'),
          created_at timestamptz NOT NULL DEFAULT now()
        )
      `);
      await client.query(
        "INSERT INTO public.test_branch_guard (token) VALUES ('step-05-test') ON CONFLICT (token) DO NOTHING",
      );
    }
    await assertDisposableTestBranch(client);
  });
});

test("the runner applies migrations in filename order and a rerun skips them", async () => {
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    const migrations = [
      {
        name: "0002_insert_row.sql",
        sql: `INSERT INTO public.runner_order (id) VALUES (2);`,
      },
      {
        name: "0001_create_table.sql",
        sql: `CREATE TABLE public.runner_order (id integer PRIMARY KEY);
              INSERT INTO public.runner_order (id) VALUES (1);`,
      },
    ];

    const first = await runMigrations(client, migrations, {
      migrationsTable: "runner_migrations_order",
      lockName: "learn_mcp:test:migrations:order",
    });
    expect(first).toEqual({
      ran: 2,
      skipped: 0,
      applied: ["0001_create_table.sql", "0002_insert_row.sql"],
    });

    const rows = await client.query<{ id: number }>(
      "SELECT id FROM public.runner_order ORDER BY id",
    );
    expect(rows.rows.map((row) => row.id)).toEqual([1, 2]);

    const second = await runMigrations(client, migrations, {
      migrationsTable: "runner_migrations_order",
      lockName: "learn_mcp:test:migrations:order",
    });
    expect(second).toEqual({ ran: 0, skipped: 2, applied: [] });

    const afterRerun = await client.query<{ id: number }>(
      "SELECT id FROM public.runner_order ORDER BY id",
    );
    expect(afterRerun.rows.map((row) => row.id)).toEqual([1, 2]);
  });
});

test("the runner refuses a migration whose file changed after it was applied", async () => {
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    const original = {
      name: "0001_checksum.sql",
      sql: "CREATE TABLE public.runner_checksum_table (id integer);",
    };
    await runMigrations(client, [original], {
      migrationsTable: "runner_migrations_checksum",
      lockName: "learn_mcp:test:migrations:checksum",
    });

    await expect(
      runMigrations(
        client,
        [{ name: original.name, sql: `${original.sql}\n-- edited later` }],
        {
          migrationsTable: "runner_migrations_checksum",
          lockName: "learn_mcp:test:migrations:checksum",
        },
      ),
    ).rejects.toThrow(/checksum mismatch/i);

    const applied = await client.query<{ name: string }>(
      "SELECT name FROM runner_migrations_checksum ORDER BY name",
    );
    expect(applied.rows.map((row) => row.name)).toEqual(["0001_checksum.sql"]);
  });
});

test("a failed migration rolls back its changes and is not recorded", async () => {
  await withTestClient(async (client) => {
    await assertDisposableTestBranch(client);
    const migrations = [
      {
        name: "0001_ok.sql",
        sql: "CREATE TABLE public.runner_failed_ok (id integer);",
      },
      {
        name: "0002_bad.sql",
        sql: `CREATE TABLE public.runner_failed_bad (id integer);
              SELECT 1 / 0;`,
      },
    ];

    await expect(
      runMigrations(client, migrations, {
        migrationsTable: "runner_migrations_failed",
        lockName: "learn_mcp:test:migrations:failed",
      }),
    ).rejects.toThrow();

    const tables = await client.query<{ ok: string | null; bad: string | null }>(
      "SELECT to_regclass('public.runner_failed_ok')::text AS ok, to_regclass('public.runner_failed_bad')::text AS bad",
    );
    expect(tables.rows[0]?.ok).toBe("runner_failed_ok");
    expect(tables.rows[0]?.bad).toBeNull();

    const applied = await client.query<{ name: string }>(
      "SELECT name FROM runner_migrations_failed ORDER BY name",
    );
    expect(applied.rows.map((row) => row.name)).toEqual(["0001_ok.sql"]);
  });
});
