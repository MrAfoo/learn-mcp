import { env } from "cloudflare:workers";
import { beforeAll, expect, test } from "vitest";
import { auth } from "../src/auth";
import { seedTestIdentity } from "./auth-test-identity";

beforeAll(async () => seedTestIdentity(env.AUTH_DB));

test("new sign-up creates one personal admin company and activates it", async () => {
  const email = `personal-${crypto.randomUUID()}@example.test`;
  const result = await auth.api.signUpEmail({
    body: { name: "New Learner", email, password: "test-password-1234" },
    headers: new Headers({ origin: "http://localhost:5173" }),
  });
  expect(result.user.email).toBe(email);

  const user = await env.AUTH_DB.prepare("SELECT id FROM user WHERE email = ?")
    .bind(email).first<{ id: string }>();
  expect(user).not.toBeNull();

  const organizations = await env.AUTH_DB.prepare(
    "SELECT organization.id, organization.name, organization.slug FROM organization JOIN member ON member.organizationId = organization.id WHERE member.userId = ?",
  ).bind(user!.id).all<{ id: string; name: string; slug: string }>();
  expect(organizations.results).toHaveLength(1);

  const members = await env.AUTH_DB.prepare(
    "SELECT organizationId, userId, role FROM member WHERE userId = ?",
  ).bind(user!.id).all<{ organizationId: string; userId: string; role: string }>();
  expect(members.results).toHaveLength(1);
  expect(members.results[0]).toMatchObject({ organizationId: organizations.results[0].id, userId: user!.id, role: "admin" });

  const sessions = await env.AUTH_DB.prepare(
    "SELECT activeOrganizationId FROM session WHERE userId = ? ORDER BY createdAt DESC LIMIT 1",
  ).bind(user!.id).first<{ activeOrganizationId: string | null }>();
  expect(sessions?.activeOrganizationId).toBe(organizations.results[0].id);

  // A second sign-in runs the session hook again; provisioning stays idempotent.
  await auth.api.signInEmail({
    body: { email, password: "test-password-1234" },
    headers: new Headers({ origin: "http://localhost:5173" }),
  });
  const organizationCount = await env.AUTH_DB.prepare(
    "SELECT COUNT(*) AS count FROM organization JOIN member ON member.organizationId = organization.id WHERE member.userId = ?",
  ).bind(user!.id).first<{ count: number }>();
  const memberCount = await env.AUTH_DB.prepare(
    "SELECT COUNT(*) AS count FROM member WHERE userId = ?",
  ).bind(user!.id).first<{ count: number }>();
  expect(organizationCount?.count).toBe(1);
  expect(memberCount?.count).toBe(1);
});