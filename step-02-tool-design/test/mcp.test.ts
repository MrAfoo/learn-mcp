import { exports } from "cloudflare:workers";
import { expect, test } from "vitest";

test("returns the right greeting for each of 20 concurrent requests", async () => {
  const protocolVersion = "2026-07-28";
  const names = Array.from({ length: 20 }, (_, index) => `Guest ${index + 1}`);

  await Promise.all(
    names.map(async (name) => {
      const response = await exports.default.fetch("http://localhost/mcp", {
        method: "POST",
        headers: {
          host: "localhost",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": protocolVersion,
          "mcp-method": "tools/call",
          "mcp-name": "greet",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1, // Independent requests can reuse a JSON-RPC ID.
          method: "tools/call",
          params: {
            name: "greet",
            arguments: { name },
            _meta: {
              "io.modelcontextprotocol/protocolVersion": protocolVersion,
              "io.modelcontextprotocol/clientInfo": { name: "step-02-test", version: "0.1.0" },
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        }),
      });

      const greeting = `Hello, ${name}!`;
      expect(response.status).toBe(200);
      expect(response.headers.has("mcp-session-id")).toBe(false);
      expect(await response.json()).toMatchObject({
        jsonrpc: "2.0",
        id: 1,
        result: {
          content: [{ type: "text", text: greeting }],
          structuredContent: { greeting },
        },
      });
    }),
  );
});
