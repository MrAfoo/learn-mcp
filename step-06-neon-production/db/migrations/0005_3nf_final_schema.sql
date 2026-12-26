-- Third normal form (3NF): remove transitive dependencies so every non-key
-- column depends directly on the key, and nothing else.
CREATE TABLE public.customers (
  org_id text NOT NULL CHECK (btrim(org_id) <> ''),
  customer_id text NOT NULL CHECK (btrim(customer_id) <> ''),
  customer_name text NOT NULL CHECK (btrim(customer_name) <> ''),
  customer_email text NOT NULL CHECK (btrim(customer_email) <> ''),
  customer_city text NOT NULL CHECK (btrim(customer_city) <> ''),
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, customer_email)
);

CREATE TABLE public.categories (
  org_id text NOT NULL CHECK (btrim(org_id) <> ''),
  category_id text NOT NULL CHECK (btrim(category_id) <> ''),
  category_name text NOT NULL CHECK (btrim(category_name) <> ''),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, category_name)
);

CREATE TABLE public.products (
  org_id text NOT NULL CHECK (btrim(org_id) <> ''),
  product_id text NOT NULL CHECK (btrim(product_id) <> ''),
  product_name text NOT NULL CHECK (btrim(product_name) <> ''),
  category_id text NOT NULL CHECK (btrim(category_id) <> ''),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, product_name),
  FOREIGN KEY (org_id, category_id)
    REFERENCES public.categories (org_id, category_id)
);

CREATE TABLE public.orders (
  org_id text NOT NULL CHECK (btrim(org_id) <> ''),
  order_id text NOT NULL CHECK (btrim(order_id) <> ''),
  order_date date NOT NULL,
  customer_id text NOT NULL CHECK (btrim(customer_id) <> ''),
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id)
    REFERENCES public.customers (org_id, customer_id)
);

CREATE TABLE public.order_items (
  org_id text NOT NULL CHECK (btrim(org_id) <> ''),
  order_id text NOT NULL CHECK (btrim(order_id) <> ''),
  product_id text NOT NULL CHECK (btrim(product_id) <> ''),
  quantity integer NOT NULL CHECK (quantity > 0),
  -- Deliberate copy of the sale price on this order line. It is kept here so a
  -- later product price change does not rewrite what the customer paid.
  unit_price numeric(10, 2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, product_id),
  FOREIGN KEY (org_id, order_id)
    REFERENCES public.orders (org_id, order_id),
  FOREIGN KEY (org_id, product_id)
    REFERENCES public.products (org_id, product_id)
);

COMMENT ON COLUMN public.order_items.unit_price IS
  'Sale price captured on the order line; kept as a historical copy so future product price changes do not alter past orders.';

-- Customer C-002 (Bluebird Cafe) has two recorded cities in the source data:
-- Portland on earlier orders and Seattle on later orders. The customers table
-- can hold only one city, so we choose the city from the most recent order
-- (SO-2026-038, 2026-12-02, Seattle). The order_id DESC tie-break keeps the
-- choice deterministic if two orders share the same date.
INSERT INTO public.customers (
  org_id,
  customer_id,
  customer_name,
  customer_email,
  customer_city
)
SELECT DISTINCT ON (org_id, customer_id)
  org_id,
  customer_id,
  customer_name,
  customer_email,
  customer_city
FROM public.orders_2nf
ORDER BY org_id, customer_id, order_date DESC, order_id DESC;

INSERT INTO public.categories (
  org_id,
  category_id,
  category_name
)
SELECT DISTINCT
  org_id,
  'CAT-' || upper(regexp_replace(btrim(category_name), '[^A-Za-z0-9]+', '-', 'g')),
  btrim(category_name)
FROM public.products_2nf;

INSERT INTO public.products (
  org_id,
  product_id,
  product_name,
  category_id
)
SELECT
  p.org_id,
  p.product_id,
  p.product_name,
  c.category_id
FROM public.products_2nf AS p
JOIN public.categories AS c
  ON c.org_id = p.org_id
 AND c.category_name = btrim(p.category_name);

INSERT INTO public.orders (
  org_id,
  order_id,
  order_date,
  customer_id
)
SELECT
  org_id,
  order_id,
  order_date,
  customer_id
FROM public.orders_2nf;

INSERT INTO public.order_items (
  org_id,
  order_id,
  product_id,
  quantity,
  unit_price
)
SELECT
  org_id,
  order_id,
  product_id,
  quantity,
  unit_price
FROM public.order_lines_2nf;

-- Keep staging.flat_sales because compare_designs reads it. Drop the
-- intermediate normalization tables in child-first order.
DROP TABLE public.order_lines_2nf;
DROP TABLE public.orders_2nf;
DROP TABLE public.products_2nf;
DROP TABLE public.order_lines_1nf;
