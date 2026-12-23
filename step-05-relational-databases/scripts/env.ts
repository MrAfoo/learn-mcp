import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DEV_VARS_PATH = fileURLToPath(new URL("../.dev.vars", import.meta.url).href);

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

/**
 * Environment variables win. If DATABASE_URL is not in the environment, fall
 * back to the git-ignored .dev.vars file in the step folder.
 */
export function resolveDatabaseUrl(): string {
  const fromEnvironment = process.env.DATABASE_URL?.trim();
  if (fromEnvironment) return fromEnvironment;

  try {
    const fromDevVars = parseDevVars(readFileSync(DEV_VARS_PATH, "utf8")).DATABASE_URL?.trim();
    if (fromDevVars) return fromDevVars;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") throw error;
  }

  throw new Error(
    "DATABASE_URL is not set. Add DATABASE_URL to .dev.vars or export it in your environment.",
  );
}
