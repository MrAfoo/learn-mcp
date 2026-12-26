-- Step 06: force row-level security on every business table.
-- The tenant is set per transaction with set_config('app.tenant_id', $1, true).
-- NULLIF(..., '') makes an unset/empty tenant fail closed (no rows visible,
-- no rows writable).

ALTER TABLE public.customers       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers       FORCE  ROW LEVEL SECURITY;
ALTER TABLE public.categories      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories      FORCE  ROW LEVEL SECURITY;
ALTER TABLE public.products        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products        FORCE  ROW LEVEL SECURITY;
ALTER TABLE public.orders          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders          FORCE  ROW LEVEL SECURITY;
ALTER TABLE public.order_items     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items     FORCE  ROW LEVEL SECURITY;
ALTER TABLE staging.flat_sales     ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.flat_sales     FORCE  ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.customers;
CREATE POLICY tenant_isolation ON public.customers
  FOR ALL TO PUBLIC
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

DROP POLICY IF EXISTS tenant_isolation ON public.categories;
CREATE POLICY tenant_isolation ON public.categories
  FOR ALL TO PUBLIC
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

DROP POLICY IF EXISTS tenant_isolation ON public.products;
CREATE POLICY tenant_isolation ON public.products
  FOR ALL TO PUBLIC
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

DROP POLICY IF EXISTS tenant_isolation ON public.orders;
CREATE POLICY tenant_isolation ON public.orders
  FOR ALL TO PUBLIC
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

DROP POLICY IF EXISTS tenant_isolation ON public.order_items;
CREATE POLICY tenant_isolation ON public.order_items
  FOR ALL TO PUBLIC
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

DROP POLICY IF EXISTS tenant_isolation ON staging.flat_sales;
CREATE POLICY tenant_isolation ON staging.flat_sales
  FOR ALL TO PUBLIC
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));
-- Defense in depth: TRUNCATE bypasses row-level security, so no runtime role
-- should have it on business tables.
REVOKE TRUNCATE ON TABLE
  public.customers,
  public.categories,
  public.products,
  public.orders,
  public.order_items,
  staging.flat_sales
FROM PUBLIC;

REVOKE TRUNCATE ON TABLE
  public.customers,
  public.categories,
  public.products,
  public.orders,
  public.order_items,
  staging.flat_sales
FROM step06_app;

DO $$
DECLARE
  tbl text;
  owner_role text;
BEGIN
  FOR tbl IN
    SELECT unnest(ARRAY[
      'public.customers',
      'public.categories',
      'public.products',
      'public.orders',
      'public.order_items',
      'staging.flat_sales'
    ])
  LOOP
    SELECT tableowner INTO owner_role
    FROM pg_tables
    WHERE schemaname = split_part(tbl, '.', 1)
      AND tablename = split_part(tbl, '.', 2);
    IF owner_role IS NOT NULL THEN
      EXECUTE format('REVOKE TRUNCATE ON TABLE %s FROM %I', tbl, owner_role);
    END IF;
  END LOOP;
END
$$;