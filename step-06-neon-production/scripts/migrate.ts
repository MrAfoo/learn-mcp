import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { resolveDatabaseUrl } from "./env.ts";
import { runMigrations, type Migration } from "./migrate-core.ts";

const MIGRATIONS_DIR = fileURLToPath(new URL("../db/migrations", import.meta.url).href);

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

function readMigrations(): Migration[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .map((name) => ({ name, sql: readFileSync(join(MIGRATIONS_DIR, name), "utf8") }));
}

async function main(): Promise<void> {
  const connectionString = resolveDatabaseUrl();
  assertDirectConnection(connectionString);
  // A direct, non-pooled Client keeps the advisory lock on one session.
  const client = new Client({ connectionString });
  client.on("error", (error) => console.error("Postgres client error:", error));

  await client.connect();
  try {
    const result = await runMigrations(client, readMigrations(), {
      log: (line) => console.log(line),
    });
    console.log(`Done. Applied ${result.ran} migration(s).`);
  } finally {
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
