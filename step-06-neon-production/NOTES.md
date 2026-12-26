https://learn-mcp-step-06.affen-dev.workers.dev/mcp

# Step 06: Production data tools on Neon

## What I built
The Step 5 sales server, made safe for real clients:
- `list_orders` pages through orders with filters and a cursor.
- `get_sales_summary` gives totals by month, product or customer.
- `create_order` validates the input and saves the order and its lines in one transaction.

The Worker reaches Neon through Hyperdrive, and the database itself keeps each company's rows apart.

## How it fits together
- **Hyperdrive** pools the connections, so many short requests don't run Neon out of connections. I turned its query cache off, because a cache doesn't know which company is asking and could give one company another's rows.
- **Two roles.** The owner role runs migrations. The connector role (`step06_app`) is what the Worker uses. It can read and write business rows but can't change the schema, truncate a table, or bypass row-level security. I created it in a SQL migration, because a role made in the Neon console gets `BYPASSRLS`.
- **Branches.** `step-06` is live, `step-06-dev` is for local work, and `step-06-test` is a disposable branch for tests.
- **`forTenant`.** Every tool call opens one transaction, switches to the connector role and sets the company with `set_config('app.tenant_id', $1, true)`. The company comes from the verified token, never from tool arguments. The setting ends with the transaction, so a pooled connection never carries it over.
- **Row-level security** is enabled and forced on every business table. One policy per table has `USING` and `WITH CHECK` on `org_id`. With no company set, a query sees nothing.

## Gaps that RLS doesn't cover, and what I did
- A missing row and another company's row give the same "not found".
- No `SECURITY DEFINER` functions, and no view that skips the policies.
- Nobody can `TRUNCATE` a business table.
- Rows are kept out of logs and error messages.

## Proving it: which check catches which bug
| Planted bug | Caught by |
|---|---|
| A policy with `WITH CHECK (true)` | The data matrix (company A can write into company B) |
| A query outside `forTenant` | The data matrix (no company set, so no rows) |
| A tool query with no `org_id` in its `WHERE` | Not the matrix, because RLS still hides the other rows. It is caught by running the queries as a role that bypasses RLS, and by a test that fails when a query has no `org_id` filter |

All 82 tests run against a real Postgres test branch.

## Reflection
1. I learned how a server becomes safe for real clients: Hyperdrive pools the database connections, the Worker uses a limited role that can't change the schema, and forced row-level security makes the database hide other companies' rows even if a query forgets its `org_id` filter. I also learned that the data matrix can't catch a missing `org_id`, so I needed a second check for that.
2. The hardest part was the setup by hand. The `step06_app` role didn't show up in Neon's Roles page, so I had to check `pg_roles` and set its password myself. The Hyperdrive binding was also missing from `cloudflare.config.ts`, and I had to turn off the query cache. I got through it by checking one piece at a time, with a search, a SQL query or a test, instead of guessing.
3. Next I want to write row-level security policies on my own small table without the AI, and learn how to watch Hyperdrive and Neon in production, for example connection counts and slow queries.