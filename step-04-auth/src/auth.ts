import { betterAuth } from "better-auth";
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { jwt, organization } from "better-auth/plugins";
import { env } from "cloudflare:workers";
import { fetchClientMetadataResource } from './cimd-fetch';

const runtimeEnv = env as Env & { BETTER_AUTH_URL?: string; BETTER_AUTH_SECRET?: string };

// Vitest's Workers runtime does not load `.dev.vars`; production and local
// `cf dev` still provide BETTER_AUTH_URL through the environment.
const baseURL = runtimeEnv.BETTER_AUTH_URL ?? "http://localhost:5173";
const resource = `${baseURL}/mcp`;
const issuer = `${baseURL}/api/auth`;

/**
 * Provision the user's personal company with deterministic identifiers.
 * INSERT OR IGNORE makes repeated or concurrent lifecycle hooks idempotent.
 */
async function ensurePersonalOrganization(userId: string, userName: string): Promise<string> {
  const suffix = [...new TextEncoder().encode(userId)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  const organizationId = `personal-${suffix}`;
  const slug = `personal-${suffix}`;
  const now = Date.now();

  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare(
      "INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)",
    ).bind(organizationId, `${userName}'s Company`, slug, now),
    env.AUTH_DB.prepare(
      "INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'admin', ?)",
    ).bind(`personal-member-${suffix}`, organizationId, userId, now),
  ]);

  return organizationId;
}

export const auth = betterAuth({
  database: env.AUTH_DB,
  baseURL,
  trustedOrigins: [baseURL],
  secret: runtimeEnv.BETTER_AUTH_SECRET,
  emailAndPassword: { enabled: true },
  databaseHooks: {
    // The user hook handles sign-up. The session hook also covers an existing
    // account whose first sign-in predates this provisioning logic.
    user: {
      create: {
        after: async (user) => {
          await ensurePersonalOrganization(user.id, user.name);
        },
      },
    },
    session: {
      create: {
        before: async (session) => {
          const organizationId = await ensurePersonalOrganization(session.userId, "Personal");
          return { data: { ...session, activeOrganizationId: session.activeOrganizationId ?? organizationId } };
        },
      },
    },
  },
  plugins: [
    jwt({
      jwt: {
        issuer,
        disabledPaths: ["/token"],
        disableSettingJwtHeader: true,
        // Bind the company selected for this signed-in session into the JWT.
        // Request handlers still re-check membership and role in D1 on every call.
        definePayload: async (principal: {
          user: { id: string };
          session: { activeOrganizationId?: string | null };
        }) => ({
          sub: principal.user.id,
          orgId: principal.session.activeOrganizationId,
        }),
      } as never,
    } as never),
    mcp({
      loginPage: "/sign-in",
      consentPage: "/consent",
      jwt: { issuer },
      resource,
      resources: [{ identifier: resource, name: "Stockroom MCP" }],
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
      defaultScopes: ["mcp"],
      postLogin: {
        page: '/consent',
        shouldRedirect: async () => false,
        consentReferenceId: async ({ user, session }: { user: { id: string }; session: { activeOrganizationId?: string | null } }) => {
          const orgId = session.activeOrganizationId;
          if (!orgId) throw new Error('Session has no active company');
          const member = await env.AUTH_DB.prepare(
            'SELECT id FROM member WHERE organizationId = ? AND userId = ?',
          ).bind(orgId, user.id).first();
          if (!member) throw new Error('Active company membership is required');
          return orgId;
        },
      },
      customAccessTokenClaims: async ({ user, referenceId }: { user?: { id: string } | null; referenceId?: string }) => {
        if (!user || !referenceId) throw new Error('User and company are required for Stockroom tokens');
        const member = await env.AUTH_DB.prepare(
          'SELECT id FROM member WHERE organizationId = ? AND userId = ?',
        ).bind(referenceId, user.id).first();
        if (!member) throw new Error('Company membership is required');
        return { orgId: referenceId };
      },
    } as never),
    cimd({
      metadataProfile: "mcp-2026-07-28",
      fetchClientMetadataResource,
    }),
    organization({ creatorRole: "admin" }),
  ],
});


