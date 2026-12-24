import type { Client } from "pg";

export type Migration = {
  name: string;
  sql: string;
};

type AppliedMigration = {
  name: string;
  checksum: string;
};

type RunMigrationsOptions = {
  migrationsTable?: string;
  lockName?: string;
  log?: (message: string) => void;
};

export type RunMigrationsResult = {
  ran: number;
  skipped: number;
  applied: string[];
};

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

export function normalizeLineEndings(sql: string): string {
  return sql.replace(/\r\n?/g, "\n");
}

export async function migrationChecksum(sql: string): Promise<string> {
  const bytes = new TextEncoder().encode(normalizeLineEndings(sql));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function assertIdentifier(name: string): void {
  if (!IDENTIFIER.test(name)) {
    throw new Error(`Unsafe SQL identifier for the migration runner: ${name}`);
  }
}

export async function runMigrations(
  client: Client,
  migrations: Migration[],
  options: RunMigrationsOptions = {},
): Promise<RunMigrationsResult> {
  const migrationsTable = options.migrationsTable ?? "schema_migrations";
  const lockName = options.lockName ?? "learn_mcp:db:migrations";
  const log = options.log ?? (() => {});
  assertIdentifier(migrationsTable);

  const files = [...migrations].sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  );
  const seen = new Set<string>();
  for (const migration of files) {
    if (!migration.name.trim()) {
      throw new Error("Migration names cannot be empty.");
    }
    if (seen.has(migration.name)) {
      throw new Error(`Duplicate migration name: ${migration.name}`);
    }
    seen.add(migration.name);
  }

  // A session-level advisory lock keeps two runners from applying the same
  // migration at once. The runner uses one direct, non-pooled connection.
  await client.query("SELECT pg_advisory_lock(hashtext($1)::bigint)", [lockName]);
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS ${migrationsTable} (
        name text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const appliedRows = await client.query<AppliedMigration>(
      `SELECT name, checksum FROM ${migrationsTable} ORDER BY name`,
    );
    const applied = new Map(appliedRows.rows.map((row) => [row.name, row.checksum]));

    for (const name of applied.keys()) {
      if (!seen.has(name)) {
        throw new Error(
          `Database has applied migration ${name}, but that file is missing from db/migrations.`,
        );
      }
    }

    let ran = 0;
    let skipped = 0;
    const appliedNow: string[] = [];

    for (const migration of files) {
      const sql = normalizeLineEndings(migration.sql);
      const fileChecksum = await migrationChecksum(sql);
      const appliedChecksum = applied.get(migration.name);

      if (appliedChecksum !== undefined) {
        if (appliedChecksum !== fileChecksum) {
          throw new Error(
            `Migration ${migration.name} changed after it was applied (checksum mismatch). Add a new migration instead.`,
          );
        }
        skipped += 1;
        log(`skip   ${migration.name}`);
        continue;
      }

      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          `INSERT INTO ${migrationsTable} (name, checksum) VALUES ($1, $2)`,
          [migration.name, fileChecksum],
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
      ran += 1;
      appliedNow.push(migration.name);
      log(`apply  ${migration.name}`);
    }

    return { ran, skipped, applied: appliedNow };
  } finally {
    try {
      await client.query("SELECT pg_advisory_unlock(hashtext($1)::bigint)", [lockName]);
    } catch (error) {
      console.error("Failed to release migration advisory lock:", error);
    }
  }
}
