import { env } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import type { JWTPayload } from "jose";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { auth } from "./auth";
import { authPage } from "./auth-pages";
import { registerSalesTools } from "./sales-tools";

type Principal = { userId: string; orgId: string; currentRole: () => Promise<string | null> };

function denied(message: string, status = 403) {
  return { isError: true, content: [{ type: "text" as const, text: `HTTP ${status}: ${message}` }] };
}

function createServer(principal: Principal) {
  const server = new McpServer({ name: "learn-mcp-step-06", version: "0.1.0" });

  server.registerTool(
    "list_company_members",
    {
      title: "List Company Members",
      description: "List members of the company in the verified access token. Admins only.",
      inputSchema: z.object({}),
      outputSchema: z.object({ members: z.array(z.object({ userId: z.string(), name: z.string(), email: z.string(), role: z.string() })) }),
      annotations: { title: "List Company Members", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async () => {
      const role = await principal.currentRole();
      if (!role) return denied("Company membership is required.");
      if (role !== "admin") return denied("Only company admins can list members.");
      const result = await env.AUTH_DB.prepare(
        "SELECT member.userId AS userId, user.name AS name, user.email AS email, member.role AS role FROM member JOIN user ON user.id = member.userId WHERE member.organizationId = ? ORDER BY user.name",
      ).bind(principal.orgId).all<{ userId: string; name: string; email: string; role: string }>();
      return { content: [{ type: "text", text: JSON.stringify(result.results) }], structuredContent: { members: result.results } };
    },
  );

  registerSalesTools(server, principal);

  return server;
}

// Each authorized HTTP request receives a fresh server bound to its verified principal.
const handleMcp = createMcpHandler((ctx) => {
  const claims = ctx.authInfo?.extra?.claims as (JWTPayload & { orgId?: string }) | undefined;
  const userId = claims?.sub;
  const orgId = claims?.orgId;
  if (!userId || !orgId) throw new Error("Verified token is missing sub or orgId.");
  const principal: Principal = {
    userId,
    orgId,
    currentRole: async () => {
      const row = await env.AUTH_DB.prepare(
        "SELECT role FROM member WHERE organizationId = ? AND userId = ? LIMIT 1",
      ).bind(orgId, userId).first<{ role: string }>();
      return row?.role ?? null;
    },
  };
  return createServer(principal);
}, { route: "/mcp" });

const protectedMcp = requireMcpAuth(auth, async (request, claims) => {
  if (typeof claims.sub !== "string" || typeof claims.orgId !== "string" || claims.orgId.length === 0) {
    const resourceMetadata = `${new URL(request.url).origin}/.well-known/oauth-protected-resource`;
    return new Response(JSON.stringify({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Access token is missing required company claim orgId." },
      id: null,
    }), {
      status: 401,
      headers: {
        "content-type": "application/json",
        "www-authenticate": `Bearer resource_metadata="${resourceMetadata}"`,
      },
    });
  }

  const authInfo = {
    token: request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "",
    clientId: typeof claims.azp === "string" ? claims.azp : "mcp-client",
    scopes: Array.isArray(claims.scope) ? claims.scope as string[] : typeof claims.scope === "string" ? claims.scope.split(" ") : [],
    expiresAt: claims.exp,
    resource: new URL(`${new URL(request.url).origin}/mcp`),
    resourceMetadataUrl: `${new URL(request.url).origin}/.well-known/oauth-protected-resource`,
    extra: { claims },
  };
  return handleMcp.fetch(request, { authInfo });
}, {
  issuer: `${runtimeBaseUrl()}/api/auth`,
  resource: `${new URL(runtimeBaseUrl()).origin}/mcp`,
});

function runtimeBaseUrl(): string {
  const configured = (env as Env & { BETTER_AUTH_URL?: string }).BETTER_AUTH_URL;
  return configured ?? "http://localhost:5173";
}

export default {
  fetch(request, env, ctx) {
    const url = new URL(request.url);
    const pathname = url.pathname;
    // Serve both protected-resource discovery paths without changing the
    // authorization server's issuer-path discovery routes.
    if (request.method === "GET") {
      const aliases: Record<string, string> = {
        "/.well-known/oauth-protected-resource/mcp": "/.well-known/oauth-protected-resource",
      };
      const target = aliases[pathname];
      if (target) {
        url.pathname = target;
        return auth.handler(new Request(url, request));
      }
    }
    if (request.method === "GET" && pathname === "/sign-in") return authPage("login");
    if (request.method === "GET" && pathname === "/consent") return authPage("consent");
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/oauth-authorization-server/") || pathname.startsWith("/.well-known/openid-configuration/") || pathname === "/.well-known/oauth-protected-resource" || pathname === "/jwks") return auth.handler(request);
    if (pathname !== "/mcp") return new Response("Not found", { status: 404 });
    return protectedMcp(request);
  },
} satisfies ExportedHandler<Env>;
