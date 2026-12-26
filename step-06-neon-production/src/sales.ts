import { z } from "zod";

export const BUSINESS_QUESTION_NAMES = [
  "monthly_revenue",
  "revenue_by_category",
  "top_products",
  "top_customers",
  "sales_by_customer_city",
  "average_order_value",
  "category_share",
  "largest_orders",
  "top_product_per_category",
  "repeat_customer_rate",
] as const;

export type BusinessQuestionName = (typeof BUSINESS_QUESTION_NAMES)[number];

export const businessQuestionSchema = z.enum(BUSINESS_QUESTION_NAMES);

type BusinessQuestion = {
  label: string;
  keyColumns: readonly string[];
  normalizedSql: string;
  flatSql: string;
};

// staging.flat_sales stores a few orders with several products packed into one
// cell separated by semicolons. The flat comparison expands those cells the
// same way migration 0003 does, so a question's numbers can be compared
// fairly; the unexpanded cells are reported separately as an anomaly.
const FLAT_LINES_CTE = `WITH flat_lines AS (
  SELECT
    f.org_id,
    f.order_id,
    f.order_date,
    f.customer_id,
    f.customer_name,
    f.customer_email,
    f.customer_city,
    trim(parts.product_id) AS product_id,
    trim(parts.product_name) AS product_name,
    trim(parts.category_name) AS category_name,
    trim(parts.quantity)::integer AS quantity,
    trim(parts.unit_price)::numeric(10, 2) AS unit_price
  FROM staging.flat_sales AS f
  CROSS JOIN LATERAL unnest(
    string_to_array(f.product_id, ';'),
    string_to_array(f.product_name, ';'),
    string_to_array(f.category_name, ';'),
    string_to_array(f.quantity, ';'),
    string_to_array(f.unit_price, ';')
  ) AS parts(product_id, product_name, category_name, quantity, unit_price)
  WHERE f.org_id = $1
)`;

export const BUSINESS_QUESTIONS: Record<BusinessQuestionName, BusinessQuestion> = {
  monthly_revenue: {
    label: "Monthly revenue",
    keyColumns: ["month"],
    normalizedSql: `
      SELECT
        to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
        count(DISTINCT o.order_id)::int AS orders,
        sum(oi.quantity)::int AS units_sold,
        round(sum(oi.quantity * oi.unit_price), 2)::float8 AS revenue
      FROM public.orders AS o
      JOIN public.order_items AS oi
        ON oi.org_id = o.org_id
       AND oi.order_id = o.order_id
      WHERE o.org_id = $1
      GROUP BY 1
      ORDER BY 1
      LIMIT 24
    `,
    flatSql: `${FLAT_LINES_CTE}
      SELECT
        to_char(date_trunc('month', order_date), 'YYYY-MM') AS month,
        count(DISTINCT order_id)::int AS orders,
        sum(quantity)::int AS units_sold,
        round(sum(quantity * unit_price), 2)::float8 AS revenue
      FROM flat_lines
      GROUP BY 1
      ORDER BY 1
      LIMIT 24
    `,
  },
  revenue_by_category: {
    label: "Revenue by category",
    keyColumns: ["category_name"],
    normalizedSql: `
      SELECT
        c.category_name,
        sum(oi.quantity)::int AS units_sold,
        round(sum(oi.quantity * oi.unit_price), 2)::float8 AS revenue
      FROM public.categories AS c
      JOIN public.products AS p
        ON p.org_id = c.org_id
       AND p.category_id = c.category_id
      JOIN public.order_items AS oi
        ON oi.org_id = p.org_id
       AND oi.product_id = p.product_id
      WHERE c.org_id = $1
      GROUP BY c.category_name
      ORDER BY revenue DESC, c.category_name
      LIMIT 20
    `,
    flatSql: `${FLAT_LINES_CTE}
      SELECT
        category_name,
        sum(quantity)::int AS units_sold,
        round(sum(quantity * unit_price), 2)::float8 AS revenue
      FROM flat_lines
      GROUP BY category_name
      ORDER BY revenue DESC, category_name
      LIMIT 20
    `,
  },
  top_products: {
    label: "Top products by revenue",
    keyColumns: ["product_id"],
    normalizedSql: `
      SELECT
        p.product_id,
        p.product_name,
        c.category_name,
        sum(oi.quantity)::int AS units_sold,
        round(sum(oi.quantity * oi.unit_price), 2)::float8 AS revenue
      FROM public.products AS p
      JOIN public.categories AS c
        ON c.org_id = p.org_id
       AND c.category_id = p.category_id
      JOIN public.order_items AS oi
        ON oi.org_id = p.org_id
       AND oi.product_id = p.product_id
      WHERE p.org_id = $1
      GROUP BY p.product_id, p.product_name, c.category_name
      ORDER BY revenue DESC, p.product_id
      LIMIT 5
    `,
    flatSql: `${FLAT_LINES_CTE}
      SELECT
        product_id,
        product_name,
        category_name,
        sum(quantity)::int AS units_sold,
        round(sum(quantity * unit_price), 2)::float8 AS revenue
      FROM flat_lines
      GROUP BY product_id, product_name, category_name
      ORDER BY revenue DESC, product_id
      LIMIT 5
    `,
  },
  top_customers: {
    label: "Top customers by revenue",
    keyColumns: ["customer_id", "customer_city"],
    normalizedSql: `
      SELECT
        cu.customer_id,
        cu.customer_name,
        cu.customer_city,
        count(DISTINCT o.order_id)::int AS orders,
        sum(oi.quantity)::int AS units_sold,
        round(sum(oi.quantity * oi.unit_price), 2)::float8 AS revenue
      FROM public.customers AS cu
      JOIN public.orders AS o
        ON o.org_id = cu.org_id
       AND o.customer_id = cu.customer_id
      JOIN public.order_items AS oi
        ON oi.org_id = o.org_id
       AND oi.order_id = o.order_id
      WHERE cu.org_id = $1
      GROUP BY cu.customer_id, cu.customer_name, cu.customer_city
      ORDER BY revenue DESC, cu.customer_id
      LIMIT 5
    `,
    flatSql: `${FLAT_LINES_CTE}
      SELECT
        customer_id,
        customer_name,
        customer_city,
        count(DISTINCT order_id)::int AS orders,
        sum(quantity)::int AS units_sold,
        round(sum(quantity * unit_price), 2)::float8 AS revenue
      FROM flat_lines
      GROUP BY customer_id, customer_name, customer_city
      ORDER BY revenue DESC, customer_id
      LIMIT 5
    `,
  },
  sales_by_customer_city: {
    label: "Sales by customer city",
    keyColumns: ["customer_city"],
    normalizedSql: `
      SELECT
        cu.customer_city,
        count(DISTINCT o.order_id)::int AS orders,
        sum(oi.quantity)::int AS units_sold,
        round(sum(oi.quantity * oi.unit_price), 2)::float8 AS revenue
      FROM public.customers AS cu
      JOIN public.orders AS o
        ON o.org_id = cu.org_id
       AND o.customer_id = cu.customer_id
      JOIN public.order_items AS oi
        ON oi.org_id = o.org_id
       AND oi.order_id = o.order_id
      WHERE cu.org_id = $1
      GROUP BY cu.customer_city
      ORDER BY revenue DESC, cu.customer_city
      LIMIT 10
    `,
    flatSql: `${FLAT_LINES_CTE}
      SELECT
        customer_city,
        count(DISTINCT order_id)::int AS orders,
        sum(quantity)::int AS units_sold,
        round(sum(quantity * unit_price), 2)::float8 AS revenue
      FROM flat_lines
      GROUP BY customer_city
      ORDER BY revenue DESC, customer_city
      LIMIT 10
    `,
  },
  average_order_value: {
    label: "Average order value",
    keyColumns: [],
    normalizedSql: `
      WITH order_totals AS (
        SELECT
          o.order_id,
          sum(oi.quantity)::int AS units,
          sum(oi.quantity * oi.unit_price) AS order_revenue
        FROM public.orders AS o
        JOIN public.order_items AS oi
          ON oi.org_id = o.org_id
         AND oi.order_id = o.order_id
        WHERE o.org_id = $1
        GROUP BY o.order_id
      )
      SELECT
        count(*)::int AS orders,
        coalesce(sum(units), 0)::int AS units_sold,
        round(coalesce(sum(order_revenue), 0), 2)::float8 AS revenue,
        round(coalesce(avg(order_revenue), 0), 2)::float8 AS average_order_value
      FROM order_totals
    `,
    flatSql: `${FLAT_LINES_CTE},
      order_totals AS (
        SELECT
          order_id,
          sum(quantity)::int AS units,
          sum(quantity * unit_price) AS order_revenue
        FROM flat_lines
        GROUP BY order_id
      )
      SELECT
        count(*)::int AS orders,
        coalesce(sum(units), 0)::int AS units_sold,
        round(coalesce(sum(order_revenue), 0), 2)::float8 AS revenue,
        round(coalesce(avg(order_revenue), 0), 2)::float8 AS average_order_value
      FROM order_totals
    `,
  },
  category_share: {
    label: "Category share of revenue",
    keyColumns: ["category_name"],
    normalizedSql: `
      WITH category_revenue AS (
        SELECT
          c.category_name,
          sum(oi.quantity * oi.unit_price) AS revenue
        FROM public.categories AS c
        JOIN public.products AS p
          ON p.org_id = c.org_id
         AND p.category_id = c.category_id
        JOIN public.order_items AS oi
          ON oi.org_id = p.org_id
         AND oi.product_id = p.product_id
        WHERE c.org_id = $1
        GROUP BY c.category_name
      )
      SELECT
        category_name,
        round(revenue, 2)::float8 AS revenue,
        round(revenue * 100.0 / nullif(sum(revenue) OVER (), 0), 2)::float8 AS share_percent
      FROM category_revenue
      ORDER BY revenue DESC, category_name
      LIMIT 20
    `,
    flatSql: `${FLAT_LINES_CTE},
      category_revenue AS (
        SELECT
          category_name,
          sum(quantity * unit_price) AS revenue
        FROM flat_lines
        GROUP BY category_name
      )
      SELECT
        category_name,
        round(revenue, 2)::float8 AS revenue,
        round(revenue * 100.0 / nullif(sum(revenue) OVER (), 0), 2)::float8 AS share_percent
      FROM category_revenue
      ORDER BY revenue DESC, category_name
      LIMIT 20
    `,
  },
  largest_orders: {
    label: "Largest orders",
    keyColumns: ["order_id"],
    normalizedSql: `
      SELECT
        o.order_id,
        to_char(o.order_date, 'YYYY-MM-DD') AS order_date,
        cu.customer_name,
        sum(oi.quantity)::int AS units_sold,
        round(sum(oi.quantity * oi.unit_price), 2)::float8 AS revenue
      FROM public.orders AS o
      JOIN public.customers AS cu
        ON cu.org_id = o.org_id
       AND cu.customer_id = o.customer_id
      JOIN public.order_items AS oi
        ON oi.org_id = o.org_id
       AND oi.order_id = o.order_id
      WHERE o.org_id = $1
      GROUP BY o.order_id, o.order_date, cu.customer_name
      ORDER BY revenue DESC, o.order_id
      LIMIT 5
    `,
    flatSql: `${FLAT_LINES_CTE}
      SELECT
        order_id,
        to_char(order_date, 'YYYY-MM-DD') AS order_date,
        customer_name,
        sum(quantity)::int AS units_sold,
        round(sum(quantity * unit_price), 2)::float8 AS revenue
      FROM flat_lines
      GROUP BY order_id, order_date, customer_name
      ORDER BY revenue DESC, order_id
      LIMIT 5
    `,
  },
  top_product_per_category: {
    label: "Top product in each category",
    keyColumns: ["category_name"],
    normalizedSql: `
      WITH product_revenue AS (
        SELECT
          c.category_name,
          p.product_id,
          p.product_name,
          sum(oi.quantity)::int AS units_sold,
          sum(oi.quantity * oi.unit_price) AS revenue,
          row_number() OVER (
            PARTITION BY c.category_name
            ORDER BY sum(oi.quantity * oi.unit_price) DESC, p.product_id
          ) AS position
        FROM public.categories AS c
        JOIN public.products AS p
          ON p.org_id = c.org_id
         AND p.category_id = c.category_id
        JOIN public.order_items AS oi
          ON oi.org_id = p.org_id
         AND oi.product_id = p.product_id
        WHERE c.org_id = $1
        GROUP BY c.category_name, p.product_id, p.product_name
      )
      SELECT
        category_name,
        product_id,
        product_name,
        units_sold,
        round(revenue, 2)::float8 AS revenue,
        position::int AS rank
      FROM product_revenue
      WHERE position = 1
      ORDER BY category_name
      LIMIT 20
    `,
    flatSql: `${FLAT_LINES_CTE},
      product_revenue AS (
        SELECT
          category_name,
          product_id,
          product_name,
          sum(quantity)::int AS units_sold,
          sum(quantity * unit_price) AS revenue,
          row_number() OVER (
            PARTITION BY category_name
            ORDER BY sum(quantity * unit_price) DESC, product_id
          ) AS position
        FROM flat_lines
        GROUP BY category_name, product_id, product_name
      )
      SELECT
        category_name,
        product_id,
        product_name,
        units_sold,
        round(revenue, 2)::float8 AS revenue,
        position::int AS rank
      FROM product_revenue
      WHERE position = 1
      ORDER BY category_name
      LIMIT 20
    `,
  },
  repeat_customer_rate: {
    label: "Repeat customer rate",
    keyColumns: [],
    normalizedSql: `
      WITH customer_orders AS (
        SELECT
          o.customer_id,
          count(DISTINCT o.order_id)::int AS orders
        FROM public.orders AS o
        WHERE o.org_id = $1
        GROUP BY o.customer_id
      )
      SELECT
        count(*)::int AS customers,
        count(*) FILTER (WHERE orders > 1)::int AS repeat_customers,
        round(
          CASE
            WHEN count(*) = 0 THEN 0
            ELSE count(*) FILTER (WHERE orders > 1) * 100.0 / count(*)
          END,
          2
        )::float8 AS repeat_rate_percent
      FROM customer_orders
    `,
    flatSql: `${FLAT_LINES_CTE},
      customer_orders AS (
        SELECT
          customer_id,
          count(DISTINCT order_id)::int AS orders
        FROM flat_lines
        GROUP BY customer_id
      )
      SELECT
        count(*)::int AS customers,
        count(*) FILTER (WHERE orders > 1)::int AS repeat_customers,
        round(
          CASE
            WHEN count(*) = 0 THEN 0
            ELSE count(*) FILTER (WHERE orders > 1) * 100.0 / count(*)
          END,
          2
        )::float8 AS repeat_rate_percent
      FROM customer_orders
    `,
  },
};

export const SALES_SUMMARY_GROUPS = ["month", "product", "customer"] as const;
export type SalesSummaryGroup = (typeof SALES_SUMMARY_GROUPS)[number];
export const salesSummaryGroupSchema = z.enum(SALES_SUMMARY_GROUPS);
export const SALES_SUMMARY_ROW_CAP = 50;

/** Parameters for list_orders and its count: org, from, to, customer, product. */
export const LIST_ORDERS_SQL = `
  SELECT
    o.order_id,
    to_char(o.order_date, 'YYYY-MM-DD') AS order_date,
    o.customer_id,
    c.customer_name,
    coalesce(sum(oi.quantity), 0)::int AS units_sold,
    round(coalesce(sum(oi.quantity * oi.unit_price), 0), 2)::float8 AS order_total
  FROM public.orders AS o
  JOIN public.customers AS c
    ON c.org_id = o.org_id
   AND c.customer_id = o.customer_id
  LEFT JOIN public.order_items AS oi
    ON oi.org_id = o.org_id
   AND oi.order_id = o.order_id
  WHERE o.org_id = $1
    AND ($2::date IS NULL OR o.order_date >= $2::date)
    AND ($3::date IS NULL OR o.order_date <= $3::date)
    AND ($4::text IS NULL OR o.customer_id = $4::text)
    AND ($5::text IS NULL OR EXISTS (
      SELECT 1
      FROM public.order_items AS filtered_item
      WHERE filtered_item.org_id = o.org_id
        AND filtered_item.order_id = o.order_id
        AND filtered_item.product_id = $5::text
    ))
    AND ($6::date IS NULL OR (o.order_date, o.order_id) < ($6::date, $7::text))
  GROUP BY o.order_id, o.order_date, o.customer_id, c.customer_name
  ORDER BY o.order_date DESC, o.order_id DESC
  LIMIT $8
`;

export const LIST_ORDERS_COUNT_SQL = `
  SELECT count(*)::int AS total
  FROM public.orders AS o
  WHERE o.org_id = $1
    AND ($2::date IS NULL OR o.order_date >= $2::date)
    AND ($3::date IS NULL OR o.order_date <= $3::date)
    AND ($4::text IS NULL OR o.customer_id = $4::text)
    AND ($5::text IS NULL OR EXISTS (
      SELECT 1
      FROM public.order_items AS filtered_item
      WHERE filtered_item.org_id = o.org_id
        AND filtered_item.order_id = o.order_id
        AND filtered_item.product_id = $5::text
    ))
`;

// These summary queries reuse the joins and aggregates from the matching
// answer_business_question definitions (monthly_revenue, top_products,
// top_customers), adding an optional order date range and a bounded limit.
export const SALES_SUMMARY_SQL: Record<SalesSummaryGroup, string> = {
  month: `
    SELECT
      to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
      count(DISTINCT o.order_id)::int AS orders,
      sum(oi.quantity)::int AS units_sold,
      round(sum(oi.quantity * oi.unit_price), 2)::float8 AS revenue
    FROM public.orders AS o
    JOIN public.order_items AS oi
      ON oi.org_id = o.org_id
     AND oi.order_id = o.order_id
    WHERE o.org_id = $1
      AND ($2::date IS NULL OR o.order_date >= $2::date)
      AND ($3::date IS NULL OR o.order_date <= $3::date)
    GROUP BY 1
    ORDER BY 1
    LIMIT 51
  `,
  product: `
    SELECT
      p.product_id,
      p.product_name,
      c.category_name,
      sum(oi.quantity)::int AS units_sold,
      round(sum(oi.quantity * oi.unit_price), 2)::float8 AS revenue
    FROM public.products AS p
    JOIN public.categories AS c
      ON c.org_id = p.org_id
     AND c.category_id = p.category_id
    JOIN public.order_items AS oi
      ON oi.org_id = p.org_id
     AND oi.product_id = p.product_id
    JOIN public.orders AS o
      ON o.org_id = oi.org_id
     AND o.order_id = oi.order_id
    WHERE p.org_id = $1
      AND ($2::date IS NULL OR o.order_date >= $2::date)
      AND ($3::date IS NULL OR o.order_date <= $3::date)
    GROUP BY p.product_id, p.product_name, c.category_name
    ORDER BY revenue DESC, p.product_id
    LIMIT 51
  `,
  customer: `
    SELECT
      cu.customer_id,
      cu.customer_name,
      cu.customer_city,
      count(DISTINCT o.order_id)::int AS orders,
      sum(oi.quantity)::int AS units_sold,
      round(sum(oi.quantity * oi.unit_price), 2)::float8 AS revenue
    FROM public.customers AS cu
    JOIN public.orders AS o
      ON o.org_id = cu.org_id
     AND o.customer_id = cu.customer_id
    JOIN public.order_items AS oi
      ON oi.org_id = o.org_id
     AND oi.order_id = o.order_id
    WHERE cu.org_id = $1
      AND ($2::date IS NULL OR o.order_date >= $2::date)
      AND ($3::date IS NULL OR o.order_date <= $3::date)
    GROUP BY cu.customer_id, cu.customer_name, cu.customer_city
    ORDER BY revenue DESC, cu.customer_id
    LIMIT 51
  `,
};

export const CREATE_ORDER_FIND_CUSTOMER_SQL = `
  SELECT customer_id, customer_name
  FROM public.customers
  WHERE org_id = $1
    AND customer_id = $2
`;

export const CREATE_ORDER_FIND_PRODUCTS_SQL = `
  SELECT product_id, unit_price::float8 AS unit_price
  FROM public.products
  WHERE org_id = $1
    AND product_id = ANY($2::text[])
`;

export const CREATE_ORDER_INSERT_SQL = `
  INSERT INTO public.orders (org_id, order_id, order_date, customer_id)
  VALUES ($1, $2, $3::date, $4)
`;

export const CREATE_ORDER_ITEMS_SQL = `
  INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price)
  SELECT $1, $2, p.product_id, requested.quantity, p.unit_price
  FROM unnest($3::text[], $4::integer[]) AS requested(product_id, quantity)
  JOIN public.products AS p
    ON p.org_id = $1
   AND p.product_id = requested.product_id
`;

export const CREATE_ORDER_HEADER_SQL = `
  SELECT
    o.order_id,
    to_char(o.order_date, 'YYYY-MM-DD') AS order_date,
    o.customer_id,
    c.customer_name
  FROM public.orders AS o
  JOIN public.customers AS c
    ON c.org_id = o.org_id
   AND c.customer_id = o.customer_id
  WHERE o.org_id = $1
    AND o.order_id = $2
`;

export const CREATE_ORDER_ITEMS_READ_SQL = `
  SELECT
    oi.product_id,
    p.product_name,
    oi.quantity,
    oi.unit_price::float8 AS unit_price,
    round(oi.quantity * oi.unit_price, 2)::float8 AS line_total
  FROM public.order_items AS oi
  JOIN public.products AS p
    ON p.org_id = oi.org_id
   AND p.product_id = oi.product_id
  WHERE oi.org_id = $1
    AND oi.order_id = $2
  ORDER BY oi.product_id
`;
