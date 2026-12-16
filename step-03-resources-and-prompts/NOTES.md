# Step 03 Notes

## Why MCP prompts are rarely used today

MCP prompts are parameterized message templates that a person chooses, usually from a slash command or menu in the client. The server defines the template and the client fills in its arguments, but the client has to expose a prompt UI, and the user has to know the prompt exists. Support and presentation vary across clients, and the model does not load a prompt on its own. That makes prompts a poor fit for reusable procedural know-how that should apply whenever a task comes up. They remain useful for an explicit, user-triggered shortcut such as `summarize_notes`, which is why this step keeps the prompt small.

## How a skill served over MCP differs (step 10)

A skill is packaged procedural know-how that the MCP server serves alongside its tools. It uses progressive disclosure: short metadata is available up front, and the full instructions load only when they are needed.

- **Who picks it:** A prompt is picked by the user from the client's UI. A skill is loaded by the model when its metadata matches the task; the client may still ask the user to approve it before loading, as a trust decision.
- **When it loads:** A prompt produces its messages only when the user invokes it. A skill loads on demand when the model needs that procedure, rather than keeping every workflow's full instructions in context all the time.
- **Why it works better across clients:** A skill lives on and is versioned with the MCP server, so every connected client gets the same playbook without users installing anything per client and without depending on a client-specific prompt or slash-command UI. The server can also tailor skills to the authenticated company. Client support for the Skills over MCP extension is still rolling out, but the design removes the per-client prompt UI dependency.

The mechanisms are different: `prompts/get` returns a `messages[]` template chosen by the user, while skills over MCP are exposed through the Skills extension (`skills/list`, `skills/get`, and `resources/read`) and loaded by the model when needed. MCP prompts remain in the spec but are rarely used today; reusable procedures are increasingly shipped as skills over MCP.

## Feature-by-feature primitive review

The notes stored in Workers KV are shared infrastructure, not an MCP primitive. Both the tools and the resources read and write that same store.

| Feature | Primitive | Why |
| --- | --- | --- |
| `list_notes` | Tool | The model chooses when to query notes and supplies parameters such as `tag`, `sort`, and `limit`. `resources/list` exposes the note list too, but the host controls it and it has no filtering or sorting arguments, so the model needs a tool for on-demand searches. |
| `get_note` | Tool | The model can retrieve one note's full structured record by ID during a task without waiting for the host to attach a resource. It is read-only (`readOnlyHint: true`), but model-selected, parameterized retrieval is tool behavior. |
| `create_note` | Tool | It causes a side effect by writing to KV and returns the generated note ID. Resources are read-only and prompts only build messages, so creating a note must be a tool. |
| `delete_note` | Tool | It permanently removes data and is correctly marked destructive. A destructive action with a model-chosen note ID cannot be a resource or prompt. |
| `note://{id}` resource template, `resources/list`, and `resources/read` | Resource | Each note is read-only data identified by a URI. The template lists notes and returns their text on `resources/read`; the host or user decides whether to attach a note to the conversation. This is intentionally separate from `get_note`: resources are for browsable context, while tools are for model-chosen retrieval. |
| Resource list-changed notifications | Resource capability | Creating or deleting a note changes the resource list, so the server sends `notifications/resources/list_changed` through the handler's notify controls. It is part of the resource lifecycle, not a separate tool or prompt. |
| `summarize_notes` | Prompt | It is a user-selected message template with an optional `tag` argument, and it has no side effects. It tells the model to use the notes tools and resources to gather the notes, then lets the model write the summary in the conversation. |

## What should move?

- **Keep the four notes tools where they are.** `list_notes` and `get_note` overlap with the resource list and reads, but they serve a different control model: the model can filter or retrieve notes on demand, while the host decides whether to attach a resource. Removing `get_note` would make full-note retrieval depend on a client's resource UI and would drop its structured output.
- **Keep `create_note` and `delete_note` as tools.** Side effects cannot be expressed as resources or prompts. In a later hardening step, add an elicitation confirmation before `delete_note`; that changes the tool's behavior, not its primitive.
- **Keep the note resources and list-changed notifications as resources.** Moving them into a tool would turn host-controlled context into model-controlled fetches. The current split is the intended demonstration of both primitives over the same data.
- **The one feature to consider moving later is `summarize_notes`.** It is a good explicit user shortcut for step 03, but the instructions themselves are reusable know-how. In step 10, move that procedure into a skill served over MCP so the model can load it on demand across clients. Keep the prompt only if an explicit user-triggered shortcut is still wanted.
