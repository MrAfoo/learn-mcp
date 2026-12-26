import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DEV_VARS_PATH = fileURLToPath(new URL("../.dev.vars", import.meta.url).href);
const TEST_VARS_PATH = fileURLToPath(new URL("../.dev.vars.test", import.meta.url).href);

function parseDevVars(contents: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of contents.replace(/\r\n?/g, "\n").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf("=");
    if (separator === -1) continue;
    const key = trimmed.slice(0, separator).trim();
    let value = trimmed.slice(separator + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key) values[key] = value;
  }
  return values;
}

function readVarFromFile(path: string, key: string): string | undefined {
  try {
    return parseDevVars(readFileSync(path, "utf8"))[key]?.trim() || undefined;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") throw error;
    return undefined;
  }
}

/**
 * Read DATABASE_URL from the git-ignored .dev.vars file in the step folder.
 */
export function resolveDevDatabaseUrl(): string | undefined {
  return readVarFromFile(DEV_VARS_PATH, "DATABASE_URL");
}

/**
 * Read TEST_DATABASE_URL from the git-ignored .dev.vars.test file.
 */
export function resolveTestFileDatabaseUrl(): string | undefined {
  return readVarFromFile(TEST_VARS_PATH, "TEST_DATABASE_URL");
}

/**
 * Local connection string for the HYPERDRIVE binding (connector role, direct
 * non-pooled Neon URL). An environment variable wins; otherwise fall back to
 * the git-ignored .dev.vars file. Never write the value into the config.
 */
export function resolveHyperdriveLocalConnectionString(): string | undefined {
  const fromEnvironment =
    process.env.HYPERDRIVE_LOCAL_CONNECTION_STRING?.trim() ||
    process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE?.trim();
  if (fromEnvironment) return fromEnvironment;
  return readVarFromFile(DEV_VARS_PATH, "HYPERDRIVE_LOCAL_CONNECTION_STRING");
}

/**
 * Environment variables win. If DATABASE_URL is not in the environment, fall
 * back to the git-ignored .dev.vars file in the step folder.
 */
export function resolveDatabaseUrl(): string {
  const fromEnvironment = process.env.DATABASE_URL?.trim();
  if (fromEnvironment) return fromEnvironment;

  const fromDevVars = resolveDevDatabaseUrl();
  if (fromDevVars) return fromDevVars;

  throw new Error(
    "DATABASE_URL is not set. Add DATABASE_URL to .dev.vars or export it in your environment.",
  );
}
