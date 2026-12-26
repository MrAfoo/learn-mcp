-- Second normal form (2NF): remove columns that depend on only part of the
-- composite key (org_id, order_id, product_id), keeping org_id in every key
-- and foreign key.
CREATE TABLE public.orders_2nf (
  org_id text NOT NULL,
  order_id text NOT NULL,
  order_date date NOT NULL,
  customer_id text NOT NULL,
  customer_name text NOT NULL,
  customer_email text NOT NULL,
  customer_city text NOT NULL,
  PRIMARY KEY (org_id, order_id)
);

INSERT INTO public.orders_2nf (
  org_id,
  order_id,
  order_date,
  customer_id,
  customer_name,
  customer_email,
  customer_city
)
SELECT DISTINCT
  org_id,
  order_id,
  order_date,
  customer_id,
  customer_name,
  customer_email,
  customer_city
FROM public.order_lines_1nf;

CREATE TABLE public.products_2nf (
  org_id text NOT NULL,
  product_id text NOT NULL,
  product_name text NOT NULL,
  category_name text NOT NULL,
  PRIMARY KEY (org_id, product_id)
);

INSERT INTO public.products_2nf (
  org_id,
  product_id,
  product_name,
  category_name
)
SELECT DISTINCT
  org_id,
  product_id,
  product_name,
  category_name
FROM public.order_lines_1nf;

CREATE TABLE public.order_lines_2nf (
  org_id text NOT NULL,
  order_id text NOT NULL,
  product_id text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price numeric(10, 2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, product_id),
  FOREIGN KEY (org_id, order_id)
    REFERENCES public.orders_2nf (org_id, order_id),
  FOREIGN KEY (org_id, product_id)
    REFERENCES public.products_2nf (org_id, product_id)
);

INSERT INTO public.order_lines_2nf (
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
FROM public.order_lines_1nf;
