import { env, exports } from "cloudflare:workers";
import { beforeAll, expect, test } from "vitest";
import { seedTestIdentity } from "./auth-test-identity";

beforeAll(async () => seedTestIdentity(env.AUTH_DB));

async function workerRequest(path: string, init?: RequestInit): Promise<Response> {
  return exports.default.fetch(`http://localhost${path}`, init);
}

test("OAuth authorization metadata is available at the issuer-path discovery URL", async () => {
  const response = await workerRequest("/.well-known/oauth-authorization-server/api/auth");
  expect(response.status).toBe(200);
  const metadata = await response.json() as {
    issuer?: string;
    registration_endpoint?: string;
    authorization_endpoint?: string;
  };
  expect(metadata.issuer).toBe("http://localhost:5173/api/auth");
  expect(metadata.registration_endpoint).toBe("http://localhost:5173/api/auth/oauth2/register");
  expect(metadata.authorization_endpoint).toContain("/api/auth/oauth2/authorize");
});

test.each([
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-protected-resource/mcp",
])("protected-resource metadata is available at %s", async (path) => {
  const response = await workerRequest(path);
  expect(response.status).toBe(200);
  const metadata = await response.json() as { resource?: string; authorization_servers?: string[] };
  expect(metadata.resource).toBe("http://localhost:5173/mcp");
  expect(metadata.authorization_servers).toContain("http://localhost:5173/api/auth");
});

test("root authorization-server discovery returns 404", async () => {
  const response = await workerRequest("/.well-known/oauth-authorization-server");
  expect(response.status).toBe(404);
});

test("root OpenID configuration returns 404", async () => {
  const response = await workerRequest("/.well-known/openid-configuration");
  expect(response.status).toBe(404);
});

test("dynamic client registration endpoint advertised in metadata returns a client ID", async () => {
  const metadataResponse = await workerRequest("/.well-known/oauth-authorization-server/api/auth");
  expect(metadataResponse.status).toBe(200);
  const metadata = await metadataResponse.json() as { registration_endpoint?: string };
  expect(metadata.registration_endpoint).toBeTruthy();
  const registrationUrl = new URL(metadata.registration_endpoint!);
  const registrationResponse = await workerRequest(`${registrationUrl.pathname}${registrationUrl.search}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:5173" },
    body: JSON.stringify({
      client_name: "MCP Inspector test",
      redirect_uris: ["https://inspector.example.test/oauth/callback"],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  expect(registrationResponse.status).toBe(201);
  const client = await registrationResponse.json() as { client_id?: string };
  expect(client.client_id).toBeTruthy();
});

test("anonymous registration stores a consent and an access token for the registered client", async () => {
  const registrationResponse = await workerRequest("/api/auth/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:5173" },
    body: JSON.stringify({
      client_name: "Anonymous persistence test",
      redirect_uris: ["https://inspector.example.test/oauth/callback"],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  expect(registrationResponse.status).toBe(201);
  const client = await registrationResponse.json() as { client_id?: string };
  expect(client.client_id).toBeTruthy();

  const consentId = crypto.randomUUID();
  const tokenId = crypto.randomUUID();
  const timestamp = Date.now();
  await env.AUTH_DB.prepare(
    "INSERT INTO oauthConsent (id, clientId, userId, scopes, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)",
  ).bind(consentId, client.client_id!, "test-admin", JSON.stringify(["mcp"]), timestamp, timestamp).run();
  await env.AUTH_DB.prepare(
    "INSERT INTO oauthAccessToken (id, token, clientId, userId, expiresAt, createdAt, scopes) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).bind(tokenId, `test-access-${tokenId}`, client.client_id!, "test-admin", timestamp + 60_000, timestamp, JSON.stringify(["mcp"])).run();

  const consent = await env.AUTH_DB.prepare("SELECT clientId FROM oauthConsent WHERE id = ?")
    .bind(consentId).first<{ clientId: string }>();
  const accessToken = await env.AUTH_DB.prepare("SELECT clientId FROM oauthAccessToken WHERE id = ?")
    .bind(tokenId).first<{ clientId: string }>();
  expect(consent?.clientId).toBe(client.client_id);
  expect(accessToken?.clientId).toBe(client.client_id);
});
