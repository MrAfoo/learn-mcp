-- Step 06: current catalog price on products, copied into order_items.unit_price
-- when an order is created. A later price change updates products.unit_price
-- without rewriting what past orders paid.
ALTER TABLE public.products
  ADD COLUMN unit_price numeric(10, 2) NOT NULL DEFAULT 0
  CHECK (unit_price >= 0);

COMMENT ON COLUMN public.products.unit_price IS
  'Current catalog price. order_items.unit_price keeps a copy from the time of sale.';

-- Backfill existing products from their most recent order line so the catalog
-- price matches the last price sold.
UPDATE public.products AS p
SET unit_price = latest.unit_price
FROM (
  SELECT DISTINCT ON (oi.org_id, oi.product_id)
    oi.org_id,
    oi.product_id,
    oi.unit_price
  FROM public.order_items AS oi
  JOIN public.orders AS o
    ON o.org_id = oi.org_id
   AND o.order_id = oi.order_id
  ORDER BY oi.org_id, oi.product_id, o.order_date DESC, o.order_id DESC
) AS latest
WHERE p.org_id = latest.org_id
  AND p.product_id = latest.product_id;
