import { env } from "cloudflare:workers";
import { beforeAll, expect, test } from "vitest";
import {
  mintTestToken,
  seedTestIdentity,
  setTestRole,
  TEST_ADMIN,
  TEST_MEMBER,
  TEST_USER_B,
} from "./auth-test-identity";
import { callTool, postMcp } from "./mcp-harness";

beforeAll(async () => seedTestIdentity(env.AUTH_DB));

test("/mcp rejects a request with no token and advertises protected-resource metadata", async () => {
  const response = await postMcp();
  expect(response.status).toBe(401);
  expect(response.headers.get("www-authenticate")).toContain("/.well-known/oauth-protected-resource");
});

test("/mcp rejects an invalid token", async () => {
  const response = await postMcp("not-a-jwt");
  expect(response.status).toBe(401);
  expect(response.headers.get("www-authenticate")).toContain("/.well-known/oauth-protected-resource");
});

test("/mcp rejects an expired token", async () => {
  const response = await postMcp(await mintTestToken(TEST_ADMIN, { expiresIn: -60 }));
  expect(response.status).toBe(401);
  expect(response.headers.get("www-authenticate")).toContain("/.well-known/oauth-protected-resource");
});

test("/mcp rejects a token with the old root issuer", async () => {
  const token = await mintTestToken(TEST_ADMIN, { issuer: "http://localhost:5173/" });
  const response = await postMcp(token);
  expect(response.status).toBe(401);
});

test("/mcp accepts a token with the configured authorization-server issuer", async () => {
  const response = await postMcp(await mintTestToken(TEST_ADMIN));
  expect(response.status).toBe(200);
});

test("/mcp rejects a token for another audience", async () => {
  const response = await postMcp(await mintTestToken(TEST_ADMIN, { audience: "https://other.example/mcp" }));
  expect(response.status).toBe(401);
  expect(response.headers.get("www-authenticate")).toContain("/.well-known/oauth-protected-resource");
});

test("/mcp rejects a verified token with no company claim", async () => {
  const token = await mintTestToken(TEST_ADMIN, { includeCompany: false });
  const response = await postMcp(token);
  expect(response.status).toBe(401);
  expect(response.headers.get("www-authenticate")).toContain("/.well-known/oauth-protected-resource");
  expect(await response.text()).toContain("missing required company claim");
});

test("members get a 403-style admin-tool error, and admins receive the member list from D1", async () => {
  const memberResult = await callTool("list_company_members", {}, TEST_MEMBER);
  expect(memberResult.result.isError).toBe(true);
  expect(memberResult.result.content[0]?.text).toContain("403");

  const adminResult = await callTool("list_company_members", {}, TEST_ADMIN);
  expect(adminResult.result.isError).toBeUndefined();
  const members = adminResult.result.structuredContent?.members as Array<{ userId: string; role: string }>;
  expect(members).toContainEqual(expect.objectContaining({ userId: TEST_MEMBER.userId, role: "member" }));
});

test("membership removal and role demotion take effect on the next call", async () => {
  await setTestRole(env.AUTH_DB, TEST_USER_B, null);
  const removedCall = await callTool("list_company_members", {}, TEST_USER_B);
  expect(removedCall.result.isError).toBe(true);
  expect(removedCall.result.content[0]?.text).toContain("Company membership is required");
  await setTestRole(env.AUTH_DB, TEST_USER_B, "member");

  await setTestRole(env.AUTH_DB, TEST_MEMBER, "admin");
  const beforeDemotion = await callTool("list_company_members", {}, TEST_MEMBER);
  expect(beforeDemotion.result.isError).toBeUndefined();
  await setTestRole(env.AUTH_DB, TEST_MEMBER, "member");
  const afterDemotion = await callTool("list_company_members", {}, TEST_MEMBER);
  expect(afterDemotion.result.isError).toBe(true);
  expect(afterDemotion.result.content[0]?.text).toContain("Only company admins");
});
