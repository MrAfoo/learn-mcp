import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export function registerBadCreateNoteTool(server: McpServer) {
  server.registerTool(
    "save",
    {
      inputSchema: z.object({
        data: z.any().optional(),
      }),
    },
    async () => ({
      content: [{ type: "text", text: "Saved" }],
    }),
  );
}
