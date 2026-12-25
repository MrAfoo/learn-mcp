https://learn-mcp-step-05.affen-dev.workers.dev/mcp

# Step 05: Relational databases

## What I built
A Neon Postgres sales database for each company, with three read-only tools:
- `describe_schema` shows the tables, columns and keys.
- `answer_business_question` runs one of ten fixed, named queries.
- `compare_designs` compares the old flat spreadsheet with the clean tables.

The company comes from the signed-in token, never from tool arguments.

## The walkthrough: flat sheet to clean tables
**Starting point:** one flat sheet (`staging.flat_sales`) with 42 rows. Quantity and price were plain text, and three orders had several products in one cell.

**1NF (one value per cell):** I split the multi-product cells so each product has its own row. 42 rows became 45 order lines.

**2NF (every column depends on the whole key):** Order details such as date and customer don't belong with each product line, and product details such as name and category don't belong with each order. I split them into `orders` and `products`.

**3NF (columns depend only on the key):** A customer's city depends on the customer, not on the order. I moved it to `customers` and made categories their own table. Final tables: customers, categories, products, orders, order_items.

## The problem the flat sheet hid
Customer C-002 had two cities in the sheet, Portland and Seattle, so any report by city split their sales in two. In the clean tables C-002 has one city (Seattle, from the latest order).

## Choices I made
- Every key includes `org_id`, so one company can't point at another company's rows.
- `order_items.unit_price` is a deliberate copy of the price at the time of sale. If the product price changes later, old orders keep the old total.
- The database refuses negative quantities and prices, and duplicate emails or names within a company.
- The tools use fixed SQL and never accept SQL, table names or column names from the model.

## ER diagram
```mermaid
erDiagram
    customers ||--o{ orders : places
    orders ||--|{ order_items : contains
    products ||--o{ order_items : "sold as"
    categories ||--o{ products : groups

    customers {
        text org_id PK
        text customer_id PK
        text customer_name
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
        text category_id FK
        text product_name
    }
    orders {
        text org_id PK
        text order_id PK
        text customer_id FK
        date order_date
    }
    order_items {
        text org_id PK
        text order_id PK
        text product_id PK
        int quantity
        numeric unit_price
    }
```

