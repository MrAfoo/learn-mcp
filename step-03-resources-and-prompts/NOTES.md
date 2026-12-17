https://learn-mcp-step-03.affen-dev.workers.dev/mcp

# Step 3: Resources and Prompts

## What I built

added the other two MCP primitives in Step 2 notes server. The four notes tools are still there, and now the same notes can be reached in three ways:

- **Resources:** every note is available at an address like `note://{id}`. The app or user can attach a note to the chat, and the server sends a "list changed" message when a note is created or deleted.
- **Prompt:** one ready-made template called `summarize_notes`, with an optional `tag` argument.
- **Tools:** `list_notes`, `get_note`, `create_note` and `delete_note`, as in Step 2.

The notes are stored in Workers KV, so every copy of my Worker reads the same data.

## The three primitives and who decides

| Primitive | Who decides to use it |
| --- | --- |
| Tool | The model |
| Resource | The app or the user (they attach it) |
| Prompt | The user (picks it from a menu) |

## Which feature is which

| Feature | Primitive | Why |
| --- | --- | --- |
| `list_notes` | Tool | The model chooses when to search and sets the filter and sort. |
| `get_note` | Tool | The model fetches one full note by ID. |
| `create_note` | Tool | It writes data, and only tools can do that. |
| `delete_note` | Tool | It removes data, so it is marked destructive. |
| `note://{id}` | Resource | A note is read-only data with an address. The app or user attaches it. |
| list-changed message | Resource feature | It tells clients the list of notes changed. |
| `summarize_notes` | Prompt | A template the user picks. It has no side effects. |


## How to run it

| Command | What it does |
| --- | --- |
| `npm install` | installs dependencies |
| `npm run dev` | starts the local server at http://localhost:5173/mcp |
| `npm test` | runs the tests |
| `npm run build` | builds the Worker |
| `npm run deploy` | publishes it to Cloudflare |

## What I learned

Tools, resources and prompts are used by different people: the model picks tools, the app or user picks resources, and the user picks prompts. I also learned that clients show them differently, so a tool should stay as a route to the same data. A resource is read-only, and the server tells clients when the list changes.

## What was hard and how I got past it

The Inspector sent an empty string for the optional `tag` of `summarize_notes`, and my schema rejected it because an empty string is not one of the allowed tags. I fixed it by treating a blank tag as missing, and kept the error for wrong tags. The error stayed even after the fix because I had not redeployed yet, so the live server was still the old version. I learned to run `npm run deploy` before retesting the live URL.

## What I'll learn next on my own

how companies work in MCP, so one company can't see another company's notes.