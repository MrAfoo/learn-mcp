import { env } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import type { JWTPayload } from "jose";
import {
  McpServer,
  ResourceNotFoundError,
  ResourceTemplate,
} from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { auth } from "./auth";

const signInPage = () => new Response('<!doctype html><html><body><h1>Sign in to Stockroom</h1><form method="post" action="/api/auth/sign-in/email"><input name="email" type="email" required><input name="password" type="password" required><button type="submit">Sign in</button></form><h2>Create an account</h2><form method="post" action="/api/auth/sign-up/email"><input name="name" required><input name="email" type="email" required><input name="password" type="password" required><button type="submit">Sign up</button></form></body></html>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
const consentPage = () => new Response('<!doctype html><html><body><h1>Approve access</h1><p>Approve this connector for your Stockroom account.</p><form method="post" action="/api/auth/oauth2/consent"><button type="submit">Approve</button></form></body></html>', { headers: { 'content-type': 'text/html; charset=utf-8' } });

const NOTE_KEY_PREFIX = "note:";
type Principal = { userId: string; orgId: string; currentRole: () => Promise<string | null> };

function notePrefix(principal: Principal): string {
  return `org:${principal.orgId}:user:${principal.userId}:${NOTE_KEY_PREFIX}`;
}
function noteKey(principal: Principal, id: string): string {
  return `${notePrefix(principal)}${id}`;
}
function denied(message: string, status = 403) {
  return { isError: true, content: [{ type: "text" as const, text: `HTTP ${status}: ${message}` }] };
}
const NOTE_TAGS = ["general", "sales", "support", "follow-up"] as const;

const noteTagSchema = z.enum(NOTE_TAGS);
const optionalNoteTagSchema = z.preprocess(
  (value) => {
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    return trimmed === "" ? undefined : trimmed;
  },
  noteTagSchema.optional(),
);
const noteSchema = z.object({
  id: z.uuid(),
  title: z.string().min(1).max(200),
  body: z.string().min(1).max(10_000),
  tags: z.array(noteTagSchema).max(5),
  createdAt: z.iso.datetime(),
});
const noteSummarySchema = noteSchema.omit({ body: true });

type Note = z.infer<typeof noteSchema>;

async function getStoredNote(principal: Principal, id: string): Promise<Note | null> {
  const stored = await env.NOTES.get<unknown>(noteKey(principal, id), "json");
  if (stored === null) return null;
  return noteSchema.parse(stored);
}

async function listStoredNotes(principal: Principal): Promise<Note[]> {
  const keys: string[] = [];
  let cursor: string | undefined;

  do {
    const page = await env.NOTES.list({ prefix: notePrefix(principal), cursor });
    keys.push(...page.keys.map((key) => key.name));
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);

  const notes = await Promise.all(
    keys.map(async (key) => {
      const stored = await env.NOTES.get<unknown>(key, "json");
      return stored === null ? null : noteSchema.parse(stored);
    }),
  );

  return notes.filter((note): note is Note => note !== null);
}

function noteNotFound(noteId: string) {
  return {
    isError: true,
    content: [{
      type: "text" as const,
      text: `Note ${noteId} not found. Use list_notes to find a valid note ID.`,
    }],
  };
}

function createServer(principal: Principal) {
  const server = new McpServer({ name: "learn-mcp-step-04", version: "0.1.0" });

  const noteResources = new ResourceTemplate("note://{id}", {
    list: async () => {
      if (!await principal.currentRole()) return { resources: [] };
      const notes = await listStoredNotes(principal);
      return {
        resources: notes.map((note) => ({
          uri: `note://${note.id}`,
          name: note.title,
          title: note.title,
          description: note.tags.length > 0
            ? `Note tagged ${note.tags.join(", ")}; created ${note.createdAt}.`
            : `Note with no tags; created ${note.createdAt}.`,
          mimeType: "text/plain",
        })),
      };
    },
  });

  server.registerResource(
    "note",
    noteResources,
    {
      title: "Note",
      description: "Read a saved note's text by its note://{id} URI.",
      mimeType: "text/plain",
    },
    async (uri, { id }) => {
      const noteId = typeof id === "string" ? id : id?.[0];
      const parsedId = z.uuid().safeParse(noteId);
      if (!parsedId.success) {
        throw new ResourceNotFoundError(uri.href);
      }

      if (!await principal.currentRole()) throw new ResourceNotFoundError(uri.href);
      const note = await getStoredNote(principal, parsedId.data);
      if (!note) {
        throw new ResourceNotFoundError(uri.href);
      }

      return {
        contents: [{
          uri: uri.href,
          mimeType: "text/plain",
          text: note.body,
        }],
      };
    },
  );

  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize Notes",
      description:
        "Summarize saved notes, optionally filtered to one tag. Uses the notes tools and resources to read the notes first.",
      argsSchema: z.object({
        tag: optionalNoteTagSchema.describe(
          "Optional tag to summarize: general, sales, support or follow-up. Empty or whitespace is treated as no tag.",
        ),
      }),
    },
    ({ tag }) => ({
      description: tag
        ? `Summarize notes tagged ${tag}`
        : "Summarize all saved notes",
      messages: [{
        role: "user" as const,
        content: {
          type: "text" as const,
          text: tag
            ? [
                `Summarize my notes tagged "${tag}".`,
                `Use the list_notes tool with tag "${tag}" to find matching notes, then read each note's full text with the get_note tool or its note://{id} resource.`,
                "Base the summary only on the notes you retrieve, and say clearly if no notes match that tag.",
              ].join(" ")
            : [
                "Summarize all of my saved notes.",
                "Use the list_notes tool to find them, then read each note's full text with the get_note tool or its note://{id} resource.",
                "Group related notes by theme or tag, mention note titles or IDs where useful, and base the summary only on the notes you retrieve.",
                "Say clearly if there are no notes.",
              ].join(" "),
        },
      }],
    }),
  );

  server.registerTool(
    "list_notes",
    {
      title: "List Notes",
      description:
        "Return note summaries without bodies, newest first by default. Supports filtering by tag and limiting the result count. Use get_note when the full note body is needed.",
      inputSchema: z.object({
        tag: optionalNoteTagSchema.describe(
          "Return only notes carrying this tag. Empty or whitespace returns all notes.",
        ),
        sort: z.enum(["newest", "oldest"]).default("newest")
          .describe("Order notes by creation time. Defaults to newest."),
        limit: z.number().int().min(1).max(50).default(20)
          .describe("Maximum notes to return. Defaults to 20; hard cap is 50."),
      }),
      outputSchema: z.object({ notes: z.array(noteSummarySchema) }),
      annotations: {
        title: "List Notes",
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ tag, sort, limit }) => {
      if (!await principal.currentRole()) return denied("Company membership is required.");
      const storedNotes = await listStoredNotes(principal);
      const matchingNotes = tag
        ? storedNotes.filter((note) => note.tags.includes(tag))
        : storedNotes;

      matchingNotes.sort((left, right) => {
        const comparison = left.createdAt.localeCompare(right.createdAt);
        return sort === "oldest" ? comparison : -comparison;
      });

      const notes = matchingNotes.slice(0, limit).map((note) => ({
        id: note.id,
        title: note.title,
        tags: note.tags,
        createdAt: note.createdAt,
      }));
      const text = notes.length === 0 ? "No notes found." : JSON.stringify(notes, null, 2);

      return {
        content: [{ type: "text", text }],
        structuredContent: { notes },
      };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Get Note",
      description:
        "Return one note's full title, body, tags and creation time by ID. Note IDs come from list_notes or create_note.",
      inputSchema: z.object({
        noteId: z.uuid().describe("ID of the note to retrieve."),
      }),
      outputSchema: noteSchema,
      annotations: {
        title: "Get Note",
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ noteId }) => {
      if (!await principal.currentRole()) return denied("Company membership is required.");
      const note = await getStoredNote(principal, noteId);
      if (!note) return noteNotFound(noteId);

      return {
        content: [{ type: "text", text: JSON.stringify(note, null, 2) }],
        structuredContent: note,
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Create Note",
      description:
        "Create and persist a note in Workers KV. Returns the generated note ID, title, body, tags and creation time for later retrieval or deletion.",
      inputSchema: z.object({
        title: z.string().trim().min(1, "Enter a non-blank title.").max(200)
          .describe("Short note title, up to 200 characters."),
        body: z.string().trim().min(1, "Enter non-blank note text.").max(10_000)
          .describe("Note text, up to 10,000 characters."),
        tags: z.array(noteTagSchema).max(5).default([])
          .describe("Optional labels for filtering. Duplicates are removed; max 5 tags."),
      }),
      outputSchema: noteSchema,
      annotations: {
        title: "Create Note",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ title, body, tags }) => {
      if (!await principal.currentRole()) return denied("Company membership is required.");
      const note: Note = {
        id: crypto.randomUUID(),
        title,
        body,
        tags: [...new Set(tags)],
        createdAt: new Date().toISOString(),
      };

      await env.NOTES.put(noteKey(principal, note.id), JSON.stringify(note));
      handleMcp.notify.resourcesChanged();

      return {
        content: [{ type: "text", text: `Created note ${note.id}: ${note.title}` }],
        structuredContent: note,
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete Note",
      description:
        "Permanently remove one note by ID. Returns the deleted note ID. Deletion is irreversible.",
      inputSchema: z.object({
        noteId: z.uuid().describe("ID of the note to delete."),
      }),
      outputSchema: z.object({ noteId: z.uuid(), deleted: z.boolean() }),
      annotations: {
        title: "Delete Note",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ noteId }) => {
      if (!await principal.currentRole()) return denied("Company membership is required.");
      const note = await getStoredNote(principal, noteId);
      if (!note) return noteNotFound(noteId);

      await env.NOTES.delete(noteKey(principal, noteId));
      handleMcp.notify.resourcesChanged();

      return {
        content: [{ type: "text", text: `Deleted note ${noteId}.` }],
        structuredContent: { noteId, deleted: true },
      };
    },
  );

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
    if (request.method === "GET" && pathname === "/sign-in") return signInPage();
    if (request.method === "GET" && pathname === "/consent") return consentPage();
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/oauth-authorization-server/") || pathname.startsWith("/.well-known/openid-configuration/") || pathname === "/.well-known/oauth-protected-resource" || pathname === "/jwks") return auth.handler(request);
    if (pathname !== "/mcp") return new Response("Not found", { status: 404 });
    return protectedMcp(request);
  },
} satisfies ExportedHandler<Env>;

