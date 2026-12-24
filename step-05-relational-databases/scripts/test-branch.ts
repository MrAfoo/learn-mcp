import { resolveDevDatabaseUrl, resolveTestFileDatabaseUrl } from "./env.ts";

export function neonEndpoint(connectionString: string): string {
  let hostname: string;
  try {
    hostname = new URL(connectionString).hostname.toLowerCase();
  } catch {
    throw new Error("Connection strings must be valid Postgres URLs.");
  }
  // The pooled and direct URLs for one Neon branch share an endpoint ID.
  return hostname.replace(/-pooler(?=\.)/, "");
}

/**
 * Tests run only against the disposable Neon branch named step-05-test.
 * Refuse a missing URL and refuse the dev branch from .dev.vars.
 */
export function resolveTestDatabaseUrl(): string {
  const testUrl =
    process.env.TEST_DATABASE_URL?.trim() || resolveTestFileDatabaseUrl();
  if (!testUrl) {
    throw new Error(
      "TEST_DATABASE_URL is required. Add it to the git-ignored .dev.vars.test file or set it in your environment. Point it at the disposable Neon branch named step-05-test; tests run against real Postgres and never use mocks or the dev branch.",
    );
  }
  const devUrl = resolveDevDatabaseUrl();
  if (devUrl && neonEndpoint(testUrl) === neonEndpoint(devUrl)) {
    throw new Error(
      "Refusing to run tests: TEST_DATABASE_URL points at the same Neon branch as DATABASE_URL in .dev.vars. Create and use the disposable step-05-test branch instead.",
    );
  }
  return testUrl;
}
