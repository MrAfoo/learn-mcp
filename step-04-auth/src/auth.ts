import { betterAuth } from "better-auth";
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { jwt, organization } from "better-auth/plugins";
import { env } from "cloudflare:workers";

const runtimeEnv = env as Env & { BETTER_AUTH_URL?: string; BETTER_AUTH_SECRET?: string };

const resource = "https://learn-mcp-step-04.affen-dev.workers.dev/mcp";

export const auth = betterAuth({
  database: env.AUTH_DB,
  baseURL: runtimeEnv.BETTER_AUTH_URL ?? "https://learn-mcp-step-04.affen-dev.workers.dev",
  secret: runtimeEnv.BETTER_AUTH_SECRET,
  emailAndPassword: { enabled: true },
  plugins: [
    jwt({
      jwt: {
        disabledPaths: ["/token"],
        disableSettingJwtHeader: true,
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
