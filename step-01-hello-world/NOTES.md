https://learn-mcp-step-01.affen-dev.workers.dev/mcp

# Step 1: Hello World MCP Server

## What you built

built mcp server and added as custom connector in claude and chatgpt also tested

| Tool | What it does |
| --- | --- |
| `greet` | takes name and prints, Hello, {Name}! |
| `get_time` | it prints timezone, localTime and utcTime, accepts any valid timezone, UTC(default). Invalid zones return a clear error. |

Server is stateless because after tool calling ends it forgets everything, each request is handled independently, nothing is stored in the Worker between calls, so any copy of the Worker can answer any request

## How to run it

| Command | What it does |
| --- | --- |
| `npm install` | installs dependencies |
| `npm run dev` | starts local server |
| `npm test` | run tests |
| `npm run deploy` | publish to cloudflare |

## What you learned

MCP server exposes tools with a name, description and input schema; Zod tells AI what input tool takes and gives what output. Cloudflare Workers runs my server online.

## What was hard and how you got past it

 understanding code used to make mcp server but pasting into gemini and saying to it to explain in simple words line by line

## What you'll learn next on your own

how authentication works in mcp