https://learn-mcp-step-04.affen-dev.workers.dev/mcp

# Step 4: Authorization with Better Auth and D1

## What I built

I put the notes server from steps 2 and 3 behind sign-in. Claude and ChatGPT now sign the user in with OAuth when they add the connector, and every call to `/mcp` needs a valid token.

- **Better Auth** runs inside my Worker as the OAuth server (email and password sign-in, the `mcp()`, `cimd()`, `jwt()` and organization plugins).
- **Cloudflare D1** (`AUTH_DB`) stores users, sessions, OAuth clients, tokens, companies and members. Notes stay in Workers KV.
- **Companies and roles:** on a user's first sign-in, a personal company is created and the user becomes its `admin`. The company ID goes into the token.
- **Per-user notes:** every KV key is `org:<orgId>:user:<userId>:note:<noteId>`, and listing reads only that prefix.
- **`list_company_members`:** an admin-only tool. The role is looked up in D1 on every call, so a removed or demoted member loses access on the next request.
- **Discovery:** a request with no token gets a 401 with a `WWW-Authenticate` header that points to `/.well-known/oauth-protected-resource/mcp`. That leads clients to the authorization server metadata at `/.well-known/oauth-authorization-server/api/auth`.

## How the sign-in works

1. The client calls `/mcp` without a token and gets a 401.
2. It follows the header to the protected-resource metadata, then to the authorization server metadata.
3. Claude and ChatGPT identify themselves with a Client ID Metadata Document (a URL). My server fetches it, and refuses redirects.
4. The user signs in at `/sign-in` and approves `/consent`.
5. The client gets a token. `requireMcpAuth` checks its signature, issuer, audience and expiry on every request.

## Tenant isolation

The company and user always come from the verified token, never from a tool argument. The role comes from the `member` table on every call. [Describe in one sentence what your test proves, for example: tests show user A cannot read, list or delete user B's notes, that the same user ID in two companies sees separate notes, and that a member gets a 403-style error from `list_company_members`.]

## How to run it

| Command | What it does |
| --- | --- |
| `npm install` | installs dependencies |
| `npm run dev` | starts the local server at http://localhost:5173 |
| `npm test` | runs the tests (including auth and isolation tests) |
| `npm run build` | builds the Worker |
| `npm run deploy` | publishes it to Cloudflare |

Local secrets are in a git-ignored `.dev.vars` (`.dev.vars.example` shows the names). On the deployed Worker, `BETTER_AUTH_URL` and `BETTER_AUTH_SECRET` are set with `npx cf workers secrets update`. D1 migrations are applied locally with `--local`, and to the real database without it.

## Tested in

- **Claude:** signed in, created, listed  (`claude.png`).
- **ChatGPT:** signed in and  listed a note (`chatgpt.png`), after turning off QUIC in Chrome because of ERR_QUIC_PROTOCOL_ERROR.
 

## What I learned

[In your words, with specifics. For example: a server tells clients how to sign in with a 401 and metadata, not with a login page. The user, company and role must come from the verified token and database, not from what the model sends. A token's issuer and audience must match what the server advertises. Storing keys with the company and user in the prefix makes another user's note unreachable.]

## What was hard and how I got past it

- Sign-up failed locally with `INVALID_ORIGIN` because the base URL was hardcoded to the deployed address. I made the URL, trusted origin and resource all come from `BETTER_AUTH_URL`.
- The MCP Inspector rejected my metadata with an issuer mismatch. I had served the `/api/auth` metadata at a root path where the issuer must match the URL. I removed those root routes and made the issuer one value everywhere.
- Claude failed with `invalid_client` because my metadata fetcher could not read the client's document.
- Sign-up ended on raw JSON, so I made the sign-in page continue the OAuth flow back to the authorize endpoint.
- ChatGPT's sign-in showed ERR_QUIC_PROTOCOL_ERROR, a Chrome network problem, and it worked after I disabled QUIC in `chrome://flags`.

## Known limits

There is no invite flow, so each user gets only a personal company. I tested the member role with automated tests, not a live member account. 



