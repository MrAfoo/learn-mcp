-- Step 06: least-privilege connector role for the Worker runtime.
-- The role is created without a password; set the password by hand outside SQL.
-- No ALTER DEFAULT PRIVILEGES, no TRUNCATE, no REFERENCES, no CREATE.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'step06_app') THEN
    CREATE ROLE step06_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;

-- The Worker connects to the current database only.
DO $$
BEGIN
  EXECUTE format('REVOKE ALL PRIVILEGES ON DATABASE %I FROM step06_app', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO step06_app', current_database());
END
$$;

-- Schema access: only what the server needs, no CREATE.
REVOKE ALL PRIVILEGES ON SCHEMA public FROM step06_app;
REVOKE ALL PRIVILEGES ON SCHEMA staging FROM step06_app;
GRANT USAGE ON SCHEMA public TO step06_app;
GRANT USAGE ON SCHEMA staging TO step06_app;

-- Table privileges: explicit and minimal.
REVOKE ALL PRIVILEGES ON TABLE
  public.customers,
  public.categories,
  public.products,
  public.orders,
  public.order_items,
  staging.flat_sales
FROM step06_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.customers,
  public.categories,
  public.products,
  public.orders,
  public.order_items
TO step06_app;

GRANT SELECT ON TABLE staging.flat_sales TO step06_app;