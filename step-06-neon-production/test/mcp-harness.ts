import { exports } from "cloudflare:workers";
import { expect } from "vitest";
import { mintTestToken, TEST_ADMIN, type TestIdentity } from "./auth-test-identity";

export const PROTOCOL_VERSION = "2026-07-28";
let nextRequestId = 1;

export type RpcError = {
  code: number;
  message: string;
  data?: unknown;
};

export type RpcResponse<T> = {
  jsonrpc: "2.0";
  id: number;
  result?: T;
  error?: RpcError;
};

export type ToolCallResult = {
  content: Array<{ type: string; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

export type ToolCallResponse = {
  jsonrpc: "2.0";
  id: number;
  result: ToolCallResult;
};

export async function postMcp(token?: string): Promise<Response> {
  const headers = new Headers({
    host: "localhost",
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": PROTOCOL_VERSION,
    "mcp-method": "tools/list",
  });
  if (token !== undefined) headers.set("authorization", `Bearer ${token}`);
  return exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 999,
      method: "tools/list",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientInfo": { name: "step-06-test", version: "0.1.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
}

export async function callRpc<T>(
  method: string,
  params: Record<string, unknown>,
  mcpName?: string,
  identity: TestIdentity = TEST_ADMIN,
): Promise<RpcResponse<T>> {
  const id = nextRequestId++;
  const headers: Record<string, string> = {
    host: "localhost",
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": PROTOCOL_VERSION,
    "mcp-method": method,
    authorization: `Bearer ${await mintTestToken(identity)}`,
  };
  if (mcpName !== undefined) headers["mcp-name"] = mcpName;

  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientInfo": { name: "step-06-test", version: "0.1.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });

  expect(response.status).toBe(200);
  expect(response.headers.has("mcp-session-id")).toBe(false);
  return await response.json() as RpcResponse<T>;
}

export async function callTool(
  name: string,
  args: Record<string, unknown>,
  identity: TestIdentity = TEST_ADMIN,
): Promise<ToolCallResponse> {
  const response = await callRpc<ToolCallResult>(
    "tools/call",
    { name, arguments: args },
    name,
    identity,
  );

  if (!response.result) {
    throw new Error(`Tool ${name} failed: ${JSON.stringify(response.error)}`);
  }

  return {
    jsonrpc: response.jsonrpc,
    id: response.id,
    result: response.result,
  };
}
