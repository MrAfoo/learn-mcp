# Step 05 notes: Relational Databases and Normal Forms with Neon

Live server: https://learn-mcp-step-05.affen-dev.workers.dev/mcp
Route: <Semester edition / On my own / FDE Hackathon>
Hours: in class ___ · at home ___ · total ___

## What I built and how to run it

This step moves the server's business data out of Workers KV and into Neon Postgres. D1 still holds Better Auth sign-in data only. The sales schema starts as a messy spreadsheet in `staging.flat_sales` and is normalized through migrations into `customers`, `categories`, `products`, `orders` and `order_items`, with `org_id` in every key and foreign key.

Commands (run in `step-05-relational-databases/`):

```bash
npm install
npm run db:migrate     # applies db/migrations/*.sql in order on the branch DATABASE_URL points at
npm run db:seed -- --org-id <your-company-id>   # copies the demo company into your company (safe to rerun)
npm run dev            # local Worker for MCP Inspector
npm run db:test:prepare # puts the safety marker on the disposable step-05-test branch once
npm test               # reads TEST_DATABASE_URL from .dev.vars.test (or the environment)
```

Three read-only tools sit on top of the sales schema:

- `describe_schema` reads the Postgres catalog for the five normalized tables: columns, primary keys, unique constraints and foreign keys.
- `answer_business_question` takes one of ten named questions and runs fixed, reviewed SQL scoped to the signed-in user's company. It never accepts SQL, table names or column names.
- `compare_designs` runs one named question against `staging.flat_sales` and the normalized tables, then reports row differences, multi-product cells and customers recorded in more than one city.

## My decisions

- Kept D1 for auth only and moved business data to Neon Postgres through `pg`, behind `src/db.ts`. Later steps can swap the connection source without changing tool code.
- Every business table carries `org_id`, every primary key starts with `(org_id, ...)`, and every foreign key includes `org_id` so one company's row can never point at another company's row.
- Kept `unit_price` on `order_items` as a deliberate copy of the sale price. It breaks 3NF on purpose so a future catalog price change does not rewrite past orders.
- For customer `C-002` (Bluebird Cafe), the flat data records Portland on earlier orders and Seattle on later ones. Because `customers` stores one city per customer, migration 0005 picks the city from the most recent order (`SO-2026-038`, `2026-12-02`, Seattle). A deterministic `order_id DESC` tie-break keeps the choice repeatable.
- Kept `staging.flat_sales` instead of dropping it after normalization, because `compare_designs` reads the raw table to show the anomalies.
- Used numbered migrations with a `schema_migrations` checksum table so a migration that already ran cannot silently change later.
- Tests run against real Postgres on the disposable `step-05-test` Neon branch through `TEST_DATABASE_URL`; the setup refuses anything that is not that test branch. No database mocks.

## The flat spreadsheet and its anomalies

`staging.flat_sales` has one row per order line, and it repeats everything about the customer and product on every row. Its known problems:

- **Multi-value cells:** orders `SO-2026-018`, `SO-2026-030` and `SO-2026-037` pack several products into one row, e.g. product IDs `P-101;P-104` with quantities `1;2` and prices `499.00;79.00`. This breaks 1NF, and the quantity and price columns are text, not numbers.
- **Repeated facts that can disagree:** customer `C-002` appears once as Portland and later as Seattle, depending on the order row. Update one row and the others still show the old city.
- **Insert, update and delete anomalies:** adding a new customer with no order has nowhere to go without inventing a fake order; renaming a product means updating many rows; deleting a customer's only order would also lose the customer's details.

## Normalization walkthrough

### First normal form (1NF): one value per cell, rows identifiable

**Rule:** each cell holds one atomic value, no repeating groups, and every row can be identified by a key.

**What broke it:** in `staging.flat_sales`, `product_id`, `product_name`, `category_name`, `quantity` and `unit_price` sometimes hold semicolon-separated lists. There is also no key that identifies one product line within an order. `quantity` and `unit_price` were stored as `text`.

**Migration `0003_1nf_order_lines.sql`:** creates `public.order_lines_1nf` keyed by `(org_id, order_id, product_id)`. It splits each multi-value cell with `string_to_array` and `unnest(...)` in a `CROSS JOIN LATERAL`, trims each part, and casts `quantity` to `integer` and `unit_price` to `numeric(10, 2)` with `CHECK (quantity > 0)` and `CHECK (unit_price >= 0)`. The 42 flat rows become 45 order lines.

**Still wrong after 1NF:** `order_lines_1nf` still repeats the order's date and customer details on every product line, and repeats product name and category on every sale of that product.

### Second normal form (2NF): every non-key column depends on the whole key

**Rule:** if a table has a composite key, every other column must depend on the entire key, not just part of it.

**What broke it:** the key of `order_lines_1nf` is `(org_id, order_id, product_id)`. `order_date`, `customer_id`, `customer_name`, `customer_email` and `customer_city` depend only on `(org_id, order_id)`, not on `product_id`. Likewise `product_name` and `category_name` depend only on `(org_id, product_id)`, not on the order.

**Migration `0004_2nf_orders_products.sql`:** splits that table into three:

- `orders_2nf` keyed by `(org_id, order_id)` with the order date and customer details.
- `products_2nf` keyed by `(org_id, product_id)` with product name and category name.
- `order_lines_2nf` keyed by `(org_id, order_id, product_id)` with only `quantity` and `unit_price`, plus foreign keys back to the other two tables (including `org_id`).

**Still wrong after 2NF:** `orders_2nf` still stores customer name, email and city on every order, so a customer's city can still disagree between orders. `products_2nf` still stores the category name on every product, so renaming a category means updating many product rows. Those columns depend on non-key columns (`customer_id`, `category_name`), not directly on the table key.

### Third normal form (3NF): no column depends on another non-key column

**Rule:** every non-key column depends only on the key, the whole key, and nothing but the key. Each fact lives in the one table it describes.

**What broke it:** in `orders_2nf`, customer name/email/city depend on `customer_id`, not on the order key. In `products_2nf`, category details depend on a category, not on the product key. That is a transitive dependency and causes the update anomaly where one customer has two cities.

**Migration `0005_3nf_final_schema.sql`:** creates the final five tables and loads them before dropping the intermediate tables:

- `customers` keyed by `(org_id, customer_id)`, unique email per company. Customer city lives here once; `C-002` gets Seattle from its most recent order.
- `categories` keyed by `(org_id, category_id)`, unique category name per company. IDs are derived from the category name.
- `products` keyed by `(org_id, product_id)`, unique product name per company, foreign key `(org_id, category_id)` to `categories`.
- `orders` keyed by `(org_id, order_id)`, foreign key `(org_id, customer_id)` to `customers`.
- `order_items` keyed by `(org_id, order_id, product_id)`, with foreign keys to `orders` and `products` that both include `org_id`, and checks for positive quantity and non-negative price.

**The copy on purpose:** `order_items.unit_price` stays on the line even though it looks like a repeated fact. It is the price the customer actually paid at the time of sale, not the current catalog price. If the catalog price changes later, past orders must keep the old price, so this is a deliberate exception to 3NF (recorded with `COMMENT ON COLUMN public.order_items.unit_price`).

### Why constraints belong in the migration

The checks and keys are enforced by Postgres, not only by tool input schemas: `CHECK (quantity > 0)`, `CHECK (unit_price >= 0)`, `NOT NULL` and non-blank `CHECK`s on IDs and names, `UNIQUE (org_id, customer_email)`, `UNIQUE (org_id, category_name)`, `UNIQUE (org_id, product_name)`, and composite foreign keys that include `org_id`. A bad row is refused even if a future script skips the MCP server.

## Entity-relationship diagram

```mermaid
erDiagram
    customers ||--o{ orders : "places"
    categories ||--o{ products : "groups"
    products ||--o{ order_items : "sold as"
    orders ||--o{ order_items : "contains"

    customers {
        text org_id PK
        text customer_id PK
        text customer_name
        text customer_email
        text customer_city
    }

    categories {
        text org_id PK
        text category_id PK
        text category_name
    }

    products {
        text org_id PK
        text product_id PK
        text product_name
        text category_id FK
    }

    orders {
        text org_id PK
        text order_id PK
        date order_date
        text customer_id FK
    }

    order_items {
        text org_id PK
        text order_id PK, FK
        text product_id PK, FK
        integer quantity
        numeric unit_price
    }
```

Every relationship is one-to-many and includes `org_id` on both sides, so children can only point at parents in the same company. `staging.flat_sales` is the raw, unnormalized source table kept separately for `compare_designs`; it is not part of the normalized design.

## Practice

Practice: <your answers, e.g. 1 C, 2 A, 3 D, ...>

## Reflection

- What I learned: <in your own words>
- What was hard, and how I got past it: <in your own words>
- What I will learn next on my own: <in your own words>
