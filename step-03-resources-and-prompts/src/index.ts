import { env } from "cloudflare:workers";
import {
  McpServer,
  ResourceNotFoundError,
  ResourceTemplate,
} from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

const NOTE_KEY_PREFIX = "note:";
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

function noteKey(id: string): string {
  return `${NOTE_KEY_PREFIX}${id}`;
}

async function getStoredNote(id: string): Promise<Note | null> {
  const stored = await env.NOTES.get<unknown>(noteKey(id), "json");
  if (stored === null) return null;
  return noteSchema.parse(stored);
}

async function listStoredNotes(): Promise<Note[]> {
  const keys: string[] = [];
  let cursor: string | undefined;

  do {
    const page = await env.NOTES.list({ prefix: NOTE_KEY_PREFIX, cursor });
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

function createServer() {
  const server = new McpServer({ name: "learn-mcp-step-03", version: "0.1.0" });

  const noteResources = new ResourceTemplate("note://{id}", {
    list: async () => {
      const notes = await listStoredNotes();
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

      const note = await getStoredNote(parsedId.data);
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
      const storedNotes = await listStoredNotes();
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
      const note = await getStoredNote(noteId);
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
      const note: Note = {
        id: crypto.randomUUID(),
        title,
        body,
        tags: [...new Set(tags)],
        createdAt: new Date().toISOString(),
      };

      await env.NOTES.put(noteKey(note.id), JSON.stringify(note));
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
      const note = await getStoredNote(noteId);
      if (!note) return noteNotFound(noteId);

      await env.NOTES.delete(noteKey(noteId));
      handleMcp.notify.resourcesChanged();

      return {
        content: [{ type: "text", text: `Deleted note ${noteId}.` }],
        structuredContent: { noteId, deleted: true },
      };
    },
  );

  return server;
}

// The handler is reusable. Its factory gives each request its own server.
const handleMcp = createMcpHandler(createServer, { route: "/mcp" });

export default {
  fetch(request, env, ctx) {
    return handleMcp(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
