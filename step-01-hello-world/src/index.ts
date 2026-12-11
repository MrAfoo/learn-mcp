import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

function createServer() {
  const server = new McpServer({ name: "learn-mcp-step-01", version: "0.1.0" });

  server.registerTool(
    "greet",
    {
      description: "Return a friendly greeting for a person by name.",
      inputSchema: z.object({
        name: z.string().trim().min(1, "Enter a non-blank name.").max(200)
          .describe("Name of the person to greet."),
      }),
      outputSchema: z.object({ greeting: z.string() }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    ({ name }) => {
      const greeting = `Hello, ${name}!`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      description: "Return the current date and time in the requested IANA timezone. Defaults to UTC.",
      inputSchema: z.object({
        timezone: z.string().trim().max(100)
          .regex(/^[A-Za-z]/, "Use an IANA timezone name such as UTC or Asia/Karachi.")
          .default("UTC")
          .describe("IANA timezone such as Asia/Karachi or America/New_York. Defaults to UTC."),
      }),
      outputSchema: z.object({
        timezone: z.string(),
        localTime: z.string(),
        utcTime: z.iso.datetime(),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    ({ timezone }) => {
      let formatter: Intl.DateTimeFormat;
      try {
        formatter = new Intl.DateTimeFormat("en-GB", {
          timeZone: timezone,
          dateStyle: "medium",
          timeStyle: "long",
        });
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        return {
          isError: true,
          content: [{
            type: "text",
            text: `Invalid IANA timezone ${JSON.stringify(timezone)}. Use a name such as UTC or Asia/Karachi.`,
          }],
        };
      }

      const now = new Date();
      const localTime = formatter.format(now);
      return {
        content: [{ type: "text", text: `${localTime} (${timezone})` }],
        structuredContent: { timezone, localTime, utcTime: now.toISOString() },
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
