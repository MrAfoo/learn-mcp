import { SignJWT, exportJWK, generateKeyPair } from "jose";
import migration1 from "../migrations/0001_better_auth.sql?raw";
import migration2 from "../migrations/0002_oauth_schema.sql?raw";
import migration3 from "../migrations/0003_oauth_client_resource_id.sql?raw";

export type TestIdentity = { userId: string; orgId: string };

const ISSUER = "http://localhost:5173";
export const TEST_ORG_A = "test-company-a";
export const TEST_ORG_B = "test-company-b";
export const TEST_ADMIN: TestIdentity = { userId: "test-admin", orgId: TEST_ORG_A };
export const TEST_MEMBER: TestIdentity = { userId: "test-member", orgId: TEST_ORG_A };
export const TEST_USER_B: TestIdentity = { userId: "test-user-b", orgId: TEST_ORG_A };

const keys = await generateKeyPair("EdDSA");
const kid = "test-only-mcp-key";

/**
 * Test-only signing fixture. This module lives under test/ and is imported only
 * by Vitest tests. The Worker entrypoint has no import path to this helper.
 */
export async function seedTestIdentity(db: D1Database): Promise<void> {
  // Apply the real Better Auth schema to the isolated Workers test database.
  const applyMigration = async (sql: string) => {
    const statements = sql.replace(/--.*$/gm, "").split(";").map((statement) => statement.trim()).filter(Boolean);
    for (const statement of statements) await db.prepare(statement).run();
  };
  await applyMigration(migration1);
  await applyMigration(migration2);
  await applyMigration(migration3);
  const publicJwk = await exportJWK(keys.publicKey);
  publicJwk.kid = kid;
  publicJwk.alg = "EdDSA";
  publicJwk.use = "sig";
  const timestamp = Date.now();
  await db.prepare(
    "INSERT OR REPLACE INTO jwks (id, publicKey, privateKey, createdAt) VALUES (?, ?, ?, ?)",
  ).bind(kid, JSON.stringify(publicJwk), "test-only-private-key-not-used-by-worker", timestamp).run();

  for (const orgId of [TEST_ORG_A, TEST_ORG_B]) {
    await db.prepare(
      "INSERT OR REPLACE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)",
    ).bind(orgId, orgId, orgId, timestamp).run();
  }

  const users = [
    ["test-admin", "Test Admin", "test-admin@example.test"],
    ["test-member", "Test Member", "test-member@example.test"],
    ["test-user-b", "Test User B", "test-user-b@example.test"],
  ] as const;
  for (const [id, name, email] of users) {
    await db.prepare(
      "INSERT OR REPLACE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)",
    ).bind(id, name, email, timestamp, timestamp).run();
  }

  await setTestRole(db, TEST_ADMIN, "admin");
  await setTestRole(db, TEST_MEMBER, "member");
  await setTestRole(db, TEST_USER_B, "member");
  // The same user ID belongs to two companies with different roles.
  await setTestRole(db, { userId: TEST_ADMIN.userId, orgId: TEST_ORG_B }, "member");
}

export async function setTestRole(
  db: D1Database,
  identity: TestIdentity,
  role: string | null,
): Promise<void> {
  await db.prepare("DELETE FROM member WHERE organizationId = ? AND userId = ?")
    .bind(identity.orgId, identity.userId).run();
  if (role !== null) {
    await db.prepare(
      "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)",
    ).bind(`${identity.orgId}:${identity.userId}`, identity.orgId, identity.userId, role, Date.now()).run();
  }
}

export async function mintTestToken(
  identity: TestIdentity,
  options: { expiresIn?: number; audience?: string; includeCompany?: boolean } = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const claims: Record<string, unknown> = { scope: "mcp", azp: "test-mcp-client", client_id: "test-mcp-client" };
  if (options.includeCompany !== false) claims.orgId = identity.orgId;
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid, typ: "at+jwt" })
    .setIssuer(ISSUER)
    .setAudience(options.audience ?? `${ISSUER}/mcp`)
    .setSubject(identity.userId)
    .setIssuedAt(now)
    .setExpirationTime(now + (options.expiresIn ?? 300))
    .sign(keys.privateKey);
}
