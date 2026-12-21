import { betterAuth } from "better-auth";
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { jwt, organization } from "better-auth/plugins";
import { env } from "cloudflare:workers";

const runtimeEnv = env as Env & { BETTER_AUTH_URL?: string; BETTER_AUTH_SECRET?: string };

// Vitest's Workers runtime does not load `.dev.vars`; production and local
// `cf dev` still provide BETTER_AUTH_URL through the environment.
const baseURL = runtimeEnv.BETTER_AUTH_URL ?? "http://localhost:5173";
const resource = `${baseURL}/mcp`;

export const auth = betterAuth({
  database: env.AUTH_DB,
  baseURL,
  trustedOrigins: [baseURL],
  secret: runtimeEnv.BETTER_AUTH_SECRET,
  emailAndPassword: { enabled: true },
  plugins: [
    jwt({
      jwt: {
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
      resource,
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
      defaultScopes: ["mcp"],
    } as never),
    cimd({
      metadataProfile: "mcp-2026-07-28",
      fetchClientMetadataResource: async (input: any) => fetch(input, { redirect: "error" }),
    }),
    organization({ creatorRole: "admin" }),
  ],
});
