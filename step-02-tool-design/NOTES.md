https://learn-mcp-step-02.affen-dev.workers.dev/mcp

# Step 2: Designing Good Tools

## What I built

I built a notes server with four tools:

| Tool | What it does |
| --- | --- |
| `create_note` | saves a new note (title, body, tags) and returns its ID |
| `list_notes` | shows short summaries of notes, can filter by tag  |
| `get_note` | shows one full note by its ID |
| `delete_note` | permanently deletes one note by its ID |

**Why KV and not memory:** Cloudflare runs many copies of my Worker, so a note kept in one copy's memory would be missing in another copy. Workers KV is shared storage that every copy can read, so notes stay saved.

**Annotations:** `readOnlyHint` on list_notes and get_note tells Claude and ChatGPT these tools only read data. `destructiveHint` on delete_note tells them it removes data so ask user first

**Errors:**  if a note isn't found, the tool returns a clear error that tells the model to use list_notes, instead of crashing.

**Good vs bad design:**  a vague tool like `save` with no description gets picked wrongly, while `create_note` with a clear name, description and strict schema gets picked correctly.

## How to run it

| Command | What it does |
| --- | --- |
| `npm install` | installs dependencies |
| `npm run dev` | starts local server at http://localhost:5173/mcp |
| `npm test` | runs tests |
| `npm run build` | builds  Worker |
| `npm run deploy` | publishes it to Cloudflare |

Before the first deploy, I created the KV namespace with `npx cf kv namespaces create --title learn-mcp-step-02-notes` and put its ID in `cloudflare.config.ts`.

## What I learned

- tools are chosen by the model from the name, description and schema; Zod schemas stop bad inputs before the handler runs; annotations tell which tools are safe; stateless servers need KV for shared data.
-- The local server was on port 5173, not 8787, because `cf dev` uses Vite.

## What was hard and how I got past it

- `cf deploy` said "No authentication token found" and `cf` was not recognized. I fixed it with `npx cf auth login` 

## What I'll learn next on my own

 how companies work in MCP, so one company can't see another company's notes.