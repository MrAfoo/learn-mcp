import { env, exports } from "cloudflare:workers";
import { beforeAll, expect, test } from "vitest";
import {
  mintTestToken,
  seedTestIdentity,
  setTestRole,
  TEST_ADMIN,
  TEST_MEMBER,
  TEST_ORG_A,
  TEST_ORG_B,
  TEST_USER_B,
  type TestIdentity,
} from "./auth-test-identity";

beforeAll(async () => seedTestIdentity(env.AUTH_DB));

const PROTOCOL_VERSION = "2026-07-28";
let nextRequestId = 1;

type Note = {
  id: string;
  title: string;
  body: string;
  tags: string[];
  createdAt: string;
};

type NoteSummary = Omit<Note, "body">;

type RpcError = {
  code: number;
  message: string;
  data?: unknown;
};

type RpcResponse<T> = {
  jsonrpc: "2.0";
  id: number;
  result?: T;
  error?: RpcError;
};

type ToolCallResult = {
  content: Array<{ type: string; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

type ToolCallResponse = {
  jsonrpc: "2.0";
  id: number;
  result: ToolCallResult;
};

type ResourceSummary = {
  uri: string;
  name: string;
  title?: string;
  description?: string;
  mimeType?: string;
};

type PromptSummary = {
  name: string;
  title?: string;
  description?: string;
  arguments?: Array<{
    name: string;
    description?: string;
    required?: boolean;
  }>;
};

type PromptGetResult = {
  description?: string;
  messages: Array<{
    role: string;
    content: {
      type: string;
      text?: string;
    };
  }>;
};

async function postMcp(token?: string): Promise<Response> {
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
          "io.modelcontextprotocol/clientInfo": { name: "step-04-test", version: "0.1.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
}

async function callRpc<T>(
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
          "io.modelcontextprotocol/clientInfo": { name: "step-04-test", version: "0.1.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });

  expect(response.status).toBe(200);
  expect(response.headers.has("mcp-session-id")).toBe(false);
  return await response.json() as RpcResponse<T>;
}

async function callTool(
  name: string,
  args: Record<string, unknown>,
  identity: TestIdentity = TEST_ADMIN,
): Promise<ToolCallResponse> {
  const response = await callRpc<ToolCallResult>("tools/call", {
    name,
    arguments: args,
  }, name, identity);

  if (!response.result) {
    throw new Error(`Tool ${name} failed: ${JSON.stringify(response.error)}`);
  }

  return {
    jsonrpc: response.jsonrpc,
    id: response.id,
    result: response.result,
  };
}

async function createNote(
  overrides: Partial<Pick<Note, "title" | "body" | "tags">> = {},
  identity: TestIdentity = TEST_ADMIN,
): Promise<Note> {
  const response = await callTool("create_note", {
    title: overrides.title ?? `Test note ${crypto.randomUUID()}`,
    body: overrides.body ?? "A note created by the test suite.",
    tags: overrides.tags ?? ["general"],
  }, identity);

  expect(response.result.isError).toBeUndefined();
  return response.result.structuredContent as unknown as Note;
}

test("create_note persists a note in the NOTES KV namespace", async () => {
  const title = `Create ${crypto.randomUUID()}`;
  const response = await callTool("create_note", {
    title,
    body: "Follow up with the distributor before Friday.",
    tags: ["sales", "sales", "follow-up"],
  });

  expect(response.result.isError).toBeUndefined();
  const note = response.result.structuredContent as unknown as Note;
  expect(note).toMatchObject({
    title,
    body: "Follow up with the distributor before Friday.",
    tags: ["sales", "follow-up"],
  });
  expect(note.id).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  );
  expect(Number.isNaN(Date.parse(note.createdAt))).toBe(false);

  const stored = await env.NOTES.get<Note>(`org:${TEST_ADMIN.orgId}:user:${TEST_ADMIN.userId}:note:${note.id}`, "json");
  expect(stored).toEqual(note);
});

test("get_note returns the full note by ID", async () => {
  const created = await createNote({
    title: `Get ${crypto.randomUUID()}`,
    body: "This is the full note body.",
  });

  const response = await callTool("get_note", { noteId: created.id });

  expect(response.result.isError).toBeUndefined();
  expect(response.result.structuredContent).toEqual(created);
  expect(response.result.content[0]?.text).toContain("This is the full note body.");
});

test("list_notes returns summaries filtered by tag", async () => {
  const first = await createNote({
    title: `List A ${crypto.randomUUID()}`,
    tags: ["support"],
  });
  const second = await createNote({
    title: `List B ${crypto.randomUUID()}`,
    tags: ["support", "follow-up"],
  });

  const response = await callTool("list_notes", { tag: "support", limit: 50 });

  expect(response.result.isError).toBeUndefined();
  const notes = response.result.structuredContent?.notes as unknown as NoteSummary[];
  const ids = notes.map((note) => note.id);
  expect(ids).toContain(first.id);
  expect(ids).toContain(second.id);

  const listed = notes.find((note) => note.id === second.id);
  expect(listed).toMatchObject({
    title: second.title,
    tags: second.tags,
    createdAt: second.createdAt,
  });
  expect(listed).not.toHaveProperty("body");
});

test("list_notes treats blank tags as no filter", async () => {
  const tagged = await createNote({
    title: `Blank tagged ${crypto.randomUUID()}`,
    tags: ["sales"],
  });
  const untagged = await createNote({
    title: `Blank untagged ${crypto.randomUUID()}`,
    tags: [],
  });

  const unfiltered = await callTool("list_notes", { limit: 50 });
  expect(unfiltered.result.isError).toBeUndefined();
  const expectedIds = (unfiltered.result.structuredContent?.notes as unknown as NoteSummary[])
    .map((note) => note.id);

  for (const blankTag of ["", "   "]) {
    const response = await callTool("list_notes", { tag: blankTag, limit: 50 });
    expect(response.result.isError).toBeUndefined();
    const notes = response.result.structuredContent?.notes as unknown as NoteSummary[];
    const ids = notes.map((note) => note.id);
    expect(new Set(ids)).toEqual(new Set(expectedIds));
    expect(ids).toContain(tagged.id);
    expect(ids).toContain(untagged.id);
  }
});

test("list_notes rejects an invalid tag", async () => {
  const response = await callTool("list_notes", { tag: "foo" });

  expect(response.result.isError).toBe(true);
  const text = response.result.content[0]?.text;
  expect(text).toContain("list_notes");
  expect(text).toContain("general");
});

test("delete_note removes the note", async () => {
  const created = await createNote({ title: `Delete ${crypto.randomUUID()}` });

  const response = await callTool("delete_note", { noteId: created.id });

  expect(response.result.isError).toBeUndefined();
  expect(response.result.structuredContent).toEqual({
    noteId: created.id,
    deleted: true,
  });
  expect(await env.NOTES.get(`org:${TEST_ADMIN.orgId}:user:${TEST_ADMIN.userId}:note:${created.id}`)).toBeNull();
});

test("get_note returns a recoverable not-found error after deletion", async () => {
  const created = await createNote({ title: `Missing ${crypto.randomUUID()}` });
  await callTool("delete_note", { noteId: created.id });

  const response = await callTool("get_note", { noteId: created.id });

  expect(response.result.isError).toBe(true);
  const text = response.result.content[0]?.text;
  expect(text).toContain(`Note ${created.id} not found`);
  expect(text).toContain("list_notes");
});

test("resources/templates/list exposes the note://{id} template", async () => {
  const response = await callRpc<{ resourceTemplates: Array<{ uriTemplate: string }> }>(
    "resources/templates/list",
    {},
  );

  expect(response.error).toBeUndefined();
  expect(response.result?.resourceTemplates).toContainEqual(
    expect.objectContaining({ uriTemplate: "note://{id}" }),
  );
});

test("resources/list includes persisted notes", async () => {
  const created = await createNote({
    title: `Resource ${crypto.randomUUID()}`,
    tags: ["sales"],
  });

  const response = await callRpc<{ resources: ResourceSummary[] }>("resources/list", {});
  expect(response.error).toBeUndefined();

  const resource = response.result?.resources.find(
    (candidate) => candidate.uri === `note://${created.id}`,
  );
  expect(resource).toMatchObject({
    uri: `note://${created.id}`,
    title: created.title,
    mimeType: "text/plain",
  });
  expect(resource?.description).toContain("sales");
});

test("resources/read returns the note text", async () => {
  const created = await createNote({
    title: `Read ${crypto.randomUUID()}`,
    body: "Read this note body through resources/read.",
  });
  const uri = `note://${created.id}`;

  const response = await callRpc<{
    contents: Array<{ uri: string; mimeType?: string; text?: string }>;
  }>("resources/read", { uri }, uri);

  expect(response.error).toBeUndefined();
  expect(response.result?.contents).toEqual([{
    uri,
    mimeType: "text/plain",
    text: created.body,
  }]);
});

test("resources/read returns invalid params for a missing note", async () => {
  const uri = `note://${crypto.randomUUID()}`;

  const response = await callRpc<unknown>("resources/read", { uri }, uri);

  expect(response.result).toBeUndefined();
  expect(response.error?.code).toBe(-32602);
});

test("prompts/list exposes summarize_notes with an optional tag argument", async () => {
  const response = await callRpc<{ prompts: PromptSummary[] }>("prompts/list", {});

  expect(response.error).toBeUndefined();
  const prompt = response.result?.prompts.find((candidate) => candidate.name === "summarize_notes");
  expect(prompt).toMatchObject({
    name: "summarize_notes",
    title: "Summarize Notes",
  });
  expect(prompt?.arguments).toContainEqual(
    expect.objectContaining({ name: "tag", required: false }),
  );
  expect(prompt?.arguments?.find((argument) => argument.name === "tag")?.description)
    .toContain("sales");
});

test("prompts/get tells the model to use notes tools and resources", async () => {
  const allNotes = await callRpc<PromptGetResult>("prompts/get", {
    name: "summarize_notes",
    arguments: {},
  }, "summarize_notes");

  expect(allNotes.error).toBeUndefined();
  const allText = allNotes.result?.messages[0]?.content.text ?? "";
  expect(allNotes.result?.messages[0]?.role).toBe("user");
  expect(allText).toContain("list_notes");
  expect(allText).toContain("get_note");
  expect(allText).toContain("note://{id}");
  expect(allText).toContain("all of my saved notes");

  const tagged = await callRpc<PromptGetResult>("prompts/get", {
    name: "summarize_notes",
    arguments: { tag: "sales" },
  }, "summarize_notes");

  expect(tagged.error).toBeUndefined();
  const taggedText = tagged.result?.messages[0]?.content.text ?? "";
  expect(taggedText).toContain('"sales"');
  expect(taggedText).toContain("list_notes");
  expect(taggedText).toContain("get_note");
  expect(taggedText).toContain("note://{id}");
});

test("prompts/get treats blank tags as no filter", async () => {
  const unfiltered = await callRpc<PromptGetResult>("prompts/get", {
    name: "summarize_notes",
    arguments: {},
  }, "summarize_notes");
  expect(unfiltered.error).toBeUndefined();

  for (const blankTag of ["", "   "]) {
    const response = await callRpc<PromptGetResult>("prompts/get", {
      name: "summarize_notes",
      arguments: { tag: blankTag },
    }, "summarize_notes");

    expect(response.error).toBeUndefined();
    expect(response.result?.messages).toEqual(unfiltered.result?.messages);
  }
});

test("prompts/get rejects an invalid tag", async () => {
  const response = await callRpc<PromptGetResult>("prompts/get", {
    name: "summarize_notes",
    arguments: { tag: "foo" },
  }, "summarize_notes");

  expect(response.result).toBeUndefined();
  expect(response.error?.code).toBe(-32602);
  expect(response.error?.message).toContain("summarize_notes");
  expect(response.error?.message).toContain("tag");
  expect(response.error?.message).toContain("general");
});



test("/mcp rejects a request with no token and advertises protected-resource metadata", async () => {
  const response = await postMcp();
  expect(response.status).toBe(401);
  expect(response.headers.get("www-authenticate")).toContain("/.well-known/oauth-protected-resource");
});

test("/mcp rejects an invalid token", async () => {
  const response = await postMcp("not-a-jwt");
  expect(response.status).toBe(401);
  expect(response.headers.get("www-authenticate")).toContain("/.well-known/oauth-protected-resource");
});

test("/mcp rejects an expired token", async () => {
  const response = await postMcp(await mintTestToken(TEST_ADMIN, { expiresIn: -60 }));
  expect(response.status).toBe(401);
  expect(response.headers.get("www-authenticate")).toContain("/.well-known/oauth-protected-resource");
});

test("/mcp rejects a token with the old root issuer", async () => {
  const token = await mintTestToken(TEST_ADMIN, { issuer: "http://localhost:5173/" });
  const response = await postMcp(token);
  expect(response.status).toBe(401);
});

test("/mcp accepts a token with the configured authorization-server issuer", async () => {
  const response = await postMcp(await mintTestToken(TEST_ADMIN));
  expect(response.status).toBe(200);
});

test("/mcp rejects a token for another audience", async () => {
  const response = await postMcp(await mintTestToken(TEST_ADMIN, { audience: "https://other.example/mcp" }));
  expect(response.status).toBe(401);
  expect(response.headers.get("www-authenticate")).toContain("/.well-known/oauth-protected-resource");
});

test("a user cannot read, list, delete, or summarize another user's notes", async () => {
  const secretBody = `private-${crypto.randomUUID()}`;
  const note = await createNote({ title: "Private note", body: secretBody }, TEST_ADMIN);

  const get = await callTool("get_note", { noteId: note.id }, TEST_USER_B);
  expect(get.result.isError).toBe(true);
  expect(get.result.content[0]?.text).toContain("not found");

  const listed = await callTool("list_notes", { limit: 50 }, TEST_USER_B);
  expect(listed.result.isError).toBeUndefined();
  expect(JSON.stringify(listed.result.structuredContent)).not.toContain(note.id);
  expect(JSON.stringify(listed.result.structuredContent)).not.toContain(secretBody);

  const deleted = await callTool("delete_note", { noteId: note.id }, TEST_USER_B);
  expect(deleted.result.isError).toBe(true);
  expect(await env.NOTES.get(`org:${TEST_ADMIN.orgId}:user:${TEST_ADMIN.userId}:note:${note.id}`)).not.toBeNull();

  const resourceList = await callRpc<{ resources: ResourceSummary[] }>("resources/list", {} , undefined, TEST_USER_B);
  expect(resourceList.result?.resources.some((resource) => resource.uri === `note://${note.id}`)).toBe(false);
  const read = await callRpc<unknown>("resources/read", { uri: `note://${note.id}` }, `note://${note.id}`, TEST_USER_B);
  expect(read.error).toBeDefined();

  const prompt = await callRpc<PromptGetResult>("prompts/get", {
    name: "summarize_notes", arguments: {},
  }, "summarize_notes", TEST_USER_B);
  expect(prompt.result?.messages[0]?.content.text).not.toContain(secretBody);
});

test("the same user ID sees separate notes in different companies", async () => {
  const orgAIdentity = TEST_ADMIN;
  const orgBIdentity = { userId: TEST_ADMIN.userId, orgId: TEST_ORG_B };
  const noteA = await createNote({ title: "Company A only" }, orgAIdentity);
  const noteB = await createNote({ title: "Company B only" }, orgBIdentity);

  const aNotes = await callTool("list_notes", { limit: 50 }, orgAIdentity);
  const bNotes = await callTool("list_notes", { limit: 50 }, orgBIdentity);
  const aJson = JSON.stringify(aNotes.result.structuredContent);
  const bJson = JSON.stringify(bNotes.result.structuredContent);
  expect(aJson).toContain(noteA.id);
  expect(aJson).not.toContain(noteB.id);
  expect(bJson).toContain(noteB.id);
  expect(bJson).not.toContain(noteA.id);
});

test("members get a 403-style admin-tool error, and admins receive the member list", async () => {
  const memberResult = await callTool("list_company_members", {}, TEST_MEMBER);
  expect(memberResult.result.isError).toBe(true);
  expect(memberResult.result.content[0]?.text).toContain("403");

  const adminResult = await callTool("list_company_members", {}, TEST_ADMIN);
  expect(adminResult.result.isError).toBeUndefined();
  const members = adminResult.result.structuredContent?.members as Array<{ userId: string; role: string }>;
  expect(members).toContainEqual(expect.objectContaining({ userId: TEST_MEMBER.userId, role: "member" }));
});

test("membership removal and role demotion take effect on the next call", async () => {
  const removable = await createNote({ title: "Member note" }, TEST_USER_B);
  await setTestRole(env.AUTH_DB, TEST_USER_B, null);
  const removedCall = await callTool("list_notes", {}, TEST_USER_B);
  expect(removedCall.result.isError).toBe(true);
  expect(removedCall.result.content[0]?.text).toContain("Company membership is required");
  const removedRead = await callTool("get_note", { noteId: removable.id }, TEST_USER_B);
  expect(removedRead.result.isError).toBe(true);

  await setTestRole(env.AUTH_DB, TEST_ADMIN, "admin");
  await setTestRole(env.AUTH_DB, TEST_MEMBER, "admin");
  const beforeDemotion = await callTool("list_company_members", {}, TEST_MEMBER);
  expect(beforeDemotion.result.isError).toBeUndefined();
  await setTestRole(env.AUTH_DB, TEST_MEMBER, "member");
  const afterDemotion = await callTool("list_company_members", {}, TEST_MEMBER);
  expect(afterDemotion.result.isError).toBe(true);
  expect(afterDemotion.result.content[0]?.text).toContain("Only company admins");
});


test("/mcp rejects a verified token with no company claim", async () => {
  const token = await mintTestToken(TEST_ADMIN, { includeCompany: false });
  const response = await postMcp(token);
  expect(response.status).toBe(401);
  expect(response.headers.get("www-authenticate")).toContain("/.well-known/oauth-protected-resource");
  expect(await response.text()).toContain("missing required company claim");
});
