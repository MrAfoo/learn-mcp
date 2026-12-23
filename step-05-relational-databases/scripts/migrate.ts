import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { resolveDatabaseUrl } from "./env.ts";

const MIGRATIONS_DIR = fileURLToPath(new URL("../db/migrations", import.meta.url).href);
const MIGRATION_LOCK_SQL = "SELECT pg_advisory_lock(hashtext('learn_mcp:db:migrations')::bigint)";
const MIGRATION_UNLOCK_SQL = "SELECT pg_advisory_unlock(hashtext('learn_mcp:db:migrations')::bigint)";

type AppliedMigration = {
  name: string;
  checksum: string;
};

function normalizeLineEndings(sql: string): string {
  return sql.replace(/\r\n?/g, "\n");
}

function checksum(sql: string): string {
  return createHash("sha256").update(normalizeLineEndings(sql), "utf8").digest("hex");
}

function assertDirectConnection(connectionString: string): void {
  let hostname: string;
  try {
    hostname = new URL(connectionString).hostname;
  } catch {
    throw new Error("DATABASE_URL must be a valid Postgres connection URL.");
  }
  if (hostname.includes("-pooler")) {
    throw new Error(
      "The migration runner needs a direct (non-pooled) Neon connection string. Remove -pooler from the host.",
    );
  }
}

function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

async function main(): Promise<void> {
  const connectionString = resolveDatabaseUrl();
  assertDirectConnection(connectionString);
  // A direct, non-pooled Client keeps the advisory lock on one session.
  const client = new Client({ connectionString });
  client.on("error", (error) => console.error("Postgres client error:", error));

  await client.connect();
  let locked = false;
  try {
    await client.query(MIGRATION_LOCK_SQL);
    locked = true;

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const appliedRows = await client.query<AppliedMigration>(
      "SELECT name, checksum FROM schema_migrations ORDER BY name",
    );
    const applied = new Map(appliedRows.rows.map((row) => [row.name, row.checksum]));
    const files = migrationFiles();
    const localNames = new Set(files);

    for (const name of applied.keys()) {
      if (!localNames.has(name)) {
        throw new Error(`Database has applied migration ${name}, but that file is missing from db/migrations.`);
      }
    }

    let ran = 0;
    for (const name of files) {
      const sql = normalizeLineEndings(readFileSync(join(MIGRATIONS_DIR, name), "utf8"));
      const fileChecksum = checksum(sql);
      const appliedChecksum = applied.get(name);

      if (appliedChecksum !== undefined) {
        if (appliedChecksum !== fileChecksum) {
          throw new Error(
            `Migration ${name} changed after it was applied (checksum mismatch). Add a new migration instead.`,
          );
        }
        console.log(`skip   ${name}`);
        continue;
      }

      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          "INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)",
          [name, fileChecksum],
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
      ran += 1;
      console.log(`apply  ${name}`);
    }

    console.log(`Done. Applied ${ran} migration(s).`);
  } finally {
    if (locked) {
      try {
        await client.query(MIGRATION_UNLOCK_SQL);
      } catch (error) {
        console.error("Failed to release migration advisory lock:", error);
      }
    }
    try {
      await client.end();
    } catch (error) {
      console.error("Failed to close Postgres client:", error);
    }
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
