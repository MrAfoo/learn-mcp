-- First normal form (1NF): every column holds one atomic value, and each row
-- can be uniquely identified. One row now represents one product on one order.
CREATE TABLE public.order_lines_1nf (
  org_id text NOT NULL,
  order_id text NOT NULL,
  order_date date NOT NULL,
  customer_id text NOT NULL,
  customer_name text NOT NULL,
  customer_email text NOT NULL,
  customer_city text NOT NULL,
  product_id text NOT NULL,
  product_name text NOT NULL,
  category_name text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price numeric(10, 2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, product_id)
);

INSERT INTO public.order_lines_1nf (
  org_id,
  order_id,
  order_date,
  customer_id,
  customer_name,
  customer_email,
  customer_city,
  product_id,
  product_name,
  category_name,
  quantity,
  unit_price
)
SELECT
  f.org_id,
  f.order_id,
  f.order_date,
  f.customer_id,
  f.customer_name,
  f.customer_email,
  f.customer_city,
  trim(parts.product_id),
  trim(parts.product_name),
  trim(parts.category_name),
  trim(parts.quantity)::integer,
  trim(parts.unit_price)::numeric(10, 2)
FROM staging.flat_sales AS f
CROSS JOIN LATERAL unnest(
  string_to_array(f.product_id, ';'),
  string_to_array(f.product_name, ';'),
  string_to_array(f.category_name, ';'),
  string_to_array(f.quantity, ';'),
  string_to_array(f.unit_price, ';')
) AS parts(product_id, product_name, category_name, quantity, unit_price);
